import { isOverlayStylePayload } from "../overlay/overlay-style"
import type {
  AnnouncementShowPayload,
  AsrStatusPayload,
  BrandingUpdatePayload,
  CanvasLayer,
  CanvasShowPayload,
  DefinitionShowPayload,
  DetectorNearMissPayload,
  VerseLookupFailedPayload,
  MicAutoGainPayload,
  MicHealthPayload,
  MicStartFailedPayload,
  MediaCue,
  MediaShowPayload,
  MediaSetDurationPayload,
  OutlineShowPayload,
  PosterSetDurationPayload,
  PosterShowPayload,
  Rundown,
  RundownScene,
  RundownStatePayload,
  SermonNotesPayload,
  StageAlertPayload,
  TimerStartPayload,
  TimerStatePayload,
  TranscriptResult,
  TypedVerseReference,
  VerseLayoutPayload,
  VerseShowPayload,
  WsCommandType,
  WsEventType,
  WsMessage,
  WsRole,
} from "../../../packages/contracts"
import { isPlainObject } from "../../../packages/shared/type-guards"
import {
  isBibleChapterRequestPayload,
  isBibleChapterResultPayload,
  isBibleSearchRequestPayload,
  isBibleSearchResultPayload,
  isVerseNavigatePayload,
  isVerseNavigateResultPayload,
} from "./bible-browser-payloads"

/**
 * v1 WS Action Registry (ARCHITECTURE.md section 30, section 50 fourth
 * extension seam). The action set is deliberately small and fixed — do
 * not add a type here without an explicit product requirement
 * (ARCHITECTURE.md section 30, AGENTS.md section 19).
 *
 * This module validates message *shape* (schema + sender role) only, per
 * AGENTS.md section 17: every inbound message must be schema-validated
 * before any handler runs, and a malformed message must never crash the
 * server. It does not implement a real WebSocket server/connection layer,
 * actual handler business logic, or outbound broadcast helpers — those
 * depend on subsystems (audio capture, ASR, verse source) that do not
 * exist yet, and inventing them now would be scope creep.
 */

export type ActionKind = "command" | "event"

export type ActionDefinition<TPayload = unknown> = {
  readonly kind: ActionKind
  /** Which role(s) may send this type as an inbound message. Empty means
   * "server-originated only" — no client may ever send it inbound. */
  readonly allowedSenders: readonly WsRole[]
  readonly validatePayload: (payload: unknown) => payload is TPayload
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value)
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0
}

const MIC_HEALTH_STATES = new Set(["warming-up", "ok", "listening", "too-quiet", "clipping", "noisy", "no-signal", "no-audio"])

function isNullableNumber(value: unknown): boolean {
  return value === null || (typeof value === "number" && Number.isFinite(value))
}

function isMicHealthPayload(payload: unknown): payload is MicHealthPayload {
  if (!isPlainObject(payload)) return false
  return (
    typeof payload.state === "string" &&
    MIC_HEALTH_STATES.has(payload.state) &&
    isNullableNumber(payload.speechDbfs) &&
    isNullableNumber(payload.noiseDbfs) &&
    isNullableNumber(payload.snrDb) &&
    isNullableNumber(payload.peakDbfs) &&
    typeof payload.clippingRatio === "number" &&
    typeof payload.gainDb === "number" &&
    typeof payload.autoGain === "boolean"
  )
}

function isMicStartFailedPayload(payload: unknown): payload is MicStartFailedPayload {
  return isPlainObject(payload) && Object.keys(payload).length === 1 && typeof payload.reason === "string" && payload.reason.length > 0 && payload.reason.length <= 500
}

function isMicAutoGainPayload(payload: unknown): payload is MicAutoGainPayload {
  return isPlainObject(payload) && typeof payload.enabled === "boolean" && Object.keys(payload).length === 1
}

function isAsrNoiseModePayload(payload: unknown): payload is { readonly mode: "normal" | "noisy" | "tongues" } {
  return isPlainObject(payload) && Object.keys(payload).length === 1 && (payload.mode === "normal" || payload.mode === "noisy" || payload.mode === "tongues")
}

/** Section 152: exactly the two routing switches, both booleans. */
function isMediaAudioRoutingPayload(payload: unknown): payload is { readonly byApp: boolean; readonly holdAsrDuringMedia: boolean } {
  return isPlainObject(payload) && Object.keys(payload).length === 2 && typeof payload.byApp === "boolean" && typeof payload.holdAsrDuringMedia === "boolean"
}

function isNullPayload(payload: unknown): payload is null {
  return payload === null
}

