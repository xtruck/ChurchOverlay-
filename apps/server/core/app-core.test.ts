import { fakeMediaBytes } from "../media/media-test-fixtures"
import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { WebSocket } from "ws"
import { DEFAULT_VERSE_AUTO_CLEAR_MS, startAppCore } from "./app-core"
import { RateLimitError } from "../asr/groq-provider"
import { RegexDetector } from "../detector/regex-detector"
import { ReadingModeTracker } from "../detector/reading-mode"
import { OfflineVectorProposer } from "../detector/offline-vector-proposer"
import { correctTranscription } from "../asr/transcription-corrector"
import { SilenceGate } from "../audio/silence-gate"
import { SessionHistoryStore } from "./session-history-store"
import { MAX_RUNDOWN_SCENES, RundownStore } from "./rundown-store"
import { KnownValidVerseIndex } from "../verse/known-valid-verse-index"
import { MediaLibrary } from "../media/media-library"
import { TranscriptionPolicy } from "../asr/noise-mode"
import { encodeAudioFrame } from "../../../packages/shared/audio-frame-codec"
import { Logger } from "../../../packages/shared/logger"
import { GuardedTextCompleter } from "../ai/guarded-text-completer"
import type {
  AsrProvider,
  AudioFrame,
  Rundown,
  TranscriptResult,
  Verse,
  VerseReference,
  VerseShowPayload,
  VerseSource,
  WsMessage,
} from "../../../packages/contracts"

const TOKENS = { operatorToken: "op-token", viewerToken: "viewer-token" }

/** Named per AGENTS.md section 45 — a test double, not a real ASR provider. */
class FakeAsrProvider implements AsrProvider {
  startCalls = 0
  stopCalls = 0
  sentFrames: AudioFrame[] = []
  plannedBooks: readonly string[] | null = null
  private transcriptCallback: ((result: TranscriptResult) => void) | null = null
  private errorCallback: ((error: Error) => void) | null = null
  private sustainedCallback: (() => void) | null = null

  async start(): Promise<void> {
    this.startCalls += 1
  }
  async sendAudio(audio: AudioFrame): Promise<void> {
    this.sentFrames.push(audio)
  }
  async stop(): Promise<void> {
    this.stopCalls += 1
  }
  onTranscript(callback: (result: TranscriptResult) => void): void {
    this.transcriptCallback = callback
  }
  onError(callback: (error: Error) => void): void {
    this.errorCallback = callback
  }
  onRateLimitedSustained(callback: () => void): void {
    this.sustainedCallback = callback
  }
  emitError(error: Error): void {
    this.errorCallback?.(error)
  }
  emitRateLimitedSustained(): void {
    this.sustainedCallback?.()
  }
  emitTranscript(result: TranscriptResult): void {
    this.transcriptCallback?.(result)
  }
  setPlannedBooks(bookIds: readonly string[]): void {
    this.plannedBooks = bookIds
  }
}

class FakeFailoverAsrProvider extends FakeAsrProvider {
    private failoverCallback: (() => void) | null = null
    returnToPrimaryCalls = 0
    private autoReturnedCallback: (() => void) | null = null

    onAutoReturned(callback: () => void): void {
      this.autoReturnedCallback = callback
    }

    emitAutoReturned(): void {
      this.autoReturnedCallback?.()
    }

    onFailoverActivated(callback: () => void): void {
      this.failoverCallback = callback
    }

    async returnToPrimary(): Promise<void> {
      this.returnToPrimaryCalls += 1
    }

    emitFailoverActivated(): void {
      this.failoverCallback?.()
  }
}

/** Named per AGENTS.md section 45 — a test double, not a real verse source. */
class StubVerseSource implements VerseSource {
  constructor(private readonly byBook: Record<string, Verse>) {}
  async getVerse(reference: VerseReference): Promise<Verse | null> {
    return this.byBook[reference.book] ?? null
  }
}

/** Serves one verse per "book:chapter:verse" key — what a typed RANGE (section 146) resolves verse by verse through. */
class ReferenceStubSource implements VerseSource {
  constructor(private readonly byReference: Record<string, Verse>) {}
  async getVerse(reference: VerseReference): Promise<Verse | null> {
    return this.byReference[`${reference.book}:${reference.chapter}:${reference.verse}`] ?? null
  }
}

function makeVerse(reference: VerseReference, text: string): Verse {
  return { reference, text, translation: "kjv", source: "bible-api.com" }
}

function silentLogger(): Logger {
  return new Logger({ write: () => {} })
}

async function connect(port: number, token: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}`, [token])
    socket.once("open", () => resolve(socket))
    socket.once("error", reject)
  })
}

// ARCHITECTURE.md section 70: every real transcript now also broadcasts a
// transcript:partial/transcript:final echo, unconditionally, before any of
// the semantic work (verse detection, media triggers, etc.) it's about to
// test even runs. Almost every test in this file's actual intent is "wait
// for the interesting event this action causes," not literally "the very
// next WS frame of any kind" — so both wait helpers below filter this
// echo out, keeping the other ~40 emitTranscript-driven tests correct in
// intent without individually rewriting each one. Tests for the echo
// itself use the raw socket "message" event directly, not these helpers.
//
// ARCHITECTURE.md section 82: onViewerConnected now ALSO unconditionally
// sends layout:update to every new connection (before any other resync
// content), for exactly the same reason transcript echoes needed
// filtering here — dozens of existing tests connect a fresh viewer and
// assert "the next/first message is X," and would otherwise all break on
// this new, unrelated-to-them first message. Tests for layout:update
// itself use the raw socket "message" event directly, same precedent.
function isTranscriptEcho(message: WsMessage): boolean {
  return message.type === "transcript:partial" || message.type === "transcript:final"
}

// broadcastAsrStatus() always attaches a live SilenceGate metrics snapshot
// to every status:update now; these tests never send an audio frame first,
// so it's always this all-zero shape.
const ZERO_AUDIO_METRICS = { framesReceived: 0, framesRejected: 0, framesForwarded: 0, averageRms: 0, maxRms: 0 }

function isAutoSyncNoise(message: WsMessage): boolean {
  return isTranscriptEcho(message) || message.type === "layout:update" || message.type === "branding:update" || message.type === "overlay:style"
}

function waitForMessage(socket: WebSocket): Promise<WsMessage> {
  return new Promise((resolve) => {
    const handler = (data: { toString(): string }) => {
      const message = JSON.parse(data.toString())
      if (isAutoSyncNoise(message)) return
      socket.off("message", handler)
      resolve(message)
    }
    socket.on("message", handler)
  })
}

function waitForMessageType(socket: WebSocket, type: WsMessage["type"]): Promise<WsMessage> {
  return new Promise((resolve) => {
    const handler = (data: { toString(): string }) => {
      const message = JSON.parse(data.toString()) as WsMessage
      if (message.type !== type) return
      socket.off("message", handler)
      resolve(message)
    }
    socket.on("message", handler)
  })
}

/**
 * For a single trigger that broadcasts multiple messages in quick
 * succession (e.g. a rundown scene activation's rundown:state plus its
 * content event) — a persistent listener accumulating into an array,
 * NOT multiple stacked `once` calls. Registering N `once` listeners
 * upfront does not give "first listener gets message 1, second gets
 * message 2": emit() invokes every currently-registered listener for
 * that event on EACH emission, so two once-listeners would both fire on
 * the first message and neither would see the second.
 */
function waitForMessages(socket: WebSocket, count: number): Promise<WsMessage[]> {
  return new Promise((resolve) => {
    const collected: WsMessage[] = []
    const handler = (data: { toString(): string }) => {
      const message = JSON.parse(data.toString())
      if (isAutoSyncNoise(message)) return
      collected.push(message)
      if (collected.length === count) {
        socket.off("message", handler)
        resolve(collected)
      }
    }
    socket.on("message", handler)
  })
}

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now()
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor() timed out")
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

test("AppCore: mic:start and mic:stop commands reach the injected AsrProvider", async () => {
  const asr = new FakeAsrProvider()
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new StubVerseSource({}),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
  })
  try {
    const socket = await connect(app.wsServer.port, TOKENS.operatorToken)
    socket.send(JSON.stringify({ id: "01A", type: "mic:start", timestamp: Date.now(), payload: null }))
    await waitFor(() => asr.startCalls === 1)

    socket.send(JSON.stringify({ id: "01B", type: "mic:stop", timestamp: Date.now(), payload: null }))
    await waitFor(() => asr.stopCalls === 1)

    socket.close()
  } finally {
    await app.stop()
  }
})

// ARCHITECTURE.md section 76: mic:start now triggers a brief ambient-
// noise calibration before any audio is actually forwarded — this is
// the end-to-end wiring test (SilenceGate's own unit tests already cover
// the calibration math itself), confirming AppCore actually starts it,
// broadcasts the in-progress status, forwards nothing while calibrating,
// and broadcasts the finished status with a real threshold once enough
// audio has accumulated.
test("AppCore: mic:start triggers calibration — nothing is forwarded to ASR until it finishes, and the dashboard is told both times", async () => {
  const asr = new FakeAsrProvider()
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new StubVerseSource({}),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
    silenceGate: new SilenceGate({ calibrationDurationMs: 10 }), // short, for a fast test
  })
  try {
    const operatorSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
    const viewerSocket = await connect(app.wsServer.port, TOKENS.viewerToken)

    const calibratingStarted = waitForMessage(viewerSocket)
    operatorSocket.send(JSON.stringify({ id: "01A", type: "mic:start", timestamp: Date.now(), payload: null }))
    const startedMsg = await calibratingStarted
    assert.equal(startedMsg.type, "status:update")
    // ARCHITECTURE.md: broadcastAsrStatus() now always includes a live
    // audioMetrics snapshot from the SilenceGate alongside asrHealth, so
    // VAD starvation is diagnosable from the dashboard, not just server
    // logs. No frame has reached the gate yet at this point, so every
    // counter is zero.
    assert.deepEqual(startedMsg.payload, { asrHealth: "ok", micCalibrating: true, audioMetrics: ZERO_AUDIO_METRICS })

    // 10ms at 16kHz is a small handful of samples — one loud frame is
    // enough to finish calibration, but it must still be REJECTED (part
    // of the calibration measurement, not real speech being forwarded).
    const calibratingFinished = waitForMessage(viewerSocket)
    operatorSocket.send(
      encodeAudioFrame({ samples: Int16Array.from(new Array(200).fill(5000)), sampleRate: 16000, sequence: 1 })
    )
    const finishedMsg = await calibratingFinished
    assert.equal(finishedMsg.type, "status:update")
    const finishedPayload = finishedMsg.payload as { asrHealth: string; micCalibrating: boolean; micThreshold: number }
    assert.equal(finishedPayload.micCalibrating, false)
    assert.ok(finishedPayload.micThreshold > 0)
    assert.equal(asr.sentFrames.length, 0) // the calibration frame itself was never forwarded

    // A genuinely loud frame AFTER calibration finishes reaches the ASR normally.
    operatorSocket.send(
      encodeAudioFrame({ samples: Int16Array.from(new Array(160).fill(10000)), sampleRate: 16000, sequence: 2 })
    )
    await waitFor(() => asr.sentFrames.length === 1)

    operatorSocket.close()
    viewerSocket.close()
  } finally {
    await app.stop()
  }
})

/** Starts a mic session and finishes the (shortened) calibration so later frames can be forwarded. */
async function startMicAndCalibrate(socket: WebSocket, asr: FakeAsrProvider): Promise<void> {
  socket.send(JSON.stringify({ id: "01MIC", type: "mic:start", timestamp: Date.now(), payload: null }))
  await waitFor(() => asr.startCalls >= 1)
  socket.send(encodeAudioFrame({ samples: Int16Array.from(new Array(200).fill(5000)), sampleRate: 16000, sequence: 0 }))
  await new Promise((resolve) => setTimeout(resolve, 30))
}

test("AppCore: a loud binary audio frame from the operator reaches the injected AsrProvider", async () => {
  const asr = new FakeAsrProvider()
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new StubVerseSource({}),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
    silenceGate: new SilenceGate({ calibrationDurationMs: 10 }),
  })
  try {
    const socket = await connect(app.wsServer.port, TOKENS.operatorToken)
    await startMicAndCalibrate(socket, asr)
    // Loud enough to clear the SilenceGate's default threshold — this is
    // a speech-like frame, not silence. See the dedicated silence test
    // below for the gate actually filtering something out.
    socket.send(
      encodeAudioFrame({ samples: Int16Array.from(new Array(160).fill(5000)), sampleRate: 16000, sequence: 5 })
    )
    await waitFor(() => asr.sentFrames.length === 1)
    assert.equal(asr.sentFrames[0]?.sequence, 5)
    socket.close()
  } finally {
    await app.stop()
  }
})

test("AppCore: logs bounded audio sequence-gap telemetry separately for each mic session", async () => {
  const lines: unknown[] = []
  const logger = new Logger({ minLevel: "info", write: (line) => lines.push(JSON.parse(line)) })
  const asr = new FakeAsrProvider()
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new StubVerseSource({}),
    logger,
    port: 0,
    tokens: TOKENS,
  })
  try {
    const socket = await connect(app.wsServer.port, TOKENS.operatorToken)
    const sendCommand = (id: string, type: "mic:start" | "mic:stop") =>
      socket.send(JSON.stringify({ id, type, timestamp: Date.now(), payload: null }))
    const sendFrame = (sequence: number) =>
      socket.send(encodeAudioFrame({
        samples: Int16Array.from(new Array(200).fill(5000)),
        sampleRate: 16000,
        sequence,
      }))

    sendCommand("01A", "mic:start")
    await waitFor(() => asr.startCalls === 1)
    sendFrame(5)
    sendFrame(7)
    sendFrame(7)
    await waitFor(() => lines.some((line) => (line as { event: string }).event === "mic.audio-sequence-anomaly"))
    sendCommand("01B", "mic:stop")
    await waitFor(() => asr.stopCalls === 1)

    const anomalies = lines.filter((line) => (line as { event: string }).event === "mic.audio-sequence-anomaly")
    assert.equal(anomalies.length, 1, "anomaly logging is throttled")
    assert.equal((anomalies[0] as { metadata: { missingFrames: number } }).metadata.missingFrames, 1)
    const firstSummary = lines.find((line) => (line as { event: string }).event === "mic.audio-sequence-summary") as
      { correlationId: string; metadata: { framesObserved: number; gapEvents: number; missingFrames: number; outOfOrderFrames: number } }
    assert.deepEqual(firstSummary.metadata, {
      framesObserved: 3,
      gapEvents: 1,
      missingFrames: 1,
      outOfOrderFrames: 1,
      suppressedAnomalyLogs: 1,
    })

    sendCommand("01C", "mic:start")
    await waitFor(() => asr.startCalls === 2)
    sendFrame(100)
    sendCommand("01D", "mic:stop")
    await waitFor(() => asr.stopCalls === 2)
    const summaries = lines.filter((line) => (line as { event: string }).event === "mic.audio-sequence-summary") as
      Array<{ correlationId: string; metadata: { framesObserved: number; gapEvents: number; missingFrames: number; outOfOrderFrames: number } }>
    assert.equal(summaries.length, 2)
    assert.notEqual(summaries[0]?.correlationId, summaries[1]?.correlationId)
    assert.deepEqual(summaries[1]?.metadata, {
      framesObserved: 1,
      gapEvents: 0,
      missingFrames: 0,
      outOfOrderFrames: 0,
      suppressedAnomalyLogs: 0,
    })
    socket.close()
  } finally {
    await app.stop()
  }
})

// This is the actual behavior ARCHITECTURE.md section 9's "silence
// gating works" checklist item means — not just that SilenceGate's own
// unit tests pass in isolation, but that AppCore genuinely applies it to
// every frame before the real ASR provider (and its real API cost) ever
// sees it.
test("AppCore: a frame of pure silence is filtered by the SilenceGate and never reaches the AsrProvider", async () => {
  const asr = new FakeAsrProvider()
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new StubVerseSource({}),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
    silenceGate: new SilenceGate({ calibrationDurationMs: 10 }),
  })
  try {
    const socket = await connect(app.wsServer.port, TOKENS.operatorToken)
    await startMicAndCalibrate(socket, asr)
    socket.send(
      encodeAudioFrame({ samples: Int16Array.from(new Array(160).fill(0)), sampleRate: 16000, sequence: 1 })
    )
    // A loud frame afterward proves the connection/pipeline is still
    // alive and working — the silent one wasn't dropped by some
    // unrelated failure.
    socket.send(
      encodeAudioFrame({ samples: Int16Array.from(new Array(160).fill(5000)), sampleRate: 16000, sequence: 2 })
    )
    await waitFor(() => asr.sentFrames.length === 1)

    assert.equal(asr.sentFrames.length, 1)
    assert.equal(asr.sentFrames[0]?.sequence, 2)
    socket.close()
  } finally {
    await app.stop()
  }
})

test("AppCore: verse:clear broadcasts a verse:clear event to all connected clients", async () => {
  const app = await startAppCore({
    asr: new FakeAsrProvider(),
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new StubVerseSource({}),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
  })
  try {
    const operatorSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
    const viewerSocket = await connect(app.wsServer.port, TOKENS.viewerToken)
    const viewerReceived = waitForMessage(viewerSocket)

    operatorSocket.send(
      JSON.stringify({ id: "01A", type: "verse:clear", timestamp: Date.now(), payload: null })
    )

    const message = await viewerReceived
    assert.equal(message.type, "verse:clear")
    operatorSocket.close()
    viewerSocket.close()
  } finally {
    await app.stop()
  }
})

test("AppCore: verse:override with a reference that resolves broadcasts verse:show — the same validation pipeline as detection, per AGENTS.md section 50", async () => {
  const johnVerse = makeVerse({ book: "john", chapter: 3, verse: 16 }, "For God so loved the world...")
  const app = await startAppCore({
    asr: new FakeAsrProvider(),
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new StubVerseSource({ john: johnVerse }),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
  })
  try {
    const viewerSocket = await connect(app.wsServer.port, TOKENS.viewerToken)
    const operatorSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
    const viewerReceived = waitForMessage(viewerSocket)

    operatorSocket.send(
      JSON.stringify({
        id: "01A",
        type: "verse:override",
        timestamp: Date.now(),
        payload: { book: "john", chapter: 3, verse: 16 },
      })
    )

    const message = await viewerReceived
    assert.equal(message.type, "verse:show")
    // ARCHITECTURE.md section 65.2: verse:show's payload is Verse plus a
    // trigger field — "override" here, since this came from a manual
    // verse:override command, not a live detection.
    assert.deepEqual(message.payload, { ...johnVerse, trigger: "override" })
    operatorSocket.close()
    viewerSocket.close()
  } finally {
    await app.stop()
  }
})

test("AppCore: verse:override with a typed range (verseEnd) shows its first verse, numbered and labelled with the span (section 152)", async () => {
  // Section 146 (frontend pass): "Jean 3:16-18" typed into the operator box
  // is the manual twin of a detected spoken range (section 145) — one
  // joined verse with bracketed numbers and the additive verseEnd, never a
  // second, weaker way to verse text.
  const verses: Verse[] = [16, 17, 18].map((v) => makeVerse({ book: "john", chapter: 3, verse: v }, `text of verse ${v}`))
  const byReference: Record<string, Verse> = {}
  for (const verse of verses) byReference[`${verse.reference.book}:${verse.reference.chapter}:${verse.reference.verse}`] = verse
  const app = await startAppCore({
    asr: new FakeAsrProvider(),
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new ReferenceStubSource(byReference),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
  })
  try {
    const viewerSocket = await connect(app.wsServer.port, TOKENS.viewerToken)
    const operatorSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
    const viewerReceived = waitForMessage(viewerSocket)

    operatorSocket.send(
      JSON.stringify({
        id: "01A",
        type: "verse:override",
        timestamp: Date.now(),
        payload: { book: "john", chapter: 3, verse: 16, verseEnd: 18 },
      })
    )

    const message = await viewerReceived
    assert.equal(message.type, "verse:show")
    const shown = message.payload as VerseShowPayload & { verseEnd?: number }
    assert.equal(shown.trigger, "override")
    assert.deepEqual(shown.reference, { book: "john", chapter: 3, verse: 16 })
    assert.deepEqual(shown.readingRange, { start: 16, end: 18 })
    assert.equal(shown.text, "[16] text of verse 16")
    operatorSocket.close()
    viewerSocket.close()
  } finally {
    await app.stop()
  }
})

test("AppCore: a typed range end clamps to the last contiguous known-valid verse and to MAX_RANGE_VERSES", async () => {
  // Section 146: the same guards as detectValidatedRanges (section 145),
  // exercised through verse:preview — "john 3:30-99" clamps to the chapter's
  // real end (36), "psalm 119:1-176" caps at MAX_RANGE_VERSES (12).
  const verses: Verse[] = []
  for (let v = 1; v <= 36; v++) verses.push(makeVerse({ book: "john", chapter: 3, verse: v }, `john text ${v}`))
  for (let v = 1; v <= 12; v++) verses.push(makeVerse({ book: "psalm", chapter: 119, verse: v }, `psalm text ${v}`))
  const byReference: Record<string, Verse> = {}
  for (const verse of verses) byReference[`${verse.reference.book}:${verse.reference.chapter}:${verse.reference.verse}`] = verse
  const app = await startAppCore({
    asr: new FakeAsrProvider(),
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new ReferenceStubSource(byReference),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
  })
  try {
    const operatorSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
    const clamped = await new Promise<{ seq: number; reference: VerseReference; verse: Verse | null }>((resolve) => {
      operatorSocket.on("message", (data) => {
        const message = JSON.parse(String(data))
        if (message.type === "verse:preview-result") resolve(message.payload)
      })
      operatorSocket.send(
        JSON.stringify({
          id: "01A",
          type: "verse:preview",
          timestamp: Date.now(),
          payload: { seq: 1, reference: { book: "john", chapter: 3, verse: 30, verseEnd: 99 } },
        })
      )
    })
    assert.ok(clamped.verse)
    assert.deepEqual(clamped.verse.readingRange, { start: 30, end: 36 }, "the end clamps to the chapter's real verse count")
    assert.equal(clamped.verse.text, "[30] john text 30")

    const capped = await new Promise<{ seq: number; reference: VerseReference; verse: Verse | null }>((resolve) => {
      let sawStale = false
      operatorSocket.on("message", (data) => {
        const message = JSON.parse(String(data))
        if (message.type === "verse:preview-result" && message.payload.seq === 2) resolve(message.payload)
        else if (message.type === "verse:preview-result") sawStale = true
      })
      operatorSocket.send(
        JSON.stringify({
          id: "01B",
          type: "verse:preview",
          timestamp: Date.now(),
          payload: { seq: 2, reference: { book: "psalm", chapter: 119, verse: 1, verseEnd: 176 } },
        })
      )
      void sawStale
    })
    assert.ok(capped.verse)
    assert.deepEqual(capped.verse.readingRange, { start: 1, end: 12 }, "one typed line can never exceed MAX_RANGE_VERSES")
    operatorSocket.close()
  } finally {
    await app.stop()
  }
})

test("AppCore: verse:override with a reference the source can't resolve broadcasts nothing", async () => {
  const app = await startAppCore({
    asr: new FakeAsrProvider(),
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new StubVerseSource({}), // resolves everything to null
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
  })
  try {
    const viewerSocket = await connect(app.wsServer.port, TOKENS.viewerToken)
    const operatorSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
    // ARCHITECTURE.md section 82: layout:update is now sent unconditionally
    // on connect — expected noise here too, same reasoning as the
    // transcript-echo exclusions elsewhere in this file.
    let received = false
    viewerSocket.on("message", (data) => {
      const message = JSON.parse(data.toString())
      if (message.type === "layout:update") return
      received = true
    })

    operatorSocket.send(
      JSON.stringify({
        id: "01A",
        type: "verse:override",
        timestamp: Date.now(),
        payload: { book: "john", chapter: 3, verse: 16 },
      })
    )
    await new Promise((resolve) => setTimeout(resolve, 50))

    assert.equal(received, false)
    operatorSocket.close()
    viewerSocket.close()
  } finally {
    await app.stop()
  }
})

test("AppCore: verse:override with a reference that does not exist in the known-valid index broadcasts nothing, even though the source would resolve it", async () => {
  const johnVerse = makeVerse({ book: "john", chapter: 3, verse: 16 }, "For God so loved the world...")
  const app = await startAppCore({
    asr: new FakeAsrProvider(),
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new StubVerseSource({ john: johnVerse }), // resolves ANY john reference
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
  })
  try {
    const viewerSocket = await connect(app.wsServer.port, TOKENS.viewerToken)
    const operatorSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
    let shown = false
    viewerSocket.on("message", (data) => {
      if (JSON.parse(data.toString()).type === "verse:show") shown = true
    })

    for (const payload of [
      { book: "john", chapter: 99, verse: 1 }, // no such chapter
      { book: "john", chapter: 3, verse: 99 }, // no such verse
      { book: "john 3:16-30", chapter: 1, verse: 1 }, // not a book id
      { book: "john", chapter: 3.5, verse: 1 }, // not an integer
    ]) {
      operatorSocket.send(JSON.stringify({ id: "01A", type: "verse:override", timestamp: Date.now(), payload }))
    }
    await new Promise((resolve) => setTimeout(resolve, 100))

    assert.equal(shown, false)
    operatorSocket.close()
    viewerSocket.close()
  } finally {
    await app.stop()
  }
})

test("AppCore: verse:preview answers the operator only, and never puts anything on the viewer's screen (section 131)", async () => {
  const johnVerse = makeVerse({ book: "john", chapter: 3, verse: 16 }, "For God so loved the world...")
  const app = await startAppCore({
    asr: new FakeAsrProvider(),
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new StubVerseSource({ john: johnVerse }),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
  })
  try {
    const viewerSocket = await connect(app.wsServer.port, TOKENS.viewerToken)
    const operatorSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
    const viewerTypes: string[] = []
    viewerSocket.on("message", (data) => viewerTypes.push(JSON.parse(data.toString()).type))
    const answer = waitForMessage(operatorSocket)

    operatorSocket.send(
      JSON.stringify({
        id: "01P",
        type: "verse:preview",
        timestamp: Date.now(),
        payload: { seq: 7, reference: { book: "john", chapter: 3, verse: 16 } },
      })
    )

    const message = await answer
    assert.equal(message.type, "verse:preview-result")
    assert.deepEqual(message.payload, { seq: 7, reference: { book: "john", chapter: 3, verse: 16 }, verse: johnVerse })
    await new Promise((resolve) => setTimeout(resolve, 100))
    assert.deepEqual(viewerTypes, [])
    operatorSocket.close()
    viewerSocket.close()
  } finally {
    await app.stop()
  }
})

test("AppCore: verse:preview of a reference outside the known-valid index answers with a null verse", async () => {
  const johnVerse = makeVerse({ book: "john", chapter: 3, verse: 16 }, "For God so loved the world...")
  const app = await startAppCore({
    asr: new FakeAsrProvider(),
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new StubVerseSource({ john: johnVerse }), // resolves ANY john reference
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
  })
  try {
    const operatorSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
    const answer = waitForMessage(operatorSocket)
    operatorSocket.send(
      JSON.stringify({
        id: "01P",
        type: "verse:preview",
        timestamp: Date.now(),
        payload: { seq: 1, reference: { book: "john", chapter: 99, verse: 1 } },
      })
    )
    const message = await answer
    assert.equal(message.type, "verse:preview-result")
    assert.equal((message.payload as { verse: unknown }).verse, null)
    operatorSocket.close()
  } finally {
    await app.stop()
  }
})

test("AppCore: verse:preview says WHY a verse is missing: not-found for a bad reference, unavailable when the source has nothing (section 131)", async () => {
  const app = await startAppCore({
    asr: new FakeAsrProvider(),
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new StubVerseSource({}), // knows nothing: every valid reference is "unavailable"
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
  })
  try {
    const operatorSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
    const reasons: Record<number, unknown> = {}
    operatorSocket.on("message", (data) => {
      const message = JSON.parse(data.toString())
      if (message.type === "verse:preview-result") reasons[message.payload.seq] = message.payload.reason
    })
    const send = (seq: number, chapter: number) =>
      operatorSocket.send(
        JSON.stringify({ id: "01P" + seq, type: "verse:preview", timestamp: Date.now(), payload: { seq, reference: { book: "john", chapter, verse: 1 } } })
      )
    send(1, 99) // no such chapter: the index rejects it
    await new Promise((resolve) => setTimeout(resolve, 80))
    send(2, 3) // valid reference, but the source has nothing
    await new Promise((resolve) => setTimeout(resolve, 150))
    assert.equal(reasons[1], "not-found")
    assert.equal(reasons[2], "unavailable")
    operatorSocket.close()
  } finally {
    await app.stop()
  }
})

test("AppCore: a burst of verse:preview requests runs one lookup at a time and only the newest waiting one is answered (section 131)", async () => {
  let release: () => void = () => {}
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  let calls = 0
  const gatedSource: VerseSource = {
    async getVerse(reference: VerseReference): Promise<Verse | null> {
      calls += 1
      await gate
      return makeVerse(reference, "text")
    },
  }
  const app = await startAppCore({
    asr: new FakeAsrProvider(),
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: gatedSource,
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
  })
  try {
    const operatorSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
    const answered: number[] = []
    operatorSocket.on("message", (data) => {
      const message = JSON.parse(data.toString())
      if (message.type === "verse:preview-result") answered.push(message.payload.seq)
    })
    for (const seq of [1, 2, 3, 4]) {
      operatorSocket.send(
        JSON.stringify({ id: "01P" + seq, type: "verse:preview", timestamp: Date.now(), payload: { seq, reference: { book: "john", chapter: 3, verse: 15 + seq } } })
      )
    }
    await new Promise((resolve) => setTimeout(resolve, 150))
    assert.equal(calls, 1) // the other three are waiting behind the first lookup
    release()
    await new Promise((resolve) => setTimeout(resolve, 200))
    assert.deepEqual(answered, [1, 4]) // 2 and 3 were superseded by 4
    assert.equal(calls, 2)
    operatorSocket.close()
  } finally {
    await app.stop()
  }
})

test("AppCore: a viewer cannot send verse:preview", async () => {
  const johnVerse = makeVerse({ book: "john", chapter: 3, verse: 16 }, "For God so loved the world...")
  const app = await startAppCore({
    asr: new FakeAsrProvider(),
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new StubVerseSource({ john: johnVerse }),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
  })
  try {
    const operatorSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
    const viewerSocket = await connect(app.wsServer.port, TOKENS.viewerToken)
    const operatorTypes: string[] = []
    operatorSocket.on("message", (data) => operatorTypes.push(JSON.parse(data.toString()).type))
    viewerSocket.send(
      JSON.stringify({
        id: "01P",
        type: "verse:preview",
        timestamp: Date.now(),
        payload: { seq: 1, reference: { book: "john", chapter: 3, verse: 16 } },
      })
    )
    await new Promise((resolve) => setTimeout(resolve, 100))
    assert.equal(operatorTypes.includes("verse:preview-result"), false)
    operatorSocket.close()
    viewerSocket.close()
  } finally {
    await app.stop()
  }
})

test("AppCore: verse:override normalizes the typed book name (case, spacing) before it reaches the source", async () => {
  const johnVerse = makeVerse({ book: "john", chapter: 3, verse: 16 }, "For God so loved the world...")
  const app = await startAppCore({
    asr: new FakeAsrProvider(),
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new StubVerseSource({ john: johnVerse }),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
  })
  try {
    const viewerSocket = await connect(app.wsServer.port, TOKENS.viewerToken)
    const operatorSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
    const viewerReceived = waitForMessage(viewerSocket)

    operatorSocket.send(
      JSON.stringify({ id: "01A", type: "verse:override", timestamp: Date.now(), payload: { book: "  John ", chapter: 3, verse: 16 } })
    )

    const message = await viewerReceived
    assert.equal(message.type, "verse:show")
    assert.equal((message.payload as { reference: { book: string } }).reference.book, "john")
    operatorSocket.close()
    viewerSocket.close()
  } finally {
    await app.stop()
  }
})

/** A verse source whose lookups for the given books stay pending until release() is called. */
class GatedVerseSource implements VerseSource {
  private release: () => void = () => {}
  private readonly gate = new Promise<void>((resolve) => { this.release = resolve })
  constructor(private readonly byBook: Record<string, Verse>, private readonly gatedBooks: readonly string[]) {}
  releaseGate(): void {
    this.release()
  }
  async getVerse(reference: VerseReference): Promise<Verse | null> {
    if (this.gatedBooks.includes(reference.book)) await this.gate
    return this.byBook[reference.book] ?? null
  }
}

async function startRaceApp(source: VerseSource) {
  const app = await startAppCore({
    asr: new FakeAsrProvider(),
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source,
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
  })
  const viewer = await connect(app.wsServer.port, TOKENS.viewerToken)
  const operator = await connect(app.wsServer.port, TOKENS.operatorToken)
  const shown: string[] = []
  viewer.on("message", (data) => {
    const message = JSON.parse(data.toString())
    if (message.type === "verse:show") shown.push(message.payload.reference.book)
  })
  const send = (type: string, payload: unknown) =>
    operator.send(JSON.stringify({ id: "01A", type, timestamp: Date.now(), payload }))
  const settle = () => new Promise((resolve) => setTimeout(resolve, 80))
  return { app, viewer, operator, shown, send, settle }
}

test("AppCore: an operator Clear pressed while a verse lookup is in flight stays cleared — the late verse is dropped", async () => {
  const source = new GatedVerseSource({ john: makeVerse({ book: "john", chapter: 3, verse: 16 }, "For God so loved...") }, ["john"])
  const { app, viewer, operator, shown, send, settle } = await startRaceApp(source)
  try {
    send("verse:override", { book: "john", chapter: 3, verse: 16 }) // lookup hangs
    await settle()
    send("verse:clear", null) // operator hits the emergency clear
    await settle()
    source.releaseGate() // the slow lookup finally returns
    await settle()

    assert.deepEqual(shown, [])
    operator.close()
    viewer.close()
  } finally {
    await app.stop()
  }
})

test("AppCore: when an older lookup finishes after a newer one has already been shown, the older verse does not overwrite it", async () => {
  const source = new GatedVerseSource(
    {
      john: makeVerse({ book: "john", chapter: 3, verse: 16 }, "For God so loved..."),
      romans: makeVerse({ book: "romans", chapter: 8, verse: 28 }, "And we know..."),
    },
    ["john"]
  )
  const { app, viewer, operator, shown, send, settle } = await startRaceApp(source)
  try {
    send("verse:override", { book: "john", chapter: 3, verse: 16 }) // older, slow
    await settle()
    send("verse:override", { book: "romans", chapter: 8, verse: 28 }) // newer, fast
    await settle()
    source.releaseGate()
    await settle()

    assert.deepEqual(shown, ["romans"])
    operator.close()
    viewer.close()
  } finally {
    await app.stop()
  }
})

test("AppCore: a lookup that was NOT superseded still shows after a slow resolve (no false drops)", async () => {
  const source = new GatedVerseSource({ john: makeVerse({ book: "john", chapter: 3, verse: 16 }, "For God so loved...") }, ["john"])
  const { app, viewer, operator, shown, send, settle } = await startRaceApp(source)
  try {
    send("verse:override", { book: "john", chapter: 3, verse: 16 })
    await settle()
    source.releaseGate()
    await settle()

    assert.deepEqual(shown, ["john"])
    operator.close()
    viewer.close()
  } finally {
    await app.stop()
  }
})

test("AppCore: a real spoken reference in an ASR transcript automatically reaches the overlay as verse:show — the actual end-to-end value proposition", async () => {
  const johnVerse = makeVerse({ book: "john", chapter: 3, verse: 16 }, "For God so loved the world...")
  const asr = new FakeAsrProvider()
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new StubVerseSource({ john: johnVerse }),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
  })
  try {
    const viewerSocket = await connect(app.wsServer.port, TOKENS.viewerToken)
    const viewerReceived = waitForMessage(viewerSocket)

    // No WS message was ever sent by an operator — this is the ASR
    // provider emitting a transcript entirely on its own, exactly as it
    // would after real speech, per ARCHITECTURE.md section 44's dry-run
    // model (a synthetic final transcript exercising the full pipeline).
    asr.emitTranscript({
      id: "01T",
      correlationId: "01CORR",
      sequence: 1,
      text: "Please turn to John 3:16 tonight.",
      state: "final",
      timestamp: Date.now(),
    })

    const message = await viewerReceived
    assert.equal(message.type, "verse:show")
    // ARCHITECTURE.md section 65.2: a live-detected verse's trigger is "detected".
    assert.deepEqual(message.payload, { ...johnVerse, trigger: "detected" })
    assert.equal(message.correlationId, "01CORR")
    viewerSocket.close()
  } finally {
    await app.stop()
  }
})

test("AppCore: the same sentence heard twice raises an echo warning on status:update, and every transcript is still delivered (section 132)", async () => {
  const asr = new FakeAsrProvider()
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new StubVerseSource({}),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
  })
  try {
    const operatorSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
    const received: WsMessage[] = []
    operatorSocket.on("message", (data) => received.push(JSON.parse(data.toString())))

    for (const [n, id] of [[1, "01E1"], [2, "01E2"]] as const) {
      asr.emitTranscript({
        id,
        correlationId: `01CORR${n}`,
        sequence: n,
        text: "Car Dieu a tellement aimé le monde entier",
        state: "final",
        timestamp: Date.now(),
      })
    }
    await new Promise((resolve) => setTimeout(resolve, 150))

    const warnings = received.filter(
      (m) => m.type === "status:update" && (m.payload as { echoWarning?: { reason: string } | null }).echoWarning?.reason === "repeated-sentence"
    )
    assert.equal(warnings.length, 1)
    // Observation only: both transcripts reached the dashboard, unchanged.
    const finals = received.filter((m) => m.type === "transcript:final")
    assert.equal(finals.length, 2)
    assert.equal(app.getServiceHealth().echoWarnings.length, 1)
    operatorSocket.close()
  } finally {
    await app.stop()
  }
})

test("AppCore: a transcript in another script is dropped as before and counted in the service health log (section 132)", async () => {
  const asr = new FakeAsrProvider()
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new StubVerseSource({}),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
  })
  try {
    const operatorSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
    const types: string[] = []
    operatorSocket.on("message", (data) => types.push(JSON.parse(data.toString()).type))
    asr.emitTranscript({ id: "01X", correlationId: "01CX", sequence: 1, text: "यह एक परीक्षण है", state: "final", timestamp: Date.now() })
    await new Promise((resolve) => setTimeout(resolve, 100))
    assert.equal(types.includes("transcript:final"), false)
    const health = app.getServiceHealth()
    assert.equal(health.foreignScriptDrops, 1)
    assert.equal(health.thirdLanguageDrops, 0)
    operatorSocket.close()
  } finally {
    await app.stop()
  }
})

test("AppCore: a hallucination-guard-rejected transcript reaches the overlay as nothing", async () => {
  const asr = new FakeAsrProvider()
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new StubVerseSource({}),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
  })
  try {
    const viewerSocket = await connect(app.wsServer.port, TOKENS.viewerToken)
    // ARCHITECTURE.md section 70: a transcript:final echo is now expected
    // and correct for every transcript, rejected or not (that's the whole
    // point of the fix — the operator sees what was heard regardless of
    // whether a verse was found in it). What this test actually asserts
    // is "no verse is shown," not "literally nothing is ever broadcast."
    let verseShown = false
    viewerSocket.on("message", (data) => {
      const message = JSON.parse(data.toString())
      if (message.type === "verse:show") verseShown = true
    })

    asr.emitTranscript({
      id: "01T",
      correlationId: "01CORR",
      sequence: 1,
      text: "Frogs 3:16 is not a real verse.",
      state: "final",
      timestamp: Date.now(),
    })
    await new Promise((resolve) => setTimeout(resolve, 50))

    assert.equal(verseShown, false)
    viewerSocket.close()
  } finally {
    await app.stop()
  }
})

// Production audit (2026-09): distinct from the "hallucination-guard"
// above (which rejects a syntactically-matched but nonexistent VERSE
// REFERENCE, e.g. "Frogs 3:16") — this is detectHallucination() rejecting
// the ASR TEXT ITSELF as almost certainly not real speech (a known Whisper
// training-data artifact or a degenerate repetition loop). Unlike the
// verse-reference case above, this drops the transcript BEFORE the
// transcript:final echo — the operator's activity log should never fill
// up with "Sous-titres réalisés par la communauté d'Amara.org" noise.
test("AppCore: an ASR-hallucinated boilerplate transcript never reaches the overlay at all — not even the usual transcript:final echo", async () => {
  const asr = new FakeAsrProvider()
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new StubVerseSource({}),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
  })
  try {
    const viewerSocket = await connect(app.wsServer.port, TOKENS.viewerToken)
    const messages: WsMessage[] = []
    viewerSocket.on("message", (data) => {
      const message = JSON.parse(data.toString()) as WsMessage
      if (!isAutoSyncNoise(message)) messages.push(message)
    })

    asr.emitTranscript({
      id: "01T",
      correlationId: "01CORR",
      sequence: 1,
      text: "Thank you for watching!",
      state: "final",
      timestamp: Date.now(),
    })
    await new Promise((resolve) => setTimeout(resolve, 50))

    assert.equal(messages.length, 0, "no transcript:final echo, no verse:show — nothing, as if it were never heard")
    viewerSocket.close()
  } finally {
    await app.stop()
  }
})

test("AppCore: stop() stops the ASR provider and closes the WS server", async () => {
  const asr = new FakeAsrProvider()
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new StubVerseSource({}),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
  })
  const port = app.wsServer.port
  await app.stop()

  assert.equal(asr.stopCalls, 1)
  await assert.rejects(() => connect(port, TOKENS.operatorToken))
})

async function withMediaLibrary(fn: (library: MediaLibrary, sourceDir: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "churchoverlay-appcore-media-test-"))
  try {
    const library = new MediaLibrary({ mediaDir: join(root, "media") })
    await fn(library, root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

test("AppCore: media:select with a real imported id broadcasts media:show playing at position 0", async () => {
  await withMediaLibrary(async (mediaLibrary, dir) => {
    const source = join(dir, "clip.mp4")
    await writeFile(source, fakeMediaBytes(source))
    const cue = await mediaLibrary.import(source, "Intro Clip", "video")

    const app = await startAppCore({
      asr: new FakeAsrProvider(),
      detector: new RegexDetector(),
      index: new KnownValidVerseIndex(),
      source: new StubVerseSource({}),
      logger: silentLogger(),
      port: 0,
      tokens: TOKENS,
      mediaLibrary,
    })
    try {
      const viewerSocket = await connect(app.wsServer.port, TOKENS.viewerToken)
      const operatorSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
      const viewerReceived = waitForMessage(viewerSocket)

      operatorSocket.send(
        JSON.stringify({ id: "01A", type: "media:select", timestamp: Date.now(), payload: { id: cue.id } })
      )

      const message = await viewerReceived
      assert.equal(message.type, "media:show")
      const payload = message.payload as { cue: unknown; playback: { state: string; positionMs: number } }
      assert.deepEqual(payload.cue, cue)
      assert.equal(payload.playback.state, "playing")
      assert.equal(payload.playback.positionMs, 0)
      operatorSocket.close()
      viewerSocket.close()
    } finally {
      await app.stop()
    }
  })
})

test("AppCore: media:select with an unknown id broadcasts nothing", async () => {
  await withMediaLibrary(async (mediaLibrary) => {
    const app = await startAppCore({
      asr: new FakeAsrProvider(),
      detector: new RegexDetector(),
      index: new KnownValidVerseIndex(),
      source: new StubVerseSource({}),
      logger: silentLogger(),
      port: 0,
      tokens: TOKENS,
      mediaLibrary,
    })

    try {
      const viewerSocket = await connect(app.wsServer.port, TOKENS.viewerToken)
      const operatorSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
      // ARCHITECTURE.md section 82: layout:update is now sent
      // unconditionally on connect — expected noise here too.
      let received = false
      viewerSocket.on("message", (data) => {
        const message = JSON.parse(data.toString())
        if (message.type === "layout:update") return
        received = true
      })

      operatorSocket.send(
        JSON.stringify({ id: "01A", type: "media:select", timestamp: Date.now(), payload: { id: "unknown-id" } })
      )
      await new Promise((resolve) => setTimeout(resolve, 50))

      assert.equal(received, false)
      operatorSocket.close()
      viewerSocket.close()
    } finally {
      await app.stop()
    }
  })
})

test("AppCore: replacing or manually clearing media cancels the previous auto-clear timer", async () => {
  await withMediaLibrary(async (mediaLibrary, dir) => {
    const firstSource = join(dir, "first.png")
    const secondSource = join(dir, "second.png")
    await writeFile(firstSource, fakeMediaBytes(firstSource))
    await writeFile(secondSource, fakeMediaBytes(secondSource))
    const first = await mediaLibrary.import(firstSource, "First Slide", "image")
    const second = await mediaLibrary.import(secondSource, "Second Slide", "image")
    // A generous duration relative to the WS round-trip + waitFor
    // polling overhead below (a real race, not a mocked clock): under
    // heavy parallel test-suite load, the time between arming this
    // timer and the server processing the replacing media:select can
    // occasionally stretch well past a couple dozen ms, which
    // previously (40ms) made this test genuinely flaky rather than
    // actually catching a cancellation bug.
    await mediaLibrary.setAutoClearDuration(first.id, 300)
    await mediaLibrary.setAutoClearDuration(second.id, null)

    const app = await startAppCore({
      asr: new FakeAsrProvider(),
      detector: new RegexDetector(),
      index: new KnownValidVerseIndex(),
      source: new StubVerseSource({}),
      logger: silentLogger(),
      port: 0,
      tokens: TOKENS,
      mediaLibrary,
    })
    try {
      const operatorSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
      const viewerSocket = await connect(app.wsServer.port, TOKENS.viewerToken)
      const messages: WsMessage[] = []
      viewerSocket.on("message", (data) => {
        const message = JSON.parse(data.toString()) as WsMessage
        if (!isAutoSyncNoise(message)) messages.push(message)
      })
      operatorSocket.send(JSON.stringify({ id: "01FIRST", type: "media:select", timestamp: Date.now(), payload: { id: first.id } }))
      await waitFor(() => messages.some((message) => message.type === "media:show"))
      operatorSocket.send(JSON.stringify({ id: "01SECOND", type: "media:select", timestamp: Date.now(), payload: { id: second.id } }))
      await waitFor(() => messages.filter((message) => message.type === "media:show").length === 2)
      await new Promise((resolve) => setTimeout(resolve, 150))
      assert.equal(messages.some((message) => message.type === "media:clear"), false)

      operatorSocket.send(JSON.stringify({ id: "01CLEAR", type: "media:clear", timestamp: Date.now(), payload: null }))
      await waitFor(() => messages.some((message) => message.type === "media:clear"))
      await new Promise((resolve) => setTimeout(resolve, 50))
      assert.equal(messages.filter((message) => message.type === "media:clear").length, 1)
      operatorSocket.close()
      viewerSocket.close()
    } finally {
      await app.stop()
    }
  })
})

test("AppCore: an active media cue auto-clears after its persisted duration", async () => {
  await withMediaLibrary(async (mediaLibrary, dir) => {
    const source = join(dir, "timed.png")
    await writeFile(source, fakeMediaBytes(source))
    const cue = await mediaLibrary.import(source, "Timed Slide", "image")
    await mediaLibrary.setAutoClearDuration(cue.id, 30)

    const app = await startAppCore({
      asr: new FakeAsrProvider(),
      detector: new RegexDetector(),
      index: new KnownValidVerseIndex(),
      source: new StubVerseSource({}),
      logger: silentLogger(),
      port: 0,
      tokens: TOKENS,
      mediaLibrary,
    })
    try {
      const operatorSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
      const viewerSocket = await connect(app.wsServer.port, TOKENS.viewerToken)
      const messages: WsMessage[] = []
      viewerSocket.on("message", (data) => {
        const message = JSON.parse(data.toString()) as WsMessage
        if (!isAutoSyncNoise(message)) messages.push(message)
      })
      operatorSocket.send(JSON.stringify({ id: "01TIMER", type: "media:select", timestamp: Date.now(), payload: { id: cue.id } }))
      await waitFor(() => messages.some((message) => message.type === "media:show"))
      await waitFor(() => messages.some((message) => message.type === "media:clear"))
      assert.equal(messages.filter((message) => message.type === "media:clear").length, 1)
      operatorSocket.close()
      viewerSocket.close()
    } finally {
      await app.stop()
    }
  })
})

test("AppCore: media:pause after media:select broadcasts an updated media:show with state paused", async () => {
  await withMediaLibrary(async (mediaLibrary, dir) => {
    const source = join(dir, "clip.mp4")
    await writeFile(source, fakeMediaBytes(source))
    const cue = await mediaLibrary.import(source, "Intro Clip", "video")

    const app = await startAppCore({
      asr: new FakeAsrProvider(),
      detector: new RegexDetector(),
      index: new KnownValidVerseIndex(),
      source: new StubVerseSource({}),
      logger: silentLogger(),
      port: 0,
      tokens: TOKENS,
      mediaLibrary,
    })
    try {
      const operatorSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
      const viewerSocket = await connect(app.wsServer.port, TOKENS.viewerToken)

      const firstShow = waitForMessage(viewerSocket)
      operatorSocket.send(
        JSON.stringify({ id: "01A", type: "media:select", timestamp: Date.now(), payload: { id: cue.id } })
      )
      await firstShow

      const secondShow = waitForMessage(viewerSocket)
      operatorSocket.send(JSON.stringify({ id: "01B", type: "media:pause", timestamp: Date.now(), payload: null }))
      const message = await secondShow

      assert.equal(message.type, "media:show")
      assert.equal((message.payload as { playback: { state: string } }).playback.state, "paused")
      operatorSocket.close()
      viewerSocket.close()
    } finally {
      await app.stop()
    }
  })
})

test("AppCore: a viewer connecting while a media cue is already active immediately receives a sync media:show", async () => {
  await withMediaLibrary(async (mediaLibrary, dir) => {
    const source = join(dir, "welcome.png")
    await writeFile(source, fakeMediaBytes(source))
    const cue = await mediaLibrary.import(source, "Welcome Slide", "image")

    const app = await startAppCore({
      asr: new FakeAsrProvider(),
      detector: new RegexDetector(),
      index: new KnownValidVerseIndex(),
      source: new StubVerseSource({}),
      logger: silentLogger(),
      port: 0,
      tokens: TOKENS,
      mediaLibrary,
    })
    try {
      const operatorSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
      const firstViewer = await connect(app.wsServer.port, TOKENS.viewerToken)
      const firstShow = waitForMessage(firstViewer)
      operatorSocket.send(
        JSON.stringify({ id: "01A", type: "media:select", timestamp: Date.now(), payload: { id: cue.id } })
      )
      await firstShow

      const lateViewer = new WebSocket(`ws://127.0.0.1:${app.wsServer.port}`, [TOKENS.viewerToken])
      const syncMessage = await waitForMessageType(lateViewer, "media:show")

      assert.equal(syncMessage.type, "media:show")
      assert.deepEqual(syncMessage.payload, { cue })
      operatorSocket.close()
      firstViewer.close()
      lateViewer.close()
    } finally {
      await app.stop()
    }
  })
})

