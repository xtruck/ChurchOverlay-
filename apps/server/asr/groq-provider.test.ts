import { test } from "node:test"
import assert from "node:assert/strict"
import {
  GroqProvider,
  MAX_PROMPT_CHARS,
  MAX_PROMPT_TOKENS,
  CONSERVATIVE_CHARS_PER_TOKEN,
  MAX_THROTTLED_BUFFER_MS,
  DEFAULT_RATE_LIMIT_REQUESTS,
  RateLimitError,
  GroqNetworkError,
  GroqHttpError,
  MAX_SERVER_ERROR_BACKOFF_MS,
} from "./groq-provider"
import type { AudioFrame, TranscriptResult } from "../../../packages/contracts"
import { Logger } from "../../../packages/shared/logger"
import { TranscriptionPolicy } from "./noise-mode"

function capturingLogger(): { logger: Logger; lines: unknown[] } {
  const lines: unknown[] = []
  const logger = new Logger({ minLevel: "debug", write: (line) => lines.push(JSON.parse(line)) })
  return { logger, lines }
}

function makeFrame(sampleValues: number[], sequence = 0): AudioFrame {
  return { samples: Int16Array.from(sampleValues), sampleRate: 16000, sequence }
}

// One second of audio at 16kHz.
function oneSecondFrame(sequence = 0): AudioFrame {
  return makeFrame(new Array(16000).fill(1000), sequence)
}

function frameForMs(durationMs: number, sequence = 0): AudioFrame {
  return makeFrame(new Array(Math.round(durationMs * 16)).fill(1000), sequence)
}

type CapturedRequest = { url: string; init: RequestInit | undefined }

function fakeFetch(
  responseFactory: (captured: CapturedRequest) => Response,
  captured: CapturedRequest[] = []
): typeof fetch {
  return (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const record = { url: String(input), init }
    captured.push(record)
    return responseFactory(record)
  }) as typeof fetch
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status })
}

test("GroqProvider: discardBufferedAudio() logs how much audio it threw away, and stays silent when there is none", async () => {
  const { logger, lines } = capturingLogger()
  const provider = new GroqProvider({ apiKey: "test-key", logger, chunkDurationMs: 5000, fetchImpl: fakeFetch(() => jsonResponse({ text: "x" })) })
  await provider.start()

  provider.discardBufferedAudio() // nothing buffered yet
  assert.equal(lines.filter((l) => (l as { event: string }).event === "asr.audio-discarded").length, 0)

  await provider.sendAudio(frameForMs(3000)) // below the 5 s chunk: stays buffered
  provider.discardBufferedAudio()
  const logged = lines.filter((l) => (l as { event: string }).event === "asr.audio-discarded") as Array<{ metadata: { durationMs: number } }>
  assert.equal(logged.length, 1)
  assert.equal(logged[0]!.metadata.durationMs, 3000)
})

test("GroqProvider: the audio of a chunk that got a 429 is re-queued and sent with the next flush, not lost", async () => {
  const captured: CapturedRequest[] = []
  let call = 0
  const fetchImpl = fakeFetch(() => {
    call += 1
    return call === 1
      ? jsonResponse({ error: { message: "Rate limit reached" } }, 429)
      : jsonResponse({ text: "Jean 3:16" })
  }, captured)
  const provider = new GroqProvider({ apiKey: "test-key", chunkDurationMs: 1000, fetchImpl })
  const errors: Error[] = []
  const results: TranscriptResult[] = []
  provider.onError((error) => errors.push(error))
  provider.onTranscript((result) => results.push(result))
  await provider.start()

  await provider.sendAudio(oneSecondFrame(0)) // this chunk gets the 429
  assert.equal(results.length, 0)
  assert.ok(errors[0] instanceof RateLimitError)

  await provider.sendAudio(oneSecondFrame(1)) // the next flush must carry the first second too
  assert.equal(captured.length, 2)
  const secondFile = (captured[1]!.init!.body as FormData).get("file") as Blob
  assert.equal(secondFile.size, 44 + 2 * 16000 * 2, "2 s of 16 kHz PCM16 plus the WAV header: the 429'd second was not lost")
  assert.equal(results.length, 1)
  assert.equal(results[0]!.text, "Jean 3:16")
})

test("GroqProvider: a re-queued 429 chunk never grows the buffer past MAX_THROTTLED_BUFFER_MS; the drop is logged", async () => {
  const { logger, lines } = capturingLogger()
  const fetchImpl = fakeFetch(() => jsonResponse({ error: { message: "Rate limit reached" } }, 429))
  const provider = new GroqProvider({ apiKey: "test-key", chunkDurationMs: 1000, fetchImpl, logger })
  provider.onError(() => {})
  await provider.start()

  // Every flush gets a 429. Buffered audio must stay bounded and any drop must be logged.
  for (let i = 0; i < 40; i++) await provider.sendAudio(oneSecondFrame(i))

  const buffered = (provider as unknown as { bufferedSampleCount: number }).bufferedSampleCount
  assert.ok(buffered / 16000 * 1000 <= MAX_THROTTLED_BUFFER_MS, "buffer stays within the throttle ceiling")
  assert.ok(lines.some((l) => (l as { event: string }).event === "asr.audio-discarded"), "the forced drop is logged")
})

test("GroqProvider: constructor requires an apiKey", () => {
  assert.throws(() => new GroqProvider({ apiKey: "" }))
})

test("GroqProvider: sendAudio() before start() throws", async () => {
  const provider = new GroqProvider({ apiKey: "test-key" })
  await assert.rejects(() => provider.sendAudio(oneSecondFrame()))
})

test("GroqProvider: automatically transcribes once the chunk duration is reached, emitting a final transcript", async () => {
  const captured: CapturedRequest[] = []
  const provider = new GroqProvider({
    apiKey: "test-key",
    chunkDurationMs: 1000, // 1 second
    fetchImpl: fakeFetch(() => jsonResponse({ text: "For God so loved the world" }), captured),
  })

  const results: unknown[] = []
  provider.onTranscript((r) => results.push(r))

  await provider.start()
  await provider.sendAudio(oneSecondFrame(0)) // exactly 1s of audio -> triggers a flush

  assert.equal(captured.length, 1)
  assert.equal(results.length, 1)
  const result = results[0] as { text: string; state: string; sequence: number }
  assert.equal(result.text, "For God so loved the world")
  assert.equal(result.state, "final")
  assert.equal(result.sequence, 1)
})

// ARCHITECTURE.md section 73: a confirmed real Whisper failure mode —
// fed unclear/ambient audio, it sometimes hallucinates fluent text in a
// language never spoken, instead of returning empty output. This app's
// only supported languages (French, English) are both pure Latin script,
// so any non-Latin-script result is noise, dropped at the source.
test("GroqProvider: a transcript containing non-Latin script (e.g. hallucinated Chinese) is silently dropped, not emitted or errored", async () => {
  const provider = new GroqProvider({
    apiKey: "test-key",
    chunkDurationMs: 1000,
    fetchImpl: fakeFetch(() => jsonResponse({ text: "你好，世界" })),
  })
  const results: unknown[] = []
  const errors: Error[] = []
  provider.onTranscript((r) => results.push(r))
  provider.onError((e) => errors.push(e))

  await provider.start()
  await provider.sendAudio(oneSecondFrame(0))

  assert.equal(results.length, 0)
  assert.equal(errors.length, 0)
})

test("GroqProvider: a transcript mixing real French/English text with a stray non-Latin character is still dropped (whole-chunk, not partial)", async () => {
  const provider = new GroqProvider({
    apiKey: "test-key",
    chunkDurationMs: 1000,
    fetchImpl: fakeFetch(() => jsonResponse({ text: "Turn to John 3:16 世界" })),
  })
  const results: unknown[] = []
  provider.onTranscript((r) => results.push(r))

  await provider.start()
  await provider.sendAudio(oneSecondFrame(0))

  assert.equal(results.length, 0)
})

// ARCHITECTURE.md production audit (section 74): a debug-level (never
// warn) trace of every dropped chunk, so a report of "this bug is still
// happening" can be checked against a specific build's logs.
test("GroqProvider: a dropped non-Latin-script transcript is traced via the optional logger, truncated, at debug level", async () => {
  const { logger, lines } = capturingLogger()
  const provider = new GroqProvider({
    apiKey: "test-key",
    chunkDurationMs: 1000,
    logger,
    fetchImpl: fakeFetch(() => jsonResponse({ text: "你好，世界。这是一段很长的被幻觉出来的中文文本，用来测试截断行为是否正常工作。" })),
  })
  provider.onTranscript(() => {})

  await provider.start()
  await provider.sendAudio(oneSecondFrame(0))

  assert.equal(lines.length, 1)
  const entry = lines[0] as { level: string; event: string; metadata: { textPreview: string } }
  assert.equal(entry.level, "debug")
  assert.equal(entry.event, "transcript.non-latin-script-dropped")
  assert.ok(entry.metadata.textPreview.length <= 80)
})