function isVerseReferencePayload(payload: unknown): payload is TypedVerseReference {
  if (!isPlainObject(payload)) return false
  return (
    isNonEmptyString(payload.book) &&
    isFiniteNumber(payload.chapter) &&
    isFiniteNumber(payload.verse) &&
    // Section 146: the operator's manual range end ("Book C:V-E"). Shape
    // only — the AppCore override/preview handlers decide its semantics
    // (integer, forward, capped, clamped to the known-valid index) exactly
    // like a detected range, so a malformed end degrades to the single
    // verse instead of opening a second, weaker path to verse text.
    (payload.verseEnd === undefined || isFiniteNumber(payload.verseEnd))
  )
}

function isVerseSecondaryPayload(
  payload: unknown
): payload is { text: string; translation: string; source: string } {
  if (!isPlainObject(payload)) return false
  return (
    typeof payload.text === "string" &&
    typeof payload.translation === "string" &&
    typeof payload.source === "string"
  )
}

const VERSE_TRIGGERS = ["detected", "override", "navigation", "rundown"] as const

/** The Verse shape alone, shared by isVersePayload (adds `trigger`) and isVersePendingPayload (adds nothing — a pending suggestion has no trigger yet, since it hasn't been shown). */
function isBareVersePayload(payload: unknown): payload is Record<string, unknown> {
  if (!isPlainObject(payload)) return false
  if (
    !(
      isVerseReferencePayload(payload.reference) &&
      typeof payload.text === "string" &&
      typeof payload.translation === "string" &&
      typeof payload.source === "string"
    )
  ) {
    return false
  }
  // secondary (ARCHITECTURE.md section 63.3): optional, bilingual mode only.
  return payload.secondary === undefined || isVerseSecondaryPayload(payload.secondary)
}

/** ARCHITECTURE.md section 131: operator-only typed-reference preview request. `seq` lets the dashboard drop stale answers. */
function isVersePreviewPayload(payload: unknown): payload is Record<string, unknown> {
  return (
    isPlainObject(payload) &&
    typeof payload.seq === "number" &&
    Number.isSafeInteger(payload.seq) &&
    isVerseReferencePayload(payload.reference)
  )
}

/** The answer to a preview: the verse, or null with a reason ("not-found": no such verse; "unavailable": the Bible source did not answer). */
function isVersePreviewResultPayload(payload: unknown): payload is Record<string, unknown> {
  return (
    isPlainObject(payload) &&
    typeof payload.seq === "number" &&
    isVerseReferencePayload(payload.reference) &&
    (payload.verse === null || isBareVersePayload(payload.verse)) &&
    (payload.reason === undefined || payload.reason === "not-found" || payload.reason === "unavailable") &&
    isOptionalSuggestionList(payload.suggestions)
  )
}

const MAX_REFERENCE_SUGGESTIONS = 3

/** "Did you mean?" candidates on operator-only events: absent, or a short list of well-formed references. */
function isOptionalSuggestionList(value: unknown): boolean {
  return (
    value === undefined ||
    (Array.isArray(value) && value.length <= MAX_REFERENCE_SUGGESTIONS && value.every((entry) => isVerseReferencePayload(entry)))
  )
}

const MAX_VERSE_HIGHLIGHT_CHARS = 200

/** Optional operator-selected excerpt inside a verse to emphasize visually (bounded, no control chars). */
function isOptionalVerseHighlight(value: unknown): boolean {
  if (value === undefined) return true
  if (typeof value !== "string") return false
  const trimmed = value.trim()
  if (trimmed.length === 0 || value.length > MAX_VERSE_HIGHLIGHT_CHARS) return false
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code < 0x20 || code === 0x7f) return false
  }
  return true
}

function isVerseOverridePayload(payload: unknown): payload is TypedVerseReference & { highlight?: string } {
  return isVerseReferencePayload(payload) && isOptionalVerseHighlight((payload as Record<string, unknown>).highlight)
}

function isVersePayload(payload: unknown): payload is VerseShowPayload {
  return (
    isBareVersePayload(payload) &&
    (VERSE_TRIGGERS as readonly unknown[]).includes(payload.trigger) &&
    isOptionalVerseHighlight((payload as Record<string, unknown>).highlight)
  )
}

/** ARCHITECTURE.md section 65.3: verse:pending's payload — a plain Verse, no trigger (it hasn't been shown yet). */
function isVersePendingPayload(payload: unknown): payload is Record<string, unknown> {
  return isBareVersePayload(payload)
}

function isTranscriptPartialPayload(payload: unknown): payload is TranscriptResult {
  if (!isPlainObject(payload)) return false
  return (
    isNonEmptyString(payload.id) &&
    isNonEmptyString(payload.correlationId) &&
    isFiniteNumber(payload.sequence) &&
    typeof payload.text === "string" &&
    payload.state === "partial" &&
    (payload.providerConfidence === undefined || isFiniteNumber(payload.providerConfidence)) &&
    isFiniteNumber(payload.timestamp)
  )
}