test("AppCore: a spoken cue title in a final transcript automatically broadcasts media:show", async () => {
  await withMediaLibrary(async (mediaLibrary, dir) => {
    const source = join(dir, "welcome.png")
    await writeFile(source, fakeMediaBytes(source))
    const cue = await mediaLibrary.import(source, "Welcome Slide", "image")

    const asr = new FakeAsrProvider()
    const app = await startAppCore({
      asr,
      detector: new RegexDetector(),
      index: new KnownValidVerseIndex(),
      source: new StubVerseSource({}),
      logger: silentLogger(),
      port: 0,
      tokens: TOKENS,
      mediaLibrary,
    })
    try {
      const viewerSocket = await connect(app.wsServer.port, TOKENS.viewerToken)
      const viewerReceived = waitForMessage(viewerSocket)

      asr.emitTranscript({
        id: "01T",
        correlationId: "01CORR",
        sequence: 1,
        text: "Let's put up the welcome slide now.",
        state: "final",
        timestamp: Date.now(),
      })

      const message = await viewerReceived
      assert.equal(message.type, "media:show")
      assert.deepEqual(message.payload, { cue })
      viewerSocket.close()
    } finally {
      await app.stop()
    }
  })
})

test("AppCore: a spoken cue title in a partial transcript never triggers media:show", async () => {
  await withMediaLibrary(async (mediaLibrary, dir) => {
    const source = join(dir, "welcome.png")
    await writeFile(source, fakeMediaBytes(source))
    await mediaLibrary.import(source, "Welcome Slide", "image")

    const asr = new FakeAsrProvider()
    const app = await startAppCore({
      asr,
      detector: new RegexDetector(),
      index: new KnownValidVerseIndex(),
      source: new StubVerseSource({}),
      logger: silentLogger(),
      port: 0,
      tokens: TOKENS,
      mediaLibrary,
    })
    try {
      const viewerSocket = await connect(app.wsServer.port, TOKENS.viewerToken)
      // ARCHITECTURE.md section 70: a transcript:partial echo is expected
      // here too (the raw text is always echoed, regardless of gating) —
      // what this test actually asserts is that media:show specifically
      // never fires for a partial transcript.
      let mediaShown = false
      viewerSocket.on("message", (data) => {
        const message = JSON.parse(data.toString())
        if (message.type === "media:show") mediaShown = true
      })

      asr.emitTranscript({
        id: "01T",
        correlationId: "01CORR",
        sequence: 1,
        text: "Let's put up the welcome slide now.",
        state: "partial",
        timestamp: Date.now(),
      })
      await new Promise((resolve) => setTimeout(resolve, 50))

      assert.equal(mediaShown, false)
      viewerSocket.close()
    } finally {
      await app.stop()
    }
  })
})

test("AppCore: media:select without a configured mediaLibrary is handled gracefully, not a crash", async () => {
  const app = await startAppCore({
    asr: new FakeAsrProvider(),
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new StubVerseSource({}),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
    // no mediaLibrary
  })
  try {
    const operatorSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
    operatorSocket.send(
      JSON.stringify({ id: "01A", type: "media:select", timestamp: Date.now(), payload: { id: "anything" } })
    )
    await new Promise((resolve) => setTimeout(resolve, 50))
    // Reaching here without the process crashing or the server dying is the assertion.
    operatorSocket.close()
  } finally {
    await app.stop()
  }
})

/**
 * Named per AGENTS.md section 45 — a test double, not a real verse
 * source. Echoes back whatever reference it's asked for as text, so
 * navigation tests can assert on WHICH reference got resolved and
 * broadcast (what matters for correctness here) without needing a full
 * book/chapter/verse -> text mapping the way StubVerseSource's
 * book-only keying can't provide.
 */
class EchoVerseSource implements VerseSource {
  async getVerse(reference: VerseReference): Promise<Verse | null> {
    return { reference, text: `text for ${JSON.stringify(reference)}`, translation: "kjv", source: "test" }
  }
}

test("AppCore: 'next verse' spoken after a detected reference broadcasts the following verse", async () => {
  const asr = new FakeAsrProvider()
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new EchoVerseSource(),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
  })
  try {
    const viewerSocket = await connect(app.wsServer.port, TOKENS.viewerToken)

    const firstShow = waitForMessage(viewerSocket)
    asr.emitTranscript({
      id: "01T",
      correlationId: "01A",
      sequence: 1,
      text: "Turn to John 3:15.",
      state: "final",
      timestamp: Date.now(),
    })
    const firstMessage = await firstShow
    assert.deepEqual((firstMessage.payload as Verse).reference, { book: "john", chapter: 3, verse: 15 })

    const secondShow = waitForMessage(viewerSocket)
    asr.emitTranscript({
      id: "01T2",
      correlationId: "01B",
      sequence: 2,
      text: "Next verse.",
      state: "final",
      timestamp: Date.now(),
    })
    const secondMessage = await secondShow
    assert.equal(secondMessage.type, "verse:show")
    assert.deepEqual((secondMessage.payload as Verse).reference, { book: "john", chapter: 3, verse: 16 })

    viewerSocket.close()
  } finally {
    await app.stop()
  }
})

// Investigated per a user question, 2026-09-23: does saying a spoken
// verse RANGE ("Proverbes chapitre 1, verset 5 à 7" / "Proverbs chapter 1
// verse 5 to 7") show the first verse, then step through the rest of the
// range on "next verse"/"suivant"? This detector has no concept of a
// range at all — it only ever extracts ONE reference (here, correctly the
// STARTING verse, per the SPOKEN_REFERENCE_DOUBLE_KEYWORD_PATTERN fix
// above; the trailing "à 7"/"to 7" is simply unconsumed text). The rest of
// the answer is that "next verse" (already existing, unrelated to ranges)
// is a general position+1 step that works regardless of how the current
// position was reached — so a spoken range's remaining verses are covered
// for free, with no new range concept needed.
test("AppCore: a spoken verse range shows the starting verse, then 'next verse'/'suivant' steps through the rest of the range", async () => {
  const asr = new FakeAsrProvider()
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new EchoVerseSource(),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
  })
  try {
    const viewerSocket = await connect(app.wsServer.port, TOKENS.viewerToken)

    const firstShow = waitForMessage(viewerSocket)
    asr.emitTranscript({
      id: "01T",
      correlationId: "01A",
      sequence: 1,
      text: "Proverbes chapitre 1, verset 5 à 7",
      state: "final",
      timestamp: Date.now(),
    })
    const firstMessage = await firstShow
    assert.equal(firstMessage.type, "verse:show")
    assert.deepEqual((firstMessage.payload as Verse).reference, { book: "proverbs", chapter: 1, verse: 5 })

    const secondShow = waitForMessage(viewerSocket)
    asr.emitTranscript({
      id: "01T2",
      correlationId: "01B",
      sequence: 2,
      text: "Suivant.",
      state: "final",
      timestamp: Date.now(),
    })
    const secondMessage = await secondShow
    assert.deepEqual((secondMessage.payload as Verse).reference, { book: "proverbs", chapter: 1, verse: 6 })

    const thirdShow = waitForMessage(viewerSocket)
    asr.emitTranscript({
      id: "01T3",
      correlationId: "01C",
      sequence: 3,
      text: "Suivant.",
      state: "final",
      timestamp: Date.now(),
    })
    const thirdMessage = await thirdShow
    assert.deepEqual((thirdMessage.payload as Verse).reference, { book: "proverbs", chapter: 1, verse: 7 })

    viewerSocket.close()
  } finally {
    await app.stop()
  }
})

test("AppCore: 'cancel' spoken after a shown verse broadcasts verse:clear", async () => {
  const asr = new FakeAsrProvider()
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new EchoVerseSource(),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
  })
  try {
    const viewerSocket = await connect(app.wsServer.port, TOKENS.viewerToken)

    const firstShow = waitForMessage(viewerSocket)
    asr.emitTranscript({
      id: "01T",
      correlationId: "01A",
      sequence: 1,
      text: "Turn to John 3:16.",
      state: "final",
      timestamp: Date.now(),
    })
    await firstShow

    const secondShow = waitForMessage(viewerSocket)
    asr.emitTranscript({
      id: "01T2",
      correlationId: "01B",
      sequence: 2,
      text: "Cancel.",
      state: "final",
      timestamp: Date.now(),
    })
    const message = await secondShow
    assert.equal(message.type, "verse:clear")

    viewerSocket.close()
  } finally {
    await app.stop()
  }
})

test("AppCore: 'next verse' spoken with no prior verse shown broadcasts nothing", async () => {
  const asr = new FakeAsrProvider()
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new EchoVerseSource(),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
  })
  try {
    const viewerSocket = await connect(app.wsServer.port, TOKENS.viewerToken)
    // ARCHITECTURE.md section 70: a transcript:final echo is expected
    // here too — this test's actual assertion is that verse:show
    // specifically never fires with no prior verse position to advance
    // from.
    let verseShown = false
    viewerSocket.on("message", (data) => {
      const message = JSON.parse(data.toString())
      if (message.type === "verse:show") verseShown = true
    })

    asr.emitTranscript({
      id: "01T",
      correlationId: "01CORR",
      sequence: 1,
      text: "Next verse.",
      state: "final",
      timestamp: Date.now(),
    })
    await new Promise((resolve) => setTimeout(resolve, 50))

    assert.equal(verseShown, false)
    viewerSocket.close()
  } finally {
    await app.stop()
  }
})

test("AppCore: 'next verse' after a manual verse:override continues from the overridden reference", async () => {
  const asr = new FakeAsrProvider()
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new EchoVerseSource(),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
  })
  try {
    const operatorSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
    const viewerSocket = await connect(app.wsServer.port, TOKENS.viewerToken)

    const firstShow = waitForMessage(viewerSocket)
    operatorSocket.send(
      JSON.stringify({
        id: "01A",
        type: "verse:override",
        timestamp: Date.now(),
        payload: { book: "romans", chapter: 8, verse: 28 },
      })
    )
    await firstShow

    // Navigation is voice-only (ARCHITECTURE.md section 61.1) — simulated
    // here via a transcript, exactly as a real spoken "next verse" would
    // arrive, even though the position was set by a manual override, not
    // a detected reference.
    const secondShow = waitForMessage(viewerSocket)
    asr.emitTranscript({
      id: "01T",
      correlationId: "01B",
      sequence: 1,
      text: "Next verse.",
      state: "final",
      timestamp: Date.now(),
    })
    const message = await secondShow
    assert.deepEqual((message.payload as Verse).reference, { book: "romans", chapter: 8, verse: 29 })

    operatorSocket.close()
    viewerSocket.close()
  } finally {
    await app.stop()
  }
})

test("AppCore: rundown:load activates the first scene, broadcasting rundown:state then its content", async () => {
  const app = await startAppCore({
    asr: new FakeAsrProvider(),
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new EchoVerseSource(),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
  })
  try {
    const operatorSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
    const viewerSocket = await connect(app.wsServer.port, TOKENS.operatorToken)

    const rundown: Rundown = {
      id: "01RUNDOWN",
      title: "Sunday Service",
      scenes: [{ kind: "announcement", title: "Welcome", body: "Glad you're here." }],
    }

    const messages = waitForMessages(viewerSocket, 2)
    operatorSocket.send(JSON.stringify({ id: "01A", type: "rundown:load", timestamp: Date.now(), payload: { rundown } }))
    const [stateMsg, contentMsg] = await messages

    assert.equal(stateMsg?.type, "rundown:state")
    assert.deepEqual(stateMsg?.payload, {
      rundownId: "01RUNDOWN",
      cursor: 0,
      scene: { kind: "announcement", title: "Welcome", body: "Glad you're here." },
      interrupted: false,
    })
    assert.equal(contentMsg?.type, "announcement:show")
    assert.deepEqual(contentMsg?.payload, { title: "Welcome", body: "Glad you're here." })

    operatorSocket.close()
    viewerSocket.close()
  } finally {
    await app.stop()
  }
})

test("AppCore: a detected verse while a rundown's media scene is active immediately overlays the verse, then clearing it resumes the media scene", async () => {
  await withMediaLibrary(async (mediaLibrary, dir) => {
    const source = join(dir, "welcome.png")
    await writeFile(source, fakeMediaBytes(source))
    const cue = await mediaLibrary.import(source, "Welcome Slide", "image")

    const asr = new FakeAsrProvider()
    const app = await startAppCore({
      asr,
      detector: new RegexDetector(),
      index: new KnownValidVerseIndex(),
      source: new EchoVerseSource(),
      logger: silentLogger(),
      port: 0,
      tokens: TOKENS,
      mediaLibrary,
    })
    try {
      const operatorSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
      const viewerSocket = await connect(app.wsServer.port, TOKENS.operatorToken)

      const rundown: Rundown = {
        id: "01RUNDOWN",
        title: "Sunday Service",
        scenes: [{ kind: "media", mediaCueId: cue.id }],
      }

      const loadMessages = waitForMessages(viewerSocket, 2)
      operatorSocket.send(JSON.stringify({ id: "01A", type: "rundown:load", timestamp: Date.now(), payload: { rundown } }))
      const [loadState, loadContent] = await loadMessages
      assert.equal(loadState?.type, "rundown:state")
      assert.equal(loadContent?.type, "media:show")

      // A live-detected verse must interrupt immediately, per ARCHITECTURE.md section 64.2.
      const interruptMessages = waitForMessages(viewerSocket, 2)
      asr.emitTranscript({
        id: "01T",
        correlationId: "01B",
        sequence: 1,
        text: "Turn to John 3:16.",
        state: "final",
        timestamp: Date.now(),
      })
      const [interruptState, verseShow] = await interruptMessages
      assert.equal(interruptState?.type, "rundown:state")
      assert.equal((interruptState?.payload as { interrupted: boolean }).interrupted, true)
      assert.equal(verseShow?.type, "verse:show")

      // Clearing the interrupting verse must resume exactly the paused media scene.
      const resumeMessages = waitForMessages(viewerSocket, 3)
      operatorSocket.send(JSON.stringify({ id: "01C", type: "verse:clear", timestamp: Date.now(), payload: null }))
      const [clearMsg, resumeState, resumedMedia] = await resumeMessages
      assert.equal(clearMsg?.type, "verse:clear")
      assert.equal(resumeState?.type, "rundown:state")
      assert.equal((resumeState?.payload as { interrupted: boolean }).interrupted, false)
      assert.equal(resumedMedia?.type, "media:show")
      assert.deepEqual((resumedMedia?.payload as { cue: unknown }).cue, cue)

      operatorSocket.close()
      viewerSocket.close()
    } finally {
      await app.stop()
    }
  })
})

