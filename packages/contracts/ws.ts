import type { VerseReference } from "./verse"

export type WsRole = "operator" | "viewer"

/** Requests to the application. See ARCHITECTURE.md §30 — keep this set small. */
export type WsCommandType =
  | "mic:start"
  | "mic:stop"
  | "verse:clear"
  | "verse:override"
  | "verse:preview"
  | "verse:navigate"
  | "bible:chapter"
  | "bible:search"
  | "media:select"
  | "media:play"
  | "media:pause"
  | "media:seek"
  | "media:clear"
  | "media:set-duration"
  | "rundown:load"
  | "scene:next"
  | "scene:previous"
  | "scene:goto"
  | "verse:confirm-pending"
  | "verse:dismiss-pending"
  | "poster:set"
  | "poster:clear"
  | "poster:set-duration"
  | "layout:set"
  | "asr:return-primary"
  | "mic:auto-gain"
  | "asr:noise-mode"
  | "media:audio-routing"
  | "timer:start"
  | "timer:stop"
  | "timer:reset"
  | "stage:alert"
  | "stage:clear-alert"
  | "outline:show"
  | "outline:clear"

/** Resulting state or information, consumed by the (read-only) overlay. */
export type WsEventType =
  | "status:update"
  | "transcript:partial"
  | "transcript:final"
  | "verse:show"
  | "verse:preview-result"
  | "bible:chapter-result"
  | "bible:search-result"
  | "verse:navigate-result"
  | "verse:clear"
  | "media:show"
  | "media:clear"
  | "announcement:show"
  | "announcement:clear"
  | "rundown:state"
  | "definition:show"
  | "definition:clear"
  | "verse:pending"
  | "sermonNotes:update"
  | "canvas:show"
  | "canvas:clear"
  | "poster:show"
  | "poster:clear"
  | "layout:update"
  | "detector:near-miss"
  | "verse:lookup-failed"
  | "translation:final"
  | "copilot:suggestions"
  | "branding:update"
  | "overlay:style"
  | "mic:health"
  | "mic:start-failed"
  | "timer:state"
  | "stage:alert"
  | "outline:show"
  | "outline:clear"

/**
 * status:update's first real, concrete payload shape — ASR/transcription
 * health, surfaced to the operator dashboard so an ASR failure mid-service
 * is visible rather than only ever a server-side log line. Not a rigid
 * enum-of-everything: future status signals (a circuit-breaker state,
 * connection health) can be added as additional optional fields without
 * breaking this one, the same additive philosophy Verse.secondary uses.
 */
export type AsrStatusPayload = {
  readonly asrHealth: "ok" | "error" | "throttled" | "rate-limited" | "failover"
  readonly error?: string
  /**
   * ARCHITECTURE.md section 76 (silence-gate auto-calibration): true for
   * the brief window right after mic:start while the gate measures this
   * room's ambient noise, before any real speech is being listened for
   * yet. micThreshold carries the resulting calibrated RMS value once
   * calibration finishes (micCalibrating: false) — additive fields, the
   * same philosophy Verse.secondary already uses, so an operator dashboard
   * that predates this still works unmodified against asrHealth alone.
   */
  readonly micCalibrating?: boolean
  readonly micThreshold?: number
  /**
   * ARCHITECTURE.md section 132: non-blocking hint that the laptop seems to be
   * hearing its own output. Absent means "no change"; null clears the warning.
   * Never alters a transcript: it is only shown to the operator.
   */
  readonly echoWarning?: { readonly reason: "media-loud" | "repeated-sentence"; readonly since: number } | null
  /**
   * State of the optional AI helpers (cleanup, translate, copilot, notes). Absent means
   * "no change". "paused": the circuit breaker is open after repeated failures;
   * "unavailable": a startup check found the model or key unusable. `reason` is a FIXED
   * code, never the provider's error text, because status:update also reaches viewer pages.
   */
  readonly aiHelpers?: {
    readonly state: "ok" | "paused" | "unavailable"
    readonly reason?: "model-unavailable" | "auth" | "rate-limited" | "repeated-failures"
  }
  readonly audioMetrics?: {
    readonly framesReceived: number
    readonly framesRejected: number
    readonly framesForwarded: number
    readonly averageRms: number
    readonly maxRms: number
  }
}

/**
 * ARCHITECTURE.md section 91: the operator-facing surface for
 * AppCore's existing "detector.near-miss" server log (a final transcript
 * that contained chapter/verse keywords or a recognized book name but
 * validated to zero references) — previously invisible outside raw
 * server logs, so an operator watching the dashboard had no way to know a
 * spoken reference had just failed to resolve versus simply not being
 * spoken at all.
 */
export type DetectorNearMissPayload = {
  readonly text: string
  /**
   * Operator-only "did you mean?": valid references close to a reference the
   * detector heard but the known-valid index rejected (Isaiah 4:8 -> 4:6).
   * Offered as buttons that send an ordinary verse:override; never shown on
   * the overlay by themselves. Optional: absent means none.
   */
  readonly suggestions?: readonly VerseReference[]
}