// ARCHITECTURE.md section 70: the operator-facing counterpart to
// transcript:partial, for exactly the case that comment below says
// transcript:partial deliberately excludes — GroqProvider's real, final
// chunk transcripts. A production audit found the dashboard had no way
// to show what was actually heard at all: verse detection consumed every
// transcript internally, but the raw text it acted on was never
// broadcast anywhere, so the operator could see the mic level meter
// moving with zero way to judge transcription accuracy or latency.
/** ARCHITECTURE.md section 121: display-only FR<->EN translation of a final transcript. */
function isTranslationPayload(payload: unknown): payload is Record<string, unknown> {
  if (!isPlainObject(payload)) return false
  return (
    isNonEmptyString(payload.id) &&
    (payload.from === "fr" || payload.from === "en") &&
    (payload.to === "fr" || payload.to === "en") &&
    isNonEmptyString(payload.text)
  )
}

/** ARCHITECTURE.md section 125: operator-only copilot suggestions; bounded so a bug cannot flood a dashboard. */
function isCopilotSuggestionsPayload(payload: unknown): payload is Record<string, unknown> {
  if (!isPlainObject(payload) || !isNonEmptyString(payload.id)) return false
  if (!Array.isArray(payload.relatedVerses) || payload.relatedVerses.length > 3) return false
  if (!payload.relatedVerses.every((verse) => isBareVersePayload(verse))) return false
  if (payload.keyPoint === null) return true
  const point = payload.keyPoint
  return (
    isPlainObject(point) &&
    typeof point.caption === "string" &&
    point.caption.length <= 140 &&
    Array.isArray(point.slide) &&
    point.slide.length <= 4 &&
    point.slide.every((line) => typeof line === "string" && line.length <= 70)
  )
}

function isTranscriptFinalPayload(payload: unknown): payload is TranscriptResult {
  if (!isPlainObject(payload)) return false
  return (
    isNonEmptyString(payload.id) &&
    isNonEmptyString(payload.correlationId) &&
    isFiniteNumber(payload.sequence) &&
    typeof payload.text === "string" &&
    payload.state === "final" &&
    (payload.providerConfidence === undefined || isFiniteNumber(payload.providerConfidence)) &&
    isFiniteNumber(payload.timestamp)
  )
}

// status:update now has a real producer: AppCore broadcasts ASR/
// transcription health (asrHealth: "ok"/"error"/"throttled"/"rate-limited") when GroqProvider's
// onError fires and again on the next successful transcript (the
// recovery signal) — previously only ever a server-side log line, with
// no way for the operator dashboard to know transcription had failed
// mid-service. Additional status signals (a circuit-breaker state,
// connection health) can still be added as further optional fields on
// AsrStatusPayload later without a breaking change, the same additive
// philosophy Verse.secondary already uses — this is not a closed enum of
// everything status:update will ever carry.
//
// transcript:partial is in a similar "not yet produced" position, for a different reason:
// GroqProvider (v1's only AsrProvider) never emits state: "partial" at
// all — see its own doc comment — because Groq's transcription API has no
// partial-result concept. isTranscriptPartialPayload below still requires
// state === "partial", so nothing may legitimately relabel a final
// transcript as one just to give the dashboard something to show; a
// dashboard.js handler for this event already exists and is harmless,
// forward-compatible dead code until a future AsrProvider (still within
// the fixed extension seam, ARCHITECTURE.md section 50) actually streams
// partials.
function isStatusUpdatePayload(payload: unknown): payload is AsrStatusPayload {
  if (!isPlainObject(payload)) return false
  return (
    (payload.asrHealth === "ok" ||
      payload.asrHealth === "error" ||
      payload.asrHealth === "throttled" ||
      payload.asrHealth === "rate-limited" ||
      payload.asrHealth === "failover") &&
    (payload.error === undefined || typeof payload.error === "string") &&
    (payload.micCalibrating === undefined || typeof payload.micCalibrating === "boolean") &&
    (payload.micThreshold === undefined || isFiniteNumber(payload.micThreshold)) &&
    isEchoWarningField(payload.echoWarning) &&
    isAiHelpersField(payload.aiHelpers)
  )
}

/** Optional. A fixed state and reason vocabulary only: free text is rejected so an upstream error body can never ride along. */
function isAiHelpersField(value: unknown): boolean {
  if (value === undefined) return true
  return (
    isPlainObject(value) &&
    (value.state === "ok" || value.state === "paused" || value.state === "unavailable") &&
    (value.reason === undefined ||
      value.reason === "model-unavailable" ||
      value.reason === "auth" ||
      value.reason === "rate-limited" ||
      value.reason === "repeated-failures")
  )
}