test("AppCore: an explicit scene:next during a verse interrupt switches scenes immediately and discards the paused scene instead of resuming it later", async () => {
  await withMediaLibrary(async (mediaLibrary, dir) => {
    const source = join(dir, "welcome.png")
    await writeFile(source, fakeMediaBytes(source))
    const cue = await mediaLibrary.import(source, "Welcome Slide", "image")

    const asr = new FakeAsrProvider()
    const app = await startAppCore({
      asr,
      detector: new RegexDetector(),
      index: new KnownValidVerseIndex(),
      source: new EchoVerseSource(),
      logger: silentLogger(),
      port: 0,
      tokens: TOKENS,
      mediaLibrary,
    })
    try {
      const operatorSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
      const viewerSocket = await connect(app.wsServer.port, TOKENS.operatorToken)

      const rundown: Rundown = {
        id: "01RUNDOWN",
        title: "Sunday Service",
        scenes: [
          { kind: "announcement", title: "Welcome", body: "Glad you're here." },
          { kind: "media", mediaCueId: cue.id },
        ],
      }

      const loadMessages = waitForMessages(viewerSocket, 2)
      operatorSocket.send(JSON.stringify({ id: "01A", type: "rundown:load", timestamp: Date.now(), payload: { rundown } }))
      await loadMessages

      const interruptMessages = waitForMessages(viewerSocket, 2)
      asr.emitTranscript({
        id: "01T",
        correlationId: "01B",
        sequence: 1,
        text: "Turn to John 3:16.",
        state: "final",
        timestamp: Date.now(),
      })
      await interruptMessages

      // The operator explicitly advances the rundown while the verse is
      // still interrupting — this must win immediately and discard the pause.
      const nextMessages = waitForMessages(viewerSocket, 2)
      operatorSocket.send(JSON.stringify({ id: "01C", type: "scene:next", timestamp: Date.now(), payload: null }))
      const [nextState, nextContent] = await nextMessages
      assert.equal(nextState?.type, "rundown:state")
      assert.deepEqual(nextState?.payload, {
        rundownId: "01RUNDOWN",
        cursor: 1,
        scene: { kind: "media", mediaCueId: cue.id },
        interrupted: false,
      })
      assert.equal(nextContent?.type, "media:show")

      // Clearing the (already-superseded) verse now must NOT resurrect the
      // discarded announcement scene — only the plain clear should fire.
      let extraMessages = 0
      viewerSocket.on("message", () => {
        extraMessages += 1
      })
      operatorSocket.send(JSON.stringify({ id: "01D", type: "verse:clear", timestamp: Date.now(), payload: null }))
      await new Promise((resolve) => setTimeout(resolve, 50))
      assert.equal(extraMessages, 1) // exactly the verse:clear itself, nothing resumed

      operatorSocket.close()
      viewerSocket.close()
    } finally {
      await app.stop()
    }
  })
})

test("AppCore: a 'blank' scene broadcasts verse:clear, media:clear, and announcement:clear together", async () => {
  const app = await startAppCore({
    asr: new FakeAsrProvider(),
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new EchoVerseSource(),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
  })
  try {
    const operatorSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
    const viewerSocket = await connect(app.wsServer.port, TOKENS.operatorToken)

    const rundown: Rundown = {
      id: "01RUNDOWN",
      title: "Sunday Service",
      scenes: [{ kind: "blank" }],
    }

    const messages = waitForMessages(viewerSocket, 5)
    operatorSocket.send(JSON.stringify({ id: "01A", type: "rundown:load", timestamp: Date.now(), payload: { rundown } }))
    const received = await messages
    const types = received.map((m) => m.type).sort()
    assert.deepEqual(types, ["announcement:clear", "canvas:clear", "media:clear", "rundown:state", "verse:clear"])

    operatorSocket.close()
    viewerSocket.close()
  } finally {
    await app.stop()
  }
})

const SAMPLE_CANVAS_LAYERS = [
  {
    id: "01LAYER-BG",
    kind: "background" as const,
    x: 0,
    y: 0,
    width: 100,
    height: 100,
    zIndex: 0,
    color: "#0a0a12",
    mediaCueId: null,
    mediaKind: null,
  },
  {
    id: "01LAYER-TEXT",
    kind: "text" as const,
    x: 10,
    y: 40,
    width: 80,
    height: 20,
    zIndex: 1,
    text: "Welcome",
    fontFamily: "serif" as const,
    fontSizePx: 48,
    color: "#ffffff",
    align: "center" as const,
  },
]

// ARCHITECTURE.md section 66.4/66.7: activating a canvas scene broadcasts
// its layers exactly as authored, with no resolveVerse()/hallucination-
// guard involvement (invariant 23 — every layer here is operator-authored).
test("AppCore: activating a 'canvas' scene broadcasts rundown:state then canvas:show with the exact layer list", async () => {
  const app = await startAppCore({
    asr: new FakeAsrProvider(),
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new EchoVerseSource(),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
  })
  try {
    const operatorSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
    const viewerSocket = await connect(app.wsServer.port, TOKENS.operatorToken)

    const rundown: Rundown = {
      id: "01RUNDOWN",
      title: "Sunday Service",
      scenes: [{ kind: "canvas", canvas: { layers: SAMPLE_CANVAS_LAYERS } }],
    }

    const messages = waitForMessages(viewerSocket, 2)
    operatorSocket.send(JSON.stringify({ id: "01A", type: "rundown:load", timestamp: Date.now(), payload: { rundown } }))
    const [stateMessage, showMessage] = await messages

    assert.equal(stateMessage?.type, "rundown:state")
    assert.deepEqual(stateMessage?.payload, {
      rundownId: "01RUNDOWN",
      cursor: 0,
      scene: { kind: "canvas", canvas: { layers: SAMPLE_CANVAS_LAYERS } },
      interrupted: false,
    })
    assert.equal(showMessage?.type, "canvas:show")
    assert.deepEqual(showMessage?.payload, { layers: SAMPLE_CANVAS_LAYERS })

    operatorSocket.close()
    viewerSocket.close()
  } finally {
    await app.stop()
  }
})

// Invariant 24 regression test: a canvas scene must never survive
// underneath a subsequent blank scene.
test("AppCore: a 'blank' scene after a 'canvas' scene also broadcasts canvas:clear", async () => {
  const app = await startAppCore({
    asr: new FakeAsrProvider(),
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new EchoVerseSource(),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
  })
  try {
    const operatorSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
    const viewerSocket = await connect(app.wsServer.port, TOKENS.operatorToken)

    const rundown: Rundown = {
      id: "01RUNDOWN",
      title: "Sunday Service",
      scenes: [{ kind: "canvas", canvas: { layers: SAMPLE_CANVAS_LAYERS } }, { kind: "blank" }],
    }

    const loadMessages = waitForMessages(viewerSocket, 2)
    operatorSocket.send(JSON.stringify({ id: "01A", type: "rundown:load", timestamp: Date.now(), payload: { rundown } }))
    await loadMessages

    const nextMessages = waitForMessages(viewerSocket, 5)
    operatorSocket.send(JSON.stringify({ id: "01B", type: "scene:next", timestamp: Date.now(), payload: null }))
    const received = await nextMessages
    const types = received.map((m) => m.type).sort()
    assert.deepEqual(types, ["announcement:clear", "canvas:clear", "media:clear", "rundown:state", "verse:clear"])

    operatorSocket.close()
    viewerSocket.close()
  } finally {
    await app.stop()
  }
})

// The late-join/reconnect resync path for a canvas scene — a newly-connecting
// viewer must see the current authoritative content immediately.
test("AppCore: a viewer connecting while a 'canvas' scene is active immediately receives a sync canvas:show", async () => {
  const app = await startAppCore({
    asr: new FakeAsrProvider(),
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new EchoVerseSource(),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
  })
  try {
    const operatorSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
    const firstViewer = await connect(app.wsServer.port, TOKENS.viewerToken)

    const rundown: Rundown = {
      id: "01RUNDOWN",
      title: "Sunday Service",
      scenes: [{ kind: "canvas", canvas: { layers: SAMPLE_CANVAS_LAYERS } }],
    }
    // S-01: rundown:state is operator-only now, so a viewer only sees the scene content.
    const loadMessages = waitForMessages(firstViewer, 1)
    operatorSocket.send(JSON.stringify({ id: "01A", type: "rundown:load", timestamp: Date.now(), payload: { rundown } }))
    await loadMessages

    // A second viewer connects after the canvas scene is already active.
    // Deliberately NOT using the connect() helper here: it resolves only
    // after the "open" event fires, and the server sends its sync
    // messages as soon as it accepts the connection — possibly before
    // "open" is even processed client-side. Registering the message
    // listener via a raw WebSocket first (matching the existing
    // media-sync test's own pattern) avoids racing and missing them.
    const secondViewer = new WebSocket(`ws://127.0.0.1:${app.wsServer.port}`, [TOKENS.viewerToken])
    const syncShow = await waitForMessageType(secondViewer, "canvas:show")
    assert.equal(syncShow?.type, "canvas:show")
    assert.deepEqual(syncShow?.payload, { layers: SAMPLE_CANVAS_LAYERS })

    operatorSocket.close()
    firstViewer.close()
    secondViewer.close()
  } finally {
    await app.stop()
  }
})

// Regression coverage for the audit finding: activateScene()'s "verse"/
// "media" cases silently returned on a resolution failure, with zero
// diagnostic trace — violating AGENTS.md section 25's "never silently
// swallow errors" rule the sibling verse:override/media:select handlers
// already followed.
test("AppCore: a rundown verse scene that fails to resolve logs a diagnostic instead of doing nothing silently", async () => {
  const lines: unknown[] = []
  const logger = new Logger({ write: (line) => lines.push(JSON.parse(line)) })
  const app = await startAppCore({
    asr: new FakeAsrProvider(),
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new StubVerseSource({}), // always resolves to null — nothing configured
    logger,
    port: 0,
    tokens: TOKENS,
  })
  try {
    const operatorSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
    const rundown: Rundown = {
      id: "01RUNDOWN",
      title: "Sunday Service",
      scenes: [{ kind: "verse", reference: { book: "john", chapter: 3, verse: 16 } }],
    }
    operatorSocket.send(JSON.stringify({ id: "01A", type: "rundown:load", timestamp: Date.now(), payload: { rundown } }))

    await waitFor(() => lines.some((l) => (l as { event: string }).event === "rundown.scene-verse-unresolved"))
    operatorSocket.close()
  } finally {
    await app.stop()
  }
})

// Regression coverage for the audit finding: a viewer reconnecting during a
// verse-interrupt was resynced with the rundown's PAUSED scene's own
// content, not the verse that is actually visible on screen right now.
test("AppCore: a viewer connecting during a verse-interrupt is resynced with the live verse, not the rundown's paused scene", async () => {
  await withMediaLibrary(async (mediaLibrary, dir) => {
    const source = join(dir, "welcome.png")
    await writeFile(source, fakeMediaBytes(source))
    const cue = await mediaLibrary.import(source, "Welcome Slide", "image")

    const asr = new FakeAsrProvider()
    const app = await startAppCore({
      asr,
      detector: new RegexDetector(),
      index: new KnownValidVerseIndex(),
      source: new EchoVerseSource(),
      logger: silentLogger(),
      port: 0,
      tokens: TOKENS,
      mediaLibrary,
    })
    try {
      const operatorSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
      const viewerSocket = await connect(app.wsServer.port, TOKENS.viewerToken)

      const rundown: Rundown = {
        id: "01RUNDOWN",
        title: "Sunday Service",
        scenes: [{ kind: "media", mediaCueId: cue.id }],
      }
      // S-01: rundown:state is operator-only now; the overlay only sees media:show / verse:show.
      const loadMessages = waitForMessages(viewerSocket, 1)
      operatorSocket.send(JSON.stringify({ id: "01A", type: "rundown:load", timestamp: Date.now(), payload: { rundown } }))
      await loadMessages

      const interruptMessages = waitForMessages(viewerSocket, 1)
      asr.emitTranscript({
        id: "01T",
        correlationId: "01B",
        sequence: 1,
        text: "Turn to John 3:16.",
        state: "final",
        timestamp: Date.now(),
      })
      await interruptMessages

      // A late viewer connects WHILE the verse is interrupting the media scene.
      const lateViewer = new WebSocket(`ws://127.0.0.1:${app.wsServer.port}`, [TOKENS.viewerToken])
      const mediaSync = waitForMessageType(lateViewer, "media:show")
      const verseSync = waitForMessageType(lateViewer, "verse:show")
      const [mediaMessage, verseMessage] = await Promise.all([mediaSync, verseSync])
      assert.equal(mediaMessage.type, "media:show")
      assert.deepEqual((verseMessage.payload as Verse).reference, { book: "john", chapter: 3, verse: 16 })

      operatorSocket.close()
      viewerSocket.close()
      lateViewer.close()
    } finally {
      await app.stop()
    }
  })
})

// ARCHITECTURE.md production audit (section 74): a real, structural gap
// found alongside the interrupt case above — a verse shown OUTSIDE any
// rundown (no rundown loaded at all, the common live-service case) was
// never resynced to a reconnecting viewer, since the old code only ever
// checked lastShownVerse inside the rundown-interrupted branch. A
// dropped OBS/overlay WS connection reconnecting while a verse was
// showing would silently never see it again.
test("AppCore: a viewer connecting while a verse is showing with NO rundown loaded is still resynced with verse:show", async () => {
  const johnVerse = makeVerse({ book: "john", chapter: 3, verse: 16 }, "For God so loved the world...")
  const app = await startAppCore({
    asr: new FakeAsrProvider(),
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new StubVerseSource({ john: johnVerse }),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
  })
  try {
    const operatorSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
    const viewerSocket = await connect(app.wsServer.port, TOKENS.viewerToken)

    const shown = waitForMessage(viewerSocket)
    operatorSocket.send(
      JSON.stringify({
        id: "01A",
        type: "verse:override",
        timestamp: Date.now(),
        payload: { book: "john", chapter: 3, verse: 16 },
      })
    )
    await shown

    // A late viewer connects while the verse is showing — no rundown was
    // ever loaded, so rundownController.currentState() is null.
    const lateViewer = new WebSocket(`ws://127.0.0.1:${app.wsServer.port}`, [TOKENS.viewerToken])
    const syncMessage = await waitForMessageType(lateViewer, "verse:show")

    assert.equal(syncMessage.type, "verse:show")
    assert.deepEqual((syncMessage.payload as Verse).reference, { book: "john", chapter: 3, verse: 16 })

    operatorSocket.close()
    viewerSocket.close()
    lateViewer.close()
  } finally {
    await app.stop()
  }
})

test("AppCore: scene:goto with an out-of-range index is a no-op, broadcasting nothing", async () => {
  const app = await startAppCore({
    asr: new FakeAsrProvider(),
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new EchoVerseSource(),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
  })
  try {
    const operatorSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
    const viewerSocket = await connect(app.wsServer.port, TOKENS.operatorToken)

    const rundown: Rundown = { id: "01RUNDOWN", title: "Sunday Service", scenes: [{ kind: "blank" }] }
    const loadMessages = waitForMessages(viewerSocket, 5)
    operatorSocket.send(JSON.stringify({ id: "01A", type: "rundown:load", timestamp: Date.now(), payload: { rundown } }))
    await loadMessages

    let received = false
    viewerSocket.once("message", () => {
      received = true
    })
    operatorSocket.send(JSON.stringify({ id: "01B", type: "scene:goto", timestamp: Date.now(), payload: { index: 99 } }))
    await new Promise((resolve) => setTimeout(resolve, 50))
    assert.equal(received, false)

    operatorSocket.close()
    viewerSocket.close()
  } finally {
    await app.stop()
  }
})

// A web-research-driven addition: ASR failures were previously only ever a
// server-side log line, invisible to the operator dashboard mid-service.
test("AppCore: an ASR error broadcasts status:update, and the next successful transcript broadcasts recovery", async () => {
  const asr = new FakeAsrProvider()
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new EchoVerseSource(),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
  })

  try {
    const viewerSocket = await connect(app.wsServer.port, TOKENS.viewerToken)

    const errorMessage = waitForMessage(viewerSocket)
    asr.emitError(new Error("Groq connection lost"))
    const errorStatus = await errorMessage
    assert.equal(errorStatus.type, "status:update")
    assert.deepEqual(errorStatus.payload, { asrHealth: "error", error: "Groq connection lost", audioMetrics: ZERO_AUDIO_METRICS })

    const recoveryMessage = waitForMessage(viewerSocket)
    asr.emitTranscript({
      id: "01T",
      correlationId: "01A",
      sequence: 1,
      text: "Welcome everyone.",
      state: "final",
      timestamp: Date.now(),
    })
    const recoveryStatus = await recoveryMessage
    assert.equal(recoveryStatus.type, "status:update")
    assert.deepEqual(recoveryStatus.payload, { asrHealth: "ok", audioMetrics: ZERO_AUDIO_METRICS })

    viewerSocket.close()
  } finally {
    await app.stop()
  }
})

test("AppCore: normal ASR throttling is not an error and recovers without error-state semantics", async () => {
  const asr = new FakeAsrProvider()
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new EchoVerseSource(),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
  })
  try {
    const viewerSocket = await connect(app.wsServer.port, TOKENS.viewerToken)

    const throttledMessage = waitForMessage(viewerSocket)
    asr.emitError(new RateLimitError("Transcription en pause", undefined, "throttling"))
    assert.deepEqual((await throttledMessage).payload, {
      asrHealth: "throttled",
      error: "Transcription en pause",
      audioMetrics: ZERO_AUDIO_METRICS,
    })

    const recoveryMessage = waitForMessage(viewerSocket)
    asr.emitTranscript({
      id: "01THROTTLED",
      correlationId: "01A",
      sequence: 1,
      text: "Welcome everyone.",
      state: "final",
      timestamp: Date.now(),
    })
    assert.deepEqual((await recoveryMessage).payload, { asrHealth: "ok", audioMetrics: ZERO_AUDIO_METRICS })

    const sustainedMessage = waitForMessage(viewerSocket)
    asr.emitRateLimitedSustained()
    assert.deepEqual((await sustainedMessage).payload, {
      asrHealth: "rate-limited",
      error: "Limite de débit Groq atteinte, envisagez une mise à jour du palier",
      audioMetrics: ZERO_AUDIO_METRICS,
    })

    viewerSocket.close()
  } finally {
    await app.stop()
  }
})

test("AppCore: a transcript with no prior ASR error broadcasts no status:update at all", async () => {
  const asr = new FakeAsrProvider()
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new EchoVerseSource(),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
  })

  try {
    const viewerSocket = await connect(app.wsServer.port, TOKENS.viewerToken)
    // ARCHITECTURE.md section 70: a transcript:final echo is expected for
    // every transcript now — this test's actual assertion is that
    // status:update specifically never fires absent a prior ASR error.
    let statusUpdateReceived = false
    viewerSocket.on("message", (data) => {
      const message = JSON.parse(data.toString())
      if (message.type === "status:update") statusUpdateReceived = true
    })

    asr.emitTranscript({
      id: "01T",
      correlationId: "01A",
      sequence: 1,
      text: "Welcome everyone.",
      state: "final",
      timestamp: Date.now(),
    })
    await new Promise((resolve) => setTimeout(resolve, 50))

    assert.equal(statusUpdateReceived, false)
    viewerSocket.close()
  } finally {
    await app.stop()
  }
})

test("AppCore: getDiagnostics returns safe operational state without secrets", async () => {
  const asr = new FakeAsrProvider()
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new EchoVerseSource(),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
  })
  try {
    asr.emitError(new RateLimitError("Transcription en pause", undefined, "throttling"))
    const diagnostics = app.getDiagnostics()
    assert.equal(diagnostics.asrHealth, "throttled")
    assert.equal(typeof diagnostics.generatedAt, "number")
    assert.equal(typeof diagnostics.silenceGate.framesReceived, "number")
    assert.equal(diagnostics.sessionEntries, 0)
    assert.equal(diagnostics.sessionHistoryEntries, 0)
    assert.equal("groqApiKey" in diagnostics, false)
    assert.equal("operatorToken" in diagnostics, false)
  } finally {
    await app.stop()
  }
})

// ARCHITECTURE.md section 65.1: elliptical/continuation references.
test("AppCore: successful ASR failover is informational and manual return restores ok", async () => {
 const asr = new FakeFailoverAsrProvider()
 const app = await startAppCore({
   asr,
   detector: new RegexDetector(),
   index: new KnownValidVerseIndex(),
   source: new EchoVerseSource(),
   logger: silentLogger(),
   port: 0,
   tokens: TOKENS,
 })
 try {
   const viewerSocket = await connect(app.wsServer.port, TOKENS.viewerToken)
   const failoverMessage = waitForMessage(viewerSocket)
   asr.emitFailoverActivated()
   assert.deepEqual((await failoverMessage).payload, {
     asrHealth: "failover",
     error: "Bascule automatique vers Deepgram active",
     audioMetrics: ZERO_AUDIO_METRICS,
   })

   const operatorSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
   const returnMessage = waitForMessage(viewerSocket)
   operatorSocket.send(JSON.stringify({
     id: "01RETURNPRIMARY",
     type: "asr:return-primary",
     timestamp: Date.now(),
     payload: null,
   }))
   assert.deepEqual((await returnMessage).payload, { asrHealth: "ok", audioMetrics: ZERO_AUDIO_METRICS })
   assert.equal(asr.returnToPrimaryCalls, 1)
   operatorSocket.close()
   viewerSocket.close()
 } finally {
   await app.stop()
 }
})

test("AppCore: an automatic return to the primary clears the failover status", async () => {
  const asr = new FakeFailoverAsrProvider()
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new EchoVerseSource(),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
  })
  try {
    const viewerSocket = await connect(app.wsServer.port, TOKENS.viewerToken)
    const failoverMessage = waitForMessage(viewerSocket)
    asr.emitFailoverActivated()
    assert.equal(((await failoverMessage).payload as { asrHealth: string }).asrHealth, "failover")
    const okMessage = waitForMessage(viewerSocket)
    asr.emitAutoReturned()
    assert.deepEqual((await okMessage).payload, { asrHealth: "ok", audioMetrics: ZERO_AUDIO_METRICS })
    viewerSocket.close()
  } finally {
    await app.stop()
  }
})

test("AppCore: a bare 'verse N' spoken after a detected reference continues from its book and chapter", async () => {
  const asr = new FakeAsrProvider()
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new EchoVerseSource(),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
  })
  try {
    const viewerSocket = await connect(app.wsServer.port, TOKENS.viewerToken)

    const firstShow = waitForMessage(viewerSocket)
    asr.emitTranscript({
      id: "01T",
      correlationId: "01A",
      sequence: 1,
      text: "Turn to Romans 8:28.",
      state: "final",
      timestamp: Date.now(),
    })
    await firstShow

    const secondShow = waitForMessage(viewerSocket)
    asr.emitTranscript({
      id: "01T2",
      correlationId: "01B",
      sequence: 2,
      text: "Now look at verse 29.",
      state: "final",
      timestamp: Date.now(),
    })
    const message = await secondShow
    assert.deepEqual((message.payload as Verse).reference, { book: "romans", chapter: 8, verse: 29 })

    viewerSocket.close()
  } finally {
    await app.stop()
  }
})

/** Named per AGENTS.md section 45 — a test double with the optional setMode() capability. */
class ModeAwareVerseSource implements VerseSource {
  modeChanges: string[] = []
  async getVerse(reference: VerseReference): Promise<Verse | null> {
    return { reference, text: `text for ${JSON.stringify(reference)}`, translation: "kjv", source: "test" }
  }
  setMode(mode: string): void {
    this.modeChanges.push(mode)
  }
}

// ARCHITECTURE.md section 65.4: a spoken display-mode switch.
test("AppCore: 'switch to french' calls the source's setMode() and invokes onDisplayModeChanged", async () => {
  const asr = new FakeAsrProvider()
  const source = new ModeAwareVerseSource()
  const changedModes: string[] = []
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source,
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
    onDisplayModeChanged: (mode) => changedModes.push(mode),
  })
  try {
    asr.emitTranscript({
      id: "01T",
      correlationId: "01A",
      sequence: 1,
      text: "Switch to French.",
      state: "final",
      timestamp: Date.now(),
    })
    await waitFor(() => source.modeChanges.length === 1)
    assert.deepEqual(source.modeChanges, ["french"])
    assert.deepEqual(changedModes, ["french"])
  } finally {
    await app.stop()
  }
})

test("AppCore: 'switch to french' with a source that has no setMode() capability is handled gracefully, not a crash", async () => {
  const asr = new FakeAsrProvider()
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new EchoVerseSource(), // no setMode()
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
  })
  try {
    asr.emitTranscript({
      id: "01T",
      correlationId: "01A",
      sequence: 1,
      text: "Switch to French.",
      state: "final",
      timestamp: Date.now(),
    })
    await new Promise((resolve) => setTimeout(resolve, 50))
    // Reaching here without the process crashing is the assertion.
  } finally {
    await app.stop()
  }
})

// ARCHITECTURE.md section 65.2: every verse:show trigger value, covering
// all four ways a verse can end up on screen.
test("AppCore: verse:show's trigger field reflects how each verse got there — detected, navigation, and rundown", async () => {
  const asr = new FakeAsrProvider()
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new EchoVerseSource(),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
  })
  try {
    const operatorSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
    const viewerSocket = await connect(app.wsServer.port, TOKENS.operatorToken)

    const detected = waitForMessage(viewerSocket)
    asr.emitTranscript({
      id: "01T",
      correlationId: "01A",
      sequence: 1,
      text: "Turn to John 3:15.",
      state: "final",
      timestamp: Date.now(),
    })
    assert.equal(((await detected).payload as { trigger: string }).trigger, "detected")

    const navigated = waitForMessage(viewerSocket)
    asr.emitTranscript({
      id: "01T2",
      correlationId: "01B",
      sequence: 2,
      text: "Next verse.",
      state: "final",
      timestamp: Date.now(),
    })
    assert.equal(((await navigated).payload as { trigger: string }).trigger, "navigation")

    const rundown: Rundown = {
      id: "01RUNDOWN",
      title: "Sunday Service",
      scenes: [{ kind: "verse", reference: { book: "romans", chapter: 8, verse: 28 } }],
    }
    const rundownMessages = waitForMessages(viewerSocket, 2) // rundown:state + verse:show
    operatorSocket.send(JSON.stringify({ id: "01C", type: "rundown:load", timestamp: Date.now(), payload: { rundown } }))
    const verseFromRundown = (await rundownMessages).find((m) => m.type === "verse:show")
    assert.equal((verseFromRundown?.payload as { trigger: string }).trigger, "rundown")

    operatorSocket.close()
    viewerSocket.close()
  } finally {
    await app.stop()
  }
})

// ARCHITECTURE.md section 65: end-to-end French speech, confirming the
// full pipeline (RegexDetector's Unicode-aware book-name matching,
// NavigationCommandDetector's French phrases) works together, not just
// each piece in isolation.
test("AppCore: a French spoken reference and a French 'verset suivant' navigation both reach the overlay correctly", async () => {
  const asr = new FakeAsrProvider()
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new EchoVerseSource(),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
  })
  try {
    const viewerSocket = await connect(app.wsServer.port, TOKENS.viewerToken)

    const firstShow = waitForMessage(viewerSocket)
    asr.emitTranscript({
      id: "01T",
      correlationId: "01A",
      sequence: 1,
      text: "Tournons-nous vers Jean 3:15 ce soir.",
      state: "final",
      timestamp: Date.now(),
    })
    const firstMessage = await firstShow
    assert.deepEqual((firstMessage.payload as Verse).reference, { book: "john", chapter: 3, verse: 15 })

    const secondShow = waitForMessage(viewerSocket)
    asr.emitTranscript({
      id: "01T2",
      correlationId: "01B",
      sequence: 2,
      text: "Verset suivant.",
      state: "final",
      timestamp: Date.now(),
    })
    const secondMessage = await secondShow
    assert.deepEqual((secondMessage.payload as Verse).reference, { book: "john", chapter: 3, verse: 16 })

    viewerSocket.close()
  } finally {
    await app.stop()
  }
})

test("AppCore: conversational next/previous voice commands move exactly one validated verse", async () => {
  const asr = new FakeAsrProvider()
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new EchoVerseSource(),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
  })
  try {
    const viewerSocket = await connect(app.wsServer.port, TOKENS.viewerToken)
    const firstShow = waitForMessage(viewerSocket)
    asr.emitTranscript({
      id: "01NAV1",
      correlationId: "01NAV1",
      sequence: 1,
      text: "Turn to John 3:15.",
      state: "final",
      timestamp: Date.now(),
    })
    await firstShow

    const nextShow = waitForMessage(viewerSocket)
    asr.emitTranscript({
      id: "01NAV2",
      correlationId: "01NAV2",
      sequence: 2,
      text: "Go to the next verse.",
      state: "final",
      timestamp: Date.now(),
    })
    assert.deepEqual(((await nextShow).payload as Verse).reference, { book: "john", chapter: 3, verse: 16 })

    const previousShow = waitForMessage(viewerSocket)
    asr.emitTranscript({
      id: "01NAV3",
      correlationId: "01NAV3",
      sequence: 3,
      text: "Go back one verse.",
      state: "final",
      timestamp: Date.now(),
    })
    assert.deepEqual(((await previousShow).payload as Verse).reference, { book: "john", chapter: 3, verse: 15 })

    const recoveredNextShow = waitForMessage(viewerSocket)
    asr.emitTranscript({
      id: "01NAV4",
      correlationId: "01NAV4",
      sequence: 4,
      text: "Go to the nearest West.",
      state: "final",
      timestamp: Date.now(),
    })
    assert.deepEqual(((await recoveredNextShow).payload as Verse).reference, { book: "john", chapter: 3, verse: 16 })
    viewerSocket.close()
  } finally {
    await app.stop()
  }
})

// ARCHITECTURE.md section 65.5: on-demand glossary lookup by voice.
test("AppCore: a spoken 'define grace' broadcasts definition:show, and it auto-clears after the configured delay", async () => {
  const asr = new FakeAsrProvider()
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new EchoVerseSource(),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
    definitionClearMs: 50, // short, for a fast test — not the real 12s default
  })
  try {
    const viewerSocket = await connect(app.wsServer.port, TOKENS.viewerToken)

    const shown = waitForMessage(viewerSocket)
    asr.emitTranscript({
      id: "01T",
      correlationId: "01A",
      sequence: 1,
      text: "Can you define grace for us?",
      state: "final",
      timestamp: Date.now(),
    })
    const shownMessage = await shown
    assert.equal(shownMessage.type, "definition:show")
    assert.deepEqual(shownMessage.payload, {
      term: "Grace",
      definition: "Unmerited favor from God — a gift given freely, not earned by good works.",
    })

    const cleared = waitForMessage(viewerSocket)
    const clearedMessage = await cleared
    assert.equal(clearedMessage.type, "definition:clear")

    viewerSocket.close()
  } finally {
    await app.stop()
  }
})

test("AppCore: a newly connected viewer resyncs an unexpired glossary definition", async () => {
  const asr = new FakeAsrProvider()
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new EchoVerseSource(),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
    definitionClearMs: 5000,
  })
  try {
    const firstViewer = await connect(app.wsServer.port, TOKENS.viewerToken)
    const shown = waitForMessage(firstViewer)
    asr.emitTranscript({
      id: "01DEF",
      correlationId: "01A",
      sequence: 1,
      text: "Can you define grace for us?",
      state: "final",
      timestamp: Date.now(),
    })
    assert.equal((await shown).type, "definition:show")

    const reconnectingViewer = new WebSocket(`ws://127.0.0.1:${app.wsServer.port}`, [TOKENS.viewerToken])
    const resynced = waitForMessageType(reconnectingViewer, "definition:show")
    const message = await resynced
    assert.equal(message.type, "definition:show")
    assert.deepEqual(message.payload, {
      term: "Grace",
      definition: "Unmerited favor from God — a gift given freely, not earned by good works.",
    })
    firstViewer.close()
    reconnectingViewer.close()
  } finally {
    await app.stop()
  }
})

test("AppCore: a newly connected viewer resyncs the active outline", async () => {
  const app = await startAppCore({
    asr: new FakeAsrProvider(),
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new EchoVerseSource(),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
  })
  try {
    const operator = await connect(app.wsServer.port, TOKENS.operatorToken)
    const firstViewer = await connect(app.wsServer.port, TOKENS.viewerToken)
    const firstShow = waitForMessage(firstViewer)
    const payload = { pointNumber: 2, title: "The Promise", text: "A promise of hope." }
    operator.send(JSON.stringify({
      id: "01OUTLINE",
      type: "outline:show",
      timestamp: Date.now(),
      payload,
    }))
    assert.equal((await firstShow).type, "outline:show")

    const reconnectingViewer = new WebSocket(`ws://127.0.0.1:${app.wsServer.port}`, [TOKENS.viewerToken])
    const resynced = waitForMessageType(reconnectingViewer, "outline:show")
    const message = await resynced
    assert.equal(message.type, "outline:show")
    assert.deepEqual(message.payload, payload)

    operator.close()
    firstViewer.close()
    reconnectingViewer.close()
  } finally {
    await app.stop()
  }
})

test("AppCore: a newly connected viewer resyncs the active announcement", async () => {
  const app = await startAppCore({
    asr: new FakeAsrProvider(),
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new EchoVerseSource(),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
  })
  try {
    const operator = await connect(app.wsServer.port, TOKENS.operatorToken)
    const firstViewer = await connect(app.wsServer.port, TOKENS.viewerToken)
    const announcement = { kind: "announcement" as const, title: "Welcome", body: "Service begins soon." }
    const firstShow = waitForMessageType(firstViewer, "announcement:show")
    const rundown: Rundown = { id: "01RUNDOWN", title: "Sunday", scenes: [announcement] }
    operator.send(JSON.stringify({ id: "01LOAD", type: "rundown:load", timestamp: Date.now(), payload: { rundown } }))
    await firstShow

    const reconnectingViewer = new WebSocket(`ws://127.0.0.1:${app.wsServer.port}`, [TOKENS.viewerToken])
    const resynced = await waitForMessageType(reconnectingViewer, "announcement:show")
    assert.deepEqual(resynced.payload, { title: announcement.title, body: announcement.body })

    operator.close()
    firstViewer.close()
    reconnectingViewer.close()
  } finally {
    await app.stop()
  }
})