test("GroqProvider: a normal, accepted transcript logs nothing — the debug trace is only for dropped chunks", async () => {
  const { logger, lines } = capturingLogger()
  const provider = new GroqProvider({
    apiKey: "test-key",
    chunkDurationMs: 1000,
    logger,
    fetchImpl: fakeFetch(() => jsonResponse({ text: "Turn to John 3:16" })),
  })
  provider.onTranscript(() => {})

  await provider.start()
  await provider.sendAudio(oneSecondFrame(0))

  assert.equal(lines.length, 0)
})

test("GroqProvider: without a logger configured, a dropped non-Latin-script transcript still doesn't throw", async () => {
  const provider = new GroqProvider({
    apiKey: "test-key",
    chunkDurationMs: 1000,
    fetchImpl: fakeFetch(() => jsonResponse({ text: "你好，世界" })),
  })
  provider.onTranscript(() => {})

  await provider.start()
  await assert.doesNotReject(() => provider.sendAudio(oneSecondFrame(0)))
})

test("GroqProvider: sends the expected multipart fields (model, response_format) and auth header", async () => {
  const captured: CapturedRequest[] = []
  const provider = new GroqProvider({
    apiKey: "test-key",
    model: "whisper-large-v3",
    chunkDurationMs: 1000,
    fetchImpl: fakeFetch(() => jsonResponse({ text: "x" }), captured),
  })
  provider.onTranscript(() => {})

  await provider.start()
  await provider.sendAudio(oneSecondFrame(0))

  assert.equal(captured.length, 1)
  const request = captured[0]
  assert.equal(request?.init?.method, "POST")
  const headers = request?.init?.headers as Record<string, string>
  assert.equal(headers.Authorization, "Bearer test-key")

  const form = request?.init?.body as FormData
  assert.equal(form.get("model"), "whisper-large-v3")
  assert.equal(form.get("response_format"), "verbose_json")
  assert.ok(form.get("file") instanceof Blob)
})

// TASK B: the prompt field is a real FormData field and its content comes
// from setCurrentVerseRef() — the actual last-shown reference, not a
// hard-coded value.
test("GroqProvider: prompt field is sent, includes the real current verse reference from setCurrentVerseRef()", async () => {
  const captured: CapturedRequest[] = []
  const provider = new GroqProvider({
    apiKey: "test-key",
    chunkDurationMs: 1000,
    fetchImpl: fakeFetch(() => jsonResponse({ text: "x" }), captured),
  })
  provider.onTranscript(() => {})

  provider.setCurrentVerseRef("Jean 3:16")
  await provider.start()
  await provider.sendAudio(oneSecondFrame(0))

  assert.equal(captured.length, 1)
  const form = captured[0]?.init?.body as FormData
  const prompt = form.get("prompt")
  assert.ok(typeof prompt === "string" && prompt.length > 0, "prompt field must be present")
  assert.ok(prompt.includes("Jean 3:16"), "prompt must contain the real current verse reference")
  assert.ok(prompt.includes("chapitre") && prompt.includes("verset"), "prompt must contain command keywords")
})

// PROD AUDIT 2026-09 (point 4), the contract half: the tests around this
// one inspect the prompt's CONTENT. The audit's finding was "zero tests
// inspect the real prompt field", so the field NAME and its unconditional
// presence deserve an explicit pin of their own: Groq's
// /audio/transcriptions endpoint documents the field as exactly "prompt",
// and a silent rename (or omitting it when no reference is set) would
// disable the lexical bias entirely while every content assertion above
// kept passing.
test("GroqProvider: the FormData sent to fetch uses the exact field name 'prompt', and always includes it", async () => {
  const captured: CapturedRequest[] = []
  const provider = new GroqProvider({
    apiKey: "test-key",
    chunkDurationMs: 1000,
    fetchImpl: fakeFetch(() => jsonResponse({ text: "x" }), captured),
  })
  provider.onTranscript(() => {})

  await provider.start()
  // Deliberately NO setCurrentVerseRef() call: the field must be present
  // even in the no-reference case.
  await provider.sendAudio(oneSecondFrame(0))

  assert.equal(captured.length, 1)
  assert.equal(captured[0]?.init?.method, "POST")
  const form = captured[0]?.init?.body as FormData
  assert.ok(form instanceof FormData, "the body must be a real FormData instance")

  const fieldNames = Array.from(form.keys())
  assert.ok(
    fieldNames.includes("prompt"),
    `FormData must include a 'prompt' field; got: ${fieldNames.join(", ")}`
  )
  // A near-miss name (typo, or the older OpenAI-style "text_prompt") is
  // silently ignored by Groq — no error, no bias — so pin its absence.
  assert.ok(!fieldNames.includes("text_prompt"), "'text_prompt' is not the documented field name")
  assert.ok(!fieldNames.includes("prompts"), "the field name is singular 'prompt'")

  const prompt = form.get("prompt")
  assert.ok(
    typeof prompt === "string" && prompt.length > 0,
    "prompt must be a non-empty string even when no verse reference is set"
  )
})

// TASK B: a very long reference must not blow Groq's documented 224-token
// prompt limit — the dynamic part is dropped whole (never truncated
// mid-word) when the budget is exceeded.
test("GroqProvider: an over-budget verse reference is dropped whole from the prompt, not truncated", async () => {
  const captured: CapturedRequest[] = []
  const provider = new GroqProvider({
    apiKey: "test-key",
    chunkDurationMs: 1000,
    fetchImpl: fakeFetch(() => jsonResponse({ text: "x" }), captured),
  })
  provider.onTranscript(() => {})

  provider.setCurrentVerseRef("X".repeat(1000))
  await provider.start()
  await provider.sendAudio(oneSecondFrame(0))

  const form = captured[0]?.init?.body as FormData
  const prompt = form.get("prompt") as string
  assert.ok(typeof prompt === "string" && prompt.length > 0)
  assert.ok(prompt.length <= MAX_PROMPT_CHARS, "prompt must stay within the character budget")
  assert.ok(!prompt.includes("XXXX"), "over-budget reference must be dropped, not truncated")
  assert.ok(prompt.includes("chapitre"), "static keyword base must survive")
})

// PROD AUDIT 2026-09 (point 5): the documented 224-token limit must be an
// enforced, testable invariant — not just a comment. The previous 800-char
// budget was derived from an English "~4 chars/token" rule that is too
// optimistic for accented French (~3.3-3.5), so 800 chars could exceed 224
// tokens. This test fails the build if the budget is ever raised back above
// the derivation, or if a real prompt is ever longer than the budget.
test("GroqProvider: the prompt never exceeds the documented 224-token budget, with or without a verse reference", async () => {
  // The budget itself must be derived from the documented limit, not chosen.
  assert.ok(
    MAX_PROMPT_CHARS <= MAX_PROMPT_TOKENS * CONSERVATIVE_CHARS_PER_TOKEN,
    `budget ${MAX_PROMPT_CHARS} chars exceeds ${MAX_PROMPT_TOKENS} tokens at ${CONSERVATIVE_CHARS_PER_TOKEN} chars/token`
  )

  const captured: CapturedRequest[] = []
  let callCount = 0
  const provider = new GroqProvider({
    apiKey: "test-key",
    chunkDurationMs: 1000,
    fetchImpl: fakeFetch(() => {
      callCount += 1
      return jsonResponse({ text: `chunk-${callCount}` })
    }, captured),
  })
  provider.onTranscript(() => {})

  await provider.start()
  await provider.sendAudio(oneSecondFrame(0)) // flush 1: static base only
  provider.setCurrentVerseRef("Jean 3:16")
  await provider.sendAudio(oneSecondFrame(1)) // flush 2: base + real reference

  assert.equal(captured.length, 2)
  const baseOnly = (captured[0]?.init?.body as FormData).get("prompt") as string
  const withRef = (captured[1]?.init?.body as FormData).get("prompt") as string

  assert.ok(baseOnly.length <= MAX_PROMPT_CHARS, `static base is ${baseOnly.length} chars, budget ${MAX_PROMPT_CHARS}`)
  assert.ok(withRef.length <= MAX_PROMPT_CHARS, `prompt with reference is ${withRef.length} chars, budget ${MAX_PROMPT_CHARS}`)
  assert.ok(withRef.includes("Jean 3:16"), "the reference must actually be present in the accepted prompt")
})