/** ARCHITECTURE.md section 132: optional; null clears the dashboard's echo warning. */
function isEchoWarningField(value: unknown): boolean {
  if (value === undefined || value === null) return true
  return (
    isPlainObject(value) &&
    (value.reason === "media-loud" || value.reason === "repeated-sentence") &&
    isFiniteNumber(value.since)
  )
}

function isMediaSelectPayload(payload: unknown): payload is { id: string } {
  return isPlainObject(payload) && isNonEmptyString(payload.id)
}

function isMediaSetDurationPayload(payload: unknown): payload is MediaSetDurationPayload {
  if (!isPlainObject(payload) || !isNonEmptyString(payload.mediaCueId)) return false
  return payload.durationMs === null || (typeof payload.durationMs === "number" && Number.isFinite(payload.durationMs) && payload.durationMs > 0)
}

function isMediaSeekPayload(payload: unknown): payload is { positionMs: number } {
  return isPlainObject(payload) && isFiniteNumber(payload.positionMs) && payload.positionMs >= 0
}

function isMediaCuePayload(payload: unknown): payload is MediaCue {
  if (!isPlainObject(payload)) return false
  return (
    (payload.kind === "image" || payload.kind === "video" || payload.kind === "audio") &&
    isNonEmptyString(payload.id) &&
    isNonEmptyString(payload.title)
    && (payload.autoClearMs === undefined ||
      payload.autoClearMs === null ||
      (typeof payload.autoClearMs === "number" && Number.isFinite(payload.autoClearMs) && payload.autoClearMs > 0))
  )
}

function isMediaPlaybackStatePayload(
  payload: unknown
): payload is { state: "playing" | "paused"; positionMs: number; asOfServerTime: number } {
  if (!isPlainObject(payload)) return false
  return (
    (payload.state === "playing" || payload.state === "paused") &&
    isFiniteNumber(payload.positionMs) &&
    isFiniteNumber(payload.asOfServerTime)
  )
}

function isMediaShowPayload(payload: unknown): payload is MediaShowPayload {
  if (!isPlainObject(payload)) return false
  if (!isMediaCuePayload(payload.cue)) return false
  if (payload.audioByApp !== undefined && typeof payload.audioByApp !== "boolean") return false
  return payload.playback === undefined || isMediaPlaybackStatePayload(payload.playback)
}

/**
 * ARCHITECTURE.md section 67.3: schema validation only checks shape here —
 * that `cue.kind` is actually "image" (not video/audio) is a business rule
 * enforced where the poster is actually set (AppCore), the same "shape
 * here, meaning there" split every other payload in this registry follows.
 */
function isPosterSetPayload(payload: unknown): payload is { mediaCueId: string } {
  return isPlainObject(payload) && isNonEmptyString(payload.mediaCueId)
}

function isPosterShowPayload(payload: unknown): payload is PosterShowPayload {
  return isPlainObject(payload) && isMediaCuePayload(payload.cue)
}

/** ARCHITECTURE.md section 82.2 — null (no auto-clear) or a positive, finite duration; anything else (negative, zero, NaN, non-number) is rejected. */
function isPosterSetDurationPayload(payload: unknown): payload is PosterSetDurationPayload {
  if (!isPlainObject(payload)) return false
  const { durationMs } = payload
  if (durationMs === null) return true
  return typeof durationMs === "number" && Number.isFinite(durationMs) && durationMs > 0
}

/** ARCHITECTURE.md section 82 — same shape validates both layout:set and layout:update. */
function isVerseLayoutPayload(payload: unknown): payload is VerseLayoutPayload {
  return isPlainObject(payload) && (payload.layout === "fullscreen" || payload.layout === "lower-third")
}

function isTimerStartPayload(payload: unknown): payload is TimerStartPayload {
  if (!isPlainObject(payload)) return false
  if (!isFiniteNumber(payload.durationMinutes) || payload.durationMinutes <= 0) return false
  return payload.title === undefined || typeof payload.title === "string"
}

function isTimerStatePayload(payload: unknown): payload is TimerStatePayload {
  if (!isPlainObject(payload)) return false
  return (
    typeof payload.running === "boolean" &&
    isFiniteNumber(payload.remainingSeconds) &&
    isFiniteNumber(payload.totalSeconds) &&
    typeof payload.isOvertime === "boolean" &&
    (payload.title === undefined || typeof payload.title === "string")
  )
}

function isStageAlertPayload(payload: unknown): payload is StageAlertPayload {
  if (!isPlainObject(payload)) return false
  if (!isNonEmptyString(payload.message)) return false
  return (
    payload.durationSeconds === undefined ||
    (isFiniteNumber(payload.durationSeconds) && payload.durationSeconds > 0)
  )
}