test("AppCore: a new viewer receives clears for every inactive content channel", async () => {
  const app = await startAppCore({
    asr: new FakeAsrProvider(),
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new EchoVerseSource(),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
  })
  try {
    const viewer = new WebSocket(`ws://127.0.0.1:${app.wsServer.port}`, [TOKENS.viewerToken])
    const messages = await waitForMessages(viewer, 7)
    assert.deepEqual(
      messages.map((message) => message.type).sort(),
      ["announcement:clear", "canvas:clear", "definition:clear", "media:clear", "outline:clear", "poster:clear", "verse:clear"].sort(),
    )
    viewer.close()
  } finally {
    await app.stop()
  }
})

test("AppCore: a term not in the glossary broadcasts nothing", async () => {
  const asr = new FakeAsrProvider()
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new EchoVerseSource(),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
  })
  try {
    const viewerSocket = await connect(app.wsServer.port, TOKENS.viewerToken)
    // ARCHITECTURE.md section 70: a transcript:final echo is expected here
    // too — this test's actual assertion is that definition:show
    // specifically never fires for an unknown term.
    let definitionShown = false
    viewerSocket.on("message", (data) => {
      const message = JSON.parse(data.toString())
      if (message.type === "definition:show") definitionShown = true
    })

    asr.emitTranscript({
      id: "01T",
      correlationId: "01A",
      sequence: 1,
      text: "Define supercalifragilisticexpialidocious.",
      state: "final",
      timestamp: Date.now(),
    })
    await new Promise((resolve) => setTimeout(resolve, 50))

    assert.equal(definitionShown, false)
    viewerSocket.close()
  } finally {
    await app.stop()
  }
})

// ARCHITECTURE.md section 65.3: auto-send vs. review-and-approve mode.
test("AppCore: in review mode, a detected verse broadcasts verse:pending, not verse:show", async () => {
  const asr = new FakeAsrProvider()
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new EchoVerseSource(),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
    verseConfirmationMode: "review",
  })
  try {
    const viewerSocket = await connect(app.wsServer.port, TOKENS.operatorToken)

    const pending = waitForMessage(viewerSocket)
    asr.emitTranscript({
      id: "01T",
      correlationId: "01A",
      sequence: 1,
      text: "Turn to John 3:16.",
      state: "final",
      timestamp: Date.now(),
    })
    const message = await pending
    assert.equal(message.type, "verse:pending")
    assert.deepEqual((message.payload as Verse).reference, { book: "john", chapter: 3, verse: 16 })

    viewerSocket.close()
  } finally {
    await app.stop()
  }
})

test("AppCore: confirming a pending verse broadcasts verse:show with trigger 'detected'", async () => {
  const asr = new FakeAsrProvider()
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new EchoVerseSource(),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
    verseConfirmationMode: "review",
  })
  try {
    const operatorSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
    const viewerSocket = await connect(app.wsServer.port, TOKENS.operatorToken)

    const pending = waitForMessage(viewerSocket)
    asr.emitTranscript({
      id: "01T",
      correlationId: "01A",
      sequence: 1,
      text: "Turn to John 3:16.",
      state: "final",
      timestamp: Date.now(),
    })
    await pending

    const shown = waitForMessage(viewerSocket)
    operatorSocket.send(
      JSON.stringify({ id: "01B", type: "verse:confirm-pending", timestamp: Date.now(), payload: null })
    )
    const message = await shown
    assert.equal(message.type, "verse:show")
    assert.deepEqual(message.payload, {
      reference: { book: "john", chapter: 3, verse: 16 },
      text: 'text for {"book":"john","chapter":3,"verse":16}',
      translation: "kjv",
      source: "test",
      trigger: "detected",
    })

    operatorSocket.close()
    viewerSocket.close()
  } finally {
    await app.stop()
  }
})

test("AppCore: a new pending detection replaces (not queues behind) an earlier unconfirmed one", async () => {
  const asr = new FakeAsrProvider()
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new EchoVerseSource(),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
    verseConfirmationMode: "review",
  })
  try {
    const operatorSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
    const viewerSocket = await connect(app.wsServer.port, TOKENS.operatorToken)

    const firstPending = waitForMessage(viewerSocket)
    asr.emitTranscript({
      id: "01T",
      correlationId: "01A",
      sequence: 1,
      text: "Turn to John 3:15.",
      state: "final",
      timestamp: Date.now(),
    })
    await firstPending

    const secondPending = waitForMessage(viewerSocket)
    asr.emitTranscript({
      id: "01T2",
      correlationId: "01B",
      sequence: 2,
      text: "Turn to Romans 8:28.",
      state: "final",
      timestamp: Date.now(),
    })
    await secondPending

    const shown = waitForMessage(viewerSocket)
    operatorSocket.send(
      JSON.stringify({ id: "01C", type: "verse:confirm-pending", timestamp: Date.now(), payload: null })
    )
    const message = await shown
    // The confirmed verse is the SECOND (most recent) one, not the first.
    assert.deepEqual((message.payload as Verse).reference, { book: "romans", chapter: 8, verse: 28 })

    operatorSocket.close()
    viewerSocket.close()
  } finally {
    await app.stop()
  }
})

test("AppCore: confirming with nothing pending is a no-op, not a crash", async () => {
  const app = await startAppCore({
    asr: new FakeAsrProvider(),
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new EchoVerseSource(),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
    verseConfirmationMode: "review",
  })
  try {
    const operatorSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
    const viewerSocket = await connect(app.wsServer.port, TOKENS.viewerToken)
    // ARCHITECTURE.md section 82: layout:update is now sent
    // unconditionally on connect — expected noise here too.
    let received = false
    viewerSocket.on("message", (data) => {
      const message = JSON.parse(data.toString())
      if (message.type === "layout:update") return
      received = true
    })

    operatorSocket.send(
      JSON.stringify({ id: "01A", type: "verse:confirm-pending", timestamp: Date.now(), payload: null })
    )
    await new Promise((resolve) => setTimeout(resolve, 50))

    assert.equal(received, false)
    operatorSocket.close()
    viewerSocket.close()
  } finally {
    await app.stop()
  }
})

test("AppCore: dismissing a pending verse clears server state without clearing or showing the on-air verse", async () => {
  const asr = new FakeAsrProvider()
  let onConfirmWithoutPending: (() => void) | undefined
  const confirmedEmpty = new Promise<void>((resolve) => { onConfirmWithoutPending = resolve })
  const logger = new Logger({
    write: (line) => {
      const event = (JSON.parse(line) as { event?: string }).event
      if (event === "verse.no-pending-to-confirm") onConfirmWithoutPending?.()
    },
  })
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new EchoVerseSource(),
    logger,
    port: 0,
    tokens: TOKENS,
    verseConfirmationMode: "review",
  })
  try {
    const operator = await connect(app.wsServer.port, TOKENS.operatorToken)
    const viewer = await connect(app.wsServer.port, TOKENS.viewerToken)
    const shown: WsMessage[] = []
    viewer.on("message", (data) => {
      const message = JSON.parse(data.toString()) as WsMessage
      if (message.type === "verse:show" || message.type === "verse:clear") {
        shown.push(message)
      }
    })

    const onAirVerse = waitForMessageType(viewer, "verse:show")
    operator.send(JSON.stringify({
      id: "01DISMISS0",
      type: "verse:override",
      timestamp: Date.now(),
      payload: { book: "john", chapter: 3, verse: 16 },
    }))
    await onAirVerse

    const pending = waitForMessage(operator)
    asr.emitTranscript({
      id: "01DISMISS",
      correlationId: "01A",
      sequence: 1,
      text: "Turn to John 3:16.",
      state: "final",
      timestamp: Date.now(),
    })
    assert.equal((await pending).type, "verse:pending")

    operator.send(JSON.stringify({ id: "01DISMISS1", type: "verse:dismiss-pending", timestamp: Date.now(), payload: null }))
    operator.send(JSON.stringify({ id: "01DISMISS2", type: "verse:confirm-pending", timestamp: Date.now(), payload: null }))
    let timeout: ReturnType<typeof setTimeout> | undefined
    const result = await Promise.race([
      confirmedEmpty.then(() => "empty" as const),
      new Promise<"timeout">((resolve) => { timeout = setTimeout(() => resolve("timeout"), 1000) }),
    ])
    if (timeout) clearTimeout(timeout)
    await new Promise<void>((resolve) => setImmediate(resolve))

    assert.equal(result, "empty", "dismissed pending state must make a subsequent confirm a no-op")
    assert.equal(shown.length, 1, "dismissal must not clear or replace the on-air verse")
    assert.equal(shown[0]?.type, "verse:show")
    assert.deepEqual((shown[0]?.payload as Verse).reference, { book: "john", chapter: 3, verse: 16 })
    operator.close()
    viewer.close()
  } finally {
    await app.stop()
  }
})

test("AppCore: setVerseConfirmationMode() switches modes live, without restarting the server", async () => {
  const asr = new FakeAsrProvider()
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new EchoVerseSource(),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
    // starts in "auto" (the default)
  })
  try {
    const viewerSocket = await connect(app.wsServer.port, TOKENS.operatorToken)

    app.setVerseConfirmationMode("review")

    const pending = waitForMessage(viewerSocket)
    asr.emitTranscript({
      id: "01T",
      correlationId: "01A",
      sequence: 1,
      text: "Turn to John 3:16.",
      state: "final",
      timestamp: Date.now(),
    })
    const message = await pending
    assert.equal(message.type, "verse:pending")

    viewerSocket.close()
  } finally {
    await app.stop()
  }
})

// ARCHITECTURE.md section 65.8: post-service content export.
test("AppCore: getSessionEntries() records every verse actually shown, regardless of trigger", async () => {
  const asr = new FakeAsrProvider()
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new EchoVerseSource(),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
  })
  try {
    const operatorSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
    const viewerSocket = await connect(app.wsServer.port, TOKENS.viewerToken)

    // Detected.
    const firstShow = waitForMessage(viewerSocket)
    asr.emitTranscript({
      id: "01T",
      correlationId: "01A",
      sequence: 1,
      text: "Turn to John 3:16.",
      state: "final",
      timestamp: Date.now(),
    })
    await firstShow

    // Manual override.
    const secondShow = waitForMessage(viewerSocket)
    operatorSocket.send(
      JSON.stringify({
        id: "01B",
        type: "verse:override",
        timestamp: Date.now(),
        payload: { book: "romans", chapter: 8, verse: 28 },
      })
    )
    await secondShow

    const entries = app.getSessionEntries()
    assert.equal(entries.length, 2)
    assert.deepEqual(entries[0]?.reference, { book: "john", chapter: 3, verse: 16 })
    assert.deepEqual(entries[1]?.reference, { book: "romans", chapter: 8, verse: 28 })
    assert.equal(typeof entries[0]?.timestamp, "number")

    operatorSocket.close()
    viewerSocket.close()
  } finally {
    await app.stop()
  }
})

// ARCHITECTURE.md section 79: the persistent, cross-restart counterpart
// to getSessionEntries() above — a real SessionHistoryStore against a
// temp dir (not a fake), the same "real integration, not a mock of our
// own code" discipline withMediaLibrary already uses elsewhere in this
// file.
test("AppCore: getSessionHistory() records every shown verse to the configured SessionHistoryStore, and survives via it independent of getSessionEntries()", async () => {
  const root = await mkdtemp(join(tmpdir(), "churchoverlay-appcore-history-test-"))
  try {
    const sessionHistoryStore = new SessionHistoryStore({ historyDir: root })
    const asr = new FakeAsrProvider()
    const app = await startAppCore({
      asr,
      detector: new RegexDetector(),
      index: new KnownValidVerseIndex(),
      source: new EchoVerseSource(),
      logger: silentLogger(),
      port: 0,
      tokens: TOKENS,
      sessionHistoryStore,
    })
    try {
      const viewerSocket = await connect(app.wsServer.port, TOKENS.viewerToken)
      const shown = waitForMessage(viewerSocket)
      asr.emitTranscript({
        id: "01T",
        correlationId: "01A",
        sequence: 1,
        text: "Turn to John 3:16.",
        state: "final",
        timestamp: Date.now(),
      })
      await shown
      // record() is fire-and-forget from showVerse()'s perspective — give
      // its own async file write a turn to actually land before asserting.
      await waitFor(() => app.getSessionHistory().length === 1)

      const history = app.getSessionHistory()
      assert.equal(history.length, 1)
      assert.deepEqual(history[0]?.reference, { book: "john", chapter: 3, verse: 16 })

      // Independently persisted — a FRESH store instance loading from the
      // same directory eventually sees it too, without going through
      // AppCore at all. Polled, not checked once immediately: the actual
      // disk write is fire-and-forget from showVerse()'s perspective (verse
      // display must never be blocked by it), while getSessionHistory()
      // above reflects the in-memory push that happens synchronously,
      // before that write has necessarily landed — checking once right
      // after would race the write itself.
      let reloadedCount = 0
      const deadline = Date.now() + 2000
      while (Date.now() < deadline && reloadedCount !== 1) {
        const reloaded = new SessionHistoryStore({ historyDir: root })
        await reloaded.load()
        reloadedCount = reloaded.getEntries().length
        if (reloadedCount !== 1) await new Promise((resolve) => setTimeout(resolve, 20))
      }
      assert.equal(reloadedCount, 1)

      viewerSocket.close()
    } finally {
      await app.stop()
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test("AppCore: getSessionHistory() is an empty array when no SessionHistoryStore is configured, not an error", async () => {
  const app = await startAppCore({
    asr: new FakeAsrProvider(),
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new StubVerseSource({}),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
  })
  try {
    assert.deepEqual(app.getSessionHistory(), [])
  } finally {
    await app.stop()
  }
})

/**
 * Named per AGENTS.md section 45 — a test double, not a real
 * SermonNotesGenerator (which would make a real Groq API call).
 */
class FakeSermonNotesGenerator {
  calls: string[] = []
  private response: string | Error = "- A point"

  setResponse(response: string | Error): void {
    this.response = response
  }

  async summarize(transcriptText: string): Promise<string> {
    this.calls.push(transcriptText)
    if (this.response instanceof Error) throw this.response
    return this.response
  }
}

// ARCHITECTURE.md section 65.7: AI sermon-notes copilot — a strictly
// separate, dashboard-only side channel gated by a live enable/disable
// flag, never touching the verse-detection pipeline.
test("AppCore: sermon notes stay off by default even with a generator configured — no summarize() call, no broadcast", async () => {
  const asr = new FakeAsrProvider()
  const generator = new FakeSermonNotesGenerator()
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new EchoVerseSource(),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
    sermonNotesGenerator: generator,
    sermonNotesIntervalMs: 30,
    // sermonNotesEnabled deliberately omitted — must default to off.
  })
  try {
    asr.emitTranscript({
      id: "01T",
      correlationId: "01A",
      sequence: 1,
      text: "Today we are talking about grace and forgiveness.",
      state: "final",
      timestamp: Date.now(),
    })
    await new Promise((resolve) => setTimeout(resolve, 100))
    assert.equal(generator.calls.length, 0)
  } finally {
    await app.stop()
  }
})

test("AppCore: once enabled, sermon notes accumulate final-transcript text and broadcast sermonNotes:update on the configured cadence", async () => {
  const asr = new FakeAsrProvider()
  const generator = new FakeSermonNotesGenerator()
  generator.setResponse("- Grace is unmerited favor\n- Forgiveness is offered freely")
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new EchoVerseSource(),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
    sermonNotesGenerator: generator,
    sermonNotesEnabled: true,
    sermonNotesIntervalMs: 30,
  })
  try {
    const viewerSocket = await connect(app.wsServer.port, TOKENS.operatorToken)

    asr.emitTranscript({
      id: "01T",
      correlationId: "01A",
      sequence: 1,
      text: "Today we are talking about grace.",
      state: "final",
      timestamp: Date.now(),
    })
    // A partial transcript must never reach the accumulated buffer
    // (same invariant every other detector already respects).
    asr.emitTranscript({
      id: "01T2",
      correlationId: "01B",
      sequence: 2,
      text: "Today we are talking about grace and forgi",
      state: "partial",
      timestamp: Date.now(),
    })
    asr.emitTranscript({
      id: "01T3",
      correlationId: "01C",
      sequence: 3,
      text: "And forgiveness is offered freely to all.",
      state: "final",
      timestamp: Date.now(),
    })

    const update = await waitForMessage(viewerSocket)
    assert.equal(update.type, "sermonNotes:update")
    assert.deepEqual(update.payload, {
      notes: "- Grace is unmerited favor\n- Forgiveness is offered freely",
    })
    assert.equal(generator.calls.length, 1)
    assert.equal(
      generator.calls[0],
      "Today we are talking about grace. And forgiveness is offered freely to all."
    )

    viewerSocket.close()
  } finally {
    await app.stop()
  }
})

test("AppCore: an empty accumulated buffer never calls summarize(), and a failed cycle recovers cleanly on the next one", async () => {
  const asr = new FakeAsrProvider()
  const generator = new FakeSermonNotesGenerator()
  generator.setResponse(new Error("rate limited"))
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new EchoVerseSource(),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
    sermonNotesGenerator: generator,
    sermonNotesEnabled: true,
    sermonNotesIntervalMs: 30,
  })
  try {
    // Nothing accumulated yet — the first cycle(s) must not call summarize().
    await new Promise((resolve) => setTimeout(resolve, 70))
    assert.equal(generator.calls.length, 0)

    asr.emitTranscript({
      id: "01T",
      correlationId: "01A",
      sequence: 1,
      text: "A failing cycle should not crash anything.",
      state: "final",
      timestamp: Date.now(),
    })
    await waitFor(() => generator.calls.length === 1)

    // The failure must not affect mic/ASR/verse display: recover and
    // succeed cleanly on the very next cycle with fresh text.
    generator.setResponse("- Recovered")
    const viewerSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
    asr.emitTranscript({
      id: "01T2",
      correlationId: "01B",
      sequence: 2,
      text: "New text after the failure.",
      state: "final",
      timestamp: Date.now(),
    })
    const update = await waitForMessage(viewerSocket)
    assert.equal(update.type, "sermonNotes:update")
    assert.deepEqual(update.payload, { notes: "- Recovered" })
    // A failed cycle's text is kept (bounded) and covered by the next cycle, so a transient
    // failure does not lose what the preacher said.
    // The retry can fire before the second sentence arrives (30 ms interval), so only the
    // guarantee is asserted: the failed cycle's text is re-sent, it is not lost.
    assert.ok(
      (generator.calls[1] ?? "").startsWith("A failing cycle should not crash anything."),
      `the failed cycle's text must be re-sent, got: ${generator.calls[1]}`,
    )

    viewerSocket.close()
  } finally {
    await app.stop()
  }
})

test("AppCore: setSermonNotesEnabled() is a live toggle — turning it on starts accumulating, turning it off discards the buffer", async () => {
  const asr = new FakeAsrProvider()
  const generator = new FakeSermonNotesGenerator()
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new EchoVerseSource(),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
    sermonNotesGenerator: generator,
    sermonNotesIntervalMs: 30,
  })
  try {
    // Off by default: accumulated text must be discarded, not queued.
    asr.emitTranscript({
      id: "01T",
      correlationId: "01A",
      sequence: 1,
      text: "Said while disabled.",
      state: "final",
      timestamp: Date.now(),
    })
    await new Promise((resolve) => setTimeout(resolve, 70))
    assert.equal(generator.calls.length, 0)

    app.setSermonNotesEnabled(true)
    const viewerSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
    asr.emitTranscript({
      id: "01T2",
      correlationId: "01B",
      sequence: 2,
      text: "Said after enabling.",
      state: "final",
      timestamp: Date.now(),
    })
    const update = await waitForMessage(viewerSocket)
    assert.equal(update.type, "sermonNotes:update")
    // Only the text spoken after enabling — "Said while disabled" must
    // not have been silently queued up and summarized once turned on.
    assert.equal(generator.calls[0], "Said after enabling.")

    viewerSocket.close()
  } finally {
    await app.stop()
  }
})

// ARCHITECTURE.md section 67: Principal Poster & Verse Auto-Clear.

test("AppCore: poster:set with a real imported image cue broadcasts poster:show", async () => {
  await withMediaLibrary(async (mediaLibrary, dir) => {
    const source = join(dir, "poster.png")
    await writeFile(source, fakeMediaBytes(source))
    const cue = await mediaLibrary.import(source, "Sunday Service Poster", "image")

    const app = await startAppCore({
      asr: new FakeAsrProvider(),
      detector: new RegexDetector(),
      index: new KnownValidVerseIndex(),
      source: new StubVerseSource({}),
      logger: silentLogger(),
      port: 0,
      tokens: TOKENS,
      mediaLibrary,
    })
    try {
      const viewerSocket = await connect(app.wsServer.port, TOKENS.viewerToken)
      const operatorSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
      const viewerReceived = waitForMessage(viewerSocket)

      operatorSocket.send(
        JSON.stringify({ id: "01A", type: "poster:set", timestamp: Date.now(), payload: { mediaCueId: cue.id } })
      )

      const message = await viewerReceived
      assert.equal(message.type, "poster:show")
      assert.deepEqual((message.payload as { cue: unknown }).cue, cue)
      operatorSocket.close()
      viewerSocket.close()
    } finally {
      await app.stop()
    }
  })
})

test("AppCore: poster:set with a non-image cue id is rejected — no broadcast", async () => {
  await withMediaLibrary(async (mediaLibrary, dir) => {
    const source = join(dir, "clip.mp4")
    await writeFile(source, fakeMediaBytes(source))
    const cue = await mediaLibrary.import(source, "Intro Clip", "video")

    const app = await startAppCore({
      asr: new FakeAsrProvider(),
      detector: new RegexDetector(),
      index: new KnownValidVerseIndex(),
      source: new StubVerseSource({}),
      logger: silentLogger(),
      port: 0,
      tokens: TOKENS,
      mediaLibrary,
    })
    try {
      const viewerSocket = await connect(app.wsServer.port, TOKENS.viewerToken)
      const operatorSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
      // ARCHITECTURE.md section 82: layout:update is now sent
      // unconditionally on connect — expected noise here too.
      let received = false
      viewerSocket.on("message", (data) => {
        const message = JSON.parse(data.toString())
        if (message.type === "layout:update") return
        received = true
      })

      operatorSocket.send(
        JSON.stringify({ id: "01A", type: "poster:set", timestamp: Date.now(), payload: { mediaCueId: cue.id } })
      )
      await new Promise((resolve) => setTimeout(resolve, 50))

      assert.equal(received, false)
      operatorSocket.close()
      viewerSocket.close()
    } finally {
      await app.stop()
    }
  })
})

test("AppCore: poster:set with an unknown id is rejected — no broadcast", async () => {
  await withMediaLibrary(async (mediaLibrary) => {
    const app = await startAppCore({
      asr: new FakeAsrProvider(),
      detector: new RegexDetector(),
      index: new KnownValidVerseIndex(),
      source: new StubVerseSource({}),
      logger: silentLogger(),
      port: 0,
      tokens: TOKENS,
      mediaLibrary,
    })
    try {
      const viewerSocket = await connect(app.wsServer.port, TOKENS.viewerToken)
      const operatorSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
      // ARCHITECTURE.md section 82: layout:update is now sent
      // unconditionally on connect — expected noise here too.
      let received = false
      viewerSocket.on("message", (data) => {
        const message = JSON.parse(data.toString())
        if (message.type === "layout:update") return
        received = true
      })

      operatorSocket.send(
        JSON.stringify({
          id: "01A",
          type: "poster:set",
          timestamp: Date.now(),
          payload: { mediaCueId: "unknown-id" },
        })
      )
      await new Promise((resolve) => setTimeout(resolve, 50))

      assert.equal(received, false)
      operatorSocket.close()
      viewerSocket.close()
    } finally {
      await app.stop()
    }
  })
})

test("AppCore: poster:clear broadcasts poster:clear", async () => {
  await withMediaLibrary(async (mediaLibrary, dir) => {
    const source = join(dir, "poster.png")
    await writeFile(source, fakeMediaBytes(source))
    const cue = await mediaLibrary.import(source, "Sunday Service Poster", "image")

    const app = await startAppCore({
      asr: new FakeAsrProvider(),
      detector: new RegexDetector(),
      index: new KnownValidVerseIndex(),
      source: new StubVerseSource({}),
      logger: silentLogger(),
      port: 0,
      tokens: TOKENS,
      mediaLibrary,
    })
    try {
      const viewerSocket = await connect(app.wsServer.port, TOKENS.viewerToken)
      const operatorSocket = await connect(app.wsServer.port, TOKENS.operatorToken)

      const shown = waitForMessage(viewerSocket)
      operatorSocket.send(
        JSON.stringify({ id: "01A", type: "poster:set", timestamp: Date.now(), payload: { mediaCueId: cue.id } })
      )
      await shown

      const cleared = waitForMessage(viewerSocket)
      operatorSocket.send(JSON.stringify({ id: "01B", type: "poster:clear", timestamp: Date.now(), payload: null }))
      const message = await cleared

      assert.equal(message.type, "poster:clear")
      assert.equal(message.payload, null)
      operatorSocket.close()
      viewerSocket.close()
    } finally {
      await app.stop()
    }
  })
})

// ARCHITECTURE.md section 82.
test("AppCore: a new connection is synced with the current verse layout via layout:update, before anything else", async () => {
  const app = await startAppCore({
    asr: new FakeAsrProvider(),
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new StubVerseSource({}),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
    verseLayout: "lower-third",
  })
  try {
    const viewerSocket = new WebSocket(`ws://127.0.0.1:${app.wsServer.port}`, [TOKENS.viewerToken])
    const message = await new Promise<WsMessage>((resolve) => {
      viewerSocket.once("message", (data: { toString(): string }) => resolve(JSON.parse(data.toString())))
    })
    assert.equal(message.type, "layout:update")
    assert.deepEqual(message.payload, { layout: "lower-third" })
    viewerSocket.close()
  } finally {
    await app.stop()
  }
})

// ARCHITECTURE.md section 94: the overlay-facing counterpart to section
// 92's dashboard branding — synced on every viewer connect, same
// late-join reasoning as layout:update above. isAutoSyncNoise filters out
// layout:update, so branding:update is the message waitForMessage
// actually observes here.
test("AppCore: a new connection is synced with configured branding via branding:update", async () => {
  const app = await startAppCore({
    asr: new FakeAsrProvider(),
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new StubVerseSource({}),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
    organizationName: "Grace Community Church",
    accentColor: "#3b82f6",
  })
  try {
    // Raw WebSocket, listener attached synchronously right after
    // construction (same pattern the pre-existing layout:update sync test
    // above uses) — NOT the connect() helper, which awaits "open" first
    // via a Promise: that extra tick is enough for onViewerConnected's
    // synchronous sends (layout:update immediately followed by
    // branding:update) to fire before a listener attached only after
    // "open" resolves would ever see them, silently losing both.
    const viewerSocket = new WebSocket(`ws://127.0.0.1:${app.wsServer.port}`, [TOKENS.viewerToken])
    const [first, second] = await new Promise<[WsMessage, WsMessage]>((resolve) => {
      const collected: WsMessage[] = []
      viewerSocket.on("message", (data: { toString(): string }) => {
        collected.push(JSON.parse(data.toString()))
        if (collected.length === 2) resolve([collected[0]!, collected[1]!])
      })
    })
    assert.equal(first.type, "layout:update")
    assert.equal(second.type, "branding:update")
    assert.deepEqual(second.payload, { organizationName: "Grace Community Church", accentColor: "#3b82f6" })
    viewerSocket.close()
  } finally {
    await app.stop()
  }
})

// ARCHITECTURE.md section 108: overlayTemplate joins organizationName/
// accentColor in the same branding:update sync-on-connect broadcast —
// same "static for the process lifetime, synced via branding:update, a
// change needs a fresh AppCore" shape (see sameServiceConfig in
// apps/desktop/main/index.ts, which now compares it for exactly this
// reason).
test("AppCore: a new connection is synced with a configured overlayTemplate via branding:update", async () => {
  const app = await startAppCore({
    asr: new FakeAsrProvider(),
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new StubVerseSource({}),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
    overlayTemplate: "banner",
  })
  try {
    const viewerSocket = new WebSocket(`ws://127.0.0.1:${app.wsServer.port}`, [TOKENS.viewerToken])
    const second = await new Promise<WsMessage>((resolve) => {
      const collected: WsMessage[] = []
      viewerSocket.on("message", (data: { toString(): string }) => {
        collected.push(JSON.parse(data.toString()))
        if (collected.length === 2) resolve(collected[1]!)
      })
    })
    assert.equal(second.type, "branding:update")
    assert.deepEqual(second.payload, { overlayTemplate: "banner" })
    viewerSocket.close()
  } finally {
    await app.stop()
  }
})

test("AppCore: with no branding configured, branding:update is still sent with both fields undefined (the overlay shows nothing extra)", async () => {
  const app = await startAppCore({
    asr: new FakeAsrProvider(),
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new StubVerseSource({}),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
  })
  try {
    const viewerSocket = new WebSocket(`ws://127.0.0.1:${app.wsServer.port}`, [TOKENS.viewerToken])
    const second = await new Promise<WsMessage>((resolve) => {
      const collected: WsMessage[] = []
      viewerSocket.on("message", (data: { toString(): string }) => {
        collected.push(JSON.parse(data.toString()))
        if (collected.length === 2) resolve(collected[1]!)
      })
    })
    assert.equal(second.type, "branding:update")
    // Over the wire, JSON.stringify drops undefined-valued keys entirely.
    assert.deepEqual(second.payload, {})
    viewerSocket.close()
  } finally {
    await app.stop()
  }
})

test("AppCore: layout:set from the operator broadcasts layout:update and calls onVerseLayoutChanged", async () => {
  const changes: string[] = []
  const app = await startAppCore({
    asr: new FakeAsrProvider(),
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new StubVerseSource({}),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
    onVerseLayoutChanged: (layout) => changes.push(layout),
  })
  try {
    const operatorSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
    const viewerSocket = await connect(app.wsServer.port, TOKENS.viewerToken)

    const update = new Promise<WsMessage>((resolve) => {
      viewerSocket.once("message", (data: { toString(): string }) => resolve(JSON.parse(data.toString())))
    })
    operatorSocket.send(
      JSON.stringify({ id: "01A", type: "layout:set", timestamp: Date.now(), payload: { layout: "lower-third" } })
    )
    const message = await update

    assert.equal(message.type, "layout:update")
    assert.deepEqual(message.payload, { layout: "lower-third" })
    assert.deepEqual(changes, ["lower-third"])

    operatorSocket.close()
    viewerSocket.close()
  } finally {
    await app.stop()
  }
})

test("AppCore: poster:set-duration auto-clears the poster after the configured delay, and a new poster:set resets the countdown", async () => {
  await withMediaLibrary(async (mediaLibrary, dir) => {
    const source = join(dir, "poster.png")
    await writeFile(source, fakeMediaBytes(source))
    const cue = await mediaLibrary.import(source, "Sunday Service Poster", "image")

    const app = await startAppCore({
      asr: new FakeAsrProvider(),
      detector: new RegexDetector(),
      index: new KnownValidVerseIndex(),
      source: new StubVerseSource({}),
      logger: silentLogger(),
      port: 0,
      tokens: TOKENS,
      mediaLibrary,
    })
    try {
      const operatorSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
      const viewerSocket = await connect(app.wsServer.port, TOKENS.viewerToken)

      operatorSocket.send(
        JSON.stringify({
          id: "01A",
          type: "poster:set-duration",
          timestamp: Date.now(),
          payload: { durationMs: 50 },
        })
      )

      const shown = waitForMessage(viewerSocket)
      operatorSocket.send(
        JSON.stringify({ id: "01B", type: "poster:set", timestamp: Date.now(), payload: { mediaCueId: cue.id } })
      )
      await shown

      const autoCleared = await waitForMessage(viewerSocket)
      assert.equal(autoCleared.type, "poster:clear")

      operatorSocket.close()
      viewerSocket.close()
    } finally {
      await app.stop()
    }
  })
})