// PROD AUDIT 2026-09 (point 5): regression guard for the reported duplicate
// book name. Measured on the current source: 56 entries, 56 unique — the
// reported "jean listed twice (57 entries / 56 unique)" does NOT reproduce.
// This test pins uniqueness of the real, sent prompt so it cannot regress.
test("GroqProvider: the sent prompt lists no Bible book name twice", async () => {
  const captured: CapturedRequest[] = []
  const provider = new GroqProvider({
    apiKey: "test-key",
    chunkDurationMs: 1000,
    fetchImpl: fakeFetch(() => jsonResponse({ text: "x" }), captured),
  })
  provider.onTranscript(() => {})

  await provider.start()
  await provider.sendAudio(oneSecondFrame(0))

  const prompt = (captured[0]?.init?.body as FormData).get("prompt") as string
  // The prompt is "<keywords>. <book, book, ...>[. Référence actuelle: ...]"
  const bookSegment = prompt.split(". ")[1]
  assert.ok(typeof bookSegment === "string" && bookSegment.length > 0, "book segment must be present")

  const books = bookSegment.split(", ").map((b) => b.trim()).filter((b) => b.length > 0)
  assert.ok(books.length >= 50, `expected the full book list, got ${books.length} entries`)

  const duplicates = books.filter((b, i) => books.indexOf(b) !== i)
  assert.deepEqual(duplicates, [], `duplicate book names in prompt: ${duplicates.join(", ")}`)
})

// TASK B: clearVerse() — setCurrentVerseRef(null) — removes the reference
// from subsequent prompts (no stale reference leaking between verses).
test("GroqProvider: setCurrentVerseRef(null) clears the reference from the prompt", async () => {
  const captured: CapturedRequest[] = []
  let callCount = 0
  const provider = new GroqProvider({
    apiKey: "test-key",
    chunkDurationMs: 1000,
    fetchImpl: fakeFetch(() => {
      callCount += 1
      return jsonResponse({ text: `chunk-${callCount}` })
    }, captured),
  })
  provider.onTranscript(() => {})

  await provider.start()
  provider.setCurrentVerseRef("Jean 3:16")
  await provider.sendAudio(oneSecondFrame(0)) // flush 1: ref present
  provider.setCurrentVerseRef(null)
  await provider.sendAudio(oneSecondFrame(1)) // flush 2: ref cleared

  assert.equal(captured.length, 2)
  const prompt1 = (captured[0]?.init?.body as FormData).get("prompt") as string
  const prompt2 = (captured[1]?.init?.body as FormData).get("prompt") as string
  assert.ok(prompt1.includes("Jean 3:16"))
  assert.ok(!prompt2.includes("Jean 3:16"))
})

// PROD AUDIT 2026-09 (point 6), direction 1: the reference is read at FLUSH
// time, not at buffer time. Audio is buffered first with NO reference set,
// then a reference is set while that same audio is still buffered, then the
// chunk is completed. If the value were captured at buffer time this prompt
// would carry no reference at all — asserting it IS present pins the real
// capture point, so a future "snapshot at buffer time" change cannot pass
// silently.
test("GroqProvider: currentVerseRef is read at flush time, not at buffer time", async () => {
  const captured: CapturedRequest[] = []
  const provider = new GroqProvider({
    apiKey: "test-key",
    chunkDurationMs: 1000, // 1s chunks
    fetchImpl: fakeFetch(() => jsonResponse({ text: "x" }), captured),
  })
  provider.onTranscript(() => {})

  await provider.start()
  // Half a second of audio: buffered, NOT yet flushed (500ms < 1000ms).
  await provider.sendAudio(makeFrame(new Array(8000).fill(1000), 0))
  assert.equal(captured.length, 0, "half a chunk must not flush")

  // The verse changes AFTER this audio was buffered but BEFORE it flushes.
  provider.setCurrentVerseRef("Romains 8:28")

  // Complete the chunk — this is the flush that turns buffered audio into a
  // request, and it is the point at which the reference is read.
  await provider.sendAudio(makeFrame(new Array(8000).fill(1000), 1))

  assert.equal(captured.length, 1)
  const prompt = (captured[0]?.init?.body as FormData).get("prompt") as string
  assert.ok(
    prompt.includes("Romains 8:28"),
    "the flush must use the reference current AT FLUSH TIME (buffer-time capture would have sent none)"
  )
})

// PROD AUDIT 2026-09 (point 6), direction 2: a setCurrentVerseRef() that
// arrives while a request is ALREADY IN FLIGHT cannot change that request —
// its FormData was fully built (buildPrompt() runs synchronously right
// before fetchImpl) before the change happened. The change applies only to
// the NEXT flush. This is the precise, bounded statement of the race the
// audit flagged, and it is correct behavior, not a bug: the in-flight audio
// was spoken while the old verse was on screen, so the old verse is the
// right lexical-bias hint for it.
test("GroqProvider: a setCurrentVerseRef() while a request is in flight does not change that request, only the next flush", async () => {
  const captured: CapturedRequest[] = []
  let resolveFetch: ((response: Response) => void) | undefined
  // Only the FIRST request is held open (the one we want to observe "in
  // flight"). The second flush at the end of this test must resolve
  // normally, otherwise it would await a promise nothing ever settles and
  // the test would hang rather than fail.
  let fetchCallCount = 0
  const deferredFetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    captured.push({ url: String(input), init })
    fetchCallCount++
    if (fetchCallCount > 1) return jsonResponse({ text: "x" })
    return await new Promise<Response>((resolve) => {
      resolveFetch = resolve
    })
  }) as typeof fetch

  const provider = new GroqProvider({
    apiKey: "test-key",
    chunkDurationMs: 1000,
    fetchImpl: deferredFetch,
  })
  provider.onTranscript(() => {})

  provider.setCurrentVerseRef("Jean 3:16")
  await provider.start()

  // Kick off a flush but deliberately DON'T await it: the request is now
  // dispatched and awaiting a response — the "in flight" state.
  const inFlight = provider.sendAudio(oneSecondFrame(0))
  assert.equal(captured.length, 1, "the request must be dispatched synchronously")
  const sentPrompt = (captured[0]?.init?.body as FormData).get("prompt") as string
  assert.ok(sentPrompt.includes("Jean 3:16"), "the dispatched request carries the ref from dispatch time")

  // The operator changes the verse while that request is still in flight.
  provider.setCurrentVerseRef("Romains 8:28")

  assert.ok(resolveFetch, "fetch must have been called and be awaiting its response")
  resolveFetch(jsonResponse({ text: "x" }))
  await inFlight

  // The already-dispatched request is unaffected: its FormData was built
  // before the change.
  const afterFlight = (captured[0]?.init?.body as FormData).get("prompt") as string
  assert.ok(afterFlight.includes("Jean 3:16"), "in-flight request keeps its dispatch-time reference")
  assert.ok(!afterFlight.includes("Romains 8:28"), "in-flight request must NOT pick up the later reference")

  // ...and the change does apply to the next flush.
  await provider.sendAudio(oneSecondFrame(1))
  assert.equal(captured.length, 2)
  const nextPrompt = (captured[1]?.init?.body as FormData).get("prompt") as string
  assert.ok(nextPrompt.includes("Romains 8:28"), "the new reference applies to the next flush")
})

// TASK B: FR/PT language divergence is observable in logs without altering
// the transcript. Requires the logger AND language: "fr" to be configured.
test("GroqProvider: a Portuguese-looking transcript under language 'fr' logs a language-divergence event, transcript unchanged", async () => {
  const { logger, lines } = capturingLogger()
  const captured: CapturedRequest[] = []
  const ptText = "Não, obrigado senhor deus da salvação eterna"
  const provider = new GroqProvider({
    apiKey: "test-key",
    language: "fr",
    logger,
    chunkDurationMs: 1000,
    fetchImpl: fakeFetch(() => jsonResponse({ text: ptText }), captured),
  })
  const results: { text: string }[] = []
  provider.onTranscript((r) => results.push(r as { text: string }))

  await provider.start()
  await provider.sendAudio(oneSecondFrame(0))

  assert.equal(results.length, 1)
  assert.equal(results[0]?.text, ptText, "transcript itself must not be altered")

  const divergences = lines.filter(
    (l) => (l as { event: string }).event === "transcript.language-divergence"
  )
  assert.equal(divergences.length, 1, "exactly one divergence event should be logged")
})

// ...and French text under language 'fr' logs no divergence event.
test("GroqProvider: a normal French transcript under language 'fr' logs no divergence event", async () => {
  const { logger, lines } = capturingLogger()
  const provider = new GroqProvider({
    apiKey: "test-key",
    language: "fr",
    logger,
    chunkDurationMs: 1000,
    fetchImpl: fakeFetch(() => jsonResponse({ text: "Turn with me to Jean chapitre 3 verset 16" })),
  })
  provider.onTranscript(() => {})

  await provider.start()
  await provider.sendAudio(oneSecondFrame(0))

  const divergences = lines.filter(
    (l) => (l as { event: string }).event === "transcript.language-divergence"
  )
  assert.equal(divergences.length, 0)
})