function isOutlineShowPayload(payload: unknown): payload is OutlineShowPayload {
  if (!isPlainObject(payload)) return false
  if (!isFiniteNumber(payload.pointNumber) || payload.pointNumber < 1) return false
  if (!isNonEmptyString(payload.title)) return false
  return payload.text === undefined || typeof payload.text === "string"
}

// ARCHITECTURE.md section 64: Service Rundown & Scenes.

/**
 * ARCHITECTURE.md section 66.4: structural validation for one canvas
 * layer — every field is checked, including per-kind required fields, the
 * same discipline every other inbound/outbound payload in this registry
 * already applies (AGENTS.md section 17).
 */
function isCanvasLayerBaseValid(payload: Record<string, unknown>): boolean {
  return (
    isNonEmptyString(payload.id) &&
    isFiniteNumber(payload.x) &&
    payload.x >= 0 &&
    payload.x <= 100 &&
    isFiniteNumber(payload.y) &&
    payload.y >= 0 &&
    payload.y <= 100 &&
    isFiniteNumber(payload.width) &&
    payload.width >= 0 &&
    payload.width <= 100 &&
    isFiniteNumber(payload.height) &&
    payload.height >= 0 &&
    payload.height <= 100 &&
    isFiniteNumber(payload.zIndex)
  )
}

function isCanvasLayerPayload(payload: unknown): payload is CanvasLayer {
  if (!isPlainObject(payload)) return false
  if (!isCanvasLayerBaseValid(payload)) return false
  switch (payload.kind) {
    case "text":
      return (
        typeof payload.text === "string" &&
        (payload.fontFamily === "serif" || payload.fontFamily === "sans" || payload.fontFamily === "mono") &&
        isFiniteNumber(payload.fontSizePx) &&
        typeof payload.color === "string" &&
        (payload.align === "left" || payload.align === "center" || payload.align === "right")
      )
    case "image":
      return isNonEmptyString(payload.mediaCueId) && (payload.mediaKind === "image" || payload.mediaKind === "video")
    case "background":
      return (
        (payload.color === null || typeof payload.color === "string") &&
        ((payload.mediaCueId === null && payload.mediaKind === null) ||
          (typeof payload.mediaCueId === "string" && (payload.mediaKind === "image" || payload.mediaKind === "video")))
      )
    default:
      return false
  }
}

function isCanvasSceneDataPayload(payload: unknown): payload is CanvasShowPayload {
  return isPlainObject(payload) && Array.isArray(payload.layers) && payload.layers.every(isCanvasLayerPayload)
}

function isRundownScenePayload(payload: unknown): payload is RundownScene {
  if (!isPlainObject(payload)) return false
  switch (payload.kind) {
    case "verse":
      return isVerseReferencePayload(payload.reference)
    case "media":
      return isNonEmptyString(payload.mediaCueId)
    case "announcement":
      return typeof payload.title === "string" && typeof payload.body === "string"
    case "blank":
      return true
    case "canvas":
      return isCanvasSceneDataPayload(payload.canvas)
    default:
      return false
  }
}

export const MAX_RUNDOWN_SCENES = 200
export const MAX_RUNDOWN_BYTES = 1024 * 1024

export function isRundownPayload(payload: unknown): payload is Rundown {
  if (!isPlainObject(payload)) return false
  if (
    !isNonEmptyString(payload.id) ||
    !isNonEmptyString(payload.title) ||
    !Array.isArray(payload.scenes) ||
    payload.scenes.length > MAX_RUNDOWN_SCENES ||
    !payload.scenes.every(isRundownScenePayload)
  ) {
    return false
  }
  return Buffer.byteLength(JSON.stringify(payload), "utf8") <= MAX_RUNDOWN_BYTES
}

function isRundownLoadPayload(payload: unknown): payload is { rundown: Rundown } {
  return isPlainObject(payload) && isRundownPayload(payload.rundown)
}

function isSceneGotoPayload(payload: unknown): payload is { index: number } {
  return (
    isPlainObject(payload) &&
    isFiniteNumber(payload.index) &&
    Number.isInteger(payload.index) &&
    payload.index >= 0
  )
}

function isRundownStatePayload(payload: unknown): payload is RundownStatePayload {
  if (!isPlainObject(payload)) return false
  return (
    isNonEmptyString(payload.rundownId) &&
    isFiniteNumber(payload.cursor) &&
    isRundownScenePayload(payload.scene) &&
    typeof payload.interrupted === "boolean"
  )
}

function isAnnouncementShowPayload(payload: unknown): payload is AnnouncementShowPayload {
  return isPlainObject(payload) && typeof payload.title === "string" && typeof payload.body === "string"
}

function isDefinitionShowPayload(payload: unknown): payload is DefinitionShowPayload {
  return isPlainObject(payload) && typeof payload.term === "string" && typeof payload.definition === "string"
}