/**
 * AUDIT SF-03: operator-only notice that a verse the operator or the detector asked for could not
 * be shown. "unavailable": the Bible source failed or its circuit is open; "not-found": the source
 * answered that the verse does not exist (or a recent miss is cached); "invalid": the reference was
 * rejected by the known-valid index (a typed override that cannot exist). Never sent to viewers.
 */
export type VerseLookupFailureReason = "unavailable" | "not-found" | "invalid" | "superseded"
export type VerseLookupOrigin = "detected" | "override" | "navigate"
export type VerseLookupFailedPayload = {
  readonly reference: VerseReference
  readonly reason: VerseLookupFailureReason
  readonly origin: VerseLookupOrigin
}

/**
 * ARCHITECTURE.md section 94: the overlay-facing counterpart to section
 * 92's dashboard-only branding — sent once on every viewer connect (the
 * same "late-join sync" pattern layout:update already uses), never a
 * live-toggle command. Both fields optional/absent means "show nothing
 * extra" on the overlay — never a product-name default forced onto the
 * congregation-facing display (unlike the dashboard's own neutral
 * "ChurchOverlay" fallback, which is the operator's own UI chrome, not
 * something the congregation needs to see).
 */
export type BrandingUpdatePayload = {
  readonly organizationName?: string
  readonly accentColor?: string
  /**
   * ARCHITECTURE.md section 108 — which preset visual template the overlay
   * renders a verse with ("classic", "banner", "minimal", "elegant").
   * Absent means "classic" (the overlay's one and only look before this
   * existed), same optional/backward-compatible shape as
   * organizationName/accentColor above.
   */
  readonly overlayTemplate?: string
}

/**
 * Live microphone diagnosis (server/audio/mic-health.ts), broadcast about
 * once per second of processed audio while the mic is on. Levels are dBFS
 * (0 = full scale); null until there is something to measure.
 */
export type MicHealthPayload = {
  /** "no-audio" (SF-08): the server received NO audio frames at all for several seconds while the mic is meant to be on (device lost, capture crashed); "no-signal" is frames of digital silence. */
  readonly state: "warming-up" | "ok" | "listening" | "too-quiet" | "clipping" | "noisy" | "no-signal" | "no-audio"
  readonly speechDbfs: number | null
  readonly noiseDbfs: number | null
  readonly snrDb: number | null
  readonly peakDbfs: number | null
  readonly clippingRatio: number
  readonly gainDb: number
  readonly autoGain: boolean
  /** Operator noise/tongues strictness currently in effect (server/asr/noise-mode.ts). */
  readonly noiseMode?: "normal" | "noisy" | "tongues"
  /** Section 160: media sound routing in effect, and whether transcription is on hold for a playing clip right now. */
  readonly mediaAudio?: {
    readonly byApp: boolean
    readonly holdAsrDuringMedia: boolean
    readonly asrHeld: boolean
  }
  /** Level a frame must reach to count as speech right now (PCM16 RMS), after noise-floor adaptation. */
  readonly gateThreshold?: number
  /** Tracked room noise floor (speech-band RMS). */
  readonly noiseFloor?: number
  /** Transcripts or segments dropped in the last minute, by layer. */
  readonly dropsPerMinute?: {
    readonly screen: number
    readonly segment: number
    readonly language: number
    readonly offLanguage: number
  }
  /** Active warnings that tell a deaf app from a quiet room. */
  readonly warnings?: readonly ("no-transcripts" | "gate-closed-loud" | "language-guard-bypassed")[]
}

/**
 * mic:start-failed (SF-06) — operator-only: the server could not start transcription for a mic:start (ASR unreachable, start timed out).
 * The server has reverted to "mic not running"; the dashboard must stop showing "listening". 
eason is scrubbed of credentials.
 */
export type MicStartFailedPayload = {
  readonly reason: string
}

/** asr:noise-mode — operator picks how strictly noisy or speaking-in-tongues audio is filtered. */
export type AsrNoiseModePayload = {
  readonly mode: "normal" | "noisy" | "tongues"
}

/** mic:auto-gain — operator toggles the adaptive gain applied to audio sent to ASR. */
export type MicAutoGainPayload = {
  readonly enabled: boolean
}

export type TimerStartPayload = {
  readonly durationMinutes: number
  readonly title?: string
}

export type TimerStatePayload = {
  readonly running: boolean
  readonly remainingSeconds: number
  readonly totalSeconds: number
  readonly title?: string
  readonly isOvertime: boolean
}

export type StageAlertPayload = {
  readonly message: string
  readonly durationSeconds?: number
}

export type OutlineShowPayload = {
  readonly pointNumber: number
  readonly title: string
  readonly text?: string
}

export type WsMessage<TPayload = unknown> = {
  id: string
  type: WsCommandType | WsEventType
  timestamp: number
  correlationId?: string
  sequence?: number
  payload: TPayload
}