test("GroqProvider: does not flush again until another full chunk accumulates, and increments sequence per chunk", async () => {
  const captured: CapturedRequest[] = []
  let callCount = 0
  const provider = new GroqProvider({
    apiKey: "test-key",
    chunkDurationMs: 1000,
    fetchImpl: fakeFetch(() => {
      callCount += 1
      return jsonResponse({ text: `chunk-${callCount}` })
    }, captured),
  })
  const results: { text: string; sequence: number; correlationId: string }[] = []
  provider.onTranscript((r) => results.push(r as (typeof results)[number]))

  await provider.start()
  await provider.sendAudio(oneSecondFrame(0)) // triggers flush #1
  await provider.sendAudio(oneSecondFrame(1)) // triggers flush #2

  assert.equal(captured.length, 2)
  assert.equal(results.length, 2)
  assert.equal(results[0]?.sequence, 1)
  assert.equal(results[1]?.sequence, 2)
  // AGENTS.md section 23: each utterance is its own processing chain.
  assert.ok(results[0]?.correlationId)
  assert.ok(results[1]?.correlationId)
  assert.notEqual(results[0]?.correlationId, results[1]?.correlationId)
})

test("GroqProvider: stop() flushes any remaining buffered audio below the chunk threshold", async () => {
  const captured: CapturedRequest[] = []
  const provider = new GroqProvider({
    apiKey: "test-key",
    chunkDurationMs: 5000, // 5s, never reached by a single 1s frame
    fetchImpl: fakeFetch(() => jsonResponse({ text: "partial buffer flushed on stop" }), captured),
  })
  const results: unknown[] = []
  provider.onTranscript((r) => results.push(r))

  await provider.start()
  await provider.sendAudio(oneSecondFrame(0)) // below threshold, no flush yet
  assert.equal(captured.length, 0)

  await provider.stop()
  assert.equal(captured.length, 1)
  assert.equal(results.length, 1)
})

test("GroqProvider: stop() with no buffered audio does not make a request", async () => {
  const captured: CapturedRequest[] = []
  const provider = new GroqProvider({
    apiKey: "test-key",
    fetchImpl: fakeFetch(() => jsonResponse({ text: "should not be called" }), captured),
  })
  await provider.start()
  await provider.stop()
  assert.equal(captured.length, 0)
})

test("GroqProvider: a non-OK response with Groq's real error shape reports via onError, not a thrown exception", async () => {
  const provider = new GroqProvider({
    apiKey: "test-key",
    chunkDurationMs: 1000,
    fetchImpl: fakeFetch(() =>
      jsonResponse(
        { error: { message: "The model `bad` does not exist", type: "invalid_request_error" } },
        404
      )
    ),
  })
  provider.onTranscript(() => {
    throw new Error("should not emit a transcript on failure")
  })

  const errors: Error[] = []
  provider.onError((e) => errors.push(e))

  await provider.start()
  await assert.doesNotReject(() => provider.sendAudio(oneSecondFrame(0)))

  assert.equal(errors.length, 1)
  assert.match(errors[0]?.message ?? "", /does not exist/)
})

test("GroqProvider: a 200 response missing the text field reports via onError", async () => {
  const provider = new GroqProvider({
    apiKey: "test-key",
    chunkDurationMs: 1000,
    fetchImpl: fakeFetch(() => jsonResponse({ x_groq: { id: "req_123" } })),
  })

  const errors: Error[] = []
  provider.onError((e) => errors.push(e))
  provider.onTranscript(() => {})

  await provider.start()
  await provider.sendAudio(oneSecondFrame(0))

  assert.equal(errors.length, 1)
})

test("GroqProvider: an empty transcript response is dropped without emitting a final result", async () => {
  const provider = new GroqProvider({
    apiKey: "test",
    fetchImpl: async () => new Response(JSON.stringify({ text: "   " }), { status: 200 }),
  })
  const results: TranscriptResult[] = []
  provider.onTranscript((result) => results.push(result))
  await provider.start()
  await provider.sendAudio({ samples: new Int16Array(32000), sampleRate: 16000, sequence: 1 })
  assert.equal(results.length, 0)
})

test("GroqProvider: a network failure is reported and rejected without retrying or emitting a transcript", async () => {
  const { logger, lines } = capturingLogger()
  let requests = 0
  const provider = new GroqProvider({
    apiKey: "test-key",
    chunkDurationMs: 1000,
    fetchImpl: (async () => {
      requests += 1
      throw new Error("network down")
    }) as typeof fetch,
    logger,
  })
  const errors: Error[] = []
  const results: TranscriptResult[] = []
  provider.onError((e) => errors.push(e))
  provider.onTranscript((result) => results.push(result))

  await provider.start()
  await assert.rejects(() => provider.sendAudio(oneSecondFrame(0)), GroqNetworkError)
  assert.equal(errors.length, 1)
  assert.match(errors[0]?.message ?? "", /network down/)
  assert.equal(requests, 1)
  assert.equal(results.length, 0)
  assert.ok(lines.some((line) =>
    (line as { event: string; metadata?: { reason?: string; retryAttempted?: boolean } }).event === "asr.audio-discarded" &&
    (line as { metadata?: { reason?: string; retryAttempted?: boolean } }).metadata?.reason === "groq-network" &&
    (line as { metadata?: { retryAttempted?: boolean } }).metadata?.retryAttempted === false
  ))
})

test("GroqProvider: stop during rate limiting reports and drops its bounded tail instead of resolving as a successful flush", async () => {
  const captured: CapturedRequest[] = []
  const { logger, lines } = capturingLogger()
  const provider = new GroqProvider({
    apiKey: "test-key",
    chunkDurationMs: 1000,
    now: () => 0,
    fetchImpl: fakeFetch(() => jsonResponse({ text: "ok" }), captured),
    logger,
  })
  const errors: Error[] = []
  const results: TranscriptResult[] = []
  provider.onError((error) => errors.push(error))
  provider.onTranscript((result) => results.push(result))
  await provider.start()
  for (let i = 0; i < DEFAULT_RATE_LIMIT_REQUESTS; i++) {
    await provider.sendAudio(oneSecondFrame(i))
  }
  await provider.sendAudio(oneSecondFrame(DEFAULT_RATE_LIMIT_REQUESTS))

  await assert.rejects(() => provider.stop(), /could not transcribe buffered audio/)
  assert.equal(captured.length, DEFAULT_RATE_LIMIT_REQUESTS)
  assert.ok(errors.some((error) => error instanceof RateLimitError))
  assert.equal((provider as unknown as { bufferedSampleCount: number }).bufferedSampleCount, 0)
  assert.ok(lines.some((line) =>
    (line as { event: string; metadata?: { reason?: string; durationMs?: number } }).event === "asr.audio-discarded" &&
    (line as { metadata?: { reason?: string } }).metadata?.reason === "stop-undelivered"
  ))
  assert.equal(results.length, DEFAULT_RATE_LIMIT_REQUESTS)
})

test("GroqProvider: 25 closely spaced utterances make at most DEFAULT_RATE_LIMIT_REQUESTS fetch calls in one 60-second window", async () => {
  const captured: CapturedRequest[] = []
  let now = 0
  const provider = new GroqProvider({
    apiKey: "test-key",
    chunkDurationMs: 1000,
    now: () => now,
    fetchImpl: fakeFetch(() => jsonResponse({ text: "x" }), captured),
  })
  provider.onTranscript(() => {})

  await provider.start()
  for (let i = 0; i < DEFAULT_RATE_LIMIT_REQUESTS; i++) {
    await provider.sendAudio(oneSecondFrame(i))
    now += 100
  }
  for (let i = DEFAULT_RATE_LIMIT_REQUESTS; i < 25; i++) {
    await provider.sendAudio(frameForMs(100, i))
    now += 100
  }

  assert.ok(captured.length <= DEFAULT_RATE_LIMIT_REQUESTS)
})

test("GroqProvider: once MAX_THROTTLED_BUFFER_MS is buffered, throttling permits one bounded flush", async () => {
  const captured: CapturedRequest[] = []
  const provider = new GroqProvider({
    apiKey: "test-key",
    chunkDurationMs: 1000,
    now: () => 0,
    fetchImpl: fakeFetch(() => jsonResponse({ text: "x" }), captured),
  })
  provider.onTranscript(() => {})

  await provider.start()
  for (let i = 0; i < DEFAULT_RATE_LIMIT_REQUESTS; i++) {
    await provider.sendAudio(oneSecondFrame(i))
  }
  const requestsBeforeThrottle = captured.length

  const throttledFrames = Math.ceil(MAX_THROTTLED_BUFFER_MS / 1000)
  for (let i = 0; i < throttledFrames; i++) {
    await provider.sendAudio(oneSecondFrame(DEFAULT_RATE_LIMIT_REQUESTS + i))
  }

  assert.equal(requestsBeforeThrottle, DEFAULT_RATE_LIMIT_REQUESTS)
  assert.ok(captured.length > requestsBeforeThrottle)
})