function isSermonNotesPayload(payload: unknown): payload is SermonNotesPayload {
  return isPlainObject(payload) && typeof payload.notes === "string"
}

/** ARCHITECTURE.md section 91: shape-only, same discipline as every other payload here. */
function isDetectorNearMissPayload(payload: unknown): payload is DetectorNearMissPayload {
  return isPlainObject(payload) && typeof payload.text === "string" && isOptionalSuggestionList(payload.suggestions)
}

/** SF-03: operator-only lookup-failure notice. Shape-checked and bounded like every other payload. */
const LOOKUP_FAILURE_REASONS = new Set(["unavailable", "not-found", "invalid", "superseded"])
const LOOKUP_FAILURE_ORIGINS = new Set(["detected", "override", "navigate"])
function isVerseLookupFailedPayload(payload: unknown): payload is VerseLookupFailedPayload {
  if (!isPlainObject(payload) || !isPlainObject(payload.reference)) return false
  const reference = payload.reference
  return (
    typeof reference.book === "string" &&
    reference.book.length > 0 &&
    reference.book.length <= 64 &&
    Number.isInteger(reference.chapter) &&
    (reference.chapter as number) >= 0 &&
    (reference.chapter as number) <= 9999 &&
    Number.isInteger(reference.verse) &&
    (reference.verse as number) >= 0 &&
    (reference.verse as number) <= 9999 &&
    typeof payload.reason === "string" &&
    LOOKUP_FAILURE_REASONS.has(payload.reason) &&
    typeof payload.origin === "string" &&
    LOOKUP_FAILURE_ORIGINS.has(payload.origin)
  )
}

/** ARCHITECTURE.md section 94: both fields optional — absence is valid ("show nothing extra"), not corruption. */
function isBrandingUpdatePayload(payload: unknown): payload is BrandingUpdatePayload {
  if (!isPlainObject(payload)) return false
  return (
    (payload.organizationName === undefined || typeof payload.organizationName === "string") &&
    (payload.accentColor === undefined || typeof payload.accentColor === "string")
  )
}

/**
 * The v1 action set from ARCHITECTURE.md section 30, plus the Phase 2
 * media actions approved and specified in section 60 (media:select/
 * play/pause/seek/clear/show) — an explicit, documented scope amendment
 * (section 59), not a silent addition (AGENTS.md section 19 still keeps
 * this registry small and purpose-built; every entry maps to a real,
 * approved feature requirement).
 *
 * "verse:clear" and "media:clear" are both a command (operator requests
 * a clear) and an event (the server confirms/broadcasts the clear to
 * viewers) — see packages/contracts/ws.ts. This registry validates each
 * as the inbound command case; the operator is the only role that ever
 * sends either.
 */