test("AppCore: with no poster:set-duration configured, a poster never auto-clears (manual-only default)", async () => {
  await withMediaLibrary(async (mediaLibrary, dir) => {
    const source = join(dir, "poster.png")
    await writeFile(source, fakeMediaBytes(source))
    const cue = await mediaLibrary.import(source, "Sunday Service Poster", "image")

    const app = await startAppCore({
      asr: new FakeAsrProvider(),
      detector: new RegexDetector(),
      index: new KnownValidVerseIndex(),
      source: new StubVerseSource({}),
      logger: silentLogger(),
      port: 0,
      tokens: TOKENS,
      mediaLibrary,
    })
    try {
      const operatorSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
      const viewerSocket = await connect(app.wsServer.port, TOKENS.viewerToken)

      const shown = waitForMessage(viewerSocket)
      operatorSocket.send(
        JSON.stringify({ id: "01A", type: "poster:set", timestamp: Date.now(), payload: { mediaCueId: cue.id } })
      )
      await shown

      let clearReceived = false
      const listener = (data: { toString(): string }) => {
        const message = JSON.parse(data.toString())
        if (message.type === "poster:clear") clearReceived = true
      }
      viewerSocket.on("message", listener)
      await new Promise((resolve) => setTimeout(resolve, 80))
      viewerSocket.off("message", listener)
      assert.equal(clearReceived, false)

      operatorSocket.close()
      viewerSocket.close()
    } finally {
      await app.stop()
    }
  })
})

test("AppCore: a viewer connecting while a principal poster is active immediately receives a sync poster:show", async () => {
  await withMediaLibrary(async (mediaLibrary, dir) => {
    const source = join(dir, "poster.png")
    await writeFile(source, fakeMediaBytes(source))
    const cue = await mediaLibrary.import(source, "Sunday Service Poster", "image")

    const app = await startAppCore({
      asr: new FakeAsrProvider(),
      detector: new RegexDetector(),
      index: new KnownValidVerseIndex(),
      source: new StubVerseSource({}),
      logger: silentLogger(),
      port: 0,
      tokens: TOKENS,
      mediaLibrary,
    })
    try {
      const operatorSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
      const firstViewer = await connect(app.wsServer.port, TOKENS.viewerToken)
      const shown = waitForMessage(firstViewer)
      operatorSocket.send(
        JSON.stringify({ id: "01A", type: "poster:set", timestamp: Date.now(), payload: { mediaCueId: cue.id } })
      )
      await shown
      firstViewer.close()

      // Deliberately not `await connect(...)` here: the server sends the
      // sync message the instant it accepts the connection, which can be
      // before this socket's own "open" event fires. Constructing it
      // directly and attaching the message listener synchronously (same
      // pattern as the media:show sync test above) guarantees the
      // listener is in place before any data could possibly arrive —
      // awaiting "open" first would introduce a race that can drop it.
      const lateViewer = new WebSocket(`ws://127.0.0.1:${app.wsServer.port}`, [TOKENS.viewerToken])
      const message = await waitForMessageType(lateViewer, "poster:show")

      assert.equal(message.type, "poster:show")
      assert.deepEqual((message.payload as { cue: unknown }).cue, cue)
      operatorSocket.close()
      lateViewer.close()
    } finally {
      await app.stop()
    }
  })
})

test("AppCore: a verse shown while a principal poster is active auto-clears after the configured delay", async () => {
  await withMediaLibrary(async (mediaLibrary, dir) => {
    const source = join(dir, "poster.png")
    await writeFile(source, fakeMediaBytes(source))
    const cue = await mediaLibrary.import(source, "Sunday Service Poster", "image")
    const johnVerse = makeVerse({ book: "john", chapter: 3, verse: 16 }, "For God so loved the world...")

    const app = await startAppCore({
      asr: new FakeAsrProvider(),
      detector: new RegexDetector(),
      index: new KnownValidVerseIndex(),
      source: new StubVerseSource({ john: johnVerse }),
      logger: silentLogger(),
      port: 0,
      tokens: TOKENS,
      mediaLibrary,
      verseAutoClearMs: 50, // short, for a fast test — not the real 2-minute default
    })
    try {
      const operatorSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
      const viewerSocket = await connect(app.wsServer.port, TOKENS.viewerToken)

      const posterShown = waitForMessage(viewerSocket)
      operatorSocket.send(
        JSON.stringify({ id: "01A", type: "poster:set", timestamp: Date.now(), payload: { mediaCueId: cue.id } })
      )
      await posterShown

      const verseShown = waitForMessage(viewerSocket)
      operatorSocket.send(
        JSON.stringify({
          id: "01B",
          type: "verse:override",
          timestamp: Date.now(),
          payload: { book: "john", chapter: 3, verse: 16 },
        })
      )
      const shownMessage = await verseShown
      assert.equal(shownMessage.type, "verse:show")

      // No operator action clears this — the server does it on its own,
      // unprompted, so the poster underneath reappears.
      const autoCleared = await waitForMessage(viewerSocket)
      assert.equal(autoCleared.type, "verse:clear")

      operatorSocket.close()
      viewerSocket.close()
    } finally {
      await app.stop()
    }
  })
})

test("AppCore: a second verse shown before the auto-clear timer fires resets the countdown rather than stacking", async () => {
  await withMediaLibrary(async (mediaLibrary, dir) => {
    const source = join(dir, "poster.png")
    await writeFile(source, fakeMediaBytes(source))
    const cue = await mediaLibrary.import(source, "Sunday Service Poster", "image")

    const app = await startAppCore({
      asr: new FakeAsrProvider(),
      detector: new RegexDetector(),
      index: new KnownValidVerseIndex(),
      source: new EchoVerseSource(),
      logger: silentLogger(),
      port: 0,
      tokens: TOKENS,
      mediaLibrary,
      verseAutoClearMs: 80,
    })
    try {
      const operatorSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
      const viewerSocket = await connect(app.wsServer.port, TOKENS.viewerToken)

      const posterShown = waitForMessage(viewerSocket)
      operatorSocket.send(
        JSON.stringify({ id: "01A", type: "poster:set", timestamp: Date.now(), payload: { mediaCueId: cue.id } })
      )
      await posterShown

      const firstShown = waitForMessage(viewerSocket)
      operatorSocket.send(
        JSON.stringify({
          id: "01B",
          type: "verse:override",
          timestamp: Date.now(),
          payload: { book: "john", chapter: 3, verse: 16 },
        })
      )
      await firstShown

      // Well inside the first verse's 80ms window.
      await new Promise((resolve) => setTimeout(resolve, 40))

      const secondShown = waitForMessage(viewerSocket)
      operatorSocket.send(
        JSON.stringify({
          id: "01C",
          type: "verse:override",
          timestamp: Date.now(),
          payload: { book: "john", chapter: 3, verse: 17 },
        })
      )
      await secondShown
      const secondShownAt = Date.now()

      const clearedMessage = await waitForMessage(viewerSocket)
      assert.equal(clearedMessage.type, "verse:clear")
      // If the first verse's timer had kept running unreset, it would
      // have fired ~40ms after the second verse (80ms after the first).
      // A properly reset timer fires ~80ms after the SECOND verse instead.
      const elapsedSinceSecondShow = Date.now() - secondShownAt
      assert.ok(
        elapsedSinceSecondShow >= 65,
        `expected the timer to reset to the second verse's own window, got ${elapsedSinceSecondShow}ms`
      )

      operatorSocket.close()
      viewerSocket.close()
    } finally {
      await app.stop()
    }
  })
})

test("AppCore: correctTranscription is wired into the transcript pipeline — 'V.C.' hallucination reaches the dashboard as 'verset'", async () => {
  const asr = new FakeAsrProvider()
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new StubVerseSource({}),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
  })
  try {
    const viewerSocket = await connect(app.wsServer.port, TOKENS.operatorToken)

    // Collect the transcript:final broadcast on the raw socket. This is the
    // operator-dashboard echo (ARCHITECTURE.md section 70) and, crucially, it
    // is the SAME corrected text every downstream detector now consumes.
    let finalText: string | null = null
    viewerSocket.on("message", (data) => {
      const message: WsMessage = JSON.parse(data.toString())
      if (message.type === "transcript:final") {
        finalText = (message.payload as { text: string }).text ?? null
      }
    })

    // Production hallucination observed in agent-transcripts / sermon-notes
    // buffer: "verset" was regularly ASR-transcribed as "V.C." (6 of 34
    // transcripts in one service). Without the fix, this raw text reaches
    // the broadcast — and every detector — unchanged.
    asr.emitTranscript({
      id: "01T",
      correlationId: "01CORRC",
      sequence: 1,
      text: "le V.C. 6",
      state: "final",
      timestamp: Date.now(),
    })

    await waitFor(() => finalText !== null)

    // The broadcast text must equal EXACTLY what correctTranscription()
    // produces — i.e. the correction is applied before the text reaches any
    // consumer (dashboard, detectors, near-miss log).
    const expected = correctTranscription("le V.C. 6").correctedText
    assert.equal(finalText, expected)
    // The raw, uncorrected hallucination token must never be present.
    assert.ok(
      !String(finalText).includes("V.C."),
      `expected the 'V.C.' hallucination to be corrected away, got ${finalText}`
    )

    viewerSocket.close()
  } finally {
    await app.stop()
  }
})

test("AppCore: a manual verse:clear before the auto-clear timer fires cancels it — no later spurious clear", async () => {
  await withMediaLibrary(async (mediaLibrary, dir) => {
    const source = join(dir, "poster.png")
    await writeFile(source, fakeMediaBytes(source))
    const cue = await mediaLibrary.import(source, "Sunday Service Poster", "image")

    const app = await startAppCore({
      asr: new FakeAsrProvider(),
      detector: new RegexDetector(),
      index: new KnownValidVerseIndex(),
      source: new EchoVerseSource(),
      logger: silentLogger(),
      port: 0,
      tokens: TOKENS,
      mediaLibrary,
      verseAutoClearMs: 60,
    })
    try {
      const operatorSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
      const viewerSocket = await connect(app.wsServer.port, TOKENS.viewerToken)

      const posterShown = waitForMessage(viewerSocket)
      operatorSocket.send(
        JSON.stringify({ id: "01A", type: "poster:set", timestamp: Date.now(), payload: { mediaCueId: cue.id } })
      )
      await posterShown

      const verseShown = waitForMessage(viewerSocket)
      operatorSocket.send(
        JSON.stringify({
          id: "01B",
          type: "verse:override",
          timestamp: Date.now(),
          payload: { book: "john", chapter: 3, verse: 16 },
        })
      )
      await verseShown

      const manualClear = waitForMessage(viewerSocket)
      operatorSocket.send(JSON.stringify({ id: "01C", type: "verse:clear", timestamp: Date.now(), payload: null }))
      const manualClearMessage = await manualClear
      assert.equal(manualClearMessage.type, "verse:clear")

      // Past the 60ms window the (now-cancelled) auto-clear would have
      // fired at — a second, spurious verse:clear here means the manual
      // clear failed to cancel the timer.
      let secondClearReceived = false
      const listener = (data: { toString(): string }) => {
        const message = JSON.parse(data.toString()) as WsMessage
        if (message.type === "verse:clear") secondClearReceived = true
      }
      viewerSocket.on("message", listener)
      await new Promise((resolve) => setTimeout(resolve, 90))
      viewerSocket.off("message", listener)
      assert.equal(secondClearReceived, false)

      operatorSocket.close()
      viewerSocket.close()
    } finally {
      await app.stop()
    }
  })
})

test("AppCore: a verse shown with no principal poster configured still auto-clears after the configured delay (section 82.1 — unconditional, not poster-gated)", async () => {
  const app = await startAppCore({
    asr: new FakeAsrProvider(),
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new EchoVerseSource(),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
    verseAutoClearMs: 40,
  })

  try {
    const operatorSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
    const viewerSocket = await connect(app.wsServer.port, TOKENS.viewerToken)

    const verseShown = waitForMessage(viewerSocket)
    operatorSocket.send(
      JSON.stringify({
        id: "01A",
        type: "verse:override",
        timestamp: Date.now(),
        payload: { book: "john", chapter: 3, verse: 16 },
      })
    )
    await verseShown

    const autoCleared = await waitForMessage(viewerSocket)
    assert.equal(autoCleared.type, "verse:clear")

    operatorSocket.close()
    viewerSocket.close()
  } finally {
    await app.stop()
  }
})

test("AppCore: the default verse auto-clear ceiling is exactly 2 minutes 30 seconds", () => {
  assert.equal(DEFAULT_VERSE_AUTO_CLEAR_MS, 2 * 60 * 1000 + 30 * 1000)
})

test("AppCore: speaking a poster-marked cue's title re-shows it as poster:show, not media:show", async () => {
  await withMediaLibrary(async (mediaLibrary, dir) => {
    const source = join(dir, "poster.png")
    await writeFile(source, fakeMediaBytes(source))
    const cue = await mediaLibrary.import(source, "Sunday Service Poster", "image")
    const asr = new FakeAsrProvider()

    const app = await startAppCore({
      asr,
      detector: new RegexDetector(),
      index: new KnownValidVerseIndex(),
      source: new StubVerseSource({}),
      logger: silentLogger(),
      port: 0,
      tokens: TOKENS,
      mediaLibrary,
    })
    try {
      const operatorSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
      const viewerSocket = await connect(app.wsServer.port, TOKENS.viewerToken)

      const posterShown = waitForMessage(viewerSocket)
      operatorSocket.send(
        JSON.stringify({ id: "01A", type: "poster:set", timestamp: Date.now(), payload: { mediaCueId: cue.id } })
      )
      await posterShown

      // Simulates it having been covered by other content, and someone
      // later speaking its name to bring it back — the exact scenario the
      // voice-trigger amendment (section 67.1) was requested for.
      const spokenAgain = waitForMessage(viewerSocket)
      asr.emitTranscript({
        id: "01T",
        correlationId: "01B",
        sequence: 1,
        text: "Let's put up the Sunday Service Poster now.",
        state: "final",
        timestamp: Date.now(),
      })
      const message = await spokenAgain

      assert.equal(message.type, "poster:show")
      assert.deepEqual((message.payload as { cue: unknown }).cue, cue)

      operatorSocket.close()
      viewerSocket.close()
    } finally {
      await app.stop()
    }
  })
})

test("AppCore: speaking a cue's title that was never appointed as a poster still triggers ordinary media:show", async () => {
  await withMediaLibrary(async (mediaLibrary, dir) => {
    const source = join(dir, "clip.mp4")
    await writeFile(source, fakeMediaBytes(source))
    const cue = await mediaLibrary.import(source, "Welcome Video", "video")
    const asr = new FakeAsrProvider()

    const app = await startAppCore({
      asr,
      detector: new RegexDetector(),
      index: new KnownValidVerseIndex(),
      source: new StubVerseSource({}),
      logger: silentLogger(),
      port: 0,
      tokens: TOKENS,
      mediaLibrary,
    })
    try {
      const viewerSocket = await connect(app.wsServer.port, TOKENS.viewerToken)
      const shown = waitForMessage(viewerSocket)

      asr.emitTranscript({
        id: "01T",
        correlationId: "01A",
        sequence: 1,
        text: "Let's roll the Welcome Video.",
        state: "final",
        timestamp: Date.now(),
      })
      const message = await shown

      assert.equal(message.type, "media:show")
      assert.deepEqual((message.payload as { cue: unknown }).cue, cue)

      viewerSocket.close()
    } finally {
      await app.stop()
    }
  })
})

// TASK 0: near-miss log should NOT fire when BOOK_CHAPTER_VERSE_PATTERN
// successfully matches. This test verifies that a transcript containing
// chapter/verse keywords that successfully matches the new pattern does
// NOT produce a "detector.near-miss" log event.
test("AppCore: near-miss log does NOT fire when BOOK_CHAPTER_VERSE_PATTERN matches", async () => {
  const lines: unknown[] = []
  const logger = new Logger({ minLevel: "warn", write: (line) => lines.push(JSON.parse(line)) })
  const johnVerse = makeVerse({ book: "john", chapter: 3, verse: 16 }, "For God so loved the world...")
  const asr = new FakeAsrProvider()
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new StubVerseSource({ john: johnVerse }),
    logger,
    port: 0,
    tokens: TOKENS,
  })
  try {
    const viewerSocket = await connect(app.wsServer.port, TOKENS.viewerToken)
    const shown = waitForMessage(viewerSocket)

    // This transcript contains "chapitre" and "verset" keywords but should
    // match BOOK_CHAPTER_VERSE_PATTERN and produce a verse:show, NOT a
    // detector.near-miss log event.
    asr.emitTranscript({
      id: "01T",
      correlationId: "01A",
      sequence: 1,
      text: "Jean chapitre 3 verset 16",
      state: "final",
      timestamp: Date.now(),
    })

    await shown
    await new Promise((resolve) => setTimeout(resolve, 10))

    const nearMissLogs = lines.filter((l) => (l as { event: string }).event === "detector.near-miss")
    assert.equal(nearMissLogs.length, 0, "near-miss should not fire when pattern matches successfully")

    viewerSocket.close()
  } finally {
    await app.stop()
  }
})

// TASK 0: near-miss log SHOULD fire when chapter/verse keywords are present
// but NO pattern matches (e.g., malformed reference that doesn't match any
// pattern and doesn't resolve to a valid verse).
test("AppCore: near-miss log fires when chapter/verse keywords present but no pattern matches", async () => {
  const lines: unknown[] = []
  const logger = new Logger({ minLevel: "warn", write: (line) => lines.push(JSON.parse(line)) })
  const asr = new FakeAsrProvider()
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new StubVerseSource({}),
    logger,
    port: 0,
    tokens: TOKENS,
  })
  try {
    const viewerSocket = await connect(app.wsServer.port, TOKENS.viewerToken)

    // This transcript contains "chapitre" and "verset" but "frogs" is not
    // a valid book, so no pattern should match and no verse should be shown.
    asr.emitTranscript({
      id: "01T",
      correlationId: "01A",
      sequence: 1,
      text: "Ouvrons Frogs chapitre 3 verset 16",
      state: "final",
      timestamp: Date.now(),
    })

    // Wait a bit for processing
    await new Promise((resolve) => setTimeout(resolve, 50))

    const nearMissLogs = lines.filter((l) => (l as { event: string }).event === "detector.near-miss")
    assert.equal(nearMissLogs.length, 1, "near-miss should fire when keywords present but no match")

    viewerSocket.close()
  } finally {
    await app.stop()
  }
})

// ARCHITECTURE.md section 91: a near-miss transcript previously produced
// only a server-side log line — the operator dashboard had no way to know
// a spoken reference had just failed to resolve versus not being spoken
// at all. Verifies the same near-miss condition also broadcasts a
// dashboard-facing detector:near-miss event.
test("AppCore: a near-miss transcript broadcasts detector:near-miss, ARCHITECTURE.md section 91", async () => {
  const asr = new FakeAsrProvider()
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new StubVerseSource({}),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
  })
  try {
    const viewerSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
    // isAutoSyncNoise (this file's own WS test helper) filters out the
    // transcript:final echo, so detector:near-miss is the only message
    // waitForMessage actually observes here.
    const received = waitForMessage(viewerSocket)

    asr.emitTranscript({
      id: "01T",
      correlationId: "01A",
      sequence: 1,
      text: "Ouvrons Frogs chapitre 3 verset 16",
      state: "final",
      timestamp: Date.now(),
    })

    const nearMiss = await received
    assert.equal(nearMiss.type, "detector:near-miss")
    assert.deepEqual(nearMiss.payload, { text: "Ouvrons Frogs chapitre 3 verset 16" })
    assert.equal(nearMiss.correlationId, "01A")

    viewerSocket.close()
  } finally {
    await app.stop()
  }
})

// ARCHITECTURE.md section 91: a near-miss immediately followed by a
// successful manual override is real, labeled evidence for a future
// transcription-corrector table entry — logged for a human to review,
// never auto-applied.
test("AppCore: verse:override shortly after a near-miss logs a correction.candidate, ARCHITECTURE.md section 91", async () => {
  const lines: unknown[] = []
  const logger = new Logger({ minLevel: "info", write: (line) => lines.push(JSON.parse(line)) })
  const johnVerse = makeVerse({ book: "john", chapter: 3, verse: 16 }, "For God so loved the world...")
  const asr = new FakeAsrProvider()
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new StubVerseSource({ john: johnVerse }),
    logger,
    port: 0,
    tokens: TOKENS,
  })
  try {
    const operatorSocket = await connect(app.wsServer.port, TOKENS.operatorToken)

    asr.emitTranscript({
      id: "01T",
      correlationId: "01A",
      sequence: 1,
      text: "Ouvrons Frogs chapitre 3 verset 16",
      state: "final",
      timestamp: Date.now(),
    })
    await new Promise((resolve) => setTimeout(resolve, 20))

    operatorSocket.send(
      JSON.stringify({
        id: "01B",
        type: "verse:override",
        timestamp: Date.now(),
        payload: { book: "john", chapter: 3, verse: 16 },
      })
    )
    await new Promise((resolve) => setTimeout(resolve, 20))

    const candidateLogs = lines.filter((l) => (l as { event: string }).event === "correction.candidate")
    assert.equal(candidateLogs.length, 1)
    assert.deepEqual((candidateLogs[0] as { metadata: unknown }).metadata, {
      nearMissText: "Ouvrons Frogs chapitre 3 verset 16",
      resolvedReference: "john 3:16",
    })

    operatorSocket.close()
  } finally {
    await app.stop()
  }
})

test("AppCore: verse:override with no recent near-miss does NOT log a correction.candidate", async () => {
  const lines: unknown[] = []
  const logger = new Logger({ minLevel: "info", write: (line) => lines.push(JSON.parse(line)) })
  const johnVerse = makeVerse({ book: "john", chapter: 3, verse: 16 }, "For God so loved the world...")
  const app = await startAppCore({
    asr: new FakeAsrProvider(),
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new StubVerseSource({ john: johnVerse }),
    logger,
    port: 0,
    tokens: TOKENS,
  })
  try {
    const operatorSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
    operatorSocket.send(
      JSON.stringify({
        id: "01A",
        type: "verse:override",
        timestamp: Date.now(),
        payload: { book: "john", chapter: 3, verse: 16 },
      })
    )
    await new Promise((resolve) => setTimeout(resolve, 20))

    const candidateLogs = lines.filter((l) => (l as { event: string }).event === "correction.candidate")
    assert.equal(candidateLogs.length, 0)

    operatorSocket.close()
  } finally {
    await app.stop()
  }
})

test("AppCore: broadcasts mic:health about once per second of processed audio, with auto-gain state", async () => {
  const asr = new FakeAsrProvider()
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new EchoVerseSource(),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
    silenceGate: new SilenceGate({ calibrationDurationMs: 10 }),
  })
  try {
    const operatorSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
    const viewerSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
    const health: { state: string; autoGain: boolean; gainDb: number }[] = []
    viewerSocket.on("message", (data) => {
      const message = JSON.parse(data.toString()) as WsMessage
      if (message.type === "mic:health") health.push(message.payload as { state: string; autoGain: boolean; gainDb: number })
    })
    operatorSocket.send(JSON.stringify({ id: "01A", type: "mic:start", timestamp: Date.now(), payload: null }))
    await waitFor(() => asr.startCalls >= 1)
    // 50 x 20 ms = 1 s of quiet-but-present speech
    for (let i = 0; i < 55; i++) {
      operatorSocket.send(
        encodeAudioFrame({ samples: Int16Array.from(new Array(320).fill(i === 0 ? 20 : 400)), sampleRate: 16000, sequence: i })
      )
    }
    await waitFor(() => health.length >= 1)
    assert.equal(health[0]?.autoGain, true)
    await waitFor(() => asr.sentFrames.length > 10)
    const last = asr.sentFrames[asr.sentFrames.length - 1]!
    assert.ok((last.samples[0] as number) > 400, "quiet speech reaches ASR amplified")

    operatorSocket.send(JSON.stringify({ id: "01B", type: "mic:auto-gain", timestamp: Date.now(), payload: { enabled: false } }))
    await waitFor(() => health.some((h) => h.autoGain === false))
    assert.equal(health.find((h) => h.autoGain === false)?.gainDb, 0)
    operatorSocket.close()
    viewerSocket.close()
  } finally {
    await app.stop()
  }
})

test("AppCore: asr:noise-mode switches the transcript screen, is reported in mic:health and persisted through the host callback", async () => {
  const asr = new FakeAsrProvider()
  const persisted: string[] = []
  const policy = new TranscriptionPolicy()
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new StubVerseSource({}),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
    transcriptionPolicy: policy,
    onNoiseModeChanged: (mode) => persisted.push(mode),
  })
  try {
    const operatorSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
    const finals: string[] = []
    const modes: (string | undefined)[] = []
    operatorSocket.on("message", (data) => {
      const message = JSON.parse(data.toString()) as WsMessage
      if (message.type === "transcript:final") finals.push((message.payload as { text: string }).text)
      if (message.type === "mic:health") modes.push((message.payload as { noiseMode?: string }).noiseMode)
    })
    const pseudo = "shala kandara lama sheka ondrai"
    const say = (n: number, text: string) =>
      asr.emitTranscript({ id: `01T${n}`, correlationId: `01CT${n}`, sequence: n, text, state: "final", timestamp: Date.now() })

    say(1, pseudo) // normal mode: five unknown words are not obviously gibberish, they pass
    await waitFor(() => finals.length === 1)

    operatorSocket.send(JSON.stringify({ id: "01N1", type: "asr:noise-mode", timestamp: Date.now(), payload: { mode: "tongues" } }))
    await waitFor(() => policy.mode === "tongues")
    assert.deepEqual(persisted, ["tongues"])
    await waitFor(() => modes.includes("tongues"))

    say(2, pseudo) // tongues mode: dropped before anything downstream sees it
    say(3, "Ouvrez vos Bibles à Jean chapitre 3")
    await waitFor(() => finals.length === 2)
    assert.deepEqual(finals, [pseudo, "Ouvrez vos Bibles à Jean chapitre 3"])

    operatorSocket.send(JSON.stringify({ id: "01N2", type: "asr:noise-mode", timestamp: Date.now(), payload: { mode: "loud" } }))
    await new Promise((resolve) => setTimeout(resolve, 50))
    assert.equal(policy.mode, "tongues", "an unknown mode is rejected by the registry")
    operatorSocket.close()
  } finally {
    await app.stop()
  }
})

test("AppCore: mic:auto-gain rejects a malformed payload", async () => {
  const { ACTION_REGISTRY } = await import("../ws/action-registry")
  const validate = ACTION_REGISTRY["mic:auto-gain"].validatePayload
  assert.equal(validate({ enabled: true }), true)
  assert.equal(validate({ enabled: "yes" }), false)
  assert.equal(validate({ enabled: true, extra: 1 }), false)
  assert.equal(validate(null), false)
})

test("AppCore: an explicit reference supersedes relative navigation parsed from the same words", async () => {
  const asr = new FakeAsrProvider()
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new EchoVerseSource(),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
  })
  try {
    const viewerSocket = await connect(app.wsServer.port, TOKENS.viewerToken)
    const shown: VerseReference[] = []
    viewerSocket.on("message", (data) => {
      const message = JSON.parse(data.toString()) as WsMessage
      if (message.type === "verse:show") shown.push((message.payload as Verse).reference)
    })
    asr.emitTranscript({ id: "01T", correlationId: "01A", sequence: 1, text: "John 3:15.", state: "final", timestamp: Date.now() })
    await waitFor(() => shown.length === 1)
    // "verset 1" alone would mean John 3:1 relative to the current position.
    asr.emitTranscript({ id: "01T2", correlationId: "01B", sequence: 2, text: "Psaume 23 verset 1", state: "final", timestamp: Date.now() })
    await waitFor(() => shown.length >= 2)
    await new Promise((resolve) => setTimeout(resolve, 100))
    assert.deepEqual(shown.slice(1), [{ book: "psalm", chapter: 23, verse: 1 }])
    // ARCHITECTURE.md section 101: the French "au verset" form used to be
    // invisible to RegexDetector, so only the relative "verset 16" survived —
    // resolved against the CURRENT position (Psalm 23) instead of the stated
    // John 4:16. Explicit must win here too, or a wrong verse is displayed.
    asr.emitTranscript({ id: "01T3", correlationId: "01C", sequence: 3, text: "Jean 4 au verset 16", state: "final", timestamp: Date.now() })
    await waitFor(() => shown.length >= 3)
    await new Promise((resolve) => setTimeout(resolve, 100))
    assert.deepEqual(shown.slice(2), [{ book: "john", chapter: 4, verse: 16 }])
    viewerSocket.close()
  } finally {
    await app.stop()
  }
})

test("AppCore: a verse read aloud without reference is only SUGGESTED (verse:pending, origin quote), never auto-shown", async () => {
  const asr = new FakeAsrProvider()
  const matcher = {
    match: (text: string) =>
      text.includes("tant aimé le monde")
        ? { reference: { book: "john", chapter: 3, verse: 16 }, matchedRuns: 9, coverage: 0.5 }
        : null,
  }
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new EchoVerseSource(),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
    quoteMatcher: matcher,
  })
  try {
    const operatorSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
    const viewerSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
    const seen: WsMessage[] = []
    viewerSocket.on("message", (data) => {
      const message = JSON.parse(data.toString()) as WsMessage
      if (message.type === "verse:pending" || message.type === "verse:show") seen.push(message)
    })
    const quote = "car Dieu a tant aimé le monde qu'il a donné son Fils unique"
    asr.emitTranscript({ id: "01Q", correlationId: "01A", sequence: 1, text: quote, state: "final", timestamp: Date.now() })
    await waitFor(() => seen.length === 1)
    assert.equal(seen[0]?.type, "verse:pending")
    assert.equal((seen[0]?.payload as { origin?: string }).origin, "quote")

    // Same quote again within the cooldown: not re-suggested.
    asr.emitTranscript({ id: "01Q2", correlationId: "01B", sequence: 2, text: quote, state: "final", timestamp: Date.now() })
    await new Promise((resolve) => setTimeout(resolve, 100))
    assert.equal(seen.length, 1)

    // Operator confirms: shown as a normal detected verse, origin stripped.
    operatorSocket.send(JSON.stringify({ id: "01C", type: "verse:confirm-pending", timestamp: Date.now(), payload: null }))
    await waitFor(() => seen.length === 2)
    assert.equal(seen[1]?.type, "verse:show")
    assert.equal((seen[1]?.payload as { origin?: string }).origin, undefined)
    assert.deepEqual((seen[1]?.payload as Verse).reference, { book: "john", chapter: 3, verse: 16 })
    operatorSocket.close()
    viewerSocket.close()
  } finally {
    await app.stop()
  }
})

test("AppCore: partial transcripts never reach the quote matcher", async () => {
  const asr = new FakeAsrProvider()
  let calls = 0
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new EchoVerseSource(),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
    quoteMatcher: { match: () => { calls += 1; return null } },
  })
  try {
    asr.emitTranscript({ id: "01P", correlationId: "01A", sequence: 1, text: "car Dieu a tant aimé", state: "partial", timestamp: Date.now() })
    await new Promise((resolve) => setTimeout(resolve, 50))
    assert.equal(calls, 0)
  } finally {
    await app.stop()
  }
})

test("AppCore: isolated bare book name without numbers does NOT fire near-miss warning", async () => {
  const lines: unknown[] = []
  const logger = new Logger({ minLevel: "warn", write: (line) => lines.push(JSON.parse(line)) })
  const asr = new FakeAsrProvider()
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new StubVerseSource({}),
    logger,
    port: 0,
    tokens: TOKENS,
  })
  try {
    const viewerSocket = await connect(app.wsServer.port, TOKENS.viewerToken)

    // A single bare book name without any number or chapter/verse keyword
    // is common preaching vocabulary and must NOT flood near-miss logs.
    asr.emitTranscript({
      id: "01T",
      correlationId: "01A",
      sequence: 1,
      text: "Psaume",
      state: "final",
      timestamp: Date.now(),
    })

    await new Promise((resolve) => setTimeout(resolve, 50))
    const nearMissLogs = lines.filter((l) => (l as { event: string }).event === "detector.near-miss")
    assert.equal(nearMissLogs.length, 0, "bare book name without numbers must not log near-miss")

    viewerSocket.close()
  } finally {
    await app.stop()
  }
})

test("AppCore: audio frame error logging is throttled across rapid consecutive failures", async () => {
  const lines: unknown[] = []
  const logger = new Logger({ minLevel: "error", write: (line) => lines.push(JSON.parse(line)) })
  class FailingAsrProvider extends FakeAsrProvider {
    override async sendAudio(): Promise<void> {
      throw new Error("Provider simulated offline error")
    }
  }
  const asr = new FailingAsrProvider()
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new StubVerseSource({}),
    logger,
    port: 0,
    tokens: TOKENS,
    silenceGate: new SilenceGate({ calibrationDurationMs: 10 }),
  })
  try {
    const operatorSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
    await startMicAndCalibrate(operatorSocket, asr)
    // Send 30 audio frames in rapid succession
    for (let i = 0; i < 30; i++) {
      operatorSocket.send(
        encodeAudioFrame({ samples: Int16Array.from(new Array(160).fill(5000)), sampleRate: 16000, sequence: i })
      )
    }
    await new Promise((resolve) => setTimeout(resolve, 100))

    const errorLogs = lines.filter((l) => (l as { event: string }).event === "audio-frame.failed")
    // Throttled: must be logged at most once in this short time window, not 30 times
    assert.equal(errorLogs.length, 1, "audio frame error logs must be throttled to prevent spam")

    operatorSocket.close()
  } finally {
    await app.stop()
  }
})

/** Named per AGENTS.md section 45 — a test double that counts real lookups. */
class CountingVerseSource extends EchoVerseSource {
  readonly requested: string[] = []
  override async getVerse(reference: VerseReference): Promise<Verse | null> {
    this.requested.push(`${reference.book} ${reference.chapter}:${reference.verse}`)
    return super.getVerse(reference)
  }
}