test("GroqProvider: a numeric retry_after produces RateLimitError.retryAfterMs in milliseconds", async () => {
  const provider = new GroqProvider({
    apiKey: "test-key",
    chunkDurationMs: 1000,
    fetchImpl: fakeFetch(() => jsonResponse({ error: { retry_after: 3, message: "rate limited" } }, 429)),
  })
  const errors: Error[] = []
  provider.onError((error) => errors.push(error))

  await provider.start()
  await provider.sendAudio(oneSecondFrame())

  assert.equal(errors.length, 1)
  assert.ok(errors[0] instanceof RateLimitError)
  assert.equal((errors[0] as RateLimitError).retryAfterMs, 3000)
})

test("GroqProvider: a textual retry-after message produces the same RateLimitError.retryAfterMs as numeric retry_after", async () => {
  const provider = new GroqProvider({
    apiKey: "test-key",
    chunkDurationMs: 1000,
    fetchImpl: fakeFetch(() => jsonResponse({ error: { message: "Please try again in 3s" } }, 429)),
  })
  const errors: Error[] = []
  provider.onError((error) => errors.push(error))

  await provider.start()
  await provider.sendAudio(oneSecondFrame())

  assert.equal(errors.length, 1)
  assert.ok(errors[0] instanceof RateLimitError)
  assert.equal((errors[0] as RateLimitError).retryAfterMs, 3000)
})

function retryAfterResponse(seconds: string | null, body: unknown = { error: { message: "rate limited" } }): Response {
  return new Response(JSON.stringify(body), { status: 429, headers: seconds === null ? {} : { "retry-after": seconds } })
}

test("GroqProvider: a Retry-After header on 429 pauses requests until it elapses, then resumes", async () => {
  const captured: CapturedRequest[] = []
  const clock = { t: 1_000_000 }
  let calls = 0
  const provider = new GroqProvider({
    apiKey: "test-key",
    chunkDurationMs: 1000,
    now: () => clock.t,
    fetchImpl: fakeFetch(() => (++calls === 1 ? retryAfterResponse("20") : jsonResponse({ text: "ok" })), captured),
  })
  const errors: Error[] = []
  provider.onError((error) => errors.push(error))
  await provider.start()

  await provider.sendAudio(oneSecondFrame(0))
  assert.equal(captured.length, 1)
  assert.equal((errors[0] as RateLimitError).retryAfterMs, 20_000)

  clock.t += 5_000
  await provider.sendAudio(oneSecondFrame(1))
  assert.equal(captured.length, 1, "no request while Retry-After is pending")

  clock.t += 16_000
  await provider.sendAudio(oneSecondFrame(2))
  assert.equal(captured.length, 2, "resumes after Retry-After; the audio buffered meanwhile is sent")
})

test("GroqProvider: the Retry-After header wins over the body hint, and is capped at the rate-limit window", async () => {
  const clock = { t: 1_000_000 }
  const provider = new GroqProvider({
    apiKey: "test-key",
    chunkDurationMs: 1000,
    now: () => clock.t,
    fetchImpl: fakeFetch(() => retryAfterResponse("5", { error: { retry_after: 3, message: "x" } })),
  })
  const errors: Error[] = []
  provider.onError((error) => errors.push(error))
  await provider.start()
  await provider.sendAudio(oneSecondFrame(0))
  assert.equal((errors[0] as RateLimitError).retryAfterMs, 5000)

  let requests = 0
  const cappedFetch = fakeFetch(() => { requests += 1; return retryAfterResponse("86400") })
  const cappedProvider = new GroqProvider({ apiKey: "k", chunkDurationMs: 1000, now: () => clock.t, fetchImpl: cappedFetch })
  cappedProvider.onError(() => {})
  await cappedProvider.start()
  await cappedProvider.sendAudio(oneSecondFrame(0))
  clock.t += 61_000
  await cappedProvider.sendAudio(oneSecondFrame(1))
  assert.equal(requests, 2, "an absurd Retry-After never silences ASR for more than a minute")
})

test("GroqProvider: a malformed or absent Retry-After header does not pause requests", async () => {
  for (const header of [null, "soon", "-4", "0", ""]) {
    let requests = 0
    const provider = new GroqProvider({
      apiKey: "test-key",
      chunkDurationMs: 1000,
      fetchImpl: fakeFetch(() => { requests += 1; return retryAfterResponse(header) }),
    })
    provider.onError(() => {})
    await provider.start()
    await provider.sendAudio(oneSecondFrame(0))
    await provider.sendAudio(oneSecondFrame(1))
    assert.equal(requests, 2, `header ${JSON.stringify(header)}`)
  }
})

test("GroqProvider: three consecutive 429 responses invoke onRateLimitedSustained once", async () => {
  const provider = new GroqProvider({
    apiKey: "test-key",
    chunkDurationMs: 1000,
    fetchImpl: fakeFetch(() => jsonResponse({ error: { message: "rate limited" } }, 429)),
  })
  let sustainedCalls = 0
  provider.onRateLimitedSustained(() => {
    sustainedCalls += 1
  })

  await provider.start()
  await provider.sendAudio(oneSecondFrame(0))
  await provider.sendAudio(oneSecondFrame(1))
  await provider.sendAudio(oneSecondFrame(2))

  assert.equal(sustainedCalls, 1)
})

// Production audit (2026-09): the fetch() call had no timeout at all, so a
// single stalled connection (no response, no rejection — a real network
// failure mode, not merely slow) would leave that request's promise
// unresolved forever. A fetchImpl that never settles on its own, but
// honors AbortSignal like the real fetch/undici implementation does,
// reproduces exactly that stall so the fix can be verified without
// actually waiting out a real hang.
function hangingFetch(): typeof fetch {
  return (async (_input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    return await new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => {
        reject(new DOMException("The operation was aborted.", "AbortError"))
      })
    })
  }) as typeof fetch
}

test("GroqProvider: a request that never resolves is aborted, reported, rejected, and never emits a transcript", async () => {
  const { logger, lines } = capturingLogger()
  const provider = new GroqProvider({
    apiKey: "test-key",
    chunkDurationMs: 1000,
    requestTimeoutMs: 20,
    fetchImpl: hangingFetch(),
    logger,
  })
  const errors: Error[] = []
  const results: TranscriptResult[] = []
  provider.onError((error) => errors.push(error))
  provider.onTranscript((result) => results.push(result))

  await provider.start()
  await assert.rejects(() => provider.sendAudio(oneSecondFrame()), GroqNetworkError)

  assert.equal(errors.length, 1)
  assert.match(errors[0]?.message ?? "", /timed out after 20ms/)
  assert.equal(results.length, 0)
  assert.ok(lines.some((line) =>
    (line as { event: string; metadata?: { reason?: string; retryAttempted?: boolean } }).event === "asr.audio-discarded" &&
    (line as { metadata?: { reason?: string; retryAttempted?: boolean } }).metadata?.reason === "groq-timeout" &&
    (line as { metadata?: { retryAttempted?: boolean } }).metadata?.retryAttempted === false
  ))
})

test("GroqProvider: request timeout also covers a stalled response body", async () => {
  const fetchImpl = (async (_input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const response = new Response()
    Object.defineProperty(response, "text", {
      value: () => new Promise<unknown>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(new DOMException("The operation was aborted.", "AbortError"))
        })
      }),
    })
    return response
  }) as typeof fetch
  const provider = new GroqProvider({
    apiKey: "test-key",
    chunkDurationMs: 1000,
    requestTimeoutMs: 20,
    fetchImpl,
  })
  const results: TranscriptResult[] = []
  provider.onTranscript((result) => results.push(result))
  await provider.start()
  await assert.rejects(() => provider.sendAudio(oneSecondFrame()), GroqNetworkError)
  assert.deepEqual(results, [])
})

test("GroqProvider: three consecutive timed-out requests invoke onRateLimitedSustained once, same as sustained 429s", async () => {
  const provider = new GroqProvider({
    apiKey: "test-key",
    chunkDurationMs: 1000,
    requestTimeoutMs: 20,
    fetchImpl: hangingFetch(),
  })
  let sustainedCalls = 0
  provider.onRateLimitedSustained(() => {
    sustainedCalls += 1
  })

  await provider.start()
  await assert.rejects(() => provider.sendAudio(oneSecondFrame(0)), GroqNetworkError)
  await assert.rejects(() => provider.sendAudio(oneSecondFrame(1)), GroqNetworkError)
  await assert.rejects(() => provider.sendAudio(oneSecondFrame(2)), GroqNetworkError)

  assert.equal(sustainedCalls, 1)
})