export const ACTION_REGISTRY: Readonly<Record<WsCommandType | WsEventType, ActionDefinition>> = {
  "mic:start": {
    kind: "command",
    allowedSenders: ["operator"],
    validatePayload: isNullPayload,
  },
  "mic:stop": {
    kind: "command",
    allowedSenders: ["operator"],
    validatePayload: isNullPayload,
  },
  "verse:clear": {
    kind: "command",
    allowedSenders: ["operator"],
    validatePayload: isNullPayload,
  },
  "verse:override": {
    kind: "command",
    allowedSenders: ["operator"],
    validatePayload: isVerseOverridePayload,
  },
  "verse:preview": {
    kind: "command",
    allowedSenders: ["operator"],
    validatePayload: isVersePreviewPayload,
  },
  "verse:preview-result": {
    kind: "event",
    allowedSenders: [],
    validatePayload: isVersePreviewResultPayload,
  },
  // Bible Browser (audit-notes/bible-browser.md): operator-only commands, server-only events.
  "verse:navigate": {
    kind: "command",
    allowedSenders: ["operator"],
    validatePayload: isVerseNavigatePayload,
  },
  "bible:chapter": {
    kind: "command",
    allowedSenders: ["operator"],
    validatePayload: isBibleChapterRequestPayload,
  },
  "bible:chapter-result": {
    kind: "event",
    allowedSenders: [],
    validatePayload: isBibleChapterResultPayload,
  },
  "bible:search": {
    kind: "command",
    allowedSenders: ["operator"],
    validatePayload: isBibleSearchRequestPayload,
  },
  "bible:search-result": {
    kind: "event",
    allowedSenders: [],
    validatePayload: isBibleSearchResultPayload,
  },
  "verse:navigate-result": {
    kind: "event",
    allowedSenders: [],
    validatePayload: isVerseNavigateResultPayload,
  },
  "verse:confirm-pending": {
    kind: "command",
    allowedSenders: ["operator"],
    validatePayload: isNullPayload,
  },
  "verse:dismiss-pending": {
    kind: "command",
    allowedSenders: ["operator"],
    validatePayload: isNullPayload,
  },
  "status:update": {
    kind: "event",
    allowedSenders: [],
    validatePayload: isStatusUpdatePayload,
  },
  "transcript:partial": {
    kind: "event",
    allowedSenders: [],
    validatePayload: isTranscriptPartialPayload,
  },
  "transcript:final": {
    kind: "event",
    allowedSenders: [],
    validatePayload: isTranscriptFinalPayload,
  },
  "translation:final": {
    kind: "event",
    allowedSenders: [],
    validatePayload: isTranslationPayload,
  },
  "copilot:suggestions": {
    kind: "event",
    allowedSenders: [],
    validatePayload: isCopilotSuggestionsPayload,
  },
  "verse:show": {
    kind: "event",
    allowedSenders: [],
    validatePayload: isVersePayload,
  },
  "verse:pending": {
    kind: "event",
    allowedSenders: [],
    validatePayload: isVersePendingPayload,
  },
  "media:select": {
    kind: "command",
    allowedSenders: ["operator"],
    validatePayload: isMediaSelectPayload,
  },
  "media:play": {
    kind: "command",
    allowedSenders: ["operator"],
    validatePayload: isNullPayload,
  },
  "media:pause": {
    kind: "command",
    allowedSenders: ["operator"],
    validatePayload: isNullPayload,
  },
  "media:seek": {
    kind: "command",
    allowedSenders: ["operator"],
    validatePayload: isMediaSeekPayload,
  },
  "media:clear": {
    kind: "command",
    allowedSenders: ["operator"],
    validatePayload: isNullPayload,
  },
  "media:set-duration": {
    kind: "command",
    allowedSenders: ["operator"],
    validatePayload: isMediaSetDurationPayload,
  },
  "media:show": {
    kind: "event",
    allowedSenders: [],
    validatePayload: isMediaShowPayload,
  },
  "rundown:load": {
    kind: "command",
    allowedSenders: ["operator"],
    validatePayload: isRundownLoadPayload,
  },
  "scene:next": {
    kind: "command",
    allowedSenders: ["operator"],
    validatePayload: isNullPayload,
  },
  "scene:previous": {
    kind: "command",
    allowedSenders: ["operator"],
    validatePayload: isNullPayload,
  },
  "scene:goto": {
    kind: "command",
    allowedSenders: ["operator"],
    validatePayload: isSceneGotoPayload,
  },
  "rundown:state": {
    kind: "event",
    allowedSenders: [],
    validatePayload: isRundownStatePayload,
  },
  "announcement:show": {
    kind: "event",
    allowedSenders: [],
    validatePayload: isAnnouncementShowPayload,
  },
  "announcement:clear": {
    kind: "event",
    allowedSenders: [],
    validatePayload: isNullPayload,
  },
  "definition:show": {
    kind: "event",
    allowedSenders: [],
    validatePayload: isDefinitionShowPayload,
  },
  "definition:clear": {
    kind: "event",
    allowedSenders: [],
    validatePayload: isNullPayload,
  },
  "sermonNotes:update": {
    kind: "event",
    allowedSenders: [],
    validatePayload: isSermonNotesPayload,
  },
  "canvas:show": {
    kind: "event",
    allowedSenders: [],
    validatePayload: isCanvasSceneDataPayload,
  },
  "canvas:clear": {
    kind: "event",
    allowedSenders: [],
    validatePayload: isNullPayload,
  },
  "poster:set": {
    kind: "command",
    allowedSenders: ["operator"],
    validatePayload: isPosterSetPayload,
  },
  // Dual command/event, same reasoning as verse:clear/media:clear above:
  // the operator sends this to unset the poster; the server also
  // broadcasts it back out to sync every viewer.
  "poster:clear": {
    kind: "command",
    allowedSenders: ["operator"],
    validatePayload: isNullPayload,
  },
  "poster:show": {
    kind: "event",
    allowedSenders: [],
    validatePayload: isPosterShowPayload,
  },
  "poster:set-duration": {
    kind: "command",
    allowedSenders: ["operator"],
    validatePayload: isPosterSetDurationPayload,
  },
  "layout:set": {
    kind: "command",
    allowedSenders: ["operator"],
    validatePayload: isVerseLayoutPayload,
  },
  "asr:return-primary": {
    kind: "command",
    allowedSenders: ["operator"],
    validatePayload: isNullPayload,
  },
  "asr:noise-mode": {
    kind: "command",
    allowedSenders: ["operator"],
    validatePayload: isAsrNoiseModePayload,
  },
  "media:audio-routing": {
    kind: "command",
    allowedSenders: ["operator"],
    validatePayload: isMediaAudioRoutingPayload,
  },
  "mic:auto-gain": {
    kind: "command",
    allowedSenders: ["operator"],
    validatePayload: isMicAutoGainPayload,
  },
  "layout:update": {
    kind: "event",
    allowedSenders: [],
    validatePayload: isVerseLayoutPayload,
  },
  "detector:near-miss": {
    kind: "event",
    allowedSenders: [],
    validatePayload: isDetectorNearMissPayload,
  },
  "verse:lookup-failed": {
    kind: "event",
    allowedSenders: [],
    validatePayload: isVerseLookupFailedPayload,
  },
  "branding:update": {
    kind: "event",
    allowedSenders: [],
    validatePayload: isBrandingUpdatePayload,
  },
  // ARCHITECTURE.md section 110.4: a server-only EVENT (no sender may emit it),
  // so the public command registry does not grow.
  "overlay:style": {
    kind: "event",
    allowedSenders: [],
    validatePayload: isOverlayStylePayload,
  },
  "mic:health": {
    kind: "event",
    allowedSenders: [],
    validatePayload: isMicHealthPayload,
  },
  // SF-06: operator-only (not in the viewer outbound allow-list); no sender may emit it.
  "mic:start-failed": {
    kind: "event",
    allowedSenders: [],
    validatePayload: isMicStartFailedPayload,
  },
  "timer:start": {
    kind: "command",
    allowedSenders: ["operator"],
    validatePayload: isTimerStartPayload,
  },
  "timer:stop": {
    kind: "command",
    allowedSenders: ["operator"],
    validatePayload: isNullPayload,
  },
  "timer:reset": {
    kind: "command",
    allowedSenders: ["operator"],
    validatePayload: isNullPayload,
  },
  "timer:state": {
    kind: "event",
    allowedSenders: [],
    validatePayload: isTimerStatePayload,
  },
  "stage:alert": {
    kind: "command",
    allowedSenders: ["operator"],
    validatePayload: isStageAlertPayload,
  },
  "stage:clear-alert": {
    kind: "command",
    allowedSenders: ["operator"],
    validatePayload: isNullPayload,
  },
  "outline:show": {
    kind: "command",
    allowedSenders: ["operator"],
    validatePayload: isOutlineShowPayload,
  },
  "outline:clear": {
    kind: "command",
    allowedSenders: ["operator"],
    validatePayload: isNullPayload,
  },
}

