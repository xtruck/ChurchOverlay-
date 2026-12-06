/**
 * ARCHITECTURE.md section 142.2 — ASR & Audio Stall Watchdog.
 *
 * Inspired by FreeShow's 60s STT stall watchdog and Church Cap's audio_watchdog.py.
 * Observes two failure modes that happen silently during live services:
 * 1. `mic-stalled`: microphone is supposed to be active, but zero audio frames
 *    arrive for `micStallMs` (e.g., USB audio interface unplugged or OS audio
 *    driver froze).
 * 2. `asr-stalled`: non-silent speech frames are actively being forwarded to
 *    ASR for >= `asrStallMs` with zero transcripts returned (neither partial
 *    nor final).
 *
 * Emits at most ONE stall alert per burst (never floods logs or UI) and clears
 * automatically once healthy frames/transcripts resume. Never silently switches
 * providers (AGENTS.md section 46).
 */

export const DEFAULT_MIC_STALL_MS = 12_000
export const DEFAULT_ASR_STALL_MS = 25_000

export type StallKind = "mic-stalled" | "asr-stalled"

export type StallEvent = {
  readonly kind: StallKind
  readonly stalledForMs: number
}

export type StallWatchdogOptions = {
  readonly micStallMs?: number
  readonly asrStallMs?: number
  readonly now?: () => number
  readonly onStall?: (event: StallEvent) => void
  readonly onRecover?: (kind: StallKind) => void
}

export class AsrStallWatchdog {
  private readonly micStallMs: number
  private readonly asrStallMs: number
  private readonly now: () => number
  private readonly onStall: ((event: StallEvent) => void) | undefined
  private readonly onRecover: ((kind: StallKind) => void) | undefined

  private running = false
  private lastAudioFrameAt = 0
  private speechForwardedSinceAt = 0
  private lastTranscriptAt = 0
  private micStallReported = false
  private asrStallReported = false

  constructor(options: StallWatchdogOptions = {}) {
    this.micStallMs = Math.max(2_000, options.micStallMs ?? DEFAULT_MIC_STALL_MS)
    this.asrStallMs = Math.max(5_000, options.asrStallMs ?? DEFAULT_ASR_STALL_MS)
    this.now = options.now ?? (() => Date.now())
    this.onStall = options.onStall
    this.onRecover = options.onRecover
  }

  start(): void {
    const t = this.now()
    this.running = true
    this.lastAudioFrameAt = t
    this.speechForwardedSinceAt = 0
    this.lastTranscriptAt = t
    this.micStallReported = false
    this.asrStallReported = false
  }

  stop(): void {
    this.running = false
    this.speechForwardedSinceAt = 0
    this.micStallReported = false
    this.asrStallReported = false
  }

  /** Called on every audio frame received from the capture path (before or after silence gate). */
  noteAudioFrame(speechForwarded: boolean): void {
    if (!this.running) return
    const t = this.now()
    this.lastAudioFrameAt = t
    if (this.micStallReported) {
      this.micStallReported = false
      this.onRecover?.("mic-stalled")
    }
    if (speechForwarded && this.speechForwardedSinceAt === 0) {
      this.speechForwardedSinceAt = t
    }
  }

  /** Called on every partial or final transcript received from ASR. */
  noteTranscript(): void {
    if (!this.running) return
    this.lastTranscriptAt = this.now()
    this.speechForwardedSinceAt = 0
    if (this.asrStallReported) {
      this.asrStallReported = false
      this.onRecover?.("asr-stalled")
    }
  }

  /** Poll on a periodic timer (or in tests) to detect stalls deterministically. */
  check(): StallEvent | null {
    if (!this.running) return null
    const t = this.now()

    const micGap = t - this.lastAudioFrameAt
    if (micGap >= this.micStallMs) {
      if (!this.micStallReported) {
        this.micStallReported = true
        const event: StallEvent = { kind: "mic-stalled", stalledForMs: micGap }
        this.onStall?.(event)
        return event
      }
      return null
    }

    if (this.speechForwardedSinceAt > 0 && this.lastTranscriptAt < this.speechForwardedSinceAt) {
      const asrGap = t - this.speechForwardedSinceAt
      if (asrGap >= this.asrStallMs && !this.asrStallReported) {
        this.asrStallReported = true
        const event: StallEvent = { kind: "asr-stalled", stalledForMs: asrGap }
        this.onStall?.(event)
        return event
      }
    }

    return null
  }
}