test("GroqProvider: a successful request resets the consecutive-network-error count", async () => {
  // Timeout, timeout, SUCCESS (must reset the counter), timeout, timeout —
  // 4 timeouts total, but never 3 *consecutive*, so onRateLimitedSustained
  // must never fire.
  const shouldHang = [true, true, false, true, true]
  let callCount = 0
  const fetchImpl = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const hang = shouldHang[callCount] ?? false
    callCount += 1
    if (hang) return await hangingFetch()(input, init)
    return jsonResponse({ text: "x" })
  }) as typeof fetch

  const provider = new GroqProvider({
    apiKey: "test-key",
    chunkDurationMs: 1000,
    requestTimeoutMs: 20,
    fetchImpl,
  })
  let sustainedCalls = 0
  provider.onRateLimitedSustained(() => {
    sustainedCalls += 1
  })
  const errors: Error[] = []
  provider.onError((error) => errors.push(error))

  await provider.start()
  for (let i = 0; i < shouldHang.length; i++) {
    const send = provider.sendAudio(oneSecondFrame(i))
    if (shouldHang[i]) await assert.rejects(() => send, GroqNetworkError)
    else await send
  }

  assert.equal(errors.length, 4, "4 of the 5 requests time out")
  assert.equal(sustainedCalls, 0, "the counter reset on the one success, so no 3-in-a-row ever occurs")
})

test("GroqProvider: start() resets state across sessions (new correlationId, sequence restarts)", async () => {
  const provider = new GroqProvider({
    apiKey: "test-key",
    chunkDurationMs: 1000,
    fetchImpl: fakeFetch(() => jsonResponse({ text: "x" })),
  })
  const results: { sequence: number; correlationId: string }[] = []
  provider.onTranscript((r) => results.push(r as (typeof results)[number]))

  await provider.start()
  await provider.sendAudio(oneSecondFrame(0))
  await provider.stop()

  await provider.start()
  await provider.sendAudio(oneSecondFrame(0))
  await provider.stop()

  assert.equal(results.length, 2)
  assert.equal(results[0]?.sequence, 1)
  assert.equal(results[1]?.sequence, 1) // sequence restarted for the new session
  assert.notEqual(results[0]?.correlationId, results[1]?.correlationId)
})

// Regression: flushWithOverlap() used to reassign the buffer AFTER awaiting the
// request, wiping every frame sendAudio() pushed while the request was in flight.
function samplesInRequest(request: CapturedRequest | undefined): number {
  const file = (request?.init?.body as FormData).get("file") as Blob
  return (file.size - 44) / 2 // 44-byte WAV header, 16-bit samples
}

test("GroqProvider: audio that arrives while an 8s max-cap flush is in flight is kept for the next request, not discarded", async () => {
  const captured: CapturedRequest[] = []
  let releaseFirst: () => void = () => {}
  const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve })
  const fetchImpl = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    captured.push({ url: String(input), init })
    if (captured.length === 1) await firstGate
    return jsonResponse({ text: `chunk ${captured.length}` })
  }) as typeof fetch
  const provider = new GroqProvider({ apiKey: "test-key", chunkDurationMs: 20000, fetchImpl })
  provider.onTranscript(() => {})

  await provider.start()
  for (let i = 0; i < 7; i++) await provider.sendAudio(oneSecondFrame(i))
  assert.equal(captured.length, 0)

  const capFlush = provider.sendAudio(oneSecondFrame(7)) // 8s reached -> request #1 hangs
  await provider.sendAudio(oneSecondFrame(8)) // speech during the in-flight request
  releaseFirst()
  await capFlush
  await provider.stop() // flushes whatever is still buffered

  assert.equal(captured.length, 2)
  assert.equal(samplesInRequest(captured[0]), 8 * 16000 - 8000) // 8s minus the 500ms retained tail
  assert.equal(samplesInRequest(captured[1]), 8000 + 16000) // retained tail + the second that arrived meanwhile
})

test("GroqProvider: a throttled 8s max-cap flush keeps all its audio buffered instead of wiping it", async () => {
  const captured: CapturedRequest[] = []
  const errors: Error[] = []
  const provider = new GroqProvider({
    apiKey: "test-key",
    chunkDurationMs: 1000,
    now: () => 0,
    fetchImpl: fakeFetch(() => jsonResponse({ text: "x" }), captured),
  })
  provider.onTranscript(() => {})
  provider.onError((err) => errors.push(err))

  await provider.start()
  for (let i = 0; i < DEFAULT_RATE_LIMIT_REQUESTS; i++) await provider.sendAudio(oneSecondFrame(i)) // use up the budget
  const before = captured.length

  await provider.sendAudio(frameForMs(8000, 99)) // 8s in one frame -> max-cap flush, denied by the limiter

  assert.equal(captured.length, before) // no request went out
  assert.ok(errors.some((e) => e instanceof RateLimitError))
  assert.equal((provider as unknown as { bufferedSampleCount: number }).bufferedSampleCount, 8 * 16000)
})

test("GroqProvider: transcription requests never overlap and transcripts keep their order", async () => {
  let inFlight = 0
  let maxInFlight = 0
  let call = 0
  const slowFetch = (async () => {
    call += 1
    const label = `chunk ${call}`
    inFlight += 1
    maxInFlight = Math.max(maxInFlight, inFlight)
    // The first response is the slowest: without serialization it would be overtaken.
    await new Promise((resolve) => setTimeout(resolve, call === 1 ? 40 : 5))
    inFlight -= 1
    return jsonResponse({ text: label })
  }) as typeof fetch

  const provider = new GroqProvider({ apiKey: "test-key", chunkDurationMs: 1000, fetchImpl: slowFetch })
  const results: Array<{ text: string; sequence: number }> = []
  provider.onTranscript((r) => results.push(r as { text: string; sequence: number }))

  await provider.start()
  // Three chunks arrive while the first request is still in flight.
  await Promise.all([
    provider.sendAudio(oneSecondFrame(0)),
    provider.sendAudio(oneSecondFrame(1)),
    provider.sendAudio(oneSecondFrame(2)),
  ])

  assert.equal(maxInFlight, 1)
  assert.deepEqual(results.map((r) => r.text), ["chunk 1", "chunk 2", "chunk 3"])
  assert.deepEqual(results.map((r) => r.sequence), [1, 2, 3])
})

// ARCHITECTURE.md section 138: seam deduplication must run ONLY when the
// previous flush actually retained overlap audio (8s max-cap flush), not on
// ordinary non-overlapping chunks — otherwise repeating a reference strips it
// and emits an empty final.
test("GroqProvider: non-overlapping chunks preserve a deliberately repeated reference verbatim", async () => {
  const provider = new GroqProvider({
    apiKey: "test-key",
    chunkDurationMs: 1000,
    fetchImpl: fakeFetch(() => jsonResponse({ text: "Jean 3 verset 16" })),
  })
  const results: TranscriptResult[] = []
  provider.onTranscript((r) => results.push(r))

  await provider.start()
  await provider.sendAudio(oneSecondFrame(0))
  await provider.sendAudio(oneSecondFrame(1))

  assert.deepEqual(results.map((r) => r.text), ["Jean 3 verset 16", "Jean 3 verset 16"])
})

test("GroqProvider: an overlapping 8s flush still deduplicates repeated seam words and drops an all-overlap empty remainder", async () => {
  const responses = [
    "Ouvrez vos bibles dans Jean chapitre trois",
    "Jean chapitre trois verset seize",
  ]
  let idx = 0
  const provider = new GroqProvider({
    apiKey: "test-key",
    chunkDurationMs: 20_000, // force 8s max-cap overlap flush
    fetchImpl: fakeFetch(() => jsonResponse({ text: responses[idx++] ?? "" })),
  })
  const results: TranscriptResult[] = []
  provider.onTranscript((r) => results.push(r))

  await provider.start()
  for (let i = 0; i < 8; i++) await provider.sendAudio(oneSecondFrame(i)) // 8s -> flushWithOverlap
  await provider.sendAudio(oneSecondFrame(8))
  await provider.stop() // flushes overlap + 1s

  assert.deepEqual(results.map((r) => r.text), [
    "Ouvrez vos bibles dans Jean chapitre trois",
    "verset seize",
  ])
})

test("GroqProvider: if overlap deduplication consumes the entire next chunk, no empty final is emitted", async () => {
  const responses = [
    "Lisons ensemble Jean chapitre trois",
    "Jean chapitre trois",
  ]
  let idx = 0
  const provider = new GroqProvider({
    apiKey: "test-key",
    chunkDurationMs: 20_000,
    fetchImpl: fakeFetch(() => jsonResponse({ text: responses[idx++] ?? "" })),
  })
  const results: TranscriptResult[] = []
  provider.onTranscript((r) => results.push(r))

  await provider.start()
  for (let i = 0; i < 8; i++) await provider.sendAudio(oneSecondFrame(i))
  await provider.stop()

  assert.deepEqual(results.map((r) => r.text), ["Lisons ensemble Jean chapitre trois"])
})