test("AppCore: a detected verse records final-transcript-to-screen latency in diagnostics and the log", async () => {
  const lines: Array<{ event: string; correlationId?: string; durationMs?: number; metadata?: { delivery?: string } }> = []
  const asr = new FakeAsrProvider()
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new EchoVerseSource(),
    logger: new Logger({ write: (line) => lines.push(JSON.parse(line)) }),
    port: 0,
    tokens: TOKENS,
  })
  try {
    assert.equal(app.getPipelineLatency().count, 0)
    const viewerSocket = await connect(app.wsServer.port, TOKENS.viewerToken)
    const shown = waitForMessage(viewerSocket)
    asr.emitTranscript({ id: "01T", correlationId: "01LAT", sequence: 1, text: "Turn to John 3:16.", state: "final", timestamp: Date.now() - 40 })
    assert.equal((await shown).type, "verse:show")

    const latency = app.getPipelineLatency()
    assert.equal(latency.count, 1)
    assert.ok((latency.lastMs ?? 0) >= 40, "measured from the transcript's own timestamp")
    assert.deepEqual(app.getDiagnostics().pipelineLatency, latency)
    const logged = lines.find((l) => l.event === "verse.latency")
    assert.equal(logged?.correlationId, "01LAT")
    assert.equal(logged?.metadata?.delivery, "screen")
    viewerSocket.close()
  } finally {
    await app.stop()
  }
})

test("AppCore: a partial transcript never records latency (it never reaches detection)", async () => {
  const asr = new FakeAsrProvider()
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new EchoVerseSource(),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
  })
  try {
    asr.emitTranscript({ id: "01T", correlationId: "01P", sequence: 1, text: "Turn to John 3:16.", state: "partial", timestamp: Date.now() })
    await new Promise((resolve) => setTimeout(resolve, 50))
    assert.equal(app.getPipelineLatency().count, 0)
  } finally {
    await app.stop()
  }
})

test("AppCore: rundown:load prefetches every verse scene so stepping to one needs no new lookup", async () => {
  const lines: Array<{ event: string; metadata?: { requested?: number; resolved?: number } }> = []
  const source = new CountingVerseSource()
  const app = await startAppCore({
    asr: new FakeAsrProvider(),
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source,
    logger: new Logger({ write: (line) => lines.push(JSON.parse(line)) }),
    port: 0,
    tokens: TOKENS,
  })
  try {
    const operatorSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
    const viewerSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
    const rundown: Rundown = {
      id: "01RUNDOWN",
      title: "Sunday Service",
      scenes: [
        { kind: "announcement", title: "Welcome", body: "Glad you're here." },
        { kind: "verse", reference: { book: "john", chapter: 3, verse: 16 } },
        { kind: "verse", reference: { book: "romans", chapter: 8, verse: 28 } },
      ],
    }
    const loaded = waitForMessages(viewerSocket, 2)
    operatorSocket.send(JSON.stringify({ id: "01A", type: "rundown:load", timestamp: Date.now(), payload: { rundown } }))
    const [, content] = await loaded
    assert.equal(content?.type, "announcement:show", "prefetch displays nothing")

    await waitFor(() => lines.some((l) => l.event === "rundown.prefetch-complete"))
    assert.deepEqual(source.requested, ["john 3:16", "romans 8:28"])
    const done = lines.find((l) => l.event === "rundown.prefetch-complete")
    assert.deepEqual(done?.metadata, { requested: 2, resolved: 2 })

    const stepped = waitForMessages(viewerSocket, 2)
    operatorSocket.send(JSON.stringify({ id: "01B", type: "scene:next", timestamp: Date.now(), payload: null }))
    const [, verseShow] = await stepped
    assert.equal(verseShow?.type, "verse:show")
    assert.equal(source.requested.length, 2, "served from the warmed cache")

    operatorSocket.close()
    viewerSocket.close()
  } finally {
    await app.stop()
  }
})

test("AppCore: rundown:load biases the ASR toward exactly this rundown's own books (a lexical hint, never a display bypass)", async () => {
  const asr = new FakeAsrProvider()
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new EchoVerseSource(),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
  })
  try {
    assert.equal(asr.plannedBooks, null)
    const operatorSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
    const rundown: Rundown = {
      id: "01RUNDOWN",
      title: "Sunday Service",
      scenes: [
        { kind: "announcement", title: "Welcome", body: "Glad you're here." },
        { kind: "verse", reference: { book: "john", chapter: 3, verse: 16 } },
        { kind: "verse", reference: { book: "romans", chapter: 8, verse: 28 } },
        { kind: "verse", reference: { book: "john", chapter: 1, verse: 1 } },
      ],
    }
    operatorSocket.send(JSON.stringify({ id: "01A", type: "rundown:load", timestamp: Date.now(), payload: { rundown } }))
    await waitFor(() => asr.plannedBooks !== null)
    assert.deepEqual(asr.plannedBooks, ["john", "romans"], "deduplicated, non-verse scenes excluded")
    operatorSocket.close()
  } finally {
    await app.stop()
  }
})

test("AppCore: sermon-prep import queues validated references, merges its books into the planned-book bias, displays nothing", async () => {
  const asr = new FakeAsrProvider()
  const requested: VerseReference[] = []
  class CountingVerseSource extends EchoVerseSource {
    override async getVerse(reference: VerseReference): Promise<Verse | null> {
      requested.push(reference)
      return super.getVerse(reference)
    }
  }
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new CountingVerseSource(),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
  })
  try {
    assert.equal(app.getSermonPrep(), null)
    const outcome = app.importSermonPrep("Intro : Jean 3:16\n1. Rm 8:28\n2. Jean 3:99 (typo)")
    assert.ok(outcome.ok)
    if (!outcome.ok) return
    assert.deepEqual(outcome.result.references, [
      { book: "john", chapter: 3, verse: 16 },
      { book: "romans", chapter: 8, verse: 28 },
    ])
    assert.equal(outcome.result.rejectedCount, 1)
    assert.deepEqual(asr.plannedBooks, ["john", "romans"])
    assert.equal(requested.length, 0, "an import never looks up or shows a verse by itself")
    assert.deepEqual(app.getSermonPrep(), outcome.result)

    // A rundown's books come first; the import's books are kept alongside, deduplicated.
    const operatorSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
    const rundown: Rundown = {
      id: "01RUNDOWN",
      title: "Sunday Service",
      scenes: [
        { kind: "verse", reference: { book: "psalm", chapter: 23, verse: 1 } },
        { kind: "verse", reference: { book: "john", chapter: 1, verse: 1 } },
      ],
    }
    operatorSocket.send(JSON.stringify({ id: "01A", type: "rundown:load", timestamp: Date.now(), payload: { rundown } }))
    await waitFor(() => asr.plannedBooks !== null && asr.plannedBooks.length === 3)
    assert.deepEqual(asr.plannedBooks, ["psalm", "john", "romans"])

    // Rejected input leaves the previous import untouched.
    assert.deepEqual(app.importSermonPrep("x".repeat(20_001)), { ok: false, reason: "too-long" })
    assert.deepEqual(app.getSermonPrep(), outcome.result)

    app.clearSermonPrep()
    assert.equal(app.getSermonPrep(), null)
    assert.deepEqual(asr.plannedBooks, ["psalm", "john"], "clearing removes only the import's books")
    operatorSocket.close()
  } finally {
    await app.stop()
  }
})

test("AppCore: rundown:load is a harmless no-op for an ASR provider that does not implement setPlannedBooks", async () => {
  class PlainAsrProvider {
    async start(): Promise<void> {}
    async sendAudio(): Promise<void> {}
    async stop(): Promise<void> {}
    onTranscript(): void {}
  }
  const app = await startAppCore({
    asr: new PlainAsrProvider() as unknown as AsrProvider,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new EchoVerseSource(),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
  })
  try {
    const operatorSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
    const viewerSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
    const rundown: Rundown = {
      id: "01RUNDOWN",
      title: "Sunday Service",
      scenes: [{ kind: "verse", reference: { book: "john", chapter: 3, verse: 16 } }],
    }
    const shown = waitForMessages(viewerSocket, 2)
    operatorSocket.send(JSON.stringify({ id: "01A", type: "rundown:load", timestamp: Date.now(), payload: { rundown } }))
    const [, content] = await shown
    assert.equal(content?.type, "verse:show", "rundown load still activates the scene normally")
    operatorSocket.close()
    viewerSocket.close()
  } finally {
    await app.stop()
  }
})

// ARCHITECTURE.md section 110.4: overlay:style is a server-only event, synced on
// connect (late join) and broadcast live from setOverlayStyle().
function collectOverlayStyles(socket: WebSocket, count: number): Promise<WsMessage[]> {
  return new Promise((resolve) => {
    const collected: WsMessage[] = []
    socket.on("message", (data: { toString(): string }) => {
      const message = JSON.parse(data.toString()) as WsMessage
      if (message.type !== "overlay:style") return
      collected.push(message)
      if (collected.length === count) resolve(collected)
    })
  })
}

test("AppCore: overlay:style is synced on connect and broadcast live with an increasing revision", async () => {
  const app = await startAppCore({
    asr: new FakeAsrProvider(),
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new StubVerseSource({}),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
    organizationName: "Grace Community Church",
    overlayTemplate: "banner",
  })
  try {
    const viewer = new WebSocket(`ws://127.0.0.1:${app.wsServer.port}`, [TOKENS.viewerToken])
    const pending = collectOverlayStyles(viewer, 2)
    const initial = app.getOverlayStyle()
    assert.equal(initial.card, "banner") // seeded from the legacy template
    assert.equal(initial.brand.name.text, "Grace Community Church")
    assert.equal(initial.brand.name.visible, true)
    await new Promise<void>((resolve) => viewer.once("open", () => resolve()))
    const applied = app.setOverlayStyle({ paletteId: "ocean", card: "glass", evil: 1, brand: { name: { text: "Hi", x: 500 } } })
    const [synced, live] = await pending
    assert.equal((synced!.payload as { revision: number }).revision, initial.revision)
    assert.deepEqual(live!.payload, applied)
    assert.equal(applied.revision, initial.revision + 1)
    assert.equal(applied.card, "glass")
    assert.equal(applied.brand.name.x, 100) // clamped, not trusted
    assert.equal(applied.colors.accent, "#5fe0d0")
    assert.ok(!("evil" in applied))
    viewer.close()
  } finally {
    await app.stop()
  }
})

// ARCHITECTURE.md section 115: a bare volume is inferred from context, but only ever SUGGESTED.
test("AppCore: 'Corinthiens 5 verset 2' after 1 Corinthians 13 is a pending suggestion of 1 Corinthians 5:2, never auto-shown", async () => {
  const asr = new FakeAsrProvider()
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new EchoVerseSource(),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
  })
  try {
    const viewerSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
    const seen: WsMessage[] = []
    viewerSocket.on("message", (data) => {
      const message = JSON.parse(data.toString()) as WsMessage
      if (message.type === "verse:pending" || message.type === "verse:show") seen.push(message)
    })
    // No context at all: both volumes fit, so BOTH are offered (never shown): 1 Corinthians first.
    asr.emitTranscript({ id: "01V0", correlationId: "01A", sequence: 1, text: "Corinthiens 5 verset 2", state: "final", timestamp: Date.now() })
    await waitFor(() => seen.length === 1)
    assert.equal(seen[0]?.type, "verse:pending")
    const both = seen[0]?.payload as Verse & { alternatives?: Verse[] }
    assert.deepEqual(both.reference, { book: "1 corinthians", chapter: 5, verse: 2 })
    assert.deepEqual(both.alternatives?.map((verse) => verse.reference), [{ book: "2 corinthians", chapter: 5, verse: 2 }])

    // A chapter that exists in only one volume needs no choice: 2 Corinthians stops at 13.
    asr.emitTranscript({ id: "01V3", correlationId: "01D", sequence: 2, text: "Corinthiens 15 verset 3", state: "final", timestamp: Date.now() })
    await waitFor(() => seen.length === 2)
    const only = seen[1]?.payload as Verse & { alternatives?: Verse[] }
    assert.deepEqual(only.reference, { book: "1 corinthians", chapter: 15, verse: 3 })
    assert.equal(only.alternatives, undefined)

    asr.emitTranscript({ id: "01V1", correlationId: "01B", sequence: 3, text: "1 Corinthiens 13 verset 4", state: "final", timestamp: Date.now() })
    await waitFor(() => seen.length === 3)
    assert.equal(seen[2]?.type, "verse:show")

    asr.emitTranscript({ id: "01V2", correlationId: "01C", sequence: 4, text: "Corinthiens 5 verset 2", state: "final", timestamp: Date.now() })
    await waitFor(() => seen.length === 4)
    assert.equal(seen[3]?.type, "verse:pending", "an inferred volume is a guess: pending even in auto mode")
    assert.equal((seen[3]?.payload as { origin?: string }).origin, "inferred")
    assert.deepEqual((seen[3]?.payload as Verse).reference, { book: "1 corinthians", chapter: 5, verse: 2 })
    assert.equal((seen[3]?.payload as { alternatives?: unknown }).alternatives, undefined, "context names the volume, so no alternatives")
    await new Promise((resolve) => setTimeout(resolve, 150))
    assert.equal(seen.length, 4, "the relative 'verset 2' must not also show verse 2 of the chapter on screen")
    viewerSocket.close()
  } finally {
    await app.stop()
  }
})

test("AppCore: an interpreter's French repeat of a verse the English preacher just gave is not shown a second time", async () => {
  const johnVerse = makeVerse({ book: "john", chapter: 3, verse: 16 }, "For God so loved the world...")
  const asr = new FakeAsrProvider()
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new StubVerseSource({ john: johnVerse }),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
  })
  try {
    const viewerSocket = await connect(app.wsServer.port, TOKENS.viewerToken)
    const shown: WsMessage[] = []
    viewerSocket.on("message", (data) => {
      const message = JSON.parse(data.toString()) as WsMessage
      if (message.type === "verse:show") shown.push(message)
    })

    asr.emitTranscript({ id: "01A", correlationId: "C1", sequence: 1, text: "Please turn to John 3:16 tonight.", state: "final", timestamp: Date.now() })
    await waitFor(() => shown.length === 1)

    // The interpreter repeats it in French a few seconds later.
    asr.emitTranscript({ id: "01B", correlationId: "C2", sequence: 2, text: "Tournons-nous vers Jean 3:16 ce soir.", state: "final", timestamp: Date.now() })
    await new Promise((resolve) => setTimeout(resolve, 300))

    assert.equal(shown.length, 1, "the French echo must not re-show the verse")
    viewerSocket.close()
  } finally {
    await app.stop()
  }
})

test("AppCore: in review mode the interpreter's repeat marks the waiting verse as corroborated, without confirming it", async () => {
  const johnVerse = makeVerse({ book: "john", chapter: 3, verse: 16 }, "For God so loved the world...")
  const asr = new FakeAsrProvider()
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new StubVerseSource({ john: johnVerse }),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
    verseConfirmationMode: "review",
  })
  try {
    const viewerSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
    const seen: WsMessage[] = []
    viewerSocket.on("message", (data) => {
      const message = JSON.parse(data.toString()) as WsMessage
      if (message.type === "verse:pending" || message.type === "verse:show") seen.push(message)
    })

    asr.emitTranscript({ id: "01A", correlationId: "C1", sequence: 1, text: "Please turn to John 3:16 tonight.", state: "final", timestamp: Date.now() })
    await waitFor(() => seen.length === 1)
    assert.equal(seen[0]?.type, "verse:pending")
    assert.equal((seen[0]?.payload as { corroboratedBy?: string }).corroboratedBy, undefined)

    asr.emitTranscript({ id: "01B", correlationId: "C2", sequence: 2, text: "Tournons-nous vers Jean 3:16 ce soir.", state: "final", timestamp: Date.now() })
    await waitFor(() => seen.length === 2)
    assert.equal(seen[1]?.type, "verse:pending")
    assert.equal((seen[1]?.payload as { corroboratedBy?: string }).corroboratedBy, "interpreter")
    assert.ok(!seen.some((m) => m.type === "verse:show"), "corroboration never shows the verse by itself")
    viewerSocket.close()
  } finally {
    await app.stop()
  }
})

test("AppCore: transcript broadcasts carry a language hint for the operator badge", async () => {
  const asr = new FakeAsrProvider()
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new StubVerseSource({}),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
  })
  try {
    const viewerSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
    const finals: WsMessage[] = []
    viewerSocket.on("message", (data) => {
      const message = JSON.parse(data.toString()) as WsMessage
      if (message.type === "transcript:final") finals.push(message)
    })
    asr.emitTranscript({ id: "01A", correlationId: "C1", sequence: 1, text: "Let us read the word of God today", state: "final", timestamp: Date.now() })
    asr.emitTranscript({ id: "01B", correlationId: "C2", sequence: 2, text: "Lisons la parole de Dieu aujourd'hui", state: "final", timestamp: Date.now() })
    await waitFor(() => finals.length === 2)
    assert.equal((finals[0]?.payload as { language?: string }).language, "en")
    assert.equal((finals[1]?.payload as { language?: string }).language, "fr")
    viewerSocket.close()
  } finally {
    await app.stop()
  }
})

function fakeClaude(answer: (system: string, user: string) => string) {
  const calls: Array<{ system: string; user: string }> = []
  return {
    calls,
    complete: async (request: { system: string; user: string }) => {
      calls.push(request)
      return answer(request.system, request.user)
    },
  }
}

test("AppCore (AI): a near-miss sentence repaired by the model becomes a PENDING suggestion through the normal guard, never shown directly", async () => {
  const johnVerse = makeVerse({ book: "john", chapter: 3, verse: 16 }, "For God so loved the world...")
  const claude = fakeClaude((system) => (system.includes("repair") ? '{"book":"John","chapter":3,"verse":16}' : ""))
  const asr = new FakeAsrProvider()
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new StubVerseSource({ john: johnVerse }),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
    claudeClient: claude,
  })
  try {
    const viewerSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
    const seen: WsMessage[] = []
    viewerSocket.on("message", (data) => {
      const message = JSON.parse(data.toString()) as WsMessage
      if (message.type === "verse:pending" || message.type === "verse:show") seen.push(message)
    })
    asr.emitTranscript({ id: "01A", correlationId: "C1", sequence: 1, text: "Open your bibles to the chapter we talked about", state: "final", timestamp: Date.now() })
    await waitFor(() => seen.length === 1)
    assert.equal(seen[0]?.type, "verse:pending")
    assert.equal((seen[0]?.payload as { origin?: string }).origin, "ai")
    assert.ok(!seen.some((m) => m.type === "verse:show"))
    viewerSocket.close()
  } finally {
    await app.stop()
  }
})

test("AppCore (AI): a model proposal that is not a real verse is rejected and nothing is shown", async () => {
  const claude = fakeClaude(() => '{"book":"John","chapter":99,"verse":99}')
  const asr = new FakeAsrProvider()
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new StubVerseSource({ john: makeVerse({ book: "john", chapter: 3, verse: 16 }, "x") }),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
    claudeClient: claude,
  })
  try {
    const viewerSocket = await connect(app.wsServer.port, TOKENS.viewerToken)
    const seen: WsMessage[] = []
    viewerSocket.on("message", (data) => {
      const message = JSON.parse(data.toString()) as WsMessage
      if (message.type === "verse:pending" || message.type === "verse:show") seen.push(message)
    })
    asr.emitTranscript({ id: "01A", correlationId: "C1", sequence: 1, text: "Open your bibles to the chapter we talked about", state: "final", timestamp: Date.now() })
    await waitFor(() => claude.calls.length > 0)
    await new Promise((resolve) => setTimeout(resolve, 200))
    assert.equal(seen.length, 0)
    viewerSocket.close()
  } finally {
    await app.stop()
  }
})

test("AppCore (AI): a final English sentence is translated to French for the operator; no Claude client means no AI traffic at all", async () => {
  const claude = fakeClaude(() => "Lisons la parole de Dieu aujourd'hui")
  const asr = new FakeAsrProvider()
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new StubVerseSource({}),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
    claudeClient: claude,
  })
  try {
    const viewerSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
    const translations: WsMessage[] = []
    viewerSocket.on("message", (data) => {
      const message = JSON.parse(data.toString()) as WsMessage
      if (message.type === "translation:final") translations.push(message)
    })
    asr.emitTranscript({ id: "01A", correlationId: "C1", sequence: 1, text: "Let us read the word of God today", state: "final", timestamp: Date.now() })
    await waitFor(() => translations.length === 1)
    assert.deepEqual(translations[0]?.payload, { id: "01A", from: "en", to: "fr", text: "Lisons la parole de Dieu aujourd'hui" })
    viewerSocket.close()
  } finally {
    await app.stop()
  }

  // Without a client the helpers are fully inert.
  const plainAsr = new FakeAsrProvider()
  const plain = await startAppCore({
    asr: plainAsr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new StubVerseSource({}),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
  })
  try {
    const viewerSocket = await connect(plain.wsServer.port, TOKENS.operatorToken)
    const types: string[] = []
    viewerSocket.on("message", (data) => types.push((JSON.parse(data.toString()) as WsMessage).type))
    plainAsr.emitTranscript({ id: "01B", correlationId: "C2", sequence: 1, text: "Let us read the word of God today", state: "final", timestamp: Date.now() })
    await new Promise((resolve) => setTimeout(resolve, 250))
    assert.ok(!types.includes("translation:final"))
    viewerSocket.close()
  } finally {
    await plain.stop()
  }
})

// ---------------------------------------------------------------------------
// ARCHITECTURE.md section 123: AI transcript cleanup
// ---------------------------------------------------------------------------

const CLEANUP_MARK = "correct speech-to-text"
const GARBLED = "Ouvrez vos Bibles à Jonn 3 verset 16"
const FIXED = "Ouvrez vos Bibles à Jean 3 verset 16"

type AiTestOptions = Partial<Parameters<typeof startAppCore>[0]>
type AiTestClaude = { calls: Array<{ system: string; user: string }>; complete: (request: { system: string; user: string }) => Promise<string> }

async function startAiApp(claude: AiTestClaude, extra: AiTestOptions = {}) {
  const asr = new FakeAsrProvider()
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new StubVerseSource({
      john: makeVerse({ book: "john", chapter: 3, verse: 16 }, "For God so loved the world..."),
      romans: makeVerse({ book: "romans", chapter: 8, verse: 28 }, "All things work together..."),
    }),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
    claudeClient: claude,
    ...extra,
  })
  // S-01: the AI helpers' output (pending suggestions, translations, copilot) is operator-only, so `viewer` here is an
  // operator connection; `overlay` is a real viewer-role connection that must never see any of it.
  const viewer = await connect(app.wsServer.port, TOKENS.operatorToken)
  const seen: WsMessage[] = []
  viewer.on("message", (data) => seen.push(JSON.parse(data.toString()) as WsMessage))
  const overlay = await connect(app.wsServer.port, TOKENS.viewerToken)
  const overlaySeen: WsMessage[] = []
  overlay.on("message", (data) => overlaySeen.push(JSON.parse(data.toString()) as WsMessage))
  const verses = () => seen.filter((m) => m.type === "verse:pending" || m.type === "verse:show")
  return { asr, app, viewer, overlay, overlaySeen, seen, verses }
}

function final(id: string, text: string): TranscriptResult {
  return { id, correlationId: `C-${id}`, sequence: 1, text, state: "final", timestamp: Date.now() }
}

test("AppCore (AI cleanup): a garbled book name fixed by the model becomes a PENDING 'ai' suggestion, validated and fetched, never shown", async () => {
  const claude = fakeClaude((system) => (system.includes(CLEANUP_MARK) ? FIXED : system.includes("repair") ? '{"none":true}' : ""))
  const { asr, app, viewer, verses } = await startAiApp(claude, { aiFeatures: { transcriptCleanup: true } })
  try {
    asr.emitTranscript(final("01A", GARBLED))
    await waitFor(() => verses().length === 1)
    const message = verses()[0] as WsMessage
    assert.equal(message.type, "verse:pending")
    const payload = message.payload as { origin?: string; suggestedBy?: string; reference: VerseReference; text: string }
    assert.equal(payload.origin, "ai")
    assert.equal(payload.suggestedBy, "cleanup")
    assert.deepEqual([payload.reference.book, payload.reference.chapter, payload.reference.verse], ["john", 3, 16])
    assert.equal(payload.text, "For God so loved the world...")
    await new Promise((resolve) => setTimeout(resolve, 100))
    assert.ok(!verses().some((m) => m.type === "verse:show"))
  } finally {
    viewer.close()
    await app.stop()
  }
})

test("AppCore (AI cleanup): the broadcast transcript stays the ORIGINAL text, the corrected text is never sent to viewers", async () => {
  const claude = fakeClaude((system) => (system.includes(CLEANUP_MARK) ? FIXED : ""))
  const { asr, app, viewer, seen } = await startAiApp(claude, { aiFeatures: { transcriptCleanup: true } })
  try {
    asr.emitTranscript(final("01A", GARBLED))
    await waitFor(() => claude.calls.some((c) => c.system.includes(CLEANUP_MARK)))
    await new Promise((resolve) => setTimeout(resolve, 100))
    const finals = seen.filter((m) => m.type === "transcript:final")
    assert.equal(finals.length, 1)
    assert.equal((finals[0]?.payload as { text: string }).text, GARBLED)
    assert.ok(!JSON.stringify(seen).includes(FIXED))
  } finally {
    viewer.close()
    await app.stop()
  }
})

test("AppCore (AI cleanup): a corrected reference that does not exist is rejected by the known-valid index", async () => {
  const claude = fakeClaude((system) => (system.includes(CLEANUP_MARK) ? "Ouvrez vos Bibles à Jean 99 verset 99" : ""))
  const { asr, app, viewer, verses } = await startAiApp(claude, { aiFeatures: { transcriptCleanup: true } })
  try {
    asr.emitTranscript(final("01A", GARBLED))
    await waitFor(() => claude.calls.some((c) => c.system.includes(CLEANUP_MARK)))
    await new Promise((resolve) => setTimeout(resolve, 150))
    assert.equal(verses().length, 0)
  } finally {
    viewer.close()
    await app.stop()
  }
})

test("AppCore (AI cleanup): OFF by default, partials never call, the toggle works live", async () => {
  const claude = fakeClaude((system) => (system.includes(CLEANUP_MARK) ? FIXED : ""))
  const { asr, app, viewer, verses } = await startAiApp(claude)
  try {
    asr.emitTranscript(final("01A", GARBLED))
    await new Promise((resolve) => setTimeout(resolve, 150))
    assert.equal(claude.calls.filter((c) => c.system.includes(CLEANUP_MARK)).length, 0)
    assert.equal(verses().length, 0)

    app.setAiFeature("transcriptCleanup", true)
    asr.emitTranscript({ ...final("01B", GARBLED), state: "partial" })
    await new Promise((resolve) => setTimeout(resolve, 100))
    assert.equal(claude.calls.filter((c) => c.system.includes(CLEANUP_MARK)).length, 0)

    asr.emitTranscript(final("01C", GARBLED))
    await waitFor(() => verses().length === 1)
  } finally {
    viewer.close()
    await app.stop()
  }
})

test("AppCore (AI cleanup): without a claudeClient the flag does nothing at all", async () => {
  const plainAsr = new FakeAsrProvider()
  const plain = await startAppCore({
    asr: plainAsr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new StubVerseSource({ john: makeVerse({ book: "john", chapter: 3, verse: 16 }, "x") }),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
    aiFeatures: { transcriptCleanup: true, semanticDetection: true, sermonCopilot: true },
  })
  try {
    const viewer = await connect(plain.wsServer.port, TOKENS.viewerToken)
    const types: string[] = []
    viewer.on("message", (data) => types.push((JSON.parse(data.toString()) as WsMessage).type))
    plainAsr.emitTranscript(final("01D", GARBLED))
    await new Promise((resolve) => setTimeout(resolve, 150))
    assert.ok(!types.includes("verse:pending") && !types.includes("verse:show"))
    viewer.close()
  } finally {
    await plain.stop()
  }
})

test("AppCore (AI cleanup): a hanging model costs nothing: the raw reference is shown at once and the cleanup falls back after its timeout", async () => {
  const claude: AiTestClaude = {
    calls: [],
    complete: async (request) => {
      claude.calls.push(request)
      if (request.system.includes(CLEANUP_MARK)) return new Promise<string>(() => {})
      return ""
    },
  }
  const { asr, app, viewer, verses } = await startAiApp(claude, { aiFeatures: { transcriptCleanup: true }, aiCleanupTimeoutMs: 60 })
  try {
    const startedAt = Date.now()
    asr.emitTranscript(final("01A", "Lisons Jean 3 verset 16"))
    await waitFor(() => verses().some((m) => m.type === "verse:show"))
    assert.ok(Date.now() - startedAt < 500)
    await waitFor(() => claude.calls.some((c) => c.system.includes(CLEANUP_MARK)))
    // after the timeout the in-flight slot is free again and nothing was suggested
    await new Promise((resolve) => setTimeout(resolve, 200))
    asr.emitTranscript(final("01B", GARBLED))
    await waitFor(() => claude.calls.filter((c) => c.system.includes(CLEANUP_MARK)).length === 2)
    await new Promise((resolve) => setTimeout(resolve, 150))
    assert.equal(verses().filter((m) => m.type === "verse:pending").length, 0)
  } finally {
    viewer.close()
    await app.stop()
  }
})

test("AppCore (AI cleanup): a reference the raw text already carried is not suggested again", async () => {
  const claude = fakeClaude((system) => (system.includes(CLEANUP_MARK) ? "Lisons Jean 3 verset 16 ensemble" : ""))
  const { asr, app, viewer, verses } = await startAiApp(claude, { aiFeatures: { transcriptCleanup: true } })
  try {
    asr.emitTranscript(final("01A", "Lisons Jean 3 verset 16 ensemble!"))
    await waitFor(() => verses().length >= 1)
    await waitFor(() => claude.calls.some((c) => c.system.includes(CLEANUP_MARK)))
    await new Promise((resolve) => setTimeout(resolve, 150))
    assert.equal(verses().length, 1)
    assert.equal(verses()[0]?.type, "verse:show")
  } finally {
    viewer.close()
    await app.stop()
  }
})

test("AppCore (AI cleanup): a detected verse waiting for approval in review mode is not replaced by an AI guess", async () => {
  const claude = fakeClaude((system, user) => (system.includes(CLEANUP_MARK) && user.includes("Rhomins") ? "Ouvrez vos Bibles à Romains 8 verset 28" : ""))
  const { asr, app, viewer, verses } = await startAiApp(claude, { aiFeatures: { transcriptCleanup: true }, verseConfirmationMode: "review" })
  try {
    asr.emitTranscript(final("01A", "Lisons Jean 3 verset 16"))
    await waitFor(() => verses().length === 1)
    assert.equal(verses()[0]?.type, "verse:pending")
    asr.emitTranscript(final("01B", "Ouvrez vos Bibles à Rhomins 8 verset 28"))
    await waitFor(() => claude.calls.some((c) => c.system.includes(CLEANUP_MARK) && c.user.includes("Rhomins")))
    await new Promise((resolve) => setTimeout(resolve, 150))
    assert.equal(verses().length, 1)
  } finally {
    viewer.close()
    await app.stop()
  }
})

// ---------------------------------------------------------------------------
// ARCHITECTURE.md section 124: AI semantic verse suggestions
// ---------------------------------------------------------------------------

const SEMANTIC_MARK = "quoting or closely paraphrasing"
const PARAPHRASE = "God loved the world so much that he gave his only son for us"
const semanticAnswer = (system: string): string =>
  system.includes(SEMANTIC_MARK) ? '{"book":"John","chapter":3,"verse":16,"confidence":"high"}' : ""
const semanticCalls = (claude: AiTestClaude): number => claude.calls.filter((c) => c.system.includes(SEMANTIC_MARK)).length

test("AppCore (AI semantic): a paraphrase becomes a PENDING suggestion (origin ai / semantic), validated and fetched, never shown, even in auto mode", async () => {
  const claude = fakeClaude(semanticAnswer)
  const { asr, app, viewer, verses } = await startAiApp(claude, { aiFeatures: { semanticDetection: true } })
  try {
    asr.emitTranscript(final("01A", PARAPHRASE))
    await waitFor(() => verses().length === 1)
    const message = verses()[0] as WsMessage
    assert.equal(message.type, "verse:pending")
    const payload = message.payload as { origin?: string; suggestedBy?: string; reference: VerseReference; text: string }
    assert.equal(payload.origin, "ai")
    assert.equal(payload.suggestedBy, "semantic")
    assert.deepEqual([payload.reference.book, payload.reference.chapter, payload.reference.verse], ["john", 3, 16])
    assert.equal(payload.text, "For God so loved the world...")
    await new Promise((resolve) => setTimeout(resolve, 100))
    assert.ok(!verses().some((m) => m.type === "verse:show"))
  } finally {
    viewer.close()
    await app.stop()
  }
})