export type WsRejection = {
  readonly ok: false
  readonly reason: string
}

export type WsAccepted = {
  readonly ok: true
  readonly message: WsMessage
}

export type WsValidationResult = WsAccepted | WsRejection

/**
 * Validates an inbound message's envelope, recognized type, sender-role
 * permission, and per-type payload schema. Never throws — a malformed
 * message must never crash the server (AGENTS.md section 17).
 *
 * Uses hasOwnProperty rather than `in` to look up the action type, so a
 * crafted `type` value like "constructor" or "__proto__" cannot resolve
 * through the prototype chain to something that isn't really a registered
 * action.
 */
export function validateWsMessage(raw: unknown, senderRole: WsRole): WsValidationResult {
  if (!isPlainObject(raw)) {
    return { ok: false, reason: "message is not an object" }
  }
  if (!isNonEmptyString(raw.id)) {
    return { ok: false, reason: "message.id must be a non-empty string" }
  }
  if (
    !isNonEmptyString(raw.type) ||
    !Object.prototype.hasOwnProperty.call(ACTION_REGISTRY, raw.type)
  ) {
    return { ok: false, reason: "message.type is not a recognized action" }
  }
  if (!isFiniteNumber(raw.timestamp)) {
    return { ok: false, reason: "message.timestamp must be a number" }
  }
  if (raw.correlationId !== undefined && !isNonEmptyString(raw.correlationId)) {
    return { ok: false, reason: "message.correlationId must be a non-empty string when present" }
  }
  if (
    raw.sequence !== undefined &&
    !(isFiniteNumber(raw.sequence) && Number.isInteger(raw.sequence) && raw.sequence >= 0)
  ) {
    return { ok: false, reason: "message.sequence must be a non-negative integer when present" }
  }

  const type = raw.type as WsCommandType | WsEventType
  const action = ACTION_REGISTRY[type]

  if (!action.allowedSenders.includes(senderRole)) {
    return { ok: false, reason: `role "${senderRole}" is not permitted to send "${type}"` }
  }
  if (!action.validatePayload(raw.payload)) {
    return { ok: false, reason: `message.payload does not match the schema for "${type}"` }
  }

  return {
    ok: true,
    message: {
      id: raw.id,
      type,
      timestamp: raw.timestamp,
      correlationId: raw.correlationId as string | undefined,
      sequence: raw.sequence as number | undefined,
      payload: raw.payload,
    },
  }
}