test("GroqProvider (section 142.2): fuzzy seam deduplication absorbs punctuation and single-char inflection jitter across up to 8 words", async () => {
  const responses = [
    "Nous lisons dans les chapitres trois,",
    "les chapitre trois verset seize aujourd'hui",
  ]
  let idx = 0
  const provider = new GroqProvider({
    apiKey: "test-key",
    chunkDurationMs: 20_000,
    fetchImpl: fakeFetch(() => jsonResponse({ text: responses[idx++] ?? "" })),
  })
  const results: TranscriptResult[] = []
  provider.onTranscript((r) => results.push(r))

  await provider.start()
  for (let i = 0; i < 8; i++) await provider.sendAudio(oneSecondFrame(i))
  await provider.sendAudio(oneSecondFrame(8))
  await provider.stop()

  assert.deepEqual(results.map((r) => r.text), [
    "Nous lisons dans les chapitres trois,",
    "verset seize aujourd'hui",
  ])
})

// --- French/English only, noise and tongues (language lock, segment scores) ---

function seg(text: string, scores: { no?: number; lp?: number; cr?: number } = {}) {
  return { text, no_speech_prob: scores.no ?? 0.02, avg_logprob: scores.lp ?? -0.3, compression_ratio: scores.cr ?? 1.2 }
}

test("GroqProvider (bilingual): a clip Groq reports as another language is dropped when nothing is locked, with a counted reason", async () => {
  const { logger, lines } = capturingLogger()
  const results: TranscriptResult[] = []
  const provider = new GroqProvider({
    apiKey: "k",
    chunkDurationMs: 1000,
    logger,
    fetchImpl: fakeFetch(() => jsonResponse({ text: "Gracias hermanos por todo", language: "spanish", segments: [seg("Gracias hermanos por todo")] })),
  })
  provider.onTranscript((r) => results.push(r))
  await provider.start()
  await provider.sendAudio(oneSecondFrame(0))
  assert.equal(results.length, 0)
  assert.equal(provider.getDropCounts().language, 1)
  const dropped = lines.find((l) => (l as { event: string }).event === "groq.chunk-dropped") as { metadata: { reason: string } }
  assert.equal(dropped.metadata.reason, "language")
})

test("GroqProvider (bilingual): the first clip detects, later clips are sent with the locked language, and a wrong-language re-detection retries with the lock", async () => {
  const captured: CapturedRequest[] = []
  const replies = [
    { text: "Ouvrez vos Bibles", language: "french" }, // detection clip -> locks fr
    { text: "Jean chapitre trois", language: "french" }, // explicit fr
    { text: "verset seize", language: "french" }, // explicit fr
    { text: "Obrigado irmãos nosso Deus", language: "portuguese" }, // scheduled re-detection says Portuguese -> retried with fr
    { text: "Jean chapitre trois verset seize", language: "french" },
  ]
  let call = 0
  const results: TranscriptResult[] = []
  const provider = new GroqProvider({
    apiKey: "k",
    chunkDurationMs: 2000,
    fetchImpl: fakeFetch(() => jsonResponse(replies[call++] ?? { text: "" }), captured),
  })
  provider.onTranscript((r) => results.push(r))
  await provider.start()
  for (let i = 0; i < 4; i++) await provider.sendAudio(frameForMs(2000, i))
  const languageOf = (i: number) => (captured[i]?.init?.body as FormData).get("language")
  assert.equal(languageOf(0), null, "first clip auto-detects")
  assert.equal(languageOf(1), "fr", "second clip uses the lock")
  assert.equal(languageOf(2), "fr")
  assert.equal(languageOf(3), null, "fourth clip is a scheduled re-detection")
  assert.equal(languageOf(4), "fr", "wrong-language detection is retried once with the lock")
  assert.equal(captured.length, 5)
  assert.deepEqual(results.map((r) => r.text), ["Ouvrez vos Bibles", "Jean chapitre trois", "verset seize", "Jean chapitre trois verset seize"])
  assert.equal(provider.getDropCounts().language, undefined, "the retry with the lock rescued the clip: nothing was lost")
})

test("GroqProvider (explicit language): the language parameter is sent and no language lock logic runs", async () => {
  const captured: CapturedRequest[] = []
  const provider = new GroqProvider({
    apiKey: "k",
    language: "en",
    chunkDurationMs: 1000,
    fetchImpl: fakeFetch(() => jsonResponse({ text: "hello", language: "english" }), captured),
  })
  provider.onTranscript(() => {})
  await provider.start()
  await provider.sendAudio(oneSecondFrame(0))
  await provider.sendAudio(oneSecondFrame(1))
  assert.equal(captured.length, 2)
  for (const request of captured) assert.equal((request.init?.body as FormData).get("language"), "en")
})

test("GroqProvider: tongues mode drops a low-confidence segment that normal mode keeps; the kept segments rebuild the text", async () => {
  const body = {
    text: "Jean chapitre trois shalala kandara",
    language: "french",
    segments: [seg("Jean chapitre trois"), seg("shalala kandara", { no: 0.2, lp: -1.3 })],
  }
  const run = async (mode: "normal" | "tongues") => {
    const results: TranscriptResult[] = []
    const provider = new GroqProvider({
      apiKey: "k",
      language: "fr",
      chunkDurationMs: 1000,
      policy: new TranscriptionPolicy(mode),
      fetchImpl: fakeFetch(() => jsonResponse(body)),
    })
    provider.onTranscript((r) => results.push(r))
    await provider.start()
    await provider.sendAudio(oneSecondFrame(0))
    return { results, provider }
  }
  const normal = await run("normal")
  assert.equal(normal.results[0]?.text, "Jean chapitre trois shalala kandara")
  const tongues = await run("tongues")
  assert.equal(tongues.results[0]?.text, "Jean chapitre trois")
  assert.equal(tongues.provider.getDropCounts()["low-confidence"], 1)
})

test("GroqProvider: a reply without language or segments (older shape) behaves exactly as before", async () => {
  const results: TranscriptResult[] = []
  const provider = new GroqProvider({ apiKey: "k", chunkDurationMs: 1000, fetchImpl: fakeFetch(() => jsonResponse({ text: "Jean 3 16" })) })
  provider.onTranscript((r) => results.push(r))
  await provider.start()
  await provider.sendAudio(oneSecondFrame(0))
  assert.equal(results[0]?.text, "Jean 3 16")
})

// --- Fix round: a wrong language LABEL must not lose real French; valve; ledger ---

test("GroqProvider (bilingual): a French reference labelled 'portuguese' is kept (the text decides, not the label) and does not lock", async () => {
  const { logger, lines } = capturingLogger()
  const results: TranscriptResult[] = []
  const captured: CapturedRequest[] = []
  const provider = new GroqProvider({
    apiKey: "k",
    chunkDurationMs: 1000,
    logger,
    fetchImpl: fakeFetch(() => jsonResponse({ text: "Romains 8 28", language: "portuguese" }), captured),
  })
  provider.onTranscript((r) => results.push(r))
  await provider.start()
  await provider.sendAudio(oneSecondFrame(0))
  assert.deepEqual(results.map((r) => r.text), ["Romains 8 28"])
  assert.equal(captured.length, 1, "no retry for text that does not read as Spanish/Portuguese")
  assert.equal(provider.getDropCounts().language, undefined)
  assert.ok(lines.some((l) => (l as { event: string }).event === "groq.language-label-ignored"))
})

test("GroqProvider (bilingual): text that really is Spanish is retried once with French and the retry is used", async () => {
  const captured: CapturedRequest[] = []
  const replies = [
    { text: "Gracias hermanos por todo", language: "spanish" },
    { text: "Merci mes frères pour tout", language: "french" },
  ]
  let call = 0
  const results: TranscriptResult[] = []
  const provider = new GroqProvider({ apiKey: "k", chunkDurationMs: 1000, fetchImpl: fakeFetch(() => jsonResponse(replies[call++] ?? { text: "" }), captured) })
  provider.onTranscript((r) => results.push(r))
  await provider.start()
  await provider.sendAudio(oneSecondFrame(0))
  assert.equal(captured.length, 2)
  assert.equal((captured[1]?.init?.body as FormData).get("language"), "fr")
  assert.deepEqual(results.map((r) => r.text), ["Merci mes frères pour tout"])
})