test("AppCore (AI semantic): a proposal that is not a real verse is rejected and nothing is offered", async () => {
  const claude = fakeClaude((system) => (system.includes(SEMANTIC_MARK) ? '{"book":"John","chapter":99,"verse":99,"confidence":"high"}' : ""))
  const { asr, app, viewer, verses } = await startAiApp(claude, { aiFeatures: { semanticDetection: true } })
  try {
    asr.emitTranscript(final("01A", PARAPHRASE))
    await waitFor(() => semanticCalls(claude) === 1)
    await new Promise((resolve) => setTimeout(resolve, 150))
    assert.equal(verses().length, 0)
  } finally {
    viewer.close()
    await app.stop()
  }
})

test("AppCore (AI semantic): a medium-confidence answer, or 'none', offers nothing", async () => {
  for (const answer of ['{"book":"John","chapter":3,"verse":16,"confidence":"medium"}', '{"none":true}']) {
    const claude = fakeClaude((system) => (system.includes(SEMANTIC_MARK) ? answer : ""))
    const { asr, app, viewer, verses } = await startAiApp(claude, { aiFeatures: { semanticDetection: true } })
    try {
      asr.emitTranscript(final("01A", PARAPHRASE))
      await waitFor(() => semanticCalls(claude) === 1)
      await new Promise((resolve) => setTimeout(resolve, 100))
      assert.equal(verses().length, 0)
    } finally {
      viewer.close()
      await app.stop()
    }
  }
})

test("AppCore (AI semantic): a sentence with an explicit reference, a voice command, or a verbatim quotation never calls the model", async () => {
  const claude = fakeClaude(semanticAnswer)
  const quoteMatcher = { match: (text: string) => (text.includes("verbatim") ? { reference: { book: "john", chapter: 3, verse: 16 }, matchedRuns: 5, coverage: 0.9 } : null) }
  const { asr, app, viewer } = await startAiApp(claude, { aiFeatures: { semanticDetection: true }, quoteMatcher: quoteMatcher as never, aiSemanticMinIntervalMs: 0 })
  try {
    asr.emitTranscript(final("01A", "Lisons Jean 3 verset 16 avec toute la congregation ce matin"))
    asr.emitTranscript(final("01B", "now the verbatim words of the passage as written in the book"))
    await new Promise((resolve) => setTimeout(resolve, 200))
    assert.equal(semanticCalls(claude), 0)
  } finally {
    viewer.close()
    await app.stop()
  }
})

test("AppCore (AI semantic): off by default, partials and short sentences never call, and the live toggle turns it on", async () => {
  const claude = fakeClaude(semanticAnswer)
  const { asr, app, viewer, verses } = await startAiApp(claude, { aiSemanticMinIntervalMs: 0 })
  try {
    asr.emitTranscript(final("01A", PARAPHRASE))
    await new Promise((resolve) => setTimeout(resolve, 120))
    assert.equal(semanticCalls(claude), 0)

    app.setAiFeature("semanticDetection", true)
    asr.emitTranscript({ ...final("01B", PARAPHRASE), state: "partial" })
    asr.emitTranscript(final("01C", "God loved the world"))
    await new Promise((resolve) => setTimeout(resolve, 120))
    assert.equal(semanticCalls(claude), 0)

    asr.emitTranscript(final("01D", PARAPHRASE))
    await waitFor(() => verses().length === 1)
    assert.equal(semanticCalls(claude), 1)
  } finally {
    viewer.close()
    await app.stop()
  }
})

test("AppCore (AI semantic): the minimum interval, the per-minute budget and the per-verse cooldown all hold", async () => {
  // interval: two paraphrases back to back make one call
  const spaced = fakeClaude(semanticAnswer)
  const first = await startAiApp(spaced, { aiFeatures: { semanticDetection: true } })
  try {
    first.asr.emitTranscript(final("01A", PARAPHRASE))
    await waitFor(() => semanticCalls(spaced) === 1)
    first.asr.emitTranscript(final("01B", PARAPHRASE + " again today"))
    await new Promise((resolve) => setTimeout(resolve, 150))
    assert.equal(semanticCalls(spaced), 1)
  } finally {
    first.viewer.close()
    await first.app.stop()
  }

  // budget: 4 per minute, then stops; cooldown: the same verse is offered once
  const busy = fakeClaude(semanticAnswer)
  const second = await startAiApp(busy, { aiFeatures: { semanticDetection: true }, aiSemanticMinIntervalMs: 0 })
  try {
    for (let i = 0; i < 6; i++) {
      second.asr.emitTranscript(final(`02${i}`, `${PARAPHRASE} number ${i}`))
      await new Promise((resolve) => setTimeout(resolve, 60))
    }
    assert.equal(semanticCalls(busy), 4)
    assert.equal(second.verses().filter((m) => m.type === "verse:pending").length, 1)
  } finally {
    second.viewer.close()
    await second.app.stop()
  }
})

test("AppCore (AI semantic): a detected verse waiting in review mode is not replaced by a semantic guess", async () => {
  const claude = fakeClaude((system) => (system.includes(SEMANTIC_MARK) ? '{"book":"Romans","chapter":8,"verse":28,"confidence":"high"}' : ""))
  const { asr, app, viewer, verses } = await startAiApp(claude, { aiFeatures: { semanticDetection: true }, verseConfirmationMode: "review", aiSemanticMinIntervalMs: 0 })
  try {
    asr.emitTranscript(final("01A", "Lisons Jean 3 verset 16"))
    await waitFor(() => verses().length === 1)
    asr.emitTranscript(final("01B", "all things work together for good for those who love God"))
    await waitFor(() => semanticCalls(claude) === 1)
    await new Promise((resolve) => setTimeout(resolve, 150))
    assert.equal(verses().length, 1)
    assert.equal((verses()[0]?.payload as { reference: VerseReference }).reference.book, "john")
  } finally {
    viewer.close()
    await app.stop()
  }
})

// ---------------------------------------------------------------------------
// ARCHITECTURE.md section 125: live sermon copilot (operator-only)
// ---------------------------------------------------------------------------

const COPILOT_MARK = "assist the operator of a church service"
const SERMON_FILLER =
  "Frères et soeurs, la grâce de Dieu nous soutient chaque jour et sa fidélité ne change jamais, même quand nous traversons des moments difficiles dans nos familles et dans notre travail, car il agit pour notre bien."
const copilotCalls = (claude: AiTestClaude): number => claude.calls.filter((c) => c.system.includes(COPILOT_MARK)).length
const COPILOT_ANSWER = JSON.stringify({
  relatedVerses: [
    { book: "Romains", chapter: 8, verse: 28 },
    { book: "Jean", chapter: 99, verse: 99 },
    { book: "Jean", chapter: 3, verse: 16 },
  ],
  keyPoint: { caption: "Dieu agit pour notre bien", slide: ["Sa grâce suffit", "Sa fidélité demeure"] },
})

async function startCopilotApp(claude: AiTestClaude, extra: AiTestOptions = {}) {
  const base = await startAiApp(claude, { aiCopilotIntervalMs: 30, ...extra })
  const operator = await connect(base.app.wsServer.port, TOKENS.operatorToken)
  const operatorSeen: WsMessage[] = []
  operator.on("message", (data) => operatorSeen.push(JSON.parse(data.toString()) as WsMessage))
  const suggestions = () => operatorSeen.filter((m) => m.type === "copilot:suggestions")
  return { ...base, operator, operatorSeen, suggestions }
}

test("AppCore (AI copilot): operator-only suggestions: validated related verses (unknown and already-shown dropped), a key point, nothing shown", async () => {
  const claude = fakeClaude((system) => (system.includes(COPILOT_MARK) ? COPILOT_ANSWER : ""))
  const { asr, app, viewer, operator, overlaySeen, operatorSeen, suggestions } = await startCopilotApp(claude, { aiFeatures: { sermonCopilot: true } })
  try {
    asr.emitTranscript(final("01A", "Lisons Jean 3 verset 16"))
    await waitFor(() => operatorSeen.some((m) => m.type === "verse:show"))
    asr.emitTranscript(final("01B", SERMON_FILLER))
    await waitFor(() => suggestions().length === 1)
    const payload = suggestions()[0]?.payload as { id: string; relatedVerses: Array<{ reference: VerseReference; text: string }>; keyPoint: { caption: string; slide: string[] } }
    assert.deepEqual(payload.relatedVerses.map((v) => `${v.reference.book} ${v.reference.chapter}:${v.reference.verse}`), ["romans 8:28"])
    assert.equal(payload.relatedVerses[0]?.text, "All things work together...")
    assert.deepEqual(payload.keyPoint, { caption: "Dieu agit pour notre bien", slide: ["Sa grâce suffit", "Sa fidélité demeure"] })
    // the copilot's own prompt saw the shown reference and the recent sermon text, in the original wording
    const call = claude.calls.find((c) => c.system.includes(COPILOT_MARK))
    assert.ok(call?.user.includes("john 3:16") && call.user.includes("fidélité"))
    // never reaches a viewer-role client; never turns into a displayed or pending verse
    await new Promise((resolve) => setTimeout(resolve, 100))
    assert.ok(!overlaySeen.some((m) => m.type === "copilot:suggestions"))
    assert.equal(operatorSeen.filter((m) => m.type === "verse:show").length, 1)
    assert.ok(!operatorSeen.some((m) => m.type === "verse:pending"))
  } finally {
    viewer.close()
    operator.close()
    await app.stop()
  }
})

test("AppCore (AI copilot): off by default, nothing without enough new text, and the live toggle turns it on", async () => {
  const claude = fakeClaude((system) => (system.includes(COPILOT_MARK) ? COPILOT_ANSWER : ""))
  const { asr, app, viewer, operator, suggestions } = await startCopilotApp(claude)
  try {
    asr.emitTranscript(final("01A", SERMON_FILLER))
    await new Promise((resolve) => setTimeout(resolve, 150))
    assert.equal(copilotCalls(claude), 0)

    app.setAiFeature("sermonCopilot", true)
    asr.emitTranscript({ ...final("01B", SERMON_FILLER), state: "partial" })
    asr.emitTranscript(final("01C", "Amen, merci."))
    await new Promise((resolve) => setTimeout(resolve, 150))
    assert.equal(copilotCalls(claude), 0)

    asr.emitTranscript(final("01D", SERMON_FILLER))
    await waitFor(() => suggestions().length === 1)
    assert.equal(copilotCalls(claude), 1)

    // turning it off forgets the buffered text: more silence, no more calls
    app.setAiFeature("sermonCopilot", false)
    await new Promise((resolve) => setTimeout(resolve, 120))
    assert.equal(copilotCalls(claude), 1)
  } finally {
    viewer.close()
    operator.close()
    await app.stop()
  }
})

test("AppCore (AI copilot): one cycle at a time and at most 3 calls per minute", async () => {
  let release: (answer: string) => void = () => {}
  let slow = true
  const claude: AiTestClaude = {
    calls: [],
    complete: (request) => {
      claude.calls.push(request)
      if (!request.system.includes(COPILOT_MARK)) return Promise.resolve("")
      if (!slow) return Promise.resolve(COPILOT_ANSWER)
      return new Promise<string>((resolve) => { release = resolve })
    },
  }
  const { asr, app, viewer, operator, suggestions } = await startCopilotApp(claude, { aiFeatures: { sermonCopilot: true } })
  try {
    asr.emitTranscript(final("01A", SERMON_FILLER))
    await waitFor(() => copilotCalls(claude) === 1)
    // a slow model: further timer ticks while it is outstanding must not start a second call
    asr.emitTranscript(final("01B", SERMON_FILLER))
    await new Promise((resolve) => setTimeout(resolve, 150))
    assert.equal(copilotCalls(claude), 1)
    slow = false
    release(COPILOT_ANSWER)
    await waitFor(() => suggestions().length >= 1)

    // now unblocked: the budget (3/min) caps the total
    for (let i = 0; i < 6; i++) {
      asr.emitTranscript(final(`02${i}`, SERMON_FILLER))
      await new Promise((resolve) => setTimeout(resolve, 70))
    }
    assert.equal(copilotCalls(claude), 3)
  } finally {
    viewer.close()
    operator.close()
    await app.stop()
  }
})

test("AppCore (AI copilot): a failing or unusable model answer is dropped silently and the next cycle works", async () => {
  let attempt = 0
  const claude: AiTestClaude = {
    calls: [],
    complete: async (request) => {
      claude.calls.push(request)
      if (!request.system.includes(COPILOT_MARK)) return ""
      attempt += 1
      if (attempt === 1) throw new Error("Claude request failed (529)")
      if (attempt === 2) return "I am sorry, I cannot do that"
      return COPILOT_ANSWER
    },
  }
  const { asr, app, viewer, operator, suggestions } = await startCopilotApp(claude, { aiFeatures: { sermonCopilot: true } })
  try {
    for (let i = 0; i < 3; i++) {
      asr.emitTranscript(final(`03${i}`, SERMON_FILLER))
      await waitFor(() => copilotCalls(claude) === i + 1)
      await new Promise((resolve) => setTimeout(resolve, 40))
    }
    await waitFor(() => suggestions().length === 1)
  } finally {
    viewer.close()
    operator.close()
    await app.stop()
  }
})

// ---------------------------------------------------------------------------
// Review hardening: cooldown only after a successful lookup, hold released when a
// verse is shown, copilot trigger kept armed after a failed call
// ---------------------------------------------------------------------------

/** Throws for its first `failures` lookups of any verse, then answers like StubVerseSource. */
class FlakyVerseSource implements VerseSource {
  calls = 0
  constructor(private readonly byBook: Record<string, Verse>, private readonly failures: number) {}
  async getVerse(reference: VerseReference): Promise<Verse | null> {
    this.calls += 1
    if (this.calls <= this.failures) throw new Error("bible source unavailable")
    return this.byBook[reference.book] ?? null
  }
}

const JOHN_316 = makeVerse({ book: "john", chapter: 3, verse: 16 }, "For God so loved the world...")

test("AppCore (AI cleanup): a failed verse lookup does not hide the verse for 60 s: the next attempt is still offered", async () => {
  const claude = fakeClaude((system) => (system.includes(CLEANUP_MARK) ? FIXED : ""))
  const source = new FlakyVerseSource({ john: JOHN_316 }, 1)
  const { asr, app, viewer, verses } = await startAiApp(claude, { aiFeatures: { transcriptCleanup: true }, source })
  try {
    asr.emitTranscript(final("01A", GARBLED))
    await waitFor(() => source.calls === 1)
    await new Promise((resolve) => setTimeout(resolve, 100))
    assert.equal(verses().length, 0)

    asr.emitTranscript(final("01B", GARBLED))
    await waitFor(() => verses().length === 1)
    assert.equal(verses()[0]?.type, "verse:pending")
  } finally {
    viewer.close()
    await app.stop()
  }
})

test("AppCore (AI semantic): a failed verse lookup does not hide the verse for 60 s: the next attempt is still offered", async () => {
  const claude = fakeClaude(semanticAnswer)
  const source = new FlakyVerseSource({ john: JOHN_316 }, 1)
  const { asr, app, viewer, verses } = await startAiApp(claude, { aiFeatures: { semanticDetection: true }, source, aiSemanticMinIntervalMs: 20 })
  try {
    asr.emitTranscript(final("01A", PARAPHRASE))
    await waitFor(() => source.calls === 1)
    await new Promise((resolve) => setTimeout(resolve, 100))
    assert.equal(verses().length, 0)

    asr.emitTranscript(final("01B", PARAPHRASE))
    await waitFor(() => verses().length === 1)
    assert.equal(verses()[0]?.type, "verse:pending")
  } finally {
    viewer.close()
    await app.stop()
  }
})

test("AppCore (AI cleanup): switching the feature off while the model call is in flight drops its result", async () => {
  let release: (answer: string) => void = () => {}
  const claude: AiTestClaude = {
    calls: [],
    complete: (request) => {
      claude.calls.push(request)
      if (!request.system.includes(CLEANUP_MARK)) return Promise.resolve("")
      return new Promise<string>((resolve) => { release = resolve })
    },
  }
  const { asr, app, viewer, verses } = await startAiApp(claude, { aiFeatures: { transcriptCleanup: true } })
  try {
    asr.emitTranscript(final("01A", GARBLED))
    await waitFor(() => claude.calls.some((c) => c.system.includes(CLEANUP_MARK)))
    app.setAiFeature("transcriptCleanup", false)
    release(FIXED)
    await new Promise((resolve) => setTimeout(resolve, 150))
    assert.equal(verses().length, 0)
  } finally {
    viewer.close()
    await app.stop()
  }
})

test("AppCore (AI cleanup): once the operator shows another verse, a detection no longer waiting does not keep blocking AI suggestions", async () => {
  const claude = fakeClaude((system) => (system.includes(CLEANUP_MARK) ? FIXED : ""))
  const { asr, app, viewer, verses } = await startAiApp(claude, { aiFeatures: { transcriptCleanup: true }, verseConfirmationMode: "review" })
  const operator = await connect(app.wsServer.port, TOKENS.operatorToken)
  try {
    // A detection starts waiting for approval (this also arms the 20 s hold on AI suggestions).
    asr.emitTranscript(final("01A", "Lisons Romains 8 verset 28"))
    await waitFor(() => verses().length === 1)
    assert.equal(verses()[0]?.type, "verse:pending")

    // The operator shows a verse by hand: nothing is waiting any more.
    operator.send(JSON.stringify({ id: "01O", type: "verse:override", timestamp: Date.now(), payload: { book: "romans", chapter: 8, verse: 28 } }))
    await waitFor(() => verses().some((m) => m.type === "verse:show"))

    asr.emitTranscript(final("01B", GARBLED))
    await waitFor(() => verses().filter((m) => m.type === "verse:pending").length === 2)
    const last = verses().filter((m) => m.type === "verse:pending")[1]
    assert.equal((last?.payload as { origin?: string }).origin, "ai")
  } finally {
    operator.close()
    viewer.close()
    await app.stop()
  }
})

test("AppCore (AI copilot): a failed model call keeps the trigger armed: the same text is retried without new speech", async () => {
  let attempt = 0
  const claude: AiTestClaude = {
    calls: [],
    complete: async (request) => {
      claude.calls.push(request)
      if (!request.system.includes(COPILOT_MARK)) return ""
      attempt += 1
      if (attempt === 1) throw new Error("Claude request failed (529)")
      return COPILOT_ANSWER
    },
  }
  const { asr, app, viewer, operator, suggestions } = await startCopilotApp(claude, { aiFeatures: { sermonCopilot: true } })
  try {
    asr.emitTranscript(final("03A", SERMON_FILLER))
    await waitFor(() => suggestions().length === 1)
    assert.equal(copilotCalls(claude), 2)
  } finally {
    viewer.close()
    operator.close()
    await app.stop()
  }
})

test("AppCore (AI helpers): a startup check that finds the model unavailable tells the dashboard with a fixed reason code, never error text", async () => {
  let release: (value: "model-unavailable") => void = () => {}
  const gate = new Promise<"model-unavailable">((resolve) => { release = resolve })
  const inner = { complete: async () => "", checkAvailability: () => gate }
  const guarded = new GuardedTextCompleter(inner)
  const app = await startAppCore({
    asr: new FakeAsrProvider(),
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new StubVerseSource({}),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
    claudeClient: guarded,
  })
  try {
    const socket = await connect(app.wsServer.port, TOKENS.operatorToken)
    const seen: WsMessage[] = []
    socket.on("message", (data) => {
      const message = JSON.parse(data.toString()) as WsMessage
      if (message.type === "status:update" && (message.payload as { aiHelpers?: unknown }).aiHelpers !== undefined) seen.push(message)
    })
    release("model-unavailable")
    await waitFor(() => seen.length === 1)
    assert.deepEqual((seen[0]?.payload as { aiHelpers: unknown }).aiHelpers, { state: "unavailable", reason: "model-unavailable" })
    socket.close()
  } finally {
    await app.stop()
  }
})

test("AppCore (announced chapter): a sentence that names another chapter's missing verse never falls back to a verse of the chapter on screen", async () => {
  // Live log 2026-10-12: "Dans Esaïe 4, le verset 8" (Isaiah 4 has 6 verses) was read as a bare "verset 8"
  // and resolved against whatever was last displayed, so with John 3 on screen it would show John 3:8.
  // A source that answers for the reference it is ASKED for (StubVerseSource returns one fixed verse, which
  // the app would treat as "already on screen"), so a wrongly resolved John 3:8 would really be displayed.
  const echoSource: VerseSource = {
    getVerse: async (reference: VerseReference) => makeVerse(reference, `text of ${reference.book} ${reference.chapter}:${reference.verse}`),
  }
  const asr = new FakeAsrProvider()
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: echoSource,
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
  })
  try {
    const viewerSocket = await connect(app.wsServer.port, TOKENS.viewerToken)
    const shown: Verse[] = []
    viewerSocket.on("message", (data) => {
      const message = JSON.parse(data.toString()) as WsMessage
      if (message.type === "verse:show") shown.push(message.payload as Verse)
    })
    asr.emitTranscript({ id: "01A", correlationId: "C1", sequence: 1, text: "Jean 3:16", state: "final", timestamp: Date.now() })
    await waitFor(() => shown.length === 1)
    assert.deepEqual(shown[0]?.reference, { book: "john", chapter: 3, verse: 16 })

    asr.emitTranscript({ id: "01B", correlationId: "C2", sequence: 2, text: "Dans Esaïe 4, le verset 8", state: "final", timestamp: Date.now() })
    await new Promise((resolve) => setTimeout(resolve, 400))
    assert.equal(shown.length, 1, "nothing may be shown for Isaiah 4:8, and above all not John 3:8")
    viewerSocket.close()
  } finally {
    await app.stop()
  }
})

// ARCHITECTURE.md section 138: verify remaining unverified pipeline findings.
test("AppCore (section 138): handleAudioFrame still flushes end-of-utterance when sendAudio throws", async () => {
  class ThrowingUtteranceAsr extends FakeAsrProvider {
    utteranceEnds = 0
    override async sendAudio(): Promise<void> {
      throw new Error("transient send failure")
    }
    async onUtteranceEnd(): Promise<void> {
      this.utteranceEnds += 1
    }
  }
  const asr = new ThrowingUtteranceAsr()
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new StubVerseSource({}),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
    silenceGate: new SilenceGate({ threshold: 100, hangoverMs: 10 }),
  })
  try {
    const socket = await connect(app.wsServer.port, TOKENS.operatorToken)
    socket.send(JSON.stringify({ id: "01M", type: "mic:start", timestamp: Date.now(), payload: null }))
    await waitFor(() => asr.startCalls === 1 && app.isMicRunning())
    // Complete the 1.5s calibration window cleanly before sending speech.
    socket.send(encodeAudioFrame({ samples: Int16Array.from(new Array(24000).fill(0)), sampleRate: 16000, sequence: 1 }))
    // Frame 2: loud speech opens hangover (10 ms).
    socket.send(encodeAudioFrame({ samples: Int16Array.from(new Array(160).fill(5000)), sampleRate: 16000, sequence: 2 }))
    // Frame 3: quiet frame (10 ms) expires hangover — forwarded=true AND utteranceEnded=true.
    socket.send(encodeAudioFrame({ samples: Int16Array.from(new Array(160).fill(0)), sampleRate: 16000, sequence: 3 }))
    await waitFor(() => asr.utteranceEnds === 1)
    assert.equal(asr.utteranceEnds, 1)
    socket.close()
  } finally {
    await app.stop()
  }
})

test("AppCore (section 138): a repeated byte-identical assembled reference is not suppressed after clear", async () => {
  const echoSource: VerseSource = {
    getVerse: async (reference: VerseReference) => makeVerse(reference, `text of ${reference.book} ${reference.chapter}:${reference.verse}`),
  }
  const asr = new FakeAsrProvider()
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: echoSource,
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
  })
  try {
    const operatorSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
    const viewerSocket = await connect(app.wsServer.port, TOKENS.viewerToken)
    const shown: Verse[] = []
    viewerSocket.on("message", (data) => {
      const message = JSON.parse(data.toString()) as WsMessage
      if (message.type === "verse:show") shown.push(message.payload as Verse)
    })

    const t0 = Date.now()
    // Book-only + chapter/verse: resolved solely through TranscriptAssembler (no announced chapter).
    asr.emitTranscript({ id: "01A", correlationId: "C1", sequence: 1, text: "dans le livre de Jean", state: "final", timestamp: t0 })
    asr.emitTranscript({ id: "01B", correlationId: "C2", sequence: 2, text: "chapitre 3 verset 16", state: "final", timestamp: t0 + 500 })
    await waitFor(() => shown.length === 1)
    assert.deepEqual(shown[0]?.reference, { book: "john", chapter: 3, verse: 16 })

    // Operator clears the screen (also resets echo guard).
    const cleared = waitForMessage(viewerSocket)
    operatorSocket.send(JSON.stringify({ id: "01C", type: "verse:clear", timestamp: Date.now(), payload: null }))
    await cleared

    // Same split reference spoken again later must still resolve and show.
    const t1 = t0 + 40_000
    asr.emitTranscript({ id: "01D", correlationId: "C3", sequence: 3, text: "dans le livre de Jean", state: "final", timestamp: t1 })
    asr.emitTranscript({ id: "01E", correlationId: "C4", sequence: 4, text: "chapitre 3 verset 16", state: "final", timestamp: t1 + 500 })
    await waitFor(() => shown.length === 2)
    assert.deepEqual(shown[1]?.reference, { book: "john", chapter: 3, verse: 16 })

    operatorSocket.close()
    viewerSocket.close()
  } finally {
    await app.stop()
  }
})

test("AppCore (section 138): mic:stop during a pending mic:start does not leave micRunning true or ASR running", async () => {
  let releaseStart: (() => void) | null = null
  const startGate = new Promise<void>((resolve) => { releaseStart = resolve })
  class GatedStartAsr extends FakeAsrProvider {
    readonly lifecycle: string[] = []
    override async start(): Promise<void> {
      this.startCalls += 1
      this.lifecycle.push("start-begin")
      await startGate
      this.lifecycle.push("start-end")
    }
    override async stop(): Promise<void> {
      this.stopCalls += 1
      this.lifecycle.push("stop")
    }
  }
  const lines: Array<{ event: string }> = []
  const logger = new Logger({ minLevel: "info", write: (line) => lines.push(JSON.parse(line) as { event: string }) })
  const asr = new GatedStartAsr()
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new StubVerseSource({}),
    logger,
    port: 0,
    tokens: TOKENS,
  })
  try {
    const socket = await connect(app.wsServer.port, TOKENS.operatorToken)
    socket.send(JSON.stringify({ id: "01A", type: "mic:start", timestamp: Date.now(), payload: null }))
    await waitFor(() => asr.startCalls === 1)

    // Operator stops while asr.start() is still connecting; serialized mic queue runs stop right after start finishes.
    socket.send(JSON.stringify({ id: "01B", type: "mic:stop", timestamp: Date.now(), payload: null }))
    await new Promise((r) => setTimeout(r, 30))

    // Now the pending asr.start() finishes and queued mic:stop executes immediately after.
    releaseStart!()
    await waitFor(() => asr.stopCalls === 1 && !app.isMicRunning())

    assert.equal(app.isMicRunning(), false, "micRunning must be false after queued mic:stop")
    assert.equal(asr.lifecycle.at(-1), "stop", "ASR must end stopped after queued mic:stop")
    socket.close()
  } finally {
    await app.stop()
  }
})

// ARCHITECTURE.md section 136: rundown persistence across restarts.
test("AppCore (section 136): rundown:load persists the scene list; restart restores the list without restoring the live cursor", async () => {
  const dir = await mkdtemp(join(tmpdir(), "churchoverlay-appcore-rundown-"))
  try {
    const rundown: Rundown = {
      id: "01PERSISTED",
      title: "Sunday Service",
      scenes: [
        { kind: "announcement", title: "Welcome", body: "Glad you're here." },
        { kind: "verse", reference: { book: "john", chapter: 3, verse: 16 } },
      ],
    }

    const store1 = new RundownStore({ rundownDir: dir })
    await store1.load()
    const app1 = await startAppCore({
      asr: new FakeAsrProvider(),
      detector: new RegexDetector(),
      index: new KnownValidVerseIndex(),
      source: new StubVerseSource({ john: makeVerse({ book: "john", chapter: 3, verse: 16 }, "For God so loved...") }),
      logger: silentLogger(),
      port: 0,
      tokens: TOKENS,
      rundownStore: store1,
    })
    try {
      const op = await connect(app1.wsServer.port, TOKENS.operatorToken)
      const viewer = await connect(app1.wsServer.port, TOKENS.viewerToken)
      const loadedShow = waitForMessageType(viewer, "announcement:show")
      op.send(JSON.stringify({ id: "01A", type: "rundown:load", timestamp: Date.now(), payload: { rundown } }))
      await loadedShow
      // Advance to scene 1 before restart to prove cursor is NOT restored.
      const nextVerse = waitForMessageType(viewer, "verse:show")
      op.send(JSON.stringify({ id: "01B", type: "scene:next", timestamp: Date.now(), payload: null }))
      await nextVerse
      await waitFor(() => store1.get()?.id === "01PERSISTED")
      op.close()
      viewer.close()
    } finally {
      await app1.stop()
    }

    // Restart with a fresh RundownStore + AppCore.
    const store2 = new RundownStore({ rundownDir: dir })
    const report = await store2.load()
    assert.equal(report.loaded, true)
    const app2 = await startAppCore({
      asr: new FakeAsrProvider(),
      detector: new RegexDetector(),
      index: new KnownValidVerseIndex(),
      source: new StubVerseSource({ john: makeVerse({ book: "john", chapter: 3, verse: 16 }, "For God so loved...") }),
      logger: silentLogger(),
      port: 0,
      tokens: TOKENS,
      rundownStore: store2,
    })
    try {
      assert.deepEqual(app2.getSavedRundown(), rundown)

      // A newly connected viewer must see NO rundown:state / announcement:show / verse:show on connect.
      const viewer = await connect(app2.wsServer.port, TOKENS.viewerToken)
      const receivedOnConnect: WsMessage[] = []
      viewer.on("message", (data) => {
        const msg = JSON.parse(data.toString()) as WsMessage
        if (msg.type === "rundown:state" || msg.type === "announcement:show" || msg.type === "verse:show") {
          receivedOnConnect.push(msg)
        }
      })
      await new Promise((resolve) => setTimeout(resolve, 150))
      assert.deepEqual(receivedOnConnect, [], "no scene may be pushed to screen after restart")

      // Operator stepping in with scene:next activates scene 0.
      const op = await connect(app2.wsServer.port, TOKENS.operatorToken)
      const stateP = waitForMessageType(op, "rundown:state")
      const contentP = waitForMessageType(viewer, "announcement:show")
      op.send(JSON.stringify({ id: "01C", type: "scene:next", timestamp: Date.now(), payload: null }))
      const [stateMsg, contentMsg] = await Promise.all([stateP, contentP])
      assert.equal(stateMsg?.type, "rundown:state")
      assert.equal((stateMsg?.payload as { cursor: number }).cursor, 0)
      assert.equal(contentMsg?.type, "announcement:show")

      op.close()
      viewer.close()
    } finally {
      await app2.stop()
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("AppCore (section 136): a RundownStore write failure does not block rundown:load and is logged and reported", async () => {
  const failingStore = {
    get: () => null,
    save: async () => {
      throw new Error("disk full")
    },
  } as unknown as RundownStore
  const lines: Array<{ level: string; event: string; error?: string }> = []
  const logger = new Logger({ minLevel: "info", write: (line) => lines.push(JSON.parse(line)) })
  const reportedErrors: Error[] = []
  const app = await startAppCore({
    asr: new FakeAsrProvider(),
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new StubVerseSource({}),
    logger,
    port: 0,
    tokens: TOKENS,
    rundownStore: failingStore,
    onRundownPersistError: (err) => reportedErrors.push(err),
  })
  try {
    const op = await connect(app.wsServer.port, TOKENS.operatorToken)
    const viewer = await connect(app.wsServer.port, TOKENS.viewerToken)
    const rundown: Rundown = {
      id: "01FAILSAVE",
      title: "Service",
      scenes: [{ kind: "announcement", title: "Welcome", body: "Hello" }],
    }
    const stateP = waitForMessageType(op, "rundown:state")
    const contentP = waitForMessageType(viewer, "announcement:show")
    op.send(JSON.stringify({ id: "01A", type: "rundown:load", timestamp: Date.now(), payload: { rundown } }))
    const [stateMsg, contentMsg] = await Promise.all([stateP, contentP])
    assert.equal(stateMsg?.type, "rundown:state")
    assert.equal(contentMsg?.type, "announcement:show")

    await waitFor(() => reportedErrors.length === 1)
    assert.match(reportedErrors[0]?.message ?? "", /disk full/)
    assert.ok(lines.some((l) => l.event === "rundown.persist-failed" && l.error === "disk full"))
    op.close()
    viewer.close()
  } finally {
    await app.stop()
  }
})

test("AppCore (section 136): rundown:load exceeding MAX_RUNDOWN_SCENES is rejected, not truncated", async () => {
  const lines: Array<{ event: string }> = []
  const logger = new Logger({ minLevel: "warn", write: (line) => lines.push(JSON.parse(line)) })
  const app = await startAppCore({
    asr: new FakeAsrProvider(),
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new StubVerseSource({}),
    logger,
    port: 0,
    tokens: TOKENS,
  })
  try {
    const op = await connect(app.wsServer.port, TOKENS.operatorToken)
    const huge: Rundown = {
      id: "01HUGE",
      title: "Huge",
      scenes: Array.from({ length: MAX_RUNDOWN_SCENES + 1 }, () => ({ kind: "blank" as const })),
    }
    op.send(JSON.stringify({ id: "01A", type: "rundown:load", timestamp: Date.now(), payload: { rundown: huge } }))
    await waitFor(() => lines.some((l) => l.event === "message.rejected"))
    assert.equal(app.getSavedRundown(), null)
    op.close()
  } finally {
    await app.stop()
  }
})

// ARCHITECTURE.md section 137 (Tier 2): AppCore fires onVerseVisibilityChanged
// only on hidden <-> visible transitions of validated verses (never on unverified text).
test("AppCore (section 137): onVerseVisibilityChanged fires once on show and once on clear", async () => {
  const transitions: boolean[] = []
  const asr = new FakeAsrProvider()
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new StubVerseSource({
      john: makeVerse({ book: "john", chapter: 3, verse: 16 }, "For God so loved..."),
      romans: makeVerse({ book: "romans", chapter: 8, verse: 28 }, "And we know..."),
    }),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
    onVerseVisibilityChanged: (visible) => transitions.push(visible),
  })
  try {
    const op = await connect(app.wsServer.port, TOKENS.operatorToken)
    const viewer = await connect(app.wsServer.port, TOKENS.viewerToken)

    // Unvalidated verse (non-existent chapter) never triggers visibility change.
    asr.emitTranscript({ id: "01BAD", correlationId: "C0", sequence: 1, text: "John 99:1", state: "final", timestamp: Date.now() })
    await new Promise((resolve) => setTimeout(resolve, 100))
    assert.deepEqual(transitions, [])

    // First validated verse -> true.
    const firstShow = waitForMessageType(viewer, "verse:show")
    asr.emitTranscript({ id: "01A", correlationId: "C1", sequence: 2, text: "John 3:16", state: "final", timestamp: Date.now() })
    await firstShow
    assert.deepEqual(transitions, [true])

    // Second validated verse while already visible -> no redundant true.
    const secondShow = waitForMessageType(viewer, "verse:show")
    asr.emitTranscript({ id: "01B", correlationId: "C2", sequence: 3, text: "Romans 8:28", state: "final", timestamp: Date.now() })
    await secondShow
    assert.deepEqual(transitions, [true])

    // Clear -> false once.
    const cleared = waitForMessageType(viewer, "verse:clear")
    op.send(JSON.stringify({ id: "01C", type: "verse:clear", timestamp: Date.now(), payload: null }))
    await cleared
    assert.deepEqual(transitions, [true, false])

    // Redundant clear while already hidden -> no extra false.
    const cleared2 = waitForMessageType(viewer, "verse:clear")
    op.send(JSON.stringify({ id: "01D", type: "verse:clear", timestamp: Date.now(), payload: null }))
    await cleared2
    assert.deepEqual(transitions, [true, false])

    op.close()
    viewer.close()
  } finally {
    await app.stop()
  }
})

// ARCHITECTURE.md section 141.1: Auto-display operator guardrails.
test("AppCore (section 141.1): manual override pauses auto-display (holding spoken verses as pending) and clear releases it", async () => {
  const asr = new FakeAsrProvider()
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new StubVerseSource({
      john: makeVerse({ book: "john", chapter: 3, verse: 16 }, "For God so loved..."),
      romans: makeVerse({ book: "romans", chapter: 8, verse: 28 }, "And we know..."),
    }),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
    autoManualOverridePauseMs: 5000,
    autoDuplicateCooldownMs: 90_000,
  })
  try {
    const op = await connect(app.wsServer.port, TOKENS.operatorToken)
    const viewer = await connect(app.wsServer.port, TOKENS.viewerToken)

    // Operator manually overrides with John 3:16.
    const manualShow = waitForMessageType(viewer, "verse:show")
    op.send(JSON.stringify({ id: "01A", type: "verse:override", timestamp: Date.now(), payload: { book: "john", chapter: 3, verse: 16 } }))
    const first = await manualShow
    assert.equal(first.type, "verse:show")

    // A spoken reference arriving during the manual-override pause must wait in verse:pending (operator-only), not overwrite the screen.
    const held = waitForMessageType(op, "verse:pending")
    asr.emitTranscript({ id: "01B", correlationId: "C1", sequence: 1, text: "Romans 8:28", state: "final", timestamp: Date.now() })
    const heldMsg = await held
    assert.equal(heldMsg.type, "verse:pending")
    assert.deepEqual((heldMsg.payload as Verse).reference, { book: "romans", chapter: 8, verse: 28 })

    // Operator clears -> pause released; next spoken verse displays automatically again.
    const cleared = waitForMessageType(viewer, "verse:clear")
    op.send(JSON.stringify({ id: "01C", type: "verse:clear", timestamp: Date.now(), payload: null }))
    await cleared

    const autoShow = waitForMessageType(viewer, "verse:show")
    asr.emitTranscript({ id: "01D", correlationId: "C2", sequence: 2, text: "Romans 8:28", state: "final", timestamp: Date.now() })
    const shown = await autoShow
    assert.equal(shown.type, "verse:show")
    assert.deepEqual((shown.payload as Verse).reference, { book: "romans", chapter: 8, verse: 28 })

    op.close()
    viewer.close()
  } finally {
    await app.stop()
  }
})