test("GroqProvider (bilingual): after 5 language drops in a row the guard is bypassed, warned about, shown in the ledger, and closes when a clip passes", async () => {
  const { logger, lines } = capturingLogger()
  const policy = new TranscriptionPolicy()
  const third = { text: "Gracias hermanos por todo", language: "spanish" }
  const replies: unknown[] = []
  for (let i = 0; i < 6; i++) replies.push(third, third) // detection + retry, six chunks
  replies.push({ text: "Jean chapitre trois", language: "french" })
  let call = 0
  const results: TranscriptResult[] = []
  const provider = new GroqProvider({ apiKey: "k", chunkDurationMs: 1000, logger, policy, fetchImpl: fakeFetch(() => jsonResponse(replies[call++] ?? { text: "" })) })
  provider.onTranscript((r) => results.push(r))
  await provider.start()
  for (let i = 0; i < 6; i++) await provider.sendAudio(oneSecondFrame(i))
  assert.equal(provider.getDropCounts().language, 5)
  assert.equal(results.length, 1, "the sixth clip is let through instead of dropped")
  assert.deepEqual(policy.ledger.openValves(), ["groq-language"])
  assert.ok(lines.some((l) => (l as { event: string }).event === "groq.language-guard-bypassed"))
  await provider.sendAudio(oneSecondFrame(7))
  assert.deepEqual(policy.ledger.openValves(), [], "a clip that passes closes the valve")
  assert.equal(policy.ledger.perMinute().language, 5)
})

test("GroqProvider: drops are logged at info (rate limited) and a short reference is rescued from the confidence floor", async () => {
  const { logger, lines } = capturingLogger()
  const policy = new TranscriptionPolicy("tongues")
  const body = { text: "Jean 3 16", language: "french", segments: [{ text: "Jean 3 16", avg_logprob: -1.4, no_speech_prob: 0.2, compression_ratio: 1.1 }] }
  const results: TranscriptResult[] = []
  const provider = new GroqProvider({ apiKey: "k", language: "fr", chunkDurationMs: 1000, logger, policy, fetchImpl: fakeFetch(() => jsonResponse(body)) })
  provider.onTranscript((r) => results.push(r))
  await provider.start()
  await provider.sendAudio(oneSecondFrame(0))
  assert.deepEqual(results.map((r) => r.text), ["Jean 3 16"])
  const rescued = lines.find((l) => (l as { event: string }).event === "groq.segment-kept-reference") as { level: string } | undefined
  assert.equal(rescued?.level, "info")
})


// ---- SF-05: 401/403/5xx ----

function groqErrorFixture(status: number, bodyMessage = "boom") {
  const { logger, lines } = capturingLogger()
  const clock = { t: 1_000_000 }
  const captured: CapturedRequest[] = []
  let failing = true
  const fetchImpl = fakeFetch(
    () => (failing ? jsonResponse({ error: { message: bodyMessage } }, status) : jsonResponse({ text: "Jean 3:16" })),
    captured,
  )
  const policy = new TranscriptionPolicy()
  const provider = new GroqProvider({ apiKey: "test-key", chunkDurationMs: 1000, fetchImpl, logger, policy, now: () => clock.t })
  const errors: Error[] = []
  const results: TranscriptResult[] = []
  provider.onError((e) => errors.push(e))
  provider.onTranscript((r) => results.push(r))
  return { provider, errors, results, lines, clock, captured, policy, heal: () => { failing = false } }
}

for (const status of [401, 403]) {
  test(`GroqProvider SF-05: HTTP ${status} is a distinct key-refused state, signalled once, every discarded chunk logged and counted`, async () => {
    const f = groqErrorFixture(status, "Invalid API Key")
    let refused = 0
    f.provider.onKeyRefused(() => { refused += 1 })
    await f.provider.start()
    for (let i = 0; i < 3; i += 1) {
      f.clock.t += 6_000
      await f.provider.sendAudio(oneSecondFrame(i))
    }
    assert.equal(refused, 1, "one signal per refusal streak")
    assert.ok(f.errors.length >= 3)
    const first = f.errors[0] as GroqHttpError
    assert.ok(first instanceof GroqHttpError)
    assert.equal(first.kind, "key-refused")
    assert.equal(first.status, status)
    assert.match(first.message, /refus/i)
    const discards = f.lines.filter((l) => (l as { event: string }).event === "asr.audio-discarded") as Array<{ metadata: { reason: string; durationMs: number } }>
    assert.equal(discards.length, 1, "logged (rate-limited per reason by the ledger; the others are counted as suppressed)")
    assert.equal(discards[0]!.metadata.reason, "groq-key-refused")
    assert.equal(discards[0]!.metadata.durationMs, 1000)
    assert.equal((discards[0]!.metadata as unknown as { total: number }).total, 1)
    assert.equal(f.policy.ledger.snapshotTotals()["segment:groq-key-refused"], 3, "counted in the DropLedger")
    assert.equal(f.captured.length, 3, "a refused key is not retried with the same chunk")
  })
}

test("GroqProvider SF-05: a refused key re-arms its signal after a successful request", async () => {
  const f = groqErrorFixture(401)
  let refused = 0
  f.provider.onKeyRefused(() => { refused += 1 })
  await f.provider.start()
  await f.provider.sendAudio(oneSecondFrame(0))
  f.heal()
  f.clock.t += 6_000
  await f.provider.sendAudio(oneSecondFrame(1))
  assert.equal(f.results.length, 1)
  assert.equal(refused, 1)
})

test("GroqProvider SF-05: a 5xx requeues the chunk behind a bounded backoff and sends it with the next flush", async () => {
  const f = groqErrorFixture(503, "overloaded")
  await f.provider.start()
  await f.provider.sendAudio(oneSecondFrame(0))
  assert.ok(f.errors[0] instanceof GroqHttpError)
  assert.equal((f.errors[0] as GroqHttpError).kind, "server")
  assert.equal(f.captured.length, 1)
  // Still inside the 2 s backoff: no new request is fired.
  f.clock.t += 1_000
  await f.provider.sendAudio(oneSecondFrame(1))
  assert.equal(f.captured.length, 1, "backing off, nothing hammered")
  // Backoff over and the service is back: the first second travels with the next chunk.
  f.heal()
  f.clock.t += 1_500
  await f.provider.sendAudio(oneSecondFrame(2))
  assert.equal(f.captured.length, 2)
  const file = (f.captured[1]!.init!.body as FormData).get("file") as Blob
  assert.equal(file.size, 44 + 3 * 16000 * 2, "nothing lost: all three seconds were sent")
  assert.equal(f.results.length, 1)
})

test("GroqProvider SF-05: backoff after repeated 5xx doubles up to the cap and is never longer than MAX_SERVER_ERROR_BACKOFF_MS", async () => {
  const f = groqErrorFixture(500)
  await f.provider.start()
  const internals = f.provider as unknown as { throttledUntil: number }
  const waits: number[] = []
  for (let i = 0; i < 8; i += 1) {
    // Jump past any current backoff so every chunk reaches the server.
    f.clock.t = Math.max(f.clock.t, internals.throttledUntil) + 1
    const before = f.clock.t
    await f.provider.sendAudio(oneSecondFrame(i))
    waits.push(internals.throttledUntil - before)
  }
  assert.deepEqual(waits.slice(0, 4), [2_000, 4_000, 8_000, 16_000])
  assert.ok(waits.every((w) => w <= MAX_SERVER_ERROR_BACKOFF_MS))
  assert.equal(waits[7], MAX_SERVER_ERROR_BACKOFF_MS)
})

test("GroqProvider SF-05: sustained 5xx raises the sustained signal at 3 and again every 3 (a failed failover is retried)", async () => {
  const f = groqErrorFixture(502)
  let sustained = 0
  f.provider.onRateLimitedSustained(() => { sustained += 1 })
  await f.provider.start()
  const internals = f.provider as unknown as { throttledUntil: number }
  const counts: number[] = []
  for (let i = 0; i < 7; i += 1) {
    f.clock.t = Math.max(f.clock.t, internals.throttledUntil) + 1
    await f.provider.sendAudio(oneSecondFrame(i))
    counts.push(sustained)
  }
  assert.deepEqual(counts, [0, 0, 1, 1, 1, 2, 2])
})

test("GroqProvider SF-05: a 5xx chunk that cannot be requeued (buffer full) is discarded through the ledger, not silently", async () => {
  const f = groqErrorFixture(500)
  await f.provider.start()
  const internals = f.provider as unknown as { requeueRefusedChunk(s: Int16Array, r?: string): void; bufferedSampleCount: number }
  internals.bufferedSampleCount = (MAX_THROTTLED_BUFFER_MS / 1000) * 16000
  internals.requeueRefusedChunk(new Int16Array(16000), "groq-server-error-buffer-full")
  assert.equal(f.policy.ledger.snapshotTotals()["segment:groq-server-error-buffer-full"], 1)
  assert.ok(f.lines.some((l) => (l as { event: string }).event === "asr.audio-discarded"))
})