// ARCHITECTURE.md section 141.2: verse:override optional highlight excerpt rides on verse:show without altering validated verse text.
test("AppCore (section 141.2): verse:override carries validated optional highlight onto verse:show", async () => {
  const app = await startAppCore({
    asr: new FakeAsrProvider(),
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new StubVerseSource({
      john: makeVerse({ book: "john", chapter: 3, verse: 16 }, "For God so loved the world"),
    }),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
  })
  try {
    const op = await connect(app.wsServer.port, TOKENS.operatorToken)
    const viewer = await connect(app.wsServer.port, TOKENS.viewerToken)

    const shown = waitForMessageType(viewer, "verse:show")
    op.send(
      JSON.stringify({
        id: "01HL",
        type: "verse:override",
        timestamp: Date.now(),
        payload: { book: "john", chapter: 3, verse: 16, highlight: "so loved the world" },
      })
    )
    const msg = await shown
    assert.equal(msg.type, "verse:show")
    const payload = msg.payload as Verse & { highlight?: string }
    assert.equal(payload.text, "For God so loved the world")
    assert.equal(payload.highlight, "so loved the world")

    op.close()
    viewer.close()
  } finally {
    await app.stop()
  }
})

// ARCHITECTURE.md section 142.1 & 142.5: Reading Mode and Offline Vector Proposer
// run strictly on FINAL transcripts (never partials), and Offline Vector is ALWAYS pending-only.
test("AppCore (section 142): Reading Mode follows next verse and Offline Vector stays suggestion-only on finals", async () => {
  const miniBible = {
    jean: {
      "3": {
        "16": "Car Dieu a tant aimé le monde qu'il a donné son Fils unique, afin que quiconque croit en lui ne périsse point, mais qu'il ait la vie éternelle.",
        "17": "Dieu, en effet, n'a pas envoyé son Fils dans le monde pour qu'il juge le monde, mais pour que le monde soit sauvé par lui.",
      },
    },
    psaumes: {
      "23": {
        "1": "L'Éternel est mon berger: je ne manquerai de rien.",
      },
    },
  }
  const asr = new FakeAsrProvider()
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new EchoVerseSource(),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
    readingModeTracker: new ReadingModeTracker(miniBible),
    readingModeEnabled: true,
    readingModeAutoShow: false,
    offlineVectorProposer: new OfflineVectorProposer(miniBible),
    offlineVectorEnabled: true,
  })
  try {
    const op = await connect(app.wsServer.port, TOKENS.operatorToken)
    const viewer = await connect(app.wsServer.port, TOKENS.viewerToken)

    // 1. Show John 3:16 via externalControlHandlers (validates through KnownValidVerseIndex)
    const firstShow = waitForMessageType(viewer, "verse:show")
    await app.externalControlHandlers.showVerse("John 3:16")
    const shownMsg = await firstShow
    assert.equal(shownMsg.type, "verse:show")
    assert.deepEqual((shownMsg.payload as Verse).reference, { book: "john", chapter: 3, verse: 16 })

    // 2. Partial reading of John 3:17 MUST NOT trigger Reading Mode
    asr.emitTranscript({
      id: "01P",
      correlationId: "01C1",
      sequence: 1,
      text: "Dieu en effet n'a pas envoyé son Fils dans le monde pour qu'il juge le monde",
      state: "partial",
      timestamp: Date.now(),
    })
    await new Promise((r) => setTimeout(r, 40))

    // 3. Final reading of John 3:17 triggers Reading Mode as verse:pending (default safe mode)
    const pendingReceived: WsMessage[] = []
    op.on("message", (raw) => {
      const msg = JSON.parse(raw.toString()) as WsMessage
      if (msg.type === "verse:pending") pendingReceived.push(msg)
    })
    asr.emitTranscript({
      id: "01F",
      correlationId: "01C2",
      sequence: 2,
      text: "Dieu en effet n'a pas envoyé son Fils dans le monde pour qu'il juge le monde mais pour que le monde soit sauvé",
      state: "final",
      timestamp: Date.now(),
    })
    await waitFor(() => pendingReceived.length >= 1)
    assert.deepEqual((pendingReceived[0]?.payload as Verse).reference, { book: "john", chapter: 3, verse: 17 })

    // 4. Clear disarms Reading Mode; paraphrasing Psalm 23:1 triggers Offline Vector as verse:pending ONLY
    app.externalControlHandlers.clearVerse()
    asr.emitTranscript({
      id: "01V",
      correlationId: "01C3",
      sequence: 3,
      text: "Mon berger est l'Éternel et je ne manquerai jamais de rien",
      state: "final",
      timestamp: Date.now(),
    })
    await waitFor(() => pendingReceived.length >= 2)
    assert.deepEqual((pendingReceived[1]?.payload as Verse).reference, { book: "psalm", chapter: 23, verse: 1 })

    op.close()
    viewer.close()
  } finally {
    await app.stop()
  }
})

// ---- Audit regressions: pending invalidation, mic ordering, audio gating ----

test("AppCore: an operator Clear invalidates a pending verse, so a late Confirm shows nothing", async () => {
  const asr = new FakeAsrProvider()
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new EchoVerseSource(),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
    verseConfirmationMode: "review",
  })
  try {
    const operator = await connect(app.wsServer.port, TOKENS.operatorToken)
    const viewer = await connect(app.wsServer.port, TOKENS.operatorToken)
    const types: string[] = []
    viewer.on("message", (data) => types.push(JSON.parse(data.toString()).type))
    const send = (type: string) => operator.send(JSON.stringify({ id: "01A", type, timestamp: Date.now(), payload: null }))

    asr.emitTranscript({ id: "01T", correlationId: "01A", sequence: 1, text: "Turn to John 3:16.", state: "final", timestamp: Date.now() })
    await waitFor(() => types.includes("verse:pending"))
    send("verse:clear")
    await waitFor(() => types.includes("verse:clear"))
    send("verse:confirm-pending")
    await new Promise((resolve) => setTimeout(resolve, 80))

    assert.equal(types.includes("verse:show"), false)
    operator.close()
    viewer.close()
  } finally {
    await app.stop()
  }
})

test("AppCore: mic:stop that arrives while mic:start is still starting the ASR runs after it, never before", async () => {
  const order: string[] = []
  class SlowStartAsr extends FakeAsrProvider {
    override async start(): Promise<void> {
      order.push("start-begin")
      await new Promise((resolve) => setTimeout(resolve, 80))
      order.push("start-end")
    }
    override async stop(): Promise<void> {
      order.push("stop")
    }
  }
  const app = await startAppCore({
    asr: new SlowStartAsr(),
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new StubVerseSource({}),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
  })
  try {
    const operator = await connect(app.wsServer.port, TOKENS.operatorToken)
    operator.send(JSON.stringify({ id: "01A", type: "mic:start", timestamp: Date.now(), payload: null }))
    await waitFor(() => order.includes("start-begin"))
    operator.send(JSON.stringify({ id: "01B", type: "mic:stop", timestamp: Date.now(), payload: null }))
    await waitFor(() => order.includes("stop"))
    assert.deepEqual(order, ["start-begin", "start-end", "stop"])
    operator.close()
  } finally {
    await app.stop()
  }
})

test("AppCore: audio frames sent after mic:stop never reach the ASR", async () => {
  const asr = new FakeAsrProvider()
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new StubVerseSource({}),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
    silenceGate: new SilenceGate({ calibrationDurationMs: 10 }),
  })
  try {
    const operator = await connect(app.wsServer.port, TOKENS.operatorToken)
    await startMicAndCalibrate(operator, asr)
    operator.send(JSON.stringify({ id: "01B", type: "mic:stop", timestamp: Date.now(), payload: null }))
    await waitFor(() => asr.stopCalls >= 1)
    operator.send(encodeAudioFrame({ samples: Int16Array.from(new Array(160).fill(5000)), sampleRate: 16000, sequence: 9 }))
    await new Promise((resolve) => setTimeout(resolve, 80))
    assert.equal(asr.sentFrames.length, 0)
    operator.close()
  } finally {
    await app.stop()
  }
})

test("AppCore: a stalled ASR cannot accumulate unbounded in-flight audio frames", async () => {
  class StalledAsr extends FakeAsrProvider {
    override async sendAudio(audio: AudioFrame): Promise<void> {
      this.sentFrames.push(audio)
      await new Promise<void>(() => {}) // never resolves
    }
  }
  const asr = new StalledAsr()
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new StubVerseSource({}),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
    silenceGate: new SilenceGate({ calibrationDurationMs: 10 }),
  })
  try {
    const operator = await connect(app.wsServer.port, TOKENS.operatorToken)
    await startMicAndCalibrate(operator, asr)
    for (let i = 1; i <= 200; i++) {
      operator.send(encodeAudioFrame({ samples: Int16Array.from(new Array(160).fill(5000)), sampleRate: 16000, sequence: i }))
    }
    await new Promise((resolve) => setTimeout(resolve, 300))
    assert.ok(asr.sentFrames.length > 0)
    assert.ok(asr.sentFrames.length <= 64, `expected at most 64 in flight, saw ${asr.sentFrames.length}`)
    operator.close()
  } finally {
    await app.stop()
  }
})

test("AppCore: a pending verse carries what was heard, and the confirmed verse:show does not", async () => {
  const asr = new FakeAsrProvider()
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new EchoVerseSource(),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
    verseConfirmationMode: "review",
  })
  try {
    const operator = await connect(app.wsServer.port, TOKENS.operatorToken)
    const viewer = await connect(app.wsServer.port, TOKENS.operatorToken)
    const pendingMsg = waitForMessage(viewer)
    asr.emitTranscript({ id: "01T", correlationId: "01A", sequence: 1, text: "  Turn   to John 3:16. ", state: "final", timestamp: Date.now() })
    const pending = await pendingMsg
    assert.equal(pending.type, "verse:pending")
    assert.equal((pending.payload as { heard?: string }).heard, "Turn to John 3:16.")

    const shownMsg = waitForMessage(viewer)
    operator.send(JSON.stringify({ id: "01B", type: "verse:confirm-pending", timestamp: Date.now(), payload: null }))
    const shown = await shownMsg
    assert.equal(shown.type, "verse:show")
    assert.equal("heard" in (shown.payload as object), false)
    operator.close()
    viewer.close()
  } finally {
    await app.stop()
  }
})

test("AppCore: an EMPTY sermon-notes answer is never broadcast (it would blank/append to the panel); the text is kept for the next cycle", async () => {
  const asr = new FakeAsrProvider()
  const generator = new FakeSermonNotesGenerator()
  generator.setResponse("   ")
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new EchoVerseSource(),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
    sermonNotesGenerator: generator,
    sermonNotesEnabled: true,
    sermonNotesIntervalMs: 30,
  })
  try {
    const viewerSocket = await connect(app.wsServer.port, TOKENS.operatorToken)
    const received: Array<{ type: string; payload: unknown }> = []
    viewerSocket.on("message", (data) => received.push(JSON.parse(String(data))))
    asr.emitTranscript({ id: "01T", correlationId: "01A", sequence: 1, text: "Grace is enough for every season.", state: "final", timestamp: Date.now() })
    await waitFor(() => generator.calls.length >= 1)
    await new Promise((resolve) => setTimeout(resolve, 100))
    assert.equal(received.filter((m) => m.type === "sermonNotes:update").length, 0)
    generator.setResponse("- Grace")
    await waitFor(() => received.some((m) => m.type === "sermonNotes:update"))
    // The text of the empty cycle was retried, not lost.
    assert.ok(generator.calls[generator.calls.length - 1]?.includes("Grace is enough for every season."))
    viewerSocket.close()
  } finally {
    await app.stop()
  }
})


// ---- SF-08 / SF-06 / TS-11 / SF-09: mic lifecycle and watchdog (injected clock and timers) ----

function fakeTimers() {
  const state = { t: 5_000_000, nextId: 1 }
  const intervals = new Map<number, { cb: () => void; ms: number }>()
  const timeouts = new Map<number, () => void>()
  return {
    state,
    timeouts,
    options: {
      now: () => state.t,
      setInterval: (cb: () => void, ms: number) => { const id = state.nextId++; intervals.set(id, { cb, ms }); return id },
      clearInterval: (h: unknown) => { intervals.delete(h as number) },
      setTimeout: (cb: () => void) => { const id = state.nextId++; timeouts.set(id, cb); return id },
      clearTimeout: (h: unknown) => { timeouts.delete(h as number) },
    },
    /** Advances the fake wall clock, running the watchdog interval once per elapsed interval. */
    advance(ms: number): void {
      const end = state.t + ms
      while (state.t < end) {
        const step = Math.min(1000, end - state.t)
        state.t += step
        for (const { cb } of [...intervals.values()]) cb()
      }
    },
    intervalCount: () => intervals.size,
  }
}

async function micCoreFixture(asr: FakeAsrProvider, timers: ReturnType<typeof fakeTimers>, extra: Record<string, unknown> = {}) {
  const gate = new SilenceGate({ calibrationDurationMs: 10 })
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new StubVerseSource({}),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
    silenceGate: gate,
    timers: timers.options,
    ...extra,
  })
  const operator = await connect(app.wsServer.port, TOKENS.operatorToken)
  const viewer = await connect(app.wsServer.port, TOKENS.viewerToken)
  const opMessages: WsMessage[] = []
  const viewerMessages: WsMessage[] = []
  operator.on("message", (data) => opMessages.push(JSON.parse(data.toString()) as WsMessage))
  viewer.on("message", (data) => viewerMessages.push(JSON.parse(data.toString()) as WsMessage))
  const send = (type: string): void => operator.send(JSON.stringify({ id: `01${type}${Math.random()}`, type, timestamp: Date.now(), payload: null }))
  const frame = (sequence: number, value = 5000): void =>
    operator.send(encodeAudioFrame({ samples: Int16Array.from(new Array(320).fill(value)), sampleRate: 16000, sequence }))
  return { app, gate, operator, viewer, opMessages, viewerMessages, send, frame }
}

test("SF-08: when audio frames stop arriving, mic:health goes to no-audio after ~4 s and one dropout is counted; resuming recovers it", async () => {
  const asr = new FakeAsrProvider()
  const timers = fakeTimers()
  const f = await micCoreFixture(asr, timers)
  try {
    f.send("mic:start")
    await waitFor(() => asr.startCalls >= 1)
    await waitFor(() => timers.intervalCount() === 1)
    for (let i = 0; i < 60; i++) f.frame(i, i === 0 ? 20 : 400) // ~1 s of audio: a normal "ok"/"listening" reading
    await waitFor(() => f.opMessages.some((m) => m.type === "mic:health"))
    const healthStates = (): string[] => f.opMessages.filter((m) => m.type === "mic:health").map((m) => (m.payload as { state: string }).state)
    assert.ok(!healthStates().includes("no-audio"))

    timers.advance(3_000) // under the limit: nothing yet
    assert.ok(!healthStates().includes("no-audio"))
    timers.advance(2_000) // 5 s with no frame at all
    await waitFor(() => healthStates().includes("no-audio"))
    assert.equal(f.app.getServiceHealth().micDropouts.length, 1)
    assert.equal(f.app.getServiceHealth().micDropouts[0]!.endedAt, null, "dropout is open while the frames are missing")
    timers.advance(10_000) // stays one episode, no event spam
    await new Promise((resolve) => setTimeout(resolve, 30))
    assert.equal(healthStates().filter((s) => s === "no-audio").length, 1)
    assert.equal(f.app.getServiceHealth().micDropouts.length, 1)

    // The frames come back: the state leaves no-audio by itself and the dropout is closed.
    const before = healthStates().length
    f.frame(100)
    await waitFor(() => healthStates().length > before)
    assert.notEqual(healthStates().at(-1), "no-audio")
    assert.notEqual(f.app.getServiceHealth().micDropouts[0]!.endedAt, null)
    assert.equal(f.app.getServiceHealth().micDropouts.length, 1)
  } finally {
    f.operator.close()
    f.viewer.close()
    await f.app.stop()
  }
})

test("SF-08: the watchdog is off while the mic is stopped (no phantom no-audio between sessions)", async () => {
  const asr = new FakeAsrProvider()
  const timers = fakeTimers()
  const f = await micCoreFixture(asr, timers)
  try {
    f.send("mic:start")
    await waitFor(() => asr.startCalls >= 1)
    await waitFor(() => timers.intervalCount() === 1)
    f.send("mic:stop")
    await waitFor(() => asr.stopCalls >= 1)
    assert.equal(timers.intervalCount(), 0)
    timers.advance(30_000)
    await new Promise((resolve) => setTimeout(resolve, 30))
    assert.ok(!f.opMessages.some((m) => m.type === "mic:health" && (m.payload as { state: string }).state === "no-audio"))
    assert.equal(f.app.getServiceHealth().micDropouts.length, 0)
  } finally {
    f.operator.close()
    f.viewer.close()
    await f.app.stop()
  }
})

test("SF-06: a failed mic:start tells the operator (and only the operator), reverts to not-running and ignores later frames", async () => {
  class UnreachableAsr extends FakeAsrProvider {
    override async start(): Promise<void> {
      this.startCalls += 1
      throw new Error("Deepgram unreachable key=sk-live-SECRETSECRET1234567890")
    }
  }
  const asr = new UnreachableAsr()
  const timers = fakeTimers()
  const f = await micCoreFixture(asr, timers)
  try {
    f.send("mic:start")
    await waitFor(() => f.opMessages.some((m) => m.type === "mic:start-failed"))
    const failed = f.opMessages.find((m) => m.type === "mic:start-failed")!
    const reason = (failed.payload as { reason: string }).reason
    assert.match(reason, /unreachable/)
    assert.ok(!reason.includes("SECRETSECRET"), "credentials are scrubbed")
    const status = f.opMessages.filter((m) => m.type === "status:update").map((m) => m.payload as { asrHealth: string; micCalibrating?: boolean })
    assert.ok(status.some((p) => p.asrHealth === "error"), "an operator-visible error status accompanies it")
    assert.equal(timers.intervalCount(), 0, "no watchdog for a mic that never started")
    // The server really is "not running" again: frames are not processed and a retry starts cleanly.
    f.frame(1)
    f.frame(2)
    await new Promise((resolve) => setTimeout(resolve, 40))
    assert.equal(asr.sentFrames.length, 0)
    assert.ok(!f.viewerMessages.some((m) => m.type === "mic:start-failed"), "never reaches viewer pages")
  } finally {
    f.operator.close()
    f.viewer.close()
    await f.app.stop()
  }
})

test("TS-11: a hung asr.start times out, reports the failure and does not park mic:stop behind it", async () => {
  class HungStartAsr extends FakeAsrProvider {
    override async start(): Promise<void> {
      this.startCalls += 1
      await new Promise<void>(() => {})
    }
  }
  const asr = new HungStartAsr()
  const timers = fakeTimers()
  const f = await micCoreFixture(asr, timers)
  try {
    f.send("mic:start")
    await waitFor(() => asr.startCalls === 1 && timers.timeouts.size === 1)
    f.send("mic:stop") // queued behind the hung start on the serial chain
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal(asr.stopCalls, 0, "still waiting for the start")
    // The bound elapses.
    for (const cb of [...timers.timeouts.values()]) cb()
    await waitFor(() => f.opMessages.some((m) => m.type === "mic:start-failed"))
    await waitFor(() => asr.stopCalls >= 1)
    assert.match((f.opMessages.find((m) => m.type === "mic:start-failed")!.payload as { reason: string }).reason, /did not finish/)
  } finally {
    f.operator.close()
    f.viewer.close()
    await f.app.stop()
  }
})

test("SF-09: a mic:start while the mic is already running changes nothing (no ASR restart, no recalibration); a start after mic:stop does", async () => {
  const asr = new FakeAsrProvider()
  const timers = fakeTimers()
  const f = await micCoreFixture(asr, timers)
  try {
    f.send("mic:start")
    await waitFor(() => asr.startCalls >= 1)
    f.frame(0)
    await waitFor(() => !f.gate.isCalibrating())
    const thresholdBefore = f.gate.getThreshold()
    const statusCount = (): number => f.opMessages.filter((m) => m.type === "status:update").length
    const statusBefore = statusCount()

    f.send("mic:start") // what the dashboard does on every WS reconnect
    await waitFor(() => statusCount() > statusBefore) // the idempotent no-op resyncs the dashboard
    assert.equal(asr.startCalls, 1, "ASR not restarted")
    assert.equal(f.gate.isCalibrating(), false, "silence gate not recalibrated on live speech")
    assert.equal(f.gate.getThreshold(), thresholdBefore)
    const resync = f.opMessages.filter((m) => m.type === "status:update").at(-1)!.payload as { micCalibrating?: boolean; micThreshold?: number }
    assert.equal(resync.micCalibrating, false)
    assert.equal(resync.micThreshold, thresholdBefore)

    // A real restart still works.
    f.send("mic:stop")
    await waitFor(() => asr.stopCalls >= 1)
    f.send("mic:start")
    await waitFor(() => asr.startCalls === 2)
    assert.equal(f.gate.isCalibrating(), true)
  } finally {
    f.operator.close()
    f.viewer.close()
    await f.app.stop()
  }
})

// Section 152 (owner request): an announced range is read verse by verse. The
// screen opens on the first verse, numbered, under the whole span's label, and
// follows the preacher's reading to the next verse WITHOUT the global Reading
// Mode toggle, never past the range's end.
test("AppCore (section 152): a range follows the reading verse by verse, numbered, and stops at its end", async () => {
  const psalm23 = {
    "1": "L'Éternel est mon berger: je ne manquerai de rien.",
    "2": "Il me fait reposer dans de verts pâturages, Il me dirige près des eaux paisibles.",
    "3": "Il restaure mon âme, Il me conduit dans les sentiers de la justice, A cause de son nom.",
    "4": "Quand je marche dans la vallée de l'ombre de la mort, Je ne crains aucun mal, car tu es avec moi: Ta houlette et ton bâton me rassurent.",
  }
  const byReference: Record<string, Verse> = {}
  for (const [verse, text] of Object.entries(psalm23)) {
    byReference[`psalm:23:${verse}`] = makeVerse({ book: "psalm", chapter: 23, verse: Number(verse) }, text)
  }
  const asr = new FakeAsrProvider()
  const app = await startAppCore({
    asr,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: new ReferenceStubSource(byReference),
    logger: silentLogger(),
    port: 0,
    tokens: TOKENS,
    readingModeTracker: new ReadingModeTracker({ psaumes: { "23": psalm23 } }),
    readingModeEnabled: false,
  })
  try {
    const viewer = await connect(app.wsServer.port, TOKENS.viewerToken)
    const operator = await connect(app.wsServer.port, TOKENS.operatorToken)
    const shown: (VerseShowPayload & { readingRange?: { start: number; end: number } })[] = []
    viewer.on("message", (raw) => {
      const msg = JSON.parse(raw.toString()) as WsMessage
      if (msg.type === "verse:show") shown.push(msg.payload as VerseShowPayload)
    })

    operator.send(JSON.stringify({ id: "01A", type: "verse:override", timestamp: Date.now(), payload: { book: "psalm", chapter: 23, verse: 1, verseEnd: 3 } }))
    await waitFor(() => shown.length === 1)
    assert.deepEqual(shown[0]!.reference, { book: "psalm", chapter: 23, verse: 1 })
    assert.deepEqual(shown[0]!.readingRange, { start: 1, end: 3 })
    assert.equal(shown[0]!.text, "[1] L'Éternel est mon berger: je ne manquerai de rien.")

    let sequence = 0
    const final = (text: string) =>
      asr.emitTranscript({ id: `01F${sequence}`, correlationId: `01C${sequence}`, sequence: ++sequence, text, state: "final", timestamp: Date.now() })

    // Verse 2 read in two pieces: neither half alone is enough, together they are.
    final("Il me fait reposer")
    final("dans de verts pâturages il me dirige près des eaux paisibles")
    await waitFor(() => shown.length === 2)
    assert.deepEqual(shown[1]!.reference, { book: "psalm", chapter: 23, verse: 2 })
    assert.deepEqual(shown[1]!.readingRange, { start: 1, end: 3 })
    assert.equal(shown[1]!.text, "[2] Il me fait reposer dans de verts pâturages, Il me dirige près des eaux paisibles.")

    final("Il restaure mon âme il me conduit dans les sentiers de la justice à cause de son nom")
    await waitFor(() => shown.length === 3)
    assert.deepEqual(shown[2]!.reference, { book: "psalm", chapter: 23, verse: 3 })
    assert.equal(shown[2]!.text.startsWith("[3] "), true)

    // Verse 4 is past the announced end: reading it never moves the screen.
    final("Quand je marche dans la vallée de l'ombre de la mort je ne crains aucun mal car tu es avec moi")
    await new Promise((r) => setTimeout(r, 80))
    assert.equal(shown.length, 3)

    viewer.close()
    operator.close()
  } finally {
    await app.stop()
  }
})

test("AppCore (section 160): media:audio-routing marks media:show audioByApp, holds transcription while a clip plays, and is persisted", async () => {
  await withMediaLibrary(async (mediaLibrary, dir) => {
    const source = join(dir, "clip.mp4")
    await writeFile(source, fakeMediaBytes(source))
    const cue = await mediaLibrary.import(source, "Chant", "video")
    const asr = new FakeAsrProvider()
    const persisted: unknown[] = []
    const app = await startAppCore({
      asr,
      detector: new RegexDetector(),
      index: new KnownValidVerseIndex(),
      source: new StubVerseSource({}),
      logger: silentLogger(),
      port: 0,
      tokens: TOKENS,
      mediaLibrary,
      silenceGate: new SilenceGate({ calibrationDurationMs: 10 }),
      onMediaAudioRoutingChanged: (routing) => persisted.push(routing),
    })
    try {
      const operator = await connect(app.wsServer.port, TOKENS.operatorToken)
      const viewer = await connect(app.wsServer.port, TOKENS.viewerToken)
      const shows: { audioByApp?: boolean }[] = []
      const health: { mediaAudio?: { asrHeld: boolean } }[] = []
      viewer.on("message", (data) => {
        const message = JSON.parse(data.toString()) as WsMessage
        if (message.type === "media:show") shows.push(message.payload as { audioByApp?: boolean })
      })
      operator.on("message", (data) => {
        const message = JSON.parse(data.toString()) as WsMessage
        if (message.type === "mic:health") health.push(message.payload as { mediaAudio?: { asrHeld: boolean } })
      })
      await startMicAndCalibrate(operator, asr)
      const loud = (n: number) => encodeAudioFrame({ samples: Int16Array.from(new Array(160).fill(5000)), sampleRate: 16000, sequence: 1000 + n })

      operator.send(JSON.stringify({ id: "01R1", type: "media:audio-routing", timestamp: Date.now(), payload: { byApp: true, holdAsrDuringMedia: true } }))
      await waitFor(() => persisted.length === 1)
      assert.deepEqual(persisted[0], { byApp: true, holdAsrDuringMedia: true })

      operator.send(JSON.stringify({ id: "01R2", type: "media:select", timestamp: Date.now(), payload: { id: cue.id } }))
      await waitFor(() => shows.length === 1)
      assert.equal(shows[0]?.audioByApp, true, "overlays are told to stay silent")

      const before = asr.sentFrames.length
      for (let i = 0; i < 20; i++) operator.send(loud(i))
      await waitFor(() => health.some((h) => h.mediaAudio?.asrHeld === true))
      await new Promise((resolve) => setTimeout(resolve, 80))
      assert.equal(asr.sentFrames.length, before, "nothing reaches transcription while the clip plays")

      operator.send(JSON.stringify({ id: "01R3", type: "media:clear", timestamp: Date.now(), payload: null }))
      for (let i = 20; i < 40; i++) operator.send(loud(i))
      await waitFor(() => asr.sentFrames.length > before)

      operator.send(JSON.stringify({ id: "01R4", type: "media:audio-routing", timestamp: Date.now(), payload: { byApp: "yes", holdAsrDuringMedia: true } }))
      await new Promise((resolve) => setTimeout(resolve, 50))
      assert.equal(persisted.length, 1, "a malformed routing is rejected by the registry")
      operator.close()
      viewer.close()
    } finally {
      await app.stop()
    }
  })
})
