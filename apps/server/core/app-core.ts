import type {
  AsrProvider,
  AsrStatusPayload,
  AudioFrame,
  CanvasSceneData,
  DefinitionShowPayload,
  DisplayMode,
  MediaCue,
  MediaShowPayload,
  NavigationCommand,
  OutlineShowPayload,
  Rundown,
  RundownStatePayload,
  TranscriptResult,
  TypedVerseReference,
  Verse,
  VerseDetector,
  VerseIndex,
  VerseReference,
  VerseConfirmationMode,
  VerseLayout,
  VerseShowPayload,
  VerseSource,
  VerseTrigger,
  WsMessage,
  WsRole,
} from "../../../packages/contracts"

/** Fixed operator-safe ceiling for every visible verse: 2 minutes 30 seconds. */
export const DEFAULT_VERSE_AUTO_CLEAR_MS = 150_000
const OUTLINE_AUTO_CLEAR_MS = 14_000
/** Upper bound on verse scenes prefetched per rundown:load (sequential requests). */
const MAX_RUNDOWN_PREFETCH = 50
import { heardSnippet } from "./heard-snippet"
import type { Server as HttpServer } from "node:http"
import { generateUlid } from "../../../packages/shared/ulid"
import type { Logger } from "../../../packages/shared/logger"
import { scrubSecrets } from "../../../packages/shared/logger"
import { InterpreterEchoGuard, guessSpokenLanguage } from "./interpreter-echo-guard"
import { AutoDisplayGuard } from "./auto-display-guard"
import { StaleReferenceGuard } from "./stale-reference-guard"
import { SuggestionArbiter, suggestionKey } from "./suggestion-arbiter"
import { CallBudget, type TextCompleter } from "../ai/claude-client"
import type { AiHelpersStatus, AiHelpersStatusSource } from "../ai/guarded-text-completer"
import { ReferenceRepairer } from "../ai/reference-repairer"
import { LiveTranslator } from "../ai/live-translator"
import { ClaudeSermonNotes } from "../ai/claude-sermon-notes"
import { type AiFeature, type AiFeatureFlags } from "../ai/ai-features"
import { AiSuggestionCoordinator } from "./ai-suggestion-coordinator"
import { VerseCache } from "../verse/verse-cache"
import { CircuitBreaker } from "../verse/circuit-breaker"
import { SilenceGate } from "../audio/silence-gate"
import { ChurchOverlayWsServer, type ServerTokens, type WsClientLatencySnapshot } from "../ws/server"
import { resolveTranscriptVerses } from "./resolve-transcript-verses"
import { resolveVerse, resolveVerseDetailed, translationIdFor, type VerseLookupFailure } from "../verse/resolve-verse"
import { resolveVerseRange, withReadingRange } from "../verse/resolve-verse-range"
import { MAX_RANGE_VERSES } from "./detect-and-validate"
import type { DetectedVerseRange } from "../detector/verse-range-detector"
import { passesTranscriptGate } from "./transcript-gate"
import { LatencyTracker, type LatencySnapshot } from "./latency-tracker"
import { correctTranscription } from "../asr/transcription-corrector"
import { screenTranscript } from "../asr/transcript-screen"
import { MicDiagnostics } from "../audio/mic-diagnostics"
import { TranscriptionPolicy, isNoiseMode } from "../asr/noise-mode"
import { DEFAULT_MEDIA_AUDIO_ROUTING, MediaAsrHold, isMediaAudioRouting, type MediaAudioRouting } from "../media/media-audio-routing"
import { postprocessTranscript } from "../asr/postprocess/pipeline"
import { hasForeignScript, isLikelyThirdLatinLanguage } from "../asr/script-guard"
import { EchoWatch, isMediaAudible, type EchoWarning } from "./echo-warning"
import { ServiceHealthLog, type ServiceHealthSnapshot } from "./service-health"
import { resolveQuickBook } from "../detector/quick-book"
import { TranscriptAssembler } from "../asr/transcript-assembler"
import { RollingTranscriptWindow } from "../asr/rolling-transcript-window"
import { allFamiliesAtVolume, applyVolumeHints, buildVolumeHints } from "../detector/volume-inference"
import { RateLimitError } from "../asr/groq-provider"
import type { MediaLibrary } from "../media/media-library"
import { MediaCueDetector } from "../media/media-cue-detector"
import { MediaPlaybackController } from "../media/media-playback-controller"
import { NavigationCommandDetector, containsCatalogBookName } from "../detector/navigation-command-detector"
import { compactOnlyReferenceKeys, isCatalogBookWord } from "../detector/regex-detector"
import { resolveNavigationCommand } from "../verse/resolve-navigation-command"
import { suggestNearestReferences } from "../verse/nearest-references"
import { createBibleBrowser } from "../verse/bible-browser-service"
import { ChapterCache } from "../verse/chapter-cache"
import type { BibleWordSearch } from "../verse/bible-word-search"
import { extractAnnouncedChapter } from "../detector/announced-context"
import { joinSplitNumber, trailingNumberEquals, trailingVerseCouldGrow } from "../detector/trailing-number"
import { detectValidatedReferences } from "./detect-and-validate"
import { asVerseRangeDetector } from "../detector/verse-range-detector"
import { RundownController } from "../rundown/rundown-controller"
import { parseSermonPrep, type SermonPrepParseOutcome, type SermonPrepResult } from "../rundown/sermon-prep"
import { GlossaryDetector } from "../glossary/glossary-detector"
import { SessionRecorder, type SessionEntry } from "./session-recorder"
import type { SessionHistoryStore, SessionHistoryEntry } from "./session-history-store"
import type { RundownStore } from "./rundown-store"
import { AudioFrameSequenceTracker } from "../audio/audio-frame-sequence"
import { AdaptiveGain } from "../audio/adaptive-gain"
import { MicHealthMonitor } from "../audio/mic-health"
import { ASR_LIFECYCLE_TIMEOUT_MS, MIC_WATCHDOG_INTERVAL_MS, MicAudioWatchdog, withTimeout, type AppCoreTimers } from "../audio/mic-audio-watchdog"
import type { QuoteMatcher } from "../detector/quote-matcher"
import type { ReadingModeTracker } from "../detector/reading-mode"
import type { OfflineVectorProposer } from "../detector/offline-vector-proposer"
import { AsrStallWatchdog } from "../asr/stall-watchdog"
import type { OverlayStyle, OverlayStyleSettings } from "../../../packages/contracts/overlay-style"
import { normalizeOverlayStyleSettings, resolveOverlayStyle, seedOverlayStyle } from "../overlay/overlay-style"

/**
 * Every provider/seam is injected, never constructed inside this
 * function — ARCHITECTURE.md section 57's own success criteria are "a
 * new ASR provider can be added without rewriting the application core"
 * and "a new verse source can be added without modifying the detector".
 * Hardcoding GroqProvider/FreeApiSource in here would defeat that; the
 * caller (the Electron main process, or a test) decides which concrete
 * implementations to use and passes them in already constructed.
 */
/**
 * onError is deliberately NOT part of the fixed AsrProvider contract in
 * packages/contracts — that interface has no error channel at all.
 * GroqProvider happens to offer this as an addition (see its doc
 * comment); AppCore uses it opportunistically, when present, so an ASR
 * failure is observable rather than silently swallowed (AGENTS.md
 * section 25), without forcing every future AsrProvider implementation
 * to add a method the shared interface doesn't require.
 */
type ObservableAsrProvider = AsrProvider & {
  onError?(callback: (error: Error) => void): void
  onRateLimitedSustained?(callback: () => void): void
  onFailoverActivated?(callback: (label?: string) => void): void
  returnToPrimary?(): Promise<void>
  /** Fired when the failover wrapper returned to its primary on its own (not via asr:return-primary). */
  onAutoReturned?(callback: () => void): void
}

/**
 * ARCHITECTURE.md section 65.7 — the seam AppCore actually depends on
 * (same "depend on the narrow shape you use, not the concrete class"
 * pattern as VerseSource/AsrProvider): AppCore only ever calls
 * summarize(), never constructs a SermonNotesGenerator itself, so it
 * takes this minimal interface rather than the concrete class type.
 */
type SermonNotesSummarizer = {
  summarize(transcriptText: string): Promise<string>
}

function unrefTimer(handle: unknown): void {
  if (typeof handle !== "object" || handle === null || !("unref" in handle)) return
  const unref = handle.unref
  if (typeof unref === "function") unref.call(handle)
}

export type StartAppCoreOptions = {
  readonly asr: ObservableAsrProvider
  readonly detector: VerseDetector
  readonly index: VerseIndex
  readonly source: VerseSource
  readonly logger: Logger
  readonly host?: string
  readonly port: number
  /**
   * ARCHITECTURE.md section 80 (Web Server Mode) — when provided, the
   * WebSocket server attaches to this existing http.Server instead of
   * opening its own standalone listener, so one process (e.g. an Express
   * app) can serve REST + static files + WS upgrades on a single port.
   * Passed straight through to ChurchOverlayWsServer; see its own `server`
   * option doc comment for the attach-vs-standalone behavior.
   */
  readonly server?: HttpServer
  readonly tokens: ServerTokens
  readonly cache?: VerseCache
  readonly circuitBreaker?: CircuitBreaker
  readonly silenceGate?: SilenceGate
  /** Gain applied to audio sent to ASR (server/audio/adaptive-gain.ts). Default: enabled. */
  readonly adaptiveGain?: AdaptiveGain
  /**
   * Recognizes a verse read aloud without its reference (detector/
   * quote-matcher.ts). Optional; matches are only ever offered as a
   * pending suggestion (verse:pending with origin "quote"), never shown
   * automatically — a preacher quoting is not always asking for a display.
   */
  readonly quoteMatcher?: Pick<QuoteMatcher, "match">
  /** ARCHITECTURE.md section 142.1: deterministic chapter reading-mode auto-follow (default OFF). */
  readonly readingModeTracker?: ReadingModeTracker
  readonly readingModeEnabled?: boolean
  readonly readingModeAutoShow?: boolean
  /** ARCHITECTURE.md section 142.5: offline local vector proposer (default OFF, suggestion-only). */
  readonly offlineVectorProposer?: Pick<OfflineVectorProposer, "propose">
  readonly offlineVectorEnabled?: boolean
  /**
   * Optional (ARCHITECTURE.md section 137): fired after a validated verse
   * transitions from hidden -> visible or visible -> hidden on screen.
   * AppCore knows nothing about OBS; the desktop main process wires this
   * to ObsControl for opt-in Tier 2 scene follow.
   */
  readonly onVerseVisibilityChanged?: (visible: boolean, correlationId?: string) => void
  /**
   * Bible Browser (audit-notes/bible-browser.md): the full-Bible French word index behind the
   * dashboard's "search by words". `current()` is null while it is still being built. Optional:
   * without it the search reports French as "unavailable" (chapter browsing is unaffected).
   */
  readonly bibleWordSearch?: { current(): BibleWordSearch | null; failed?(): boolean }
  /** Chapter text loaded for the Bible Browser (bounded LRU). Injectable for tests. */
  readonly chapterCache?: ChapterCache
  /** Called when the operator toggles auto-gain, so the host can persist it. */
  readonly onAutoGainChanged?: (enabled: boolean) => void
  /**
   * Operator noise/tongues strictness (asr/noise-mode.ts). The host passes the
   * same instance to the ASR providers so one switch retargets every layer.
   * Default: a private "normal" policy.
   */
  readonly transcriptionPolicy?: TranscriptionPolicy
  /** Called when the operator changes the noise mode, so the host can persist it. */
  readonly onNoiseModeChanged?: (mode: "normal" | "noisy" | "tongues") => void
  /** Section 160: who plays media sound, and whether transcription pauses for it. Default: overlays play, no hold. */
  readonly mediaAudioRouting?: MediaAudioRouting
  /** Called when the operator changes media sound routing, so the host can persist it. */
  readonly onMediaAudioRoutingChanged?: (routing: MediaAudioRouting) => void
  /**
   * Optional (ARCHITECTURE.md section 60) — when absent, media commands
   * are handled gracefully (logged, no-op) rather than crashing or being
   * silently unhandled; existing callers that predate Phase 2 need no
   * changes. When present, wires up both voice-triggered media detection
   * (MediaCueDetector, constructed internally here — not a separate
   * seam of its own, same as VerseCache/CircuitBreaker/SilenceGate above)
   * and the operator's media:select/play/pause/seek/clear commands.
   */
  readonly mediaLibrary?: MediaLibrary
  /**
   * Optional (ARCHITECTURE.md section 79) — a persistent, cross-restart
   * record of every verse shown, separate from SessionRecorder (in-memory,
   * cleared every restart). Absent by default, same "optional capability,
   * gracefully absent" pattern as mediaLibrary above — no history is kept
   * unless the Electron main process constructs and loads one.
   */
  readonly sessionHistoryStore?: SessionHistoryStore
  /**
   * Optional (ARCHITECTURE.md section 136) — persists the rundown scene list
   * across restarts. Only the scene list is restored at startup (never the
   * live cursor, so nothing appears on screen without an operator action).
   */
  readonly rundownStore?: RundownStore
  /** Optional hook called if persisting a rundown fails (logged too; never blocks rundown:load). */
  readonly onRundownPersistError?: (error: Error) => void
  /**
   * Optional (ARCHITECTURE.md section 65.4) — called after a voice-
   * triggered "switch to french"/"english only"/"switch to bilingual"
   * command successfully changes `source`'s live mode (via its optional
   * setMode() capability, same duck-typed pattern as translationIdFor()).
   * AppCore itself has no ConfigStore/persistence concern (it is provider-
   * agnostic, per section 57) — this hook exists solely so the Electron
   * main process can persist the change exactly like its existing
   * set-display-mode IPC handler does, so a voice-triggered switch
   * survives a restart identically to a dashboard-toggled one.
   */
  readonly onDisplayModeChanged?: (mode: DisplayMode) => void
  /**
   * Optional (ARCHITECTURE.md section 65.5) — how long a voice-triggered
   * glossary definition stays on screen before the server clears it on
   * its own, unprompted. Defaults to 12 seconds. Exposed here (rather
   * than a hardcoded constant) so tests can use a short delay instead of
   * waiting out the real default.
   */
  readonly definitionClearMs?: number
  /**
   * Optional (ARCHITECTURE.md section 65.3) — confirmed explicitly:
   * "auto" (the default, unchanged from pre-existing behavior) shows a
   * detected reference immediately; "review" holds it as a pending
   * suggestion (verse:pending) until the operator confirms it
   * (verse:confirm-pending). Only ever affects DETECTED references —
   * manual override, voice navigation, and rundown scene activation are
   * already explicit operator actions and are never held.
   */
  readonly verseConfirmationMode?: VerseConfirmationMode
  /**
   * Settle window for a detected reference whose trailing verse number could
   * still grow ("John 11 verse 1" may become "verse 12" when the ASR cuts the
   * utterance between the digits). Default 1000 ms; 0 disables. References
   * that cannot grow (John 3:16) are never delayed.
   */
  readonly referenceSettleMs?: number
  /**
   * Optional (ARCHITECTURE.md section 82) — the overlay's initial verse
   * display layout, "fullscreen" by default. Purely a presentation
   * choice for the overlay; carries no effect on detection/lookup.
   * Changed live via the layout:set command; onVerseLayoutChanged below
   * mirrors onDisplayModeChanged's pattern for persisting the change.
   */
  readonly verseLayout?: VerseLayout
  readonly onVerseLayoutChanged?: (layout: VerseLayout) => void
  /**
   * ARCHITECTURE.md section 94 — the overlay-facing counterpart to
   * section 92's dashboard-only branding. Static for the process lifetime
   * (set once at startup, like most other AppCore options here), synced to
   * every viewer on connect via branding:update, never a live command.
   */
  readonly organizationName?: string
  readonly accentColor?: string
  /**
   * ARCHITECTURE.md section 108 — same "static for the process lifetime,
   * synced via branding:update" shape as organizationName/accentColor
   * above: which preset visual template the overlay renders a verse with.
   * Absent means "classic".
   */
  readonly overlayTemplate?: string
  /**
   * ARCHITECTURE.md section 110: the stored overlay style. Normalized again
   * here (untrusted input). Absent means defaults, seeded from the legacy
   * overlayTemplate / organizationName above so an existing install looks
   * the same until the operator opens the Overlay settings.
   */
  readonly overlayStyle?: OverlayStyleSettings
  /**
   * Optional (ARCHITECTURE.md section 82.2) — the poster/media auto-clear
   * duration a fresh AppCore starts with; absent or null means "no
   * auto-clear" (manual poster:clear only), matching the option's own
   * off-by-default convention. Changed live via poster:set-duration.
   */
  readonly posterAutoClearMs?: number | null
  /**
   * Optional (ARCHITECTURE.md section 65.7) — a strictly separate,
   * dashboard-only side channel that never feeds into or is consulted by
   * the verse-detection/hallucination-guard pipeline (the hard boundary
   * the section documents). When absent, no sermon-notes summarization
   * ever happens — same "optional capability, gracefully absent"
   * pattern as mediaLibrary above. When present but sermonNotesEnabled
   * is false (the default, mirroring allowPhoneRemote's opt-in-for-cost
   * reasoning), the generator is held ready but never invoked, so a live
   * dashboard toggle can turn it on mid-service without reconstructing
   * AppCore.
   */
  readonly sermonNotesGenerator?: SermonNotesSummarizer
  /**
   * ARCHITECTURE.md section 121: optional Anthropic-backed helpers (reference
   * repair, bilingual notes, FR<->EN translation). Absent = the app behaves
   * exactly as before. Every helper is rate-capped and fails soft.
   */
  readonly claudeClient?: TextCompleter
  /**
   * ARCHITECTURE.md sections 123-125: initial state of the live AI feature
   * toggles. Every flag defaults to false; without claudeClient none of them
   * can do anything. Changed at runtime through AppCoreHandle.setAiFeature().
   */
  readonly aiFeatures?: Partial<AiFeatureFlags>
  /** How often the live sermon copilot (section 125) considers a new cycle; default 45 s, tests shorten it. */
  readonly aiCopilotIntervalMs?: number
  /** Minimum gap between two semantic-suggestion model calls (section 124); tests shorten it. */
  readonly aiSemanticMinIntervalMs?: number
  /** Hard bound of one transcript-cleanup call (section 123); exposed so tests need not wait out the 3 s default. */
  readonly aiCleanupTimeoutMs?: number
  readonly sermonNotesEnabled?: boolean
  /**
   * Defaults to 60 seconds (ARCHITECTURE.md section 65.7: "every ~60
   * seconds of accumulated final-transcript text, not on every single
   * transcript"). Exposed here, same reasoning as definitionClearMs
   * above, so tests can use a short interval instead of waiting out the
   * real default.
   */
  readonly sermonNotesIntervalMs?: number
  /** Optional (ARCHITECTURE.md section 141.1): override guard timings for Auto mode (tests shorten these). */
  readonly autoManualOverridePauseMs?: number
  readonly autoDuplicateCooldownMs?: number
  /**
   * Optional (ARCHITECTURE.md section 67.2, widened to unconditional in
   * section 82.1) — how long ANY shown verse stays on screen before the
   * server clears it on its own, unprompted, regardless of whether a
   * principal poster is configured. Confirmed explicitly with the user as
   * a firm ceiling: 2 minutes 30 seconds, no exceptions. Exposed here,
   * same reasoning as definitionClearMs above, so tests can use a short
   * delay instead of waiting out the real default.
   */
  readonly verseAutoClearMs?: number
  /** Injectable wall clock and timers for the mic watchdog and the asr start/stop bound (SF-08, SF-06); tests pass fakes. */
  readonly timers?: AppCoreTimers
  /** Section 164.1: how long a verse on screen is protected from older references; default 40 s, 0 turns it off. */
  readonly staleReferenceWindowMs?: number
  /** Bound on a provider start()/stop() during mic:start / mic:stop (TS-11); default 20 s. */
  readonly asrLifecycleTimeoutMs?: number
}

export type AppCoreHandle = {
  readonly wsServer: ChurchOverlayWsServer
  /**
   * ARCHITECTURE.md section 65.3: the live-toggle half of "setup default +
   * live dashboard toggle" (the same pattern section 63.2 established for
   * display mode) — called by the Electron main process's own IPC
   * handler, which also persists the change to ConfigStore.
   */
  setVerseConfirmationMode(mode: VerseConfirmationMode): void
  /**
   * ARCHITECTURE.md section 110.4: live apply of the overlay style. The input
   * is normalized, revision-bumped and broadcast as the server-only
   * `overlay:style` event; returns what viewers received so the caller can
   * persist the normalized settings (never the raw input).
   */
  setOverlayStyle(settings: unknown): OverlayStyle
  getOverlayStyle(): OverlayStyle
  /**
   * ARCHITECTURE.md section 65.7: the live-toggle half of "held ready,
   * gated by a flag" — called by the Electron main process's own IPC
   * handler, which also persists the change to ConfigStore. Disabling
   * mid-cycle also discards whatever transcript text had already
   * accumulated, so re-enabling later never summarizes stale text from
   * while it was off.
   */
  setSermonNotesEnabled(enabled: boolean): void
  /**
   * ARCHITECTURE.md sections 123-125: live toggle of one optional AI feature
   * (the main process persists it). A no-op in effect without an Anthropic key.
   */
  setAiFeature(feature: AiFeature, enabled: boolean): void
  /**
   * ARCHITECTURE.md section 65.8: the Electron main process's own
   * export-session IPC handler reads this to build the plain-text
   * transcript and quote-card images — a snapshot of every verse shown
   * this session, regardless of how it was triggered.
   */
  getSessionEntries(): readonly SessionEntry[]
  /**
   * Export the current session transcript as Markdown format.
   * Includes timestamps, verse references, and verse text.
   */
  getSessionTranscriptMarkdown(): string
  /**
   * ARCHITECTURE.md section 132: passive log of dropped transcripts, mic
   * dropouts and echo warnings, merged with the verses and latency into the
   * post-service health report by the Electron main process.
   */
  getServiceHealth(): ServiceHealthSnapshot
  /**
   * ARCHITECTURE.md section 79: the persistent, cross-restart counterpart
   * to getSessionEntries() above — every verse ever recorded, not just
   * this run's. Empty when no sessionHistoryStore was configured, the
   * same "absent capability, empty/no-op result" pattern used elsewhere
   * (e.g. mediaLibrary-less media:select handling).
   */
  getSessionHistory(): readonly SessionHistoryEntry[]
  getDiagnostics(): {
    generatedAt: number
    asrHealth: AsrStatusPayload["asrHealth"]
    silenceGate: ReturnType<SilenceGate["getMetrics"]>
    sessionEntries: number
    sessionHistoryEntries: number
    pipelineLatency: LatencySnapshot
  }
  /**
   * Final transcript -> verse handed to viewers or to the operator, over the
   * most recent detections. Read by the dashboard through Electron IPC; not
   * a WS event, so the public protocol and the read-only overlay are unchanged.
   */
  getPipelineLatency(): LatencySnapshot
  /**
   * The set of connected WebSocket clients and their per-client round-trip
   * latency history. Read by the dashboard through Electron IPC to update
   * the network diagnostics panel; not a WS event, so the public protocol
   * and the read-only overlay are unchanged.
   */
  getWsClientLatency(): readonly WsClientLatencySnapshot[]
  /**
   * ARCHITECTURE.md section 130: parses pasted sermon notes (plain text) into
   * validated references and adds their books to the ASR planned-book bias.
   * Displays nothing: each queued verse is shown later by an ordinary
   * verse:override. Replaces any previous import. Electron IPC only.
   */
  importSermonPrep(text: unknown): SermonPrepParseOutcome
  /** The last successful import, or null (lets a reloaded dashboard rebuild its queue). */
  getSermonPrep(): SermonPrepResult | null
  /** Forgets the import and removes its books from the planned-book bias. */
  clearSermonPrep(): void
  /** ARCHITECTURE.md section 136: the currently loaded or restored rundown scene list, if any. */
  getSavedRundown(): Rundown | null
  /** ARCHITECTURE.md section 141.1: true while mic capture/ASR is active (used by close guard). */
  isMicRunning(): boolean
  /** ARCHITECTURE.md sections 142.1 & 142.5 live toggles. */
  setReadingMode(enabled: boolean, autoShow?: boolean): void
  setOfflineVectorEnabled(enabled: boolean): void
  /** ARCHITECTURE.md section 142.7: narrow handlers for loopback Stream Deck / Companion control. */
  readonly externalControlHandlers: {
    clearVerse: () => void
    nextVerse: () => Promise<void>
    prevVerse: () => Promise<void>
    showVerse: (reference: string) => Promise<void>
    nextScene: () => Promise<void>
    prevScene: () => Promise<void>
    startMic: () => Promise<void>
    stopMic: () => Promise<void>
    getStatus: () => Record<string, unknown>
  }
  stop(): Promise<void>
}

/**
 * Wires the pieces built so far into the running Application Core
 * (ARCHITECTURE.md section 22): a real WS server, a real ASR provider, and
 * the full detect -> validate -> resolve pipeline, connected end to end.
 *
 * This is a plain function, not a class, deliberately: the WS server and
 * the ASR provider each need a callback that closes over the other side
 * of the wiring (the server's onCommand needs to reach the ASR provider;
 * the ASR provider's onTranscript needs to reach the server's broadcast),
 * and a function with local closures expresses that far more plainly than
 * a class would need to via a two-phase constructor/setter dance to break
 * the circular reference. It also keeps this from becoming the kind of
 * "server.ts that knows everything" AGENTS.md section 26 warns against:
 * each piece it wires together already owns its own real logic.
 */
export async function startAppCore(options: StartAppCoreOptions): Promise<AppCoreHandle> {
  const { logger, asr, detector, index, source } = options
  // Innovation pass (ARCHITECTURE.md section 145): the pipeline's single VerseDetector
  // instance also carries the range capability when it is a RegexDetector; looked up
  // once, structurally, so a non-range detector implementation stays valid.
  const rangeDetector = asVerseRangeDetector(detector)
  const cache = options.cache ?? new VerseCache()
  const circuitBreaker = options.circuitBreaker ?? new CircuitBreaker()
  const silenceGate = options.silenceGate ?? new SilenceGate()
  const adaptiveGain = options.adaptiveGain ?? new AdaptiveGain()
  const transcriptionPolicy = options.transcriptionPolicy ?? new TranscriptionPolicy()
  silenceGate.setNoiseMode(transcriptionPolicy.mode)
  // Section 160: media sound routing and the "hold transcription during media" switch.
  let mediaAudioRouting: MediaAudioRouting = isMediaAudioRouting(options.mediaAudioRouting) ? options.mediaAudioRouting : DEFAULT_MEDIA_AUDIO_ROUTING
  const mediaAsrHold = new MediaAsrHold()
  /** Stamps the routing on every outgoing media:show, so each overlay copy knows whether to stay muted. */
  const withAudioRouting = (payload: MediaShowPayload): MediaShowPayload =>
    mediaAudioRouting.byApp ? { ...payload, audioByApp: true } : payload
  // Transcripts dropped by the text screen, by reason (diagnostics; logged on every drop).
  const screenDropCounts: Record<string, number> = {}
  const micDiagnostics = new MicDiagnostics()
  let activeMicWarnings = ""
  const micHealth = new MicHealthMonitor()
  // SF-08: wall-clock watch for "no frames at all", which the frame-clocked health above cannot see.
  const timers = options.timers ?? {}
  const clockNow = timers.now ?? Date.now
  const setAppTimeout = timers.setTimeout ?? ((callback: () => void, ms: number) => setTimeout(callback, ms))
  const clearAppTimeout = timers.clearTimeout ?? ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>))
  const micAudioWatchdog = new MicAudioWatchdog()
  let micWatchdogTimer: unknown = null
  const asrLifecycleTimeoutMs = options.asrLifecycleTimeoutMs ?? ASR_LIFECYCLE_TIMEOUT_MS
  const pipelineLatency = new LatencyTracker()
  let rundownPrefetchGeneration = 0
  let stopped = false
  // Broadcast cadence measured in *processed audio time*, not wall clock:
  // deterministic under test, and naturally silent when no audio flows.
  const MIC_HEALTH_INTERVAL_MS = 1000
  let micHealthAudioMs = 0
  const mediaLibrary = options.mediaLibrary
  const onDisplayModeChanged = options.onDisplayModeChanged
  const mediaCueDetector = mediaLibrary ? new MediaCueDetector(mediaLibrary) : null
  const mediaPlayback = new MediaPlaybackController()
  let mediaAutoClearTimer: ReturnType<typeof setTimeout> | null = null
  const navigationCommandDetector = new NavigationCommandDetector()
  // isBookWord turns on the long window: a preacher says "Genesis 5", talks on,
  // then "verse 2" (or the ASR cut the sentence there). See TranscriptAssembler.
  const transcriptAssembler = new TranscriptAssembler({ isBookWord: isCatalogBookWord })
  // The last ~30 s of finals as one run of words, so a verse READ ALOUD across
  // a breath (a cut between two finals) is still recognised as a quotation.
  const quoteWindow = new RollingTranscriptWindow()
  let lastAssembledText = ""
  const rundownController = new RundownController()
  const sessionRecorder = new SessionRecorder()
  // Section 132: observation only. Neither ever changes a transcript or a verse.
  const echoWatch = new EchoWatch()
  const serviceHealth = new ServiceHealthLog()
  let lastBroadcastEcho: EchoWarning | null = null
  const sessionHistoryStore = options.sessionHistoryStore
  const rundownStore = options.rundownStore
  const glossaryDetector = new GlossaryDetector()
  const definitionClearMs = options.definitionClearMs ?? 12000
  let definitionClearTimer: ReturnType<typeof setTimeout> | null = null
  let activeDefinition: DefinitionShowPayload | null = null
  let definitionExpiresAt = 0
  let activeAnnouncement: { readonly title: string; readonly body: string } | null = null
  let activeCanvas: CanvasSceneData | null = null
  let activeOutline: OutlineShowPayload | null = null
  let outlineClearTimer: ReturnType<typeof setTimeout> | null = null
  // ARCHITECTURE.md section 67: a principal poster is a persistent
  // background layer, not a scene the rundown state machine needs to know
  // about — held here purely so showVerse() knows whether to arm the
  // auto-clear timer below. Not persisted across restarts (section 67.2's
  // documented gap, matching the rundown's own).
  let principalPosterCueId: string | null = null
  // ARCHITECTURE.md section 82.2 — confirmed with the user: operator-
  // configurable, off (manual-clear-only) by default, matching this
  // codebase's established optional-capability convention rather than a
  // fixed built-in duration like the verse ceiling above.
  let posterAutoClearMs: number | null = options.posterAutoClearMs ?? null
  let posterAutoClearTimer: ReturnType<typeof setTimeout> | null = null
  // Every cue id ever appointed as a poster via poster:set stays voice-
  // triggerable by its own title for the rest of the session (section
  // 67.1's amendment: "name it so speaking that name puts it up") — a
  // cue is either a poster or a regular voice-triggered media cue, never
  // both; once marked, MediaCueDetector matches route here instead of
  // the normal media:show path, for as long as the app keeps running.
  const posterCueIds = new Set<string>()
  const verseAutoClearMs = options.verseAutoClearMs ?? DEFAULT_VERSE_AUTO_CLEAR_MS
  let verseAutoClearTimer: ReturnType<typeof setTimeout> | null = null
  // ARCHITECTURE.md section 65.3: "auto" is the confirmed default —
  // unchanged from every existing behavior unless the operator explicitly
  // switches to "review". pendingVerse holds at most one not-yet-confirmed
  // detection — a newer one replaces (does not queue behind) an older
  // unconfirmed one, the same "most recent wins" reasoning the rundown's
  // paused-scene state already uses.
  let verseConfirmationMode: VerseConfirmationMode = options.verseConfirmationMode ?? "auto"
  // ARCHITECTURE.md section 82: purely a presentation choice for the
  // overlay — never consulted by detection/lookup/caching.
  let verseLayout: VerseLayout = options.verseLayout ?? "fullscreen"
  const organizationName = options.organizationName
  const accentColor = options.accentColor
  const overlayTemplate = options.overlayTemplate
  const onVerseLayoutChanged = options.onVerseLayoutChanged
  // ARCHITECTURE.md section 110: revision orders updates for viewers (section 22).
  let overlayStyleSettings = seedOverlayStyle(options.overlayStyle, options.overlayTemplate, organizationName, options.accentColor)
  let overlayStyleRevision = 1
  const currentOverlayStyle = (): OverlayStyle => resolveOverlayStyle(overlayStyleSettings, overlayStyleRevision)
  let pendingVerse: Verse | null = null
  // Cooldown and "a detected verse is waiting" hold shared by every suggestion path.
  const suggestionArbiter = new SuggestionArbiter()
  // ARCHITECTURE.md section 61.4: updated by every verse:show, however
  // triggered (detected, manual override, or navigation itself) — "next
  // verse" after an operator's manual override continues from wherever
  // the operator pointed, the least-surprising default.
  let currentVersePosition: VerseReference | null = null
  /**
   * Section 152: the announced range being read verse by verse ("Psaume 23,
   * versets 1 à 6"). Set when a range's verse is SHOWN; every later verse
   * shown inside it (Reading Mode follow, "next verse", the operator) keeps
   * the range label and its number; a verse outside it, a clear or a new
   * range ends it.
   */
  let activeReadingRange: { book: string; chapter: number; start: number; end: number } | null = null
  function inActiveReadingRange(reference: VerseReference): boolean {
    return (
      activeReadingRange !== null &&
      reference.book === activeReadingRange.book &&
      reference.chapter === activeReadingRange.chapter &&
      reference.verse >= activeReadingRange.start &&
      reference.verse <= activeReadingRange.end
    )
  }
  /** A verse of the active range, labelled and numbered; anything else unchanged. */
  function decorateForReadingRange(verse: Verse): Verse {
    if (verse.readingRange || verse.verseEnd !== undefined || !activeReadingRange) return verse
    if (!inActiveReadingRange(verse.reference)) return verse
    return withReadingRange(verse, activeReadingRange.start, activeReadingRange.end)
  }
  // The chapter the speaker just ANNOUNCED ("Dans Esaïe 4, le verset 8" names Isaiah 4), kept so a bare
  // "verset N" resolves against it instead of against whatever verse was last displayed (which would
  // show a verse of the wrong book). Bounded by a short lifetime and dropped as soon as any verse is
  // shown or cleared; it is context only, every reference built from it is still validated.
  let announcedChapter: { readonly reference: VerseReference; readonly at: number } | null = null
  const ANNOUNCED_CHAPTER_TTL_MS = 60_000
  // The actual resolved Verse behind currentVersePosition, kept only so a
  // newly-connecting viewer can be resynced with what is REALLY on screen
  // during a verse-interrupt (see onViewerConnected below) — without this,
  // a reconnect mid-interrupt would resync the rundown's paused scene
  // instead of the verse actually covering it, which is worse than the
  // existing acknowledged "no verse resync at all" gap (ARCHITECTURE.md
  // section 60.5), since it would show something visibly wrong rather than
  // just nothing.
  let lastShownVerse: VerseShowPayload | null = null
  // ARCHITECTURE.md section 164.1: a reference heard BEFORE the verse now on
  // screen never replaces it by itself (late fragment, batch overlap, the
  // preacher's own self-correction); it is offered to the operator instead.
  const staleReferenceGuard = new StaleReferenceGuard(options.staleReferenceWindowMs, clockNow)
  let verseVisible = false

  // Ordering for verse lookups that finish after the world moved on. Every
  // path that fetches a verse and then puts it on screen takes a ticket
  // BEFORE awaiting; when the lookup returns it is dropped if something
  // started later has already been applied (newer lookup wins), or if the
  // operator cleared the screen after the lookup began (emergency clear
  // must stay cleared). The auto-clear timer deliberately does NOT
  // supersede lookups — a fresh detection in flight should still show.
  let displayIntentSeq = 0
  let displayAppliedSeq = 0
  const beginDisplayIntent = (): number => ++displayIntentSeq
  const isSupersededIntent = (ticket: number): boolean => ticket < displayAppliedSeq
  const markIntentApplied = (ticket: number): void => {
    if (ticket > displayAppliedSeq) displayAppliedSeq = ticket
  }
  const supersedeInFlightDisplay = (): void => {
    displayAppliedSeq = ++displayIntentSeq
  }
  const dropStaleLookup = (path: string, correlationId?: string): void => {
    logger.info({ component: "app-core", event: "verse.stale-lookup-dropped", correlationId, metadata: { path } })
  }
  // Surfaces ASR health to the operator dashboard (a real, concrete use of
  // status:update — see its own doc comment in action-registry.ts, written
  // when nothing produced it yet). Tracked so a transcript arriving after
  // an error can broadcast the recovery, not just the failure.
  // ARCHITECTURE.md section 91: bounded, in-memory evidence for real
  // phonetic-correction gaps — a near-miss followed shortly by a manual
  // override is a labeled example ("this exact text should have meant
  // that exact reference"), logged for a human to review and add to
  // transcription-corrector's curated table, never auto-applied. Bounded
  // per AGENTS.md section 36 (no unbounded queue/cache): the array is
  // trimmed to RECENT_NEAR_MISS_LIMIT entries on every push.
  const RECENT_NEAR_MISS_LIMIT = 20
  const RECENT_NEAR_MISS_WINDOW_MS = 30_000
  let recentNearMisses: Array<{ text: string; timestamp: number }> = []
  let lastNearMissText = ""
  let lastNearMissTime = 0
  let asrHasError = false
  let asrIsThrottled = false
  let asrRateLimitedSustained = false
  let asrIsFailedOver = false
  const currentAsrHealth = (): AsrStatusPayload["asrHealth"] => {
    if (asrRateLimitedSustained) return "rate-limited"
    if (asrIsFailedOver) return "failover"
    if (asrHasError) return "error"
    if (asrIsThrottled) return "throttled"
    return "ok"
  }
  // ARCHITECTURE.md section 65.7: a rolling buffer of final-transcript text,
  // flushed and summarized on a fixed cadence rather than per-transcript —
  // both to bound Groq API cost and because a summary of one sentence isn't
  // a useful summary.
  // With an Anthropic key the bilingual notes replace the Groq generator.
  const sermonNotesGenerator: SermonNotesSummarizer | undefined = options.claudeClient
    ? new ClaudeSermonNotes(options.claudeClient)
    : options.sermonNotesGenerator
  const referenceRepairer = options.claudeClient ? new ReferenceRepairer(options.claudeClient) : null
  const liveTranslator = options.claudeClient ? new LiveTranslator(options.claudeClient) : null
  const repairBudget = new CallBudget(6)
  // ARCHITECTURE.md sections 123-125: transcript cleanup, semantic suggestions and the
  // sermon copilot live in AiSuggestionCoordinator (live flags default OFF; inert without a key).
  // It reaches the detector, index, verse source and WebSocket only through these ports.
  const aiSuggestions: AiSuggestionCoordinator | null = options.claudeClient
    ? new AiSuggestionCoordinator({
        completer: options.claudeClient,
        logger,
        flags: options.aiFeatures,
        cleanupTimeoutMs: options.aiCleanupTimeoutMs,
        semanticMinIntervalMs: options.aiSemanticMinIntervalMs,
        copilotIntervalMs: options.aiCopilotIntervalMs,
        isStopped: () => stopped,
        currentBook: () => currentVersePosition?.book ?? null,
        currentPosition: () => currentVersePosition,
        detectValidated: (text) => detector.detect(text).filter((ref) => index.exists(ref)),
        validateProposal: (proposal) =>
          detector.detect(`${proposal.book} ${proposal.chapter}:${proposal.verse}`).find((candidate) => index.exists(candidate)) ?? null,
        resolve: (reference) => resolveVerse(reference, source, cache, circuitBreaker, translationIdFor(source), logger),
        containsBookName: containsCatalogBookName,
        quoteMatches: (windowText) => Boolean(options.quoteMatcher?.match(windowText)),
        shownKeys: () => sessionRecorder.getEntries().map((entry) => suggestionKey(entry.reference)),
        arbiter: suggestionArbiter,
        offerPending: broadcastPendingVerse,
        sendToOperators: (message) => wsServer.broadcastToOperators(message),
      })
    : null
  const translateBudget = new CallBudget(20)
  const sermonNotesIntervalMs = options.sermonNotesIntervalMs ?? 60000
  let sermonNotesEnabled = options.sermonNotesEnabled ?? false
  let sermonNotesBuffer = ""
  const SERMON_NOTES_BUFFER_MAX_CHARS = 12_000
  // The Groq notes generator is not behind the guarded completer, so its failures would be invisible.
  // Two consecutive failed cycles show the operator the AI-helpers banner (fixed reason code); a success clears it.
  // (With the guarded Claude/Groq-text completer, that completer already reports its own status.)
  let sermonNotesFailures = 0
  function reportSermonNotesOutcome(failure: string | null): void {
    if (options.claudeClient) return
    const wasDegraded = sermonNotesFailures >= 2
    sermonNotesFailures = failure === null ? 0 : sermonNotesFailures + 1
    const degraded = sermonNotesFailures >= 2
    if (degraded === wasDegraded && !(degraded && sermonNotesFailures === 2)) return
    const status: AiHelpersStatus = degraded
      ? { state: "paused", reason: failure !== null && /does not exist|decommissioned|disabled for this session/i.test(failure) ? "model-unavailable" : "repeated-failures" }
      : { state: "ok" }
    aiHelpersStatus = status
    wsServer.broadcast({
      id: generateUlid(),
      type: "status:update",
      timestamp: Date.now(),
      payload: { asrHealth: currentAsrHealth(), aiHelpers: status, audioMetrics: silenceGate.getMetrics() },
    })
  }
  const sermonNotesTimer: ReturnType<typeof setInterval> | null = sermonNotesGenerator
    ? setInterval(() => {
        if (!sermonNotesEnabled) return
        const text = sermonNotesBuffer.trim()
        sermonNotesBuffer = ""
        if (!text) return
        sermonNotesGenerator
          .summarize(text)
          .then((notes) => {
            // An empty answer must never reach the panel (it would append a blank note): treat it as a failed cycle.
            if (!notes.trim()) throw new Error("sermon notes answer was empty")
            reportSermonNotesOutcome(null)
            wsServer.broadcast({
              id: generateUlid(),
              type: "sermonNotes:update",
              timestamp: Date.now(),
              payload: { notes },
            })
          })
          .catch((err) => {
            // ARCHITECTURE.md section 65.7: "logs and skips that cycle
            // silently recoverable next cycle — never affects mic capture,
            // ASR, or verse display in any way."
            const message = err instanceof Error ? err.message : String(err)
            logger.error({ component: "app-core", event: "sermon-notes.summarize-failed", error: message })
            // Keep the text of the failed cycle (bounded) so the next cycle covers it; the panel is left untouched.
            if (sermonNotesEnabled) sermonNotesBuffer = `${text} ${sermonNotesBuffer}`.trim().slice(-SERMON_NOTES_BUFFER_MAX_CHARS)
            reportSermonNotesOutcome(message)
          })
      }, sermonNotesIntervalMs)
    : null

  let lastAudioFrameErrorLogTime = 0
  let suppressedAudioFrameErrors = 0
  function reportAudioFrameFailure(err: unknown): void {
    const now = Date.now()
    suppressedAudioFrameErrors++
    if (now - lastAudioFrameErrorLogTime >= 3000) {
      lastAudioFrameErrorLogTime = now
      const count = suppressedAudioFrameErrors
      suppressedAudioFrameErrors = 0
      logger.error({
        component: "app-core",
        event: "audio-frame.failed",
        error: err instanceof Error ? err.message : String(err),
        ...(count > 1 ? { metadata: { suppressedOccurrences: count - 1 } } : {}),
      })
    }
  }

  const wsServer = new ChurchOverlayWsServer({
    host: options.host,
    port: options.port,
    server: options.server,
    tokens: options.tokens,
    onCommand: (message, role) => {
      handleCommand(message, role).catch((err) =>
        logger.error({
          component: "app-core",
          event: "command.failed",
          correlationId: message.correlationId,
          error: err instanceof Error ? err.message : String(err),
        })
      )
    },
    onAudioFrame: (frame) => {
      handleAudioFrame(frame).catch(reportAudioFrameFailure)
    },
    onRejected: (reason, role) => {
      logger.warn({ component: "ws", event: "message.rejected", metadata: { reason, role } })
    },
    // ARCHITECTURE.md section 60.4's reconnect/late-join sync: a viewer
    // that connects while a media cue is already active must see it
    // immediately, without ever giving viewers a way to ask for one
    // (invariant 8).
    onViewerConnected: (send) => {
      // ARCHITECTURE.md section 82: a fresh viewer connection (e.g. an
      // OBS browser source reloading) must apply the current layout
      // before anything else renders — otherwise it briefly shows the
      // CSS default until the next layout:set happens to be sent, which
      // could be an entire service later.
      send({ id: generateUlid(), type: "layout:update", timestamp: Date.now(), payload: { layout: verseLayout } })
      // ARCHITECTURE.md section 94: same late-join sync reasoning as
      // layout:update above — a fresh viewer connection must see any
      // configured branding immediately, not just from whenever this
      // session happened to start. Sent even when both fields are
      // undefined (the overlay then simply shows nothing extra).
      send({
        id: generateUlid(),
        type: "branding:update",
        timestamp: Date.now(),
        payload: { organizationName, accentColor, overlayTemplate },
      })
      // ARCHITECTURE.md section 110.4: same late-join sync, so an OBS reload or
      // the NDI window is never stale about the style.
      send({ id: generateUlid(), type: "overlay:style", timestamp: Date.now(), payload: currentOverlayStyle() })
      // ARCHITECTURE.md section 67.3: a principal poster is a persistent
      // backdrop, not scene state — synced independently of the
      // media/rundown blocks below, the same "late-join sync" reasoning
      // section 60.4 already established for every other persistent
      // content type.
      const posterCue = principalPosterCueId === null ? null : mediaLibrary?.resolve(principalPosterCueId) ?? null
      if (posterCue) send({ id: generateUlid(), type: "poster:show", timestamp: Date.now(), payload: { cue: posterCue } })
      else send({ id: generateUlid(), type: "poster:clear", timestamp: Date.now(), payload: null })
      const payload = mediaPlayback.currentPayloadForSync()
      if (payload) send({ id: generateUlid(), type: "media:show", timestamp: Date.now(), payload: withAudioRouting(payload) })
      else send({ id: generateUlid(), type: "media:clear", timestamp: Date.now(), payload: null })
      const rundownState = rundownController.currentState()
      if (rundownState) send({ id: generateUlid(), type: "rundown:state", timestamp: Date.now(), payload: rundownState })
      // Resync the authoritative displayed state rather than replaying the
      // rundown scene. This preserves current content across a quick reconnect
      // and clears content that changed while the viewer was disconnected.
      if (lastShownVerse) send({ id: generateUlid(), type: "verse:show", timestamp: Date.now(), payload: lastShownVerse })
      else send({ id: generateUlid(), type: "verse:clear", timestamp: Date.now(), payload: null })
      if (activeAnnouncement) {
        send({ id: generateUlid(), type: "announcement:show", timestamp: Date.now(), payload: activeAnnouncement })
      } else {
        send({ id: generateUlid(), type: "announcement:clear", timestamp: Date.now(), payload: null })
      }
      if (activeCanvas) send({ id: generateUlid(), type: "canvas:show", timestamp: Date.now(), payload: activeCanvas })
      else send({ id: generateUlid(), type: "canvas:clear", timestamp: Date.now(), payload: null })
      if (activeDefinition && definitionExpiresAt > Date.now()) {
        send({ id: generateUlid(), type: "definition:show", timestamp: Date.now(), payload: activeDefinition })
      } else if (activeDefinition) {
        activeDefinition = null
        definitionExpiresAt = 0
        if (definitionClearTimer) clearTimeout(definitionClearTimer)
        definitionClearTimer = null
        send({ id: generateUlid(), type: "definition:clear", timestamp: Date.now(), payload: null })
      } else {
        send({ id: generateUlid(), type: "definition:clear", timestamp: Date.now(), payload: null })
      }
      if (activeOutline) {
        send({ id: generateUlid(), type: "outline:show", timestamp: Date.now(), payload: activeOutline })
      } else send({ id: generateUlid(), type: "outline:clear", timestamp: Date.now(), payload: null })
    },
  })

  // Operator-visible state of the optional AI helpers: when the circuit breaker pauses them, or a
  // startup check finds the model or key unusable, the dashboard says so instead of every helper
  // failing silently. Only a fixed state/reason code is broadcast (never upstream error text).
  let aiHelpersStatus: AiHelpersStatus = { state: "ok" }
  const aiStatusSource = options.claudeClient as Partial<AiHelpersStatusSource> | undefined
  if (
    aiStatusSource !== undefined &&
    typeof aiStatusSource.subscribeStatus === "function" &&
    typeof aiStatusSource.checkAvailability === "function"
  ) {
    aiStatusSource.subscribeStatus((status) => {
      aiHelpersStatus = status
      logger.warn({
        component: "app-core",
        event: status.state === "ok" ? "ai.helpers-recovered" : "ai.helpers-unavailable",
        metadata: { state: status.state, ...(status.reason !== undefined ? { reason: status.reason } : {}) },
      })
      wsServer.broadcast({
        id: generateUlid(),
        type: "status:update",
        timestamp: Date.now(),
        payload: { asrHealth: currentAsrHealth(), aiHelpers: status, audioMetrics: silenceGate.getMetrics() },
      })
    })
    aiStatusSource.checkAvailability().catch((err) =>
      logger.warn({
        component: "app-core",
        event: "ai.availability-check-failed",
        error: err instanceof Error ? err.message : String(err),
      })
    )
  }

  // ARCHITECTURE.md section 142.1, 142.2 & 142.5: Reading Mode, Offline Vector Proposer, ASR Stall Watchdog.
  let readingModeEnabled = options.readingModeEnabled ?? false
  let readingModeAutoShow = options.readingModeAutoShow ?? false
  let offlineVectorEnabled = options.offlineVectorEnabled ?? false
  let stallCheckTimer: ReturnType<typeof setInterval> | null = null
  const stallWatchdog = new AsrStallWatchdog({
    onStall: (event) => {
      logger.warn({
        component: "asr",
        event: "asr.stall-detected",
        metadata: { kind: event.kind, stalledForMs: event.stalledForMs },
      })
      broadcastAsrStatus({
        asrHealth: currentAsrHealth(),
        error:
          event.kind === "mic-stalled"
            ? "Audio input stalled — check microphone connection"
            : "Transcription stalled — waiting for ASR response",
      })
    },
    onRecover: (kind) => {
      logger.info({ component: "asr", event: "asr.stall-recovered", metadata: { kind } })
      broadcastAsrStatus({ asrHealth: currentAsrHealth() })
    },
  })

  function showVerse(verse: Verse, trigger: VerseTrigger, correlationId?: string, highlight?: string): void {
    verse = decorateForReadingRange(verse)
    activeReadingRange = verse.readingRange
      ? { book: verse.reference.book, chapter: verse.reference.chapter, start: verse.readingRange.start, end: verse.readingRange.end }
      : null
    // The operator (override, navigation, rundown) took control: whatever is
    // detected next is intentional, never an interpreter's echo.
    if (trigger !== "detected") {
      interpreterEchoGuard.forget()
      // An explicit operator/navigation/rundown choice also cancels a detection still settling.
      dropSettleHold(`operator-${trigger}`)
    }
    // Whatever was waiting for approval has now been dealt with (shown, overridden, rundown).
    suggestionArbiter.clearDetectedWaiting()
    // Anything pending was just superseded by this verse; a late "Confirm"
    // must not resurrect it. (Not done in clearVerse: the auto-clear timer
    // ends the SHOWN verse and must not discard a verse awaiting approval.)
    pendingVerse = null
    currentVersePosition = verse.reference
    options.readingModeTracker?.lock(verse.reference)
    announcedChapter = null
    // TASK B: Update ASR prompt with current verse reference for dynamic context
    const refStr = `${verse.reference.book} ${verse.reference.chapter}:${verse.reference.verse}`
    if ("setCurrentVerseRef" in asr && typeof asr.setCurrentVerseRef === "function") {
      (asr as { setCurrentVerseRef: (ref: string | null) => void }).setCurrentVerseRef(refStr)
    }
    const cleanHighlight = typeof highlight === "string" && highlight.trim().length > 0 ? highlight.trim() : undefined
    const payload: VerseShowPayload = { ...verse, trigger, ...(cleanHighlight ? { highlight: cleanHighlight } : {}) }
    lastShownVerse = payload
    staleReferenceGuard.noteShown(verse.reference)
    const timestamp = Date.now()
    // ARCHITECTURE.md section 65.8: recorded here (not the detection-only
    // broadcastVerse()) so a post-service export includes every verse
    // that was actually visible, regardless of how it got there.
    sessionRecorder.record(verse, timestamp)
    // ARCHITECTURE.md section 79: the same event, additionally recorded
    // to persistent cross-restart history when configured — a write
    // failure here must never affect verse display itself (fire-and-
    // forget with logging, the same pattern handleAudioFrame's own
    // async work elsewhere in this file already uses).
    sessionHistoryStore?.record(verse, timestamp).catch((err) => {
      logger.error({
        component: "app-core",
        event: "session-history.record-failed",
        error: err instanceof Error ? err.message : String(err),
      })
    })
    wsServer.broadcast({
      id: generateUlid(),
      type: "verse:show",
      timestamp,
      correlationId,
      payload,
    })
    if (!verseVisible) {
      verseVisible = true
      options.onVerseVisibilityChanged?.(true, correlationId)
    }
    // ARCHITECTURE.md section 67 / 82.1 / invariant 25: every trigger
    // funnels through here, so this is the one place that needs to know
    // about verse auto-clear. Widened in section 82.1 from "only while a
    // principal poster is active" to unconditional, per the user's
    // explicit, firm instruction: every shown verse clears itself after
    // verseAutoClearMs, no exceptions. A new verse always resets (never
    // queues behind) a pending timer, the same "most recent wins" pattern
    // definitionClearTimer already uses.
    if (verseAutoClearTimer) clearTimeout(verseAutoClearTimer)
    verseAutoClearTimer = setTimeout(() => {
      verseAutoClearTimer = null
      broadcastVerseClear(correlationId)
    }, verseAutoClearMs)
  }

  function clearVerse(correlationId?: string): void {
    currentVersePosition = null
    activeReadingRange = null
    options.readingModeTracker?.clear()
    announcedChapter = null
    lastShownVerse = null
    staleReferenceGuard.noteClear()
    // TASK B: Clear ASR prompt context when verse is cleared
    if ("setCurrentVerseRef" in asr && typeof asr.setCurrentVerseRef === "function") {
      (asr as { setCurrentVerseRef: (ref: string | null) => void }).setCurrentVerseRef(null)
    }
    // Invariant 25: whatever ended the verse (manual clear, navigation, a
    // "blank" scene), any pending auto-clear timer for it is now stale —
    // cancel it so it can never later fire against different content.
    if (verseAutoClearTimer) {
      clearTimeout(verseAutoClearTimer)
      verseAutoClearTimer = null
    }
    wsServer.broadcast({
      id: generateUlid(),
      type: "verse:clear",
      timestamp: Date.now(),
      correlationId,
      payload: null,
    })
    if (verseVisible) {
      verseVisible = false
      options.onVerseVisibilityChanged?.(false, correlationId)
    }
  }

  /**
   * ARCHITECTURE.md section 64.2: the live-detection-always-wins path — used
   * for a detected reference, a manual override, or voice navigation, never
   * for a rundown's own "verse" scene activation (that goes through
   * showVerse() directly via activateScene() below, since the rundown
   * cursor is already correctly positioned and must not re-pause itself).
   */
  function broadcastVerse(verse: Verse, trigger: VerseTrigger, correlationId?: string, highlight?: string): void {
    const rundownState = rundownController.interrupt()
    if (rundownState) broadcastRundownState(rundownState, correlationId)
    showVerse(verse, trigger, correlationId, highlight)
  }

  /**
   * ARCHITECTURE.md section 65.3: review mode's holding path for a
   * DETECTED reference — a new pending suggestion replaces (not queues
   * behind) any earlier not-yet-confirmed one, since an unconfirmed
   * suggestion for a verse spoken two sentences ago is almost never still
   * wanted once a newer one exists.
   */
  /**
   * The single hand-off for DETECTED verses (review mode holds them as
   * pending, auto mode shows them), timing each one from the final
   * transcript's arrival so a slow Sunday can be traced to the Bible lookup
   * or ruled out as the app's own processing.
   */
  let plannedBookIds: readonly string[] = []
  let rundownPlannedBookIds: readonly string[] = []
  /** Section 130: the last imported sermon notes (references only, never the text itself). */
  let sermonPrep: SermonPrepResult | null = null

  /**
   * "Corinthiens 5 verset 2" names no volume, so detection yields nothing. When the
   * book on screen or the rundown plan names exactly one volume of that family, try
   * the text with that volume filled in. Always a PENDING suggestion, in auto mode
   * too: the volume is a guess (ARCHITECTURE.md section 115).
   */
  async function inferVolumeVerses(text: string, transcript: TranscriptResult): Promise<void> {
    if (transcript.state !== "final") return
    const hints = buildVolumeHints(plannedBookIds, currentVersePosition?.book ?? null)
    const inferred = applyVolumeHints(text, hints)
    // Same stale-lookup rule as every other path that awaits a verse: a Clear
    // or override that happens while the lookups run must not be undone.
    const ticket = beginDisplayIntent()
    const isOnScreen = (verse: Verse): boolean =>
      currentVersePosition !== null &&
      currentVersePosition.book === verse.reference.book &&
      currentVersePosition.chapter === verse.reference.chapter &&
      currentVersePosition.verse === verse.reference.verse

    if (inferred) {
      const verses = await resolveTranscriptVerses({ ...transcript, text: inferred }, detector, index, source, cache, circuitBreaker, logger, undefined, rangeDetector ?? undefined)
      if (verses.length > 0 && isSupersededIntent(ticket)) {
        dropStaleLookup("volume-inference", transcript.correlationId)
        return
      }
      for (const verse of verses) {
        if (isOnScreen(verse)) continue
        logger.info({
          component: "app-core",
          event: "volume.inferred",
          correlationId: transcript.correlationId,
          metadata: { heard: text, inferred, reference: verse.reference },
        })
        broadcastPendingVerse({ ...verse, origin: "inferred" } as Verse, transcript.correlationId)
      }
      return
    }

    // No context at all: try every volume. A volume that does not have that chapter/verse drops out on
    // its own ("Corinthiens 15 verset 3" only exists in 1 Corinthians), so often exactly one is left;
    // when both exist, the operator is offered both and picks.
    const candidates: Verse[] = []
    for (const volume of ["1", "2"] as const) {
      const candidateText = applyVolumeHints(text, allFamiliesAtVolume(volume))
      if (!candidateText) return // no bare numbered book in this text
      const verses = await resolveTranscriptVerses({ ...transcript, text: candidateText }, detector, index, source, cache, circuitBreaker, logger, undefined, rangeDetector ?? undefined)
      candidates.push(...verses.filter((verse) => !isOnScreen(verse)))
    }
    const [first, ...others] = candidates
    if (!first) return
    if (isSupersededIntent(ticket)) {
      dropStaleLookup("volume-inference", transcript.correlationId)
      return
    }
    logger.info({
      component: "app-core",
      event: "volume.candidates",
      correlationId: transcript.correlationId,
      metadata: { heard: text, references: candidates.map((verse) => verse.reference) },
    })
    broadcastPendingVerse({ ...first, origin: "inferred", ...(others.length > 0 ? { alternatives: others } : {}) } as Verse, transcript.correlationId)
  }

  // ARCHITECTURE.md section 120: with an English preacher and a French
  // interpreter the same verse is detected twice; only the first (fast)
  // detection is displayed. Applies to live detection only — manual
  // overrides, voice navigation and rundown scenes never pass through here.
  const interpreterEchoGuard = new InterpreterEchoGuard()
  // ARCHITECTURE.md section 141.1: operator-safety guardrails in Auto mode —
  // holds auto-detections as pending briefly after a manual override so the
  // operator's choice is not overwritten, and suppresses rapid duplicates.
  const autoDisplayGuard = new AutoDisplayGuard({
    manualOverridePauseMs: options.autoManualOverridePauseMs,
    duplicateCooldownMs: options.autoDuplicateCooldownMs,
  })

  // Settle window: a detected reference (or a navigation command) whose trailing number could still
  // grow ("verse 1" -> "verse 12") is held here instead of being shown. The next final either completes it
  // (merged, the truncated reference is never shown) or does not (flushed as-is); a timer flushes it otherwise.
  const referenceSettleMs = options.referenceSettleMs ?? 1000
  type DetectionJob = { readonly detect: TranscriptResult; readonly deliver: TranscriptResult; readonly kind: "detection" | "assembled-detection" }
  type NavigationHold = { readonly command: NavigationCommand; readonly transcript: TranscriptResult }
  type SettleHold =
    | { readonly kind: "detection"; readonly job: DetectionJob; readonly timer: unknown }
    | { readonly kind: "navigation"; readonly nav: NavigationHold; readonly timer: unknown }
  let settleHold: SettleHold | null = null

  /** Discards a held reference. A `reason` means it is an outside cancel (not a flush or a merge) and is logged. */
  function dropSettleHold(reason?: string): void {
    if (settleHold && reason !== undefined) {
      const held = settleHold
      logger.info({
        component: "app-core",
        event: "verse.settle-dropped",
        correlationId: held.kind === "detection" ? held.job.deliver.correlationId : held.nav.transcript.correlationId,
        metadata: { reason, kind: held.kind, text: (held.kind === "detection" ? held.job.detect.text : held.nav.transcript.text).slice(0, 120) },
      })
    }
    if (settleHold) clearAppTimeout(settleHold.timer)
    settleHold = null
  }

  /** Timer entry point: a throw here must never become an uncaught exception. */
  function flushSettleHoldFromTimer(): void {
    try {
      flushSettleHold()
    } catch (err) {
      logger.error({ component: "app-core", event: "verse.settle-flush-failed", error: err instanceof Error ? err.message : String(err) })
    }
  }

  function heldText(held: SettleHold): string {
    return held.kind === "detection" ? held.job.detect.text : held.nav.transcript.text
  }

  function flushSettleHold(): void {
    const held = settleHold
    if (!held) return
    dropSettleHold()
    if (held.kind === "detection") runDetection(held.job)
    else {
      handleNavigationCommands(held.nav.transcript, { onlyCommand: held.nav.command, settled: true }).catch((err) =>
        logger.error({ component: "app-core", event: "navigation.failed", correlationId: held.nav.transcript.correlationId, error: err instanceof Error ? err.message : String(err) }),
      )
    }
  }

  /** The reference a navigation command would land on, resolved the same way the display path does. */
  function resolveNavKeys(text: string, only: NavigationCommand["kind"]): string[] {
    const keys: string[] = []
    for (const command of navigationCommandDetector.detect(text)) {
      if (command.kind !== only) continue
      const position = announcedChapterFor(command)?.reference ?? currentVersePosition
      const resolution = resolveNavigationCommand(command, position, index)
      if (resolution.kind === "reference") keys.push(suggestionKey(resolution.reference))
    }
    return keys
  }

  /** The next final completes a number the held one left open: returns the merged transcript, or null. */
  function mergeIntoSettleHold(next: TranscriptResult): { readonly transcript: TranscriptResult; readonly heldKind: SettleHold["kind"] } | null {
    const held = settleHold
    if (!held) return null
    const mergedText = joinSplitNumber(heldText(held), next.text)
    if (mergedText === null) return null
    let producesNew: boolean
    if (held.kind === "detection") {
      const heldKeys = new Set(detectValidatedReferences(detector, index, held.job.detect.text).map((r) => suggestionKey(r)))
      producesNew = detectValidatedReferences(detector, index, mergedText).some((r) => !heldKeys.has(suggestionKey(r)))
    } else {
      const heldKeys = new Set(resolveNavKeys(held.nav.transcript.text, held.nav.command.kind))
      producesNew = resolveNavKeys(mergedText, held.nav.command.kind).some((key) => !heldKeys.has(key))
    }
    // Only a merge that yields a NEW valid reference counts; otherwise the held one stands alone.
    if (!producesNew) return null
    // Section 164.1: the truncated reference was heard; a late copy of it must not come back later.
    if (held.kind === "detection") {
      for (const reference of detectValidatedReferences(detector, index, held.job.detect.text)) staleReferenceGuard.noteHeard(reference)
    }
    dropSettleHold()
    logger.info({
      component: "app-core",
      event: "verse.settle-merged",
      correlationId: next.correlationId,
      metadata: { held: heldText(held), next: next.text, heldKind: held.kind },
    })
    return { transcript: { ...next, text: mergedText }, heldKind: held.kind }
  }

  function submitDetection(job: DetectionJob): void {
    if (job.detect.state === "final" && referenceSettleMs > 0) {
      const references = detectValidatedReferences(detector, index, job.detect.text)
      if (references.length > 0 && trailingVerseCouldGrow(job.detect.text, references, index)) {
        flushSettleHold()
        const timer = setAppTimeout(flushSettleHoldFromTimer, referenceSettleMs)
        unrefTimer(timer)
        settleHold = { kind: "detection", job, timer }
        logger.info({
          component: "app-core",
          event: "verse.settle-held",
          correlationId: job.detect.correlationId,
          metadata: { text: job.detect.text.slice(0, 120), settleMs: referenceSettleMs },
        })
        return
      }
    }
    runDetection(job)
  }

  /** A navigation command whose number could still grow waits like a detection does. True when held. */
  function holdNavigationIfGrowing(command: NavigationCommand, transcript: TranscriptResult, target: VerseReference): boolean {
    if (referenceSettleMs <= 0 || transcript.state !== "final") return false
    const number = command.kind === "goto-chapter" ? target.chapter : target.verse
    const couldGrow = (() => {
      const text = transcript.text
      if (!trailingNumberEquals(text, number)) return false
      for (let digit = 0; digit <= 9; digit++) {
        const grown = command.kind === "goto-chapter" ? { ...target, chapter: number * 10 + digit, verse: 1 } : { ...target, verse: number * 10 + digit }
        if (index.exists(grown)) return true
      }
      return false
    })()
    if (!couldGrow) return false
    // The assembler already joined this same fragment into a fuller reference that is being held
    // ("Jean chapitre 11" + "verset 1"): that hold covers it, and flushing it here would show the stub.
    if (settleHold?.kind === "detection" && settleHold.job.deliver.correlationId === transcript.correlationId) return true
    flushSettleHold()
    const timer = setAppTimeout(flushSettleHoldFromTimer, referenceSettleMs)
    unrefTimer(timer)
    settleHold = { kind: "navigation", nav: { command, transcript }, timer }
    logger.info({
      component: "app-core",
      event: "verse.settle-held",
      correlationId: transcript.correlationId,
      metadata: { text: transcript.text.slice(0, 120), settleMs: referenceSettleMs, path: "navigation" },
    })
    return true
  }

  function runDetection(job: DetectionJob): void {
    const ticket = beginDisplayIntent()
    // TS-08: the bare "Name N M" form is never auto-shown, whatever the confirmation mode.
    const compactOnly = compactOnlyReferenceKeys(job.detect.text)
    resolveTranscriptVerses(job.detect, detector, index, source, cache, circuitBreaker, logger, (reference, failure) => reportLookup(reference, failure, "detected"), rangeDetector ?? undefined)
      .then(async (verses) => {
        if (verses.length > 0 && isSupersededIntent(ticket)) {
          dropStaleLookup(job.kind, job.deliver.correlationId)
          return
        }
        // TS-05: a detection only claims the display slot when something was really shown. An echo-suppressed
        // or pending (review / compact-form) detection leaves a slower, earlier operator override free to show.
        if (deliverDetectedVerses(verses, job.deliver, compactOnly)) markIntentApplied(ticket)
        if (verses.length === 0) await inferVolumeVerses(job.detect.text, job.deliver)
      })
      .catch((err) => {
        logger.error({
          component: "app-core",
          event: job.kind === "detection" ? "transcript.pipeline-failed" : "transcript.assembly-failed",
          correlationId: job.deliver.correlationId,
          error: err instanceof Error ? err.message : String(err),
        })
      })
  }

  /** Returns true when at least one verse was put on the screen (not merely offered as pending or suppressed). */
  function deliverDetectedVerses(verses: readonly Verse[], transcript: TranscriptResult, compactOnly: ReadonlySet<string> = new Set()): boolean {
    let shown = false
    for (const verse of verses) {
      const echo = interpreterEchoGuard.check(verse.reference, transcript.text)
      if (echo.suppress) {
        // Review mode: the interpreter independently said the same reference
        // that is waiting for approval. Say so on the pending prompt (never
        // auto-confirm: approving stays the operator's decision).
        if (
          echo.reason === "interpreter-echo" &&
          pendingVerse &&
          pendingVerse.reference.book === verse.reference.book &&
          pendingVerse.reference.chapter === verse.reference.chapter &&
          pendingVerse.reference.verse === verse.reference.verse
        ) {
          wsServer.broadcastToOperators({
            id: generateUlid(),
            type: "verse:pending",
            timestamp: Date.now(),
            correlationId: transcript.correlationId,
            payload: { ...pendingVerse, corroboratedBy: "interpreter" },
          })
        }
        logger.info({
          component: "app-core",
          event: "verse.echo-suppressed",
          correlationId: transcript.correlationId,
          metadata: { reason: echo.reason, ageMs: echo.ageMs, echoWindowMs: interpreterEchoGuard.currentEchoWindowMs() },
        })
        continue
      }
      let delivery: "pending" | "screen" =
        verseConfirmationMode === "review" || compactOnly.has(suggestionKey(verse.reference)) ? "pending" : "screen"
      if (delivery === "screen") {
        const stale = staleReferenceGuard.evaluate(verse.reference)
        if (stale.action === "hold-pending") {
          logger.info({
            component: "app-core",
            event: "verse.stale-reference-held",
            correlationId: transcript.correlationId,
            metadata: { reference: verse.reference, heardMsBeforeScreen: stale.heardMsBeforeScreen },
          })
          delivery = "pending"
        }
      }
      staleReferenceGuard.noteHeard(verse.reference)
      if (delivery === "screen") {
        const decision = autoDisplayGuard.evaluateAutoShow(verse.reference)
        if (decision.action === "suppress") {
          logger.info({
            component: "app-core",
            event: "verse.auto-guard-suppressed",
            correlationId: transcript.correlationId,
            metadata: { reason: decision.reason, ageMs: decision.ageMs },
          })
          continue
        }
        if (decision.action === "hold-pending") {
          logger.info({
            component: "app-core",
            event: "verse.auto-guard-held",
            correlationId: transcript.correlationId,
            metadata: { reason: decision.reason, remainingMs: decision.remainingMs },
          })
          delivery = "pending"
        }
      }
      if (delivery === "pending") {
        suggestionArbiter.noteDetectedWaiting()
        broadcastPendingVerse({ ...verse, heard: heardSnippet(transcript.text) } as Verse, transcript.correlationId)
      } else {
        broadcastVerse(verse, "detected", transcript.correlationId)
        shown = true
      }
      const durationMs = Date.now() - transcript.timestamp
      pipelineLatency.record(durationMs)
      logger.info({
        component: "app-core",
        event: "verse.latency",
        correlationId: transcript.correlationId,
        durationMs,
        metadata: { delivery },
      })
    }
    return shown
  }

  // AUDIT SF-03: a verse the detector, the operator or navigation asked for that cannot be looked up used to be
  // only logged. The operator is now told (operator-only event), throttled so a repeated failure cannot spam.
  const LOOKUP_NOTICE_THROTTLE_MS = 10_000
  const LOOKUP_NOTICE_MAX_PER_WINDOW = 5
  const lookupNoticeAt = new Map<string, number>()
  let lookupNoticeWindowStart = 0
  let lookupNoticeWindowCount = 0

  function reportLookup(reference: VerseReference, failure: VerseLookupFailure | "invalid" | "superseded" | null, origin: "detected" | "override" | "navigate"): void {
    if (failure === null) return
    const now = Date.now()
    const key = `${failure}|${origin}|${suggestionKey(reference)}`
    const last = lookupNoticeAt.get(key)
    if (last !== undefined && now - last < LOOKUP_NOTICE_THROTTLE_MS) return
    if (now - lookupNoticeWindowStart >= LOOKUP_NOTICE_THROTTLE_MS) {
      lookupNoticeWindowStart = now
      lookupNoticeWindowCount = 0
    }
    if (lookupNoticeWindowCount >= LOOKUP_NOTICE_MAX_PER_WINDOW) return
    lookupNoticeWindowCount += 1
    if (lookupNoticeAt.size >= 50) lookupNoticeAt.clear()
    lookupNoticeAt.set(key, now)
    logger.warn({ component: "app-core", event: "verse.lookup-failed", metadata: { reference, reason: failure, origin } })
    wsServer.broadcastToOperators({
      id: generateUlid(),
      type: "verse:lookup-failed",
      timestamp: now,
      payload: { reference: { book: reference.book.slice(0, 64), chapter: reference.chapter, verse: reference.verse }, reason: failure, origin },
    })
  }

  function broadcastPendingVerse(verse: Verse, correlationId?: string): void {
    verse = decorateForReadingRange(verse)
    // A suggestion (quote, repair, inferred volume, AI) that takes the slot means no detection is waiting any more.
    if ((verse as Verse & { origin?: string }).origin !== undefined) suggestionArbiter.clearDetectedWaiting()
    pendingVerse = verse
    // S-01: pending verses carry the heard text; operator pages only.
    wsServer.broadcastToOperators({ id: generateUlid(), type: "verse:pending", timestamp: Date.now(), correlationId, payload: verse })
  }

  /**
   * The live-clear path (manual verse:clear, voice "cancel"). Hands control
   * back to whatever rundown scene was paused underneath the interrupting
   * verse (section 64.2) — resuming re-displays that scene's real content,
   * not just its metadata.
   */
  function broadcastVerseClear(correlationId?: string): void {
    clearVerse(correlationId)
    const resumed = rundownController.resumeFromInterrupt()
    if (resumed) {
      activateScene(resumed, correlationId).catch((err) => {
        logger.error({
          component: "app-core",
          event: "rundown.resume-failed",
          correlationId,
          error: err instanceof Error ? err.message : String(err),
        })
      })
    }
  }

  function broadcastMedia(payload: MediaShowPayload, correlationId?: string): void {
    wsServer.broadcast({
      id: generateUlid(),
      type: "media:show",
      timestamp: Date.now(),
      correlationId,
      payload: withAudioRouting(payload),
    })
  }

  function armMediaAutoClear(payload: MediaShowPayload, correlationId?: string): void {
    cancelMediaAutoClear()
    const durationMs = payload.cue.autoClearMs
    if (durationMs !== undefined && durationMs !== null) {
      mediaAutoClearTimer = setTimeout(() => {
        mediaAutoClearTimer = null
        if (mediaPlayback.clear()) {
          wsServer.broadcast({
            id: generateUlid(),
            type: "media:clear",
            timestamp: Date.now(),
            correlationId,
            payload: null,
          })
        }
      }, durationMs)
    }
  }

  function cancelMediaAutoClear(): void {
    if (mediaAutoClearTimer) {
      clearTimeout(mediaAutoClearTimer)
      mediaAutoClearTimer = null
    }
  }

  function broadcastAnnouncement(payload: { title: string; body: string }, correlationId?: string): void {
    activeAnnouncement = payload
    wsServer.broadcast({
      id: generateUlid(),
      type: "announcement:show",
      timestamp: Date.now(),
      correlationId,
      payload,
    })
  }

  function broadcastAsrStatus(payload: AsrStatusPayload): void {
    // Section 132: an active echo warning rides along on every status update;
    // the clearing update (echoWarning: null) is sent by syncEchoWarning().
    const echo = echoWatch.current(Date.now())
    wsServer.broadcast({
      id: generateUlid(),
      type: "status:update",
      timestamp: Date.now(),
      payload: {
        ...payload,
        ...(echo !== null ? { echoWarning: echo } : {}),
        // Every status update restates a non-ok AI state, so a dashboard that connected late still learns it.
        ...(aiHelpersStatus.state !== "ok" ? { aiHelpers: aiHelpersStatus } : {}),
        audioMetrics: silenceGate.getMetrics(),
      },
    })
  }

  /**
   * Section 132: tells the dashboard when the echo warning appears or clears.
   * Observation only: it never touches a transcript, the mic or the verse flow.
   */
  function syncEchoWarning(now: number): void {
    const current = echoWatch.current(now)
    if (current?.since === lastBroadcastEcho?.since && current?.reason === lastBroadcastEcho?.reason) return
    if (current !== null) serviceHealth.recordEcho(current.since, current.reason)
    lastBroadcastEcho = current
    logger.info({ component: "app-core", event: current ? "echo.warning" : "echo.cleared", metadata: current ? { reason: current.reason } : undefined })
    wsServer.broadcast({
      id: generateUlid(),
      type: "status:update",
      timestamp: now,
      payload: { asrHealth: currentAsrHealth(), echoWarning: current, audioMetrics: silenceGate.getMetrics() },
    })
  }

  /**
   * ARCHITECTURE.md section 91: broadcasts the same near-miss AppCore
   * already logs server-side, and records it (bounded) for the
   * correction-candidate correlation below. Purely additive — the
   * existing logger.warn call at the near-miss site is unchanged.
   */
  function recordAndBroadcastNearMiss(text: string, correlationId?: string, suggestions: readonly VerseReference[] = []): void {
    recentNearMisses.push({ text, timestamp: Date.now() })
    if (recentNearMisses.length > RECENT_NEAR_MISS_LIMIT) {
      recentNearMisses = recentNearMisses.slice(-RECENT_NEAR_MISS_LIMIT)
    }
    wsServer.broadcastToOperators({
      id: generateUlid(),
      type: "detector:near-miss",
      timestamp: Date.now(),
      correlationId,
      // Operator-only "did you mean?" buttons; each one is sent back as an ordinary verse:override.
      payload: suggestions.length > 0 ? { text, suggestions } : { text },
    })
  }

  /**
   * ARCHITECTURE.md section 91: if a near-miss happened shortly before an
   * operator's manual override resolved successfully, that pairing is
   * real evidence — the near-miss text almost certainly meant this exact
   * reference. Logged only (never auto-applied to
   * transcription-corrector's table — a human still reviews and adds it),
   * so this stays a diagnostic aid, not a second, uncontrolled correction
   * path.
   */
  function logCorrectionCandidateIfRecentNearMiss(reference: VerseReference, correlationId?: string): void {
    const now = Date.now()
    const recent = recentNearMisses.filter((m) => now - m.timestamp <= RECENT_NEAR_MISS_WINDOW_MS)
    if (recent.length === 0) return
    const candidate = recent[recent.length - 1]!
    logger.info({
      component: "app-core",
      event: "correction.candidate",
      correlationId,
      metadata: {
        nearMissText: candidate.text,
        resolvedReference: `${reference.book} ${reference.chapter}:${reference.verse}`,
      },
    })
  }

  function broadcastAnnouncementClear(correlationId?: string): void {
    activeAnnouncement = null
    wsServer.broadcast({
      id: generateUlid(),
      type: "announcement:clear",
      timestamp: Date.now(),
      correlationId,
      payload: null,
    })
  }

  /**
   * ARCHITECTURE.md section 66.4: a canvas scene's layers are broadcast
   * exactly as authored — no resolveVerse()/hallucination-guard
   * involvement, since every layer is operator-authored only in this
   * phase (invariant 23).
   */
  function broadcastCanvas(canvas: CanvasSceneData, correlationId?: string): void {
    activeCanvas = canvas
    wsServer.broadcast({
      id: generateUlid(),
      type: "canvas:show",
      timestamp: Date.now(),
      correlationId,
      payload: canvas,
    })
  }

  function broadcastCanvasClear(correlationId?: string): void {
    activeCanvas = null
    wsServer.broadcast({
      id: generateUlid(),
      type: "canvas:clear",
      timestamp: Date.now(),
      correlationId,
      payload: null,
    })
  }

  /**
   * ARCHITECTURE.md section 67.3: a principal poster is purely a
   * persistent visual backdrop (invariant 26) — no hallucination-guard
   * involvement, no rundown interaction beyond what MediaLibrary.resolve()
   * and broadcastVerseClear() already provide elsewhere.
   */
  function broadcastPoster(cue: MediaCue, correlationId?: string): void {
    wsServer.broadcast({
      id: generateUlid(),
      type: "poster:show",
      timestamp: Date.now(),
      correlationId,
      payload: { cue },
    })
  }

  function broadcastPosterClear(correlationId?: string): void {
    wsServer.broadcast({
      id: generateUlid(),
      type: "poster:clear",
      timestamp: Date.now(),
      correlationId,
      payload: null,
    })
  }

  // ARCHITECTURE.md section 82.2: a NEW poster resets (never queues
  // behind) any pending auto-clear, the same "most recent wins" pattern
  // verseAutoClearTimer/definitionClearTimer already use.
  function armPosterAutoClear(correlationId?: string): void {
    if (posterAutoClearTimer) clearTimeout(posterAutoClearTimer)
    posterAutoClearTimer = null
    if (posterAutoClearMs === null) return
    posterAutoClearTimer = setTimeout(() => {
      posterAutoClearTimer = null
      principalPosterCueId = null
      broadcastPosterClear(correlationId)
    }, posterAutoClearMs)
  }

  function cancelPosterAutoClear(): void {
    if (posterAutoClearTimer) {
      clearTimeout(posterAutoClearTimer)
      posterAutoClearTimer = null
    }
  }

  function broadcastLayout(correlationId?: string): void {
    wsServer.broadcast({
      id: generateUlid(),
      type: "layout:update",
      timestamp: Date.now(),
      correlationId,
      payload: { layout: verseLayout },
    })
  }

  /**
   * ARCHITECTURE.md section 65.5: a voice-triggered glossary definition is
   * a momentary aside, not a persistent scene the operator manages —
   * unlike every other content type in this app, it clears itself on a
   * fixed server-owned timer rather than needing an explicit clear
   * command. A new definition replaces (restarts the timer for) whatever
   * was already showing, the same "most recent wins" reasoning the
   * rundown's paused-scene state already uses elsewhere.
   */
  function broadcastDefinition(definition: DefinitionShowPayload, correlationId?: string): void {
    if (definitionClearTimer) clearTimeout(definitionClearTimer)
    activeDefinition = definition
    definitionExpiresAt = Date.now() + definitionClearMs
    wsServer.broadcast({
      id: generateUlid(),
      type: "definition:show",
      timestamp: Date.now(),
      correlationId,
      payload: definition,
    })
    definitionClearTimer = setTimeout(() => {
      definitionClearTimer = null
      activeDefinition = null
      definitionExpiresAt = 0
      wsServer.broadcast({ id: generateUlid(), type: "definition:clear", timestamp: Date.now(), payload: null })
    }, definitionClearMs)
  }

  function broadcastOutline(outline: OutlineShowPayload, correlationId?: string): void {
    if (outlineClearTimer) clearTimeout(outlineClearTimer)
    activeOutline = outline
    wsServer.broadcast({
      id: generateUlid(),
      type: "outline:show",
      timestamp: Date.now(),
      correlationId,
      payload: outline,
    })
    outlineClearTimer = setTimeout(() => clearOutline(correlationId), OUTLINE_AUTO_CLEAR_MS)
  }

  function clearOutline(correlationId?: string): void {
    if (outlineClearTimer) clearTimeout(outlineClearTimer)
    outlineClearTimer = null
    activeOutline = null
    wsServer.broadcast({
      id: generateUlid(),
      type: "outline:clear",
      timestamp: Date.now(),
      correlationId,
      payload: null,
    })
  }

  function broadcastRundownState(state: RundownStatePayload, correlationId?: string): void {
    wsServer.broadcast({
      id: generateUlid(),
      type: "rundown:state",
      timestamp: Date.now(),
      correlationId,
      payload: state,
    })
  }

  /**
   * ARCHITECTURE.md section 64.4: actually displays a scene's real content
   * (not just rundown:state metadata) — used for rundown:load, scene:next/
   * previous/goto, and resuming from an interrupt. "media" resets playback
   * to position 0 via mediaPlayback.activate(), which is correct here (a
   * genuine new activation) but wrong for the viewer-resync path below.
   */
  /**
   * The rundown is the service plan: warm the verse cache for every verse
   * scene in the background so stepping to one later is instant, and still
   * works if the venue's internet drops mid-service. Uses the same
   * resolveVerse() path activateScene() uses (cache -> circuit breaker ->
   * source, response validated) and displays nothing. Sequential and capped
   * so a long rundown never causes a request burst (AGENTS.md sections 36-37);
   * a newer rundown:load abandons an older prefetch.
   */
  /**
   * ARCHITECTURE.md section 104: biases the ASR toward exactly the books
   * this rundown's verse scenes reference — a lexical-bias hint only
   * (identical guarantee to setCurrentVerseRef, AGENTS.md section 9: never
   * invents a confidence, never influences detection/validation). A no-op
   * when the active provider does not implement setPlannedBooks (e.g. Groq,
   * whose static prompt already names every book).
   */
  function applyPlannedBooks(rundown: Rundown): void {
    rundownPlannedBookIds = [
      ...new Set(rundown.scenes.flatMap((scene) => (scene.kind === "verse" ? [scene.reference.book] : []))),
    ]
    pushPlannedBooks()
  }

  /**
   * The plan is the loaded rundown's books plus the imported sermon notes'
   * books (section 130), deduplicated, rundown first.
   */
  function pushPlannedBooks(): void {
    const bookIds = [...new Set([...rundownPlannedBookIds, ...(sermonPrep?.bookIds ?? [])])]
    // Kept for volume inference (a planned "1 Corinthians" says what a bare "Corinthiens" means),
    // whether or not the active ASR provider can use the list itself.
    plannedBookIds = bookIds
    if (!("setPlannedBooks" in asr) || typeof asr.setPlannedBooks !== "function") return
    asr.setPlannedBooks(bookIds)
  }

  function prefetchRundownVerses(rundown: Rundown, correlationId?: string): void {
    const generation = ++rundownPrefetchGeneration
    const references = rundown.scenes
      .flatMap((scene) => (scene.kind === "verse" ? [scene.reference] : []))
      .slice(0, MAX_RUNDOWN_PREFETCH)
    if (references.length === 0) return
    const startedAt = Date.now()
    void (async () => {
      let resolved = 0
      for (const reference of references) {
        if (generation !== rundownPrefetchGeneration || stopped) return
        try {
          if (await resolveVerse(reference, source, cache, circuitBreaker, translationIdFor(source), logger)) resolved++
        } catch (err) {
          logger.warn({
            component: "app-core",
            event: "rundown.prefetch-failed",
            correlationId,
            error: err instanceof Error ? err.message : String(err),
            metadata: { reference },
          })
        }
      }
      logger.info({
        component: "app-core",
        event: "rundown.prefetch-complete",
        correlationId,
        durationMs: Date.now() - startedAt,
        metadata: { requested: references.length, resolved },
      })
    })()
  }

  async function activateScene(state: RundownStatePayload, correlationId?: string): Promise<void> {
    broadcastRundownState(state, correlationId)
    const scene = state.scene
    switch (scene.kind) {
      case "verse": {
        const ticket = beginDisplayIntent()
        const verse = await resolveVerse(scene.reference, source, cache, circuitBreaker, translationIdFor(source), logger)
        if (verse && isSupersededIntent(ticket)) {
          dropStaleLookup("rundown", correlationId)
          return
        }
        if (verse) {
          markIntentApplied(ticket)
          showVerse(verse, "rundown", correlationId)
        } else {
          logger.info({
            component: "app-core",
            event: "rundown.scene-verse-unresolved",
            correlationId,
            metadata: { reference: scene.reference },
          })
        }
        return
      }
      case "media": {
        if (!mediaLibrary) {
          logger.warn({ component: "app-core", event: "rundown.scene-media-not-configured", correlationId })
          return
        }
        const cue = mediaLibrary.resolve(scene.mediaCueId)
        if (cue) {
          const payload = mediaPlayback.activate(cue)
          broadcastMedia(payload, correlationId)
          armMediaAutoClear(payload, correlationId)
        } else {
          logger.info({
            component: "app-core",
            event: "rundown.scene-media-unresolved",
            correlationId,
            metadata: { mediaCueId: scene.mediaCueId },
          })
        }
        return
      }
      case "announcement":
        broadcastAnnouncement({ title: scene.title, body: scene.body }, correlationId)
        return
      case "canvas":
        broadcastCanvas(scene.canvas, correlationId)
        return
      case "blank":
        // Invariant 22/24: always clear every content channel, regardless
        // of whether each one had anything active — over-clearing is safe,
        // under-clearing leaves stale content on screen.
        supersedeInFlightDisplay()
        clearVerse(correlationId)
        mediaPlayback.clear()
        cancelMediaAutoClear()
        wsServer.broadcast({ id: generateUlid(), type: "media:clear", timestamp: Date.now(), correlationId, payload: null })
        broadcastAnnouncementClear(correlationId)
        broadcastCanvasClear(correlationId)
        return
    }
  }

  /** @param stateOverride "no-audio" (SF-08): the frames stopped, so the stale frame-derived state must not be shown. */
  function broadcastMicHealth(stateOverride?: "no-audio"): void {
    micHealth.setGain(adaptiveGain.currentGain())
    const frameSnapshot = micHealth.snapshot(silenceGate.isCalibrating())
    const snapshot = stateOverride ? { ...frameSnapshot, state: stateOverride } : frameSnapshot
    const dropped = transcriptionPolicy.ledger.perMinute()
    const openValves = transcriptionPolicy.ledger.openValves()
    const warnings = micRunning ? micDiagnostics.evaluate({ loudClosedMs: silenceGate.getLoudClosedMs(), openValves }) : []
    // One warn line per change of the warning set (not per second), so the log shows when a deaf-looking state began.
    const warningKey = warnings.join(",")
    if (warningKey !== activeMicWarnings) {
      activeMicWarnings = warningKey
      if (warnings.length > 0) {
        logger.warn({ component: "app-core", event: "mic.warning", metadata: { warnings, openValves, dropsPerMinute: dropped } })
      }
    }
    wsServer.broadcast({
      id: generateUlid(),
      type: "mic:health",
      timestamp: Date.now(),
      payload: {
        ...snapshot,
        autoGain: adaptiveGain.isEnabled(),
        noiseMode: transcriptionPolicy.mode,
        mediaAudio: { ...mediaAudioRouting, asrHeld: mediaAsrHold.isHeld() },
        gateThreshold: Math.round(silenceGate.getEffectiveThreshold()),
        noiseFloor: Math.round(silenceGate.getNoiseFloor()),
        dropsPerMinute: { screen: dropped.screen, segment: dropped.segment, language: dropped.language, offLanguage: dropped["off-language"] },
        warnings,
      },
    })
    // A reading taken while the mic is stopped (e.g. auto-gain toggled between
    // sessions) is stale: it must not open a dropout or start an echo episode.
    if (!micRunning) return
    // Section 132: this reading is also what the echo watch and the service
    // health log observe. Speech "at level" means speech heard and not too quiet.
    const now = clockNow()
    serviceHealth.observeMicState(now, snapshot.state)
    const mediaPlaying = isMediaAudible(mediaPlayback.currentPayloadForSync())
    const speechAtLevel = snapshot.speechDbfs !== null && snapshot.state !== "too-quiet" && snapshot.state !== "warming-up"
    echoWatch.observeMic(now, speechAtLevel, mediaPlaying)
    syncEchoWarning(now)
  }

  function reportMicStartFailure(error: unknown): void {
    const reason = scrubSecrets(error instanceof Error ? error.message : String(error)).slice(0, 300) || "ASR start failed"
    logger.error({ component: "app-core", event: "mic.start-failed", error: reason })
    asrHasError = true
    broadcastAsrStatus({ asrHealth: "error", error: reason, micCalibrating: false })
    // Operator-only (not in the viewer allow-list): the dashboard reverts from "running" and shows why.
    wsServer.broadcastToOperators({ id: generateUlid(), type: "mic:start-failed", timestamp: Date.now(), payload: { reason } })
  }

  // SF-08: the wall-clock side of mic health. Frames reset the watchdog; the timer notices their absence.
  function startMicWatchdogTimer(): void {
    stopMicWatchdogTimer()
    micAudioWatchdog.start(clockNow())
    const tick = (): void => {
      if (micAudioWatchdog.tick(clockNow()) === "no-audio") onMicNoAudio()
    }
    micWatchdogTimer = timers.setInterval
      ? timers.setInterval(tick, MIC_WATCHDOG_INTERVAL_MS)
      : (() => {
          const handle = setInterval(tick, MIC_WATCHDOG_INTERVAL_MS)
          handle.unref?.()
          return handle
        })()
  }

  function stopMicWatchdogTimer(): void {
    micAudioWatchdog.stop()
    if (micWatchdogTimer === null) return
    if (timers.clearInterval) timers.clearInterval(micWatchdogTimer)
    else clearInterval(micWatchdogTimer as ReturnType<typeof setInterval>)
    micWatchdogTimer = null
  }

  function onMicNoAudio(): void {
    logger.warn({ component: "app-core", event: "mic.no-audio", metadata: { silentMs: micAudioWatchdog.silentForMs(clockNow()) } })
    // Opens one dropout in the service-health report (observeMicState) and shows "no audio" instead of the stale last state.
    broadcastMicHealth("no-audio")
  }

  function onMicAudioRecovered(): void {
    logger.info({ component: "app-core", event: "mic.audio-resumed" })
    // The old window describes the audio from before the gap: start measuring afresh. The fresh
    // reading ("warming-up") also closes the open dropout.
    micHealth.reset()
    micHealthAudioMs = 0
    broadcastMicHealth()
  }

  // Bound on audio frames awaiting the ASR provider. A stalled provider
  // (429 chain, reconnect) must not grow an unbounded pile of pending
  // promises and buffers (AGENTS.md sections 35-36).
  const MAX_AUDIO_FRAMES_IN_FLIGHT = 64
  let audioFramesInFlight = 0
  let audioFramesDropped = 0

  async function handleAudioFrame(frame: AudioFrame): Promise<void> {
    // Frames that arrive while no mic session is active (after mic:stop, or
    // before mic:start) never reach the ASR.
    if (!micSequenceSessionActive) return
    if (micAudioWatchdog.frame(clockNow()) === "recovered") onMicAudioRecovered()
    if (audioFramesInFlight >= MAX_AUDIO_FRAMES_IN_FLIGHT) {
      audioFramesDropped += 1
      if (audioFramesDropped === 1 || audioFramesDropped % 500 === 0) {
        logger.warn({
          component: "app-core",
          event: "mic.audio-frame-dropped",
          metadata: { reason: "asr-backpressure", dropped: audioFramesDropped, inFlight: audioFramesInFlight },
        })
      }
      return
    }
    audioFramesInFlight += 1
    try {
      await processAudioFrame(frame)
    } finally {
      audioFramesInFlight -= 1
    }
  }

  async function processAudioFrame(frame: AudioFrame): Promise<void> {
    if (micSequenceSessionActive) observeAudioFrameSequence(frame.sequence)
    // ARCHITECTURE.md section 9 / AGENTS.md section 11: reduce unnecessary
    // ASR requests by not forwarding obvious silence. This must never
    // silently discard SPEECH without a trace, which is exactly why the
    // gate's own metrics (not just its pass/fail decision) are logged
    // when the mic stops, below — an operator with a "nothing is being
    // detected" complaint can see whether frames were even reaching ASR.
    const wasCalibrating = silenceGate.isCalibrating()
    const gate = silenceGate.process(frame)
    const { rms, speech } = gate
    // Section 160: while a video or song is audibly playing and the operator
    // asked for it, nothing reaches transcription. The stall watchdog is told
    // the frame was not forwarded, so a held clip never reads as a deaf engine.
    const holdEdge = mediaAsrHold.update(mediaAudioRouting, isMediaAudible(mediaPlayback.currentPayloadForSync()))
    if (holdEdge !== null) {
      logger.info({ component: "app-core", event: holdEdge === "start" ? "asr.media-hold.start" : "asr.media-hold.end" })
      broadcastMicHealth()
    }
    const held = mediaAsrHold.isHeld()
    const forwarded = gate.forwarded && !held
    // The words spoken just before the clip are flushed at once, not left waiting for the clip to end.
    const utteranceEnded = gate.utteranceEnded || holdEdge === "start"
    stallWatchdog.noteAudioFrame(forwarded)
    // ARCHITECTURE.md section 76: the calibration-just-finished transition
    // is only observable here, as a side effect of process() — this is
    // the one place that can see it happen and tell the dashboard.
    if (wasCalibrating && !silenceGate.isCalibrating()) {
      logger.info({
        component: "app-core",
        event: "mic.calibrated",
        metadata: { threshold: silenceGate.getThreshold() },
      })
      broadcastAsrStatus({
        asrHealth: currentAsrHealth(),
        micCalibrating: false,
        micThreshold: silenceGate.getThreshold(),
      })
    }
    // The gate's own verdict on this frame (speech-band level against its effective, noise-floor-aware threshold).
    const isSpeech = speech
    micHealth.observe(frame, rms, isSpeech)
    micHealthAudioMs += (frame.samples.length / frame.sampleRate) * 1000
    if (forwarded) {
      micDiagnostics.observeForwarded((frame.samples.length / frame.sampleRate) * 1000)
      try {
        await asr.sendAudio(adaptiveGain.process(frame, rms, isSpeech))
      } catch (err) {
        reportAudioFrameFailure(err)
      }
    }
    if (micHealthAudioMs >= MIC_HEALTH_INTERVAL_MS) {
      micHealthAudioMs = 0
      broadcastMicHealth()
    }
    // TASK 3: when SilenceGate signals end of utterance, flush ASR buffer
    if (utteranceEnded) {
      // The asr is typed as AsrProvider but we know it's GroqProvider with onUtteranceEnd
      if ("onUtteranceEnd" in asr && typeof asr.onUtteranceEnd === "function") {
        try {
          await (asr as { onUtteranceEnd: () => Promise<void> }).onUtteranceEnd()
        } catch (err) {
          reportAudioFrameFailure(err)
        }
      }
    }
  }

  // Section 131: coalescing state for verse:preview (see the case below).
  let previewRunning = false
  let previewQueued: WsMessage | null = null
  // True between a successful mic:start and mic:stop. Gates the health and echo observers.
  let micRunning = false
  // Monotonic lifecycle counter so a mic:start resolving after a newer mic:stop
  // cannot flip micRunning back to true or leave ASR running (section 138).
  let micLifecycleSeq = 0
  let micDesiredRunning = false
  let micSequenceSessionActive = false
  const audioFrameSequence = new AudioFrameSequenceTracker()
  let micSessionId: string | null = null
  let lastSequenceAnomalyLogTime = 0
  let suppressedSequenceAnomalyLogs = 0

  function observeAudioFrameSequence(sequence: number): void {
    const observation = audioFrameSequence.observe(sequence)
    if (observation.kind === "in-order") return

    const now = Date.now()
    if (now - lastSequenceAnomalyLogTime < 5000) {
      suppressedSequenceAnomalyLogs = Math.min(Number.MAX_SAFE_INTEGER, suppressedSequenceAnomalyLogs + 1)
      return
    }
    lastSequenceAnomalyLogTime = now
    logger.warn({
      component: "app-core",
      event: "mic.audio-sequence-anomaly",
      correlationId: micSessionId ?? undefined,
      metadata: {
        kind: observation.kind,
        expectedSequence: observation.expectedSequence,
        receivedSequence: observation.receivedSequence,
        suppressedOccurrences: suppressedSequenceAnomalyLogs,
        ...observation.stats,
      },
    })
    suppressedSequenceAnomalyLogs = 0
  }

  function takeQueuedPreview(): WsMessage | null {
    const queued = previewQueued
    previewQueued = null
    return queued
  }

  /** Tells operators (never viewers) that a verse:navigate put nothing on screen, so "Next verse" never silently does nothing. */
  function reportNavigateFailure(direction: string, reason: "no-position" | "boundary" | "unavailable", correlationId?: string): void {
    wsServer.broadcastToOperators({
      id: generateUlid(),
      type: "verse:navigate-result",
      timestamp: Date.now(),
      correlationId,
      payload: { direction, reason },
    })
  }

  // Bible Browser (audit-notes/bible-browser.md): read-only chapter text + word search for the
  // dashboard. Never touches display state; operator connections only.
  const bibleBrowser = createBibleBrowser({
    index,
    source,
    verseCache: cache,
    chapterCache: options.chapterCache ?? new ChapterCache(),
    circuitBreaker,
    logger,
    translationId: () => translationIdFor(source) ?? "kjv",
    normalizeBook: (raw) => resolveQuickBook(raw) ?? raw.trim().replace(/\s+/g, " ").toLowerCase(),
    ...(options.bibleWordSearch ? { wordSearch: options.bibleWordSearch } : {}),
    reply: (type, payload, correlationId) =>
      wsServer.broadcastToOperators({ id: generateUlid(), type, timestamp: Date.now(), correlationId, payload }),
  })

  // Section 146 (frontend pass): the operator's TYPED range end ("Book
  // C:V-E") becomes a DetectedVerseRange through the same guards as a
  // detected spoken range (section 145's detectValidatedRanges): the START
  // verse must already be confirmed by the known-valid index (the caller
  // checks it), the end clamps down to the last CONTIGUOUS verse the index
  // confirms, and MAX_RANGE_VERSES caps the span so one typed line can
  // neither flood the overlay with a wall of text nor turn into an
  // unbounded sequence of source reads. Returns null when what is left is
  // the plain single verse — a malformed, reversed or fully-clamped end is
  // never an error the operator must decode.
  function operatorTypedRange(
    typed: TypedVerseReference,
    reference: VerseReference,
    knownValid: VerseIndex
  ): DetectedVerseRange | null {
    const end = typed.verseEnd
    if (typeof end !== "number" || !Number.isInteger(end) || end <= reference.verse) return null
    let endVerse = Math.min(end, reference.verse + MAX_RANGE_VERSES - 1)
    while (endVerse > reference.verse && !knownValid.exists({ book: reference.book, chapter: reference.chapter, verse: endVerse })) {
      endVerse -= 1
    }
    return endVerse > reference.verse
      ? { book: reference.book, chapter: reference.chapter, startVerse: reference.verse, endVerse }
      : null
  }

  /**
   * Resolves one preview through the SAME known-valid index and resolveVerse()
   * as a real override, but never calls beginDisplayIntent() or any
   * broadcast*Verse(), so what is on the congregation screen cannot change.
   * The answer goes to operators only. A null verse says why: "not-found" (the
   * index rejects the reference) or "unavailable" (it is valid, but the Bible
   * source failed or its circuit breaker is open), so a source outage is never
   * shown to the operator as "no such verse".
   */
  async function answerPreview(message: WsMessage): Promise<void> {
    const { seq, reference: typed } = message.payload as { seq: number; reference: TypedVerseReference }
    const reference: VerseReference = {
      ...typed,
      book: resolveQuickBook(typed.book) ?? typed.book.trim().replace(/\s+/g, " ").toLowerCase(),
    }
    let verse: Verse | null = null
    let reason: "not-found" | "unavailable" | undefined
    let suggestions: VerseReference[] = []
    if (!index.exists(reference)) {
      reason = "not-found"
      suggestions = suggestNearestReferences(reference, index)
    } else {
      try {
        // Section 146: a typed range ("Jean 3:16-18") previews as the JOINED
        // range verse — exactly what Show will put on screen — through the
        // same guarded path (clamped, capped, known-valid) as a detected
        // range. A single reference keeps the plain resolveVerse().
        const range = operatorTypedRange(typed, reference, index)
        verse = range
          ? await resolveVerseRange(range, source, cache, circuitBreaker, translationIdFor(source), logger)
          : await resolveVerse(reference, source, cache, circuitBreaker, translationIdFor(source), logger)
      } catch (err) {
        logger.warn({
          component: "app-core",
          event: "preview.lookup-failed",
          correlationId: message.correlationId,
          error: err instanceof Error ? err.message : String(err),
        })
      }
      if (verse === null) reason = "unavailable"
    }
    wsServer.broadcastToOperators({
      id: generateUlid(),
      type: "verse:preview-result",
      timestamp: Date.now(),
      correlationId: message.correlationId,
      payload: {
        seq,
        reference: typed,
        verse,
        ...(reason !== undefined ? { reason } : {}),
        ...(suggestions.length > 0 ? { suggestions } : {}),
      },
    })
  }

  // mic:start and mic:stop mutate shared session state across an await
  // (asr.start / asr.stop). Run them strictly one after another so a stop
  // that arrives while a start is pending cannot be overtaken (AGENTS.md
  // section 49: server state is authoritative).
  let micCommandChain: Promise<void> = Promise.resolve()
  function runMicCommand(task: () => Promise<void>): Promise<void> {
    const run = micCommandChain.then(task)
    micCommandChain = run.catch(() => undefined)
    return run
  }

  async function handleCommand(message: WsMessage, role: WsRole): Promise<void> {
    if (message.type === "mic:start" || message.type === "mic:stop") {
      return runMicCommand(() => handleCommandUnserialized(message, role))
    }
    return handleCommandUnserialized(message, role)
  }

  async function handleCommandUnserialized(message: WsMessage, role: WsRole): Promise<void> {
    switch (message.type) {
      case "mic:start": {
        // SF-09: the dashboard re-sends mic:start on every WebSocket reconnect. Starting again
        // while the mic is live recalibrated the silence gate on live speech (~1.5 s of speech
        // lost) and restarted the ASR. Already running: change nothing, just resync the dashboard.
        if (micRunning) {
          logger.info({ component: "app-core", event: "mic.start-ignored", metadata: { reason: "already-running" } })
          const calibrating = silenceGate.isCalibrating()
          broadcastAsrStatus({
            asrHealth: currentAsrHealth(),
            micCalibrating: calibrating,
            ...(calibrating ? {} : { micThreshold: silenceGate.getThreshold() }),
          })
          return
        }
        const startSeq = ++micLifecycleSeq
        micDesiredRunning = true
        // ARCHITECTURE.md section 76: a fresh threshold for THIS room,
        // right before THIS session, rather than one fixed global
        // constant guessed from a single past measurement (section
        // 68.2). Broadcast first so the dashboard can show "Calibrating…"
        // immediately — the ~1.5s window where the gate deliberately
        // forwards nothing yet would otherwise look identical to the mic
        // simply not working, the exact complaint this whole feature
        // exists to prevent a repeat of.
        silenceGate.resetMetrics() // per-session totals; the previous session's peak must not read as this one's
        silenceGate.startCalibration()
        adaptiveGain.reset()
        micHealth.reset()
        micHealthAudioMs = 0
        transcriptAssembler.reset()
        lastAssembledText = ""
        micDiagnostics.reset()
        audioFrameSequence.reset()
        micSessionId = generateUlid()
        lastSequenceAnomalyLogTime = 0
        suppressedSequenceAnomalyLogs = 0
        micSequenceSessionActive = true
        broadcastAsrStatus({ asrHealth: currentAsrHealth(), micCalibrating: true })
        try {
          // TS-11: bounded, so a hung provider cannot park mic:stop behind this start on the serial chain.
          await withTimeout(asr.start(), asrLifecycleTimeoutMs, "ASR start", timers)
        } catch (error) {
          if (micLifecycleSeq === startSeq) {
            micSequenceSessionActive = false
            micDesiredRunning = false
          }
          // SF-06: the dashboard already shows "listening". Put the server back to "not running"
          // and tell the operator why; the rethrow still logs command.failed.
          micRunning = false
          stopMicWatchdogTimer()
          // A start that merely timed out may still complete later: release whatever it opened.
          withTimeout(asr.stop(), asrLifecycleTimeoutMs, "ASR stop", timers).catch(() => {})
          reportMicStartFailure(error)
          throw error
        }
        if (stopped || micLifecycleSeq !== startSeq) {
          if (!micDesiredRunning) {
            await asr.stop().catch((err) => {
              logger.warn({
                component: "app-core",
                event: "mic.superseded-start-stop-failed",
                error: err instanceof Error ? err.message : String(err),
              })
            })
          }
          logger.info({ component: "app-core", event: "mic.start-superseded" })
          return
        }
        micRunning = true
        stallWatchdog.start()
        if (stallCheckTimer) clearInterval(stallCheckTimer)
        stallCheckTimer = setInterval(() => {
          stallWatchdog.check()
        }, 3_000)
        stallCheckTimer.unref()
        startMicWatchdogTimer()
        logger.info({ component: "app-core", event: "mic.started" })
        return
      }

      case "mic:stop": {
        // Section 132: nothing is being heard any more; a warning must not outlive the mic.
        ++micLifecycleSeq
        micDesiredRunning = false
        micRunning = false
        stallWatchdog.stop()
        if (stallCheckTimer) {
          clearInterval(stallCheckTimer)
          stallCheckTimer = null
        }
        transcriptAssembler.reset()
        lastAssembledText = ""
        stopMicWatchdogTimer()
        const endedMicSessionId = micSequenceSessionActive ? micSessionId : null
        micSequenceSessionActive = false
        serviceHealth.closeMic(Date.now())
        echoWatch.reset()
        syncEchoWarning(Date.now())
        if (endedMicSessionId !== null) {
          logger.info({
            component: "app-core",
            event: "mic.audio-sequence-summary",
            correlationId: endedMicSessionId,
            metadata: {
              ...audioFrameSequence.snapshot(),
              suppressedAnomalyLogs: suppressedSequenceAnomalyLogs,
            },
          })
          micSessionId = null
        }
        await withTimeout(asr.stop(), asrLifecycleTimeoutMs, "ASR stop", timers)
        logger.info({
          component: "app-core",
          event: "mic.stopped",
          metadata: silenceGate.getMetrics(),
        })
        return
      }

      case "verse:clear":
        interpreterEchoGuard.forget()
        autoDisplayGuard.noteClear()
        transcriptAssembler.reset()
        lastAssembledText = ""
        dropSettleHold("operator-clear")
        supersedeInFlightDisplay()
        // The operator cleared on purpose: a pending verse must not outlive that.
        pendingVerse = null
        suggestionArbiter.clearDetectedWaiting()
        broadcastVerseClear(message.correlationId)
        return

      case "verse:override": {
        // AGENTS.md section 50 / ARCHITECTURE.md section 36: manual
        // override is still subject to the SAME validation pipeline —
        // never trust the operator's typed reference just because a
        // human entered it. The payload is already schema-shaped by
        // validateWsMessage (book/chapter/verse types are correct), but
        // shape isn't existence: it still goes through the guarded
        // resolution path exactly like a detected reference — or, since
        // section 146, a detected RANGE — would.
        const payload = message.payload as TypedVerseReference & { highlight?: string }
        // Same book-id normalization the detector applies (trim, collapse
        // whitespace, lowercase): a typed "John" must reach the source as
        // "john", or the exact-match French source returns null and
        // currentVersePosition.book becomes a non-catalog id.
        // Quick entry ("jn", "1co", "jean"): resolveQuickBook only picks the catalog book;
        // the known-valid index check below still decides whether the verse exists.
        const reference: VerseReference = {
          book: resolveQuickBook(payload.book) ?? payload.book.trim().replace(/\s+/g, " ").toLowerCase(),
          chapter: payload.chapter,
          verse: payload.verse,
        }
        const highlight = typeof payload.highlight === "string" ? payload.highlight.trim() : undefined
        // The known-valid index is the hallucination guard for EVERY path to
        // the screen. Without it a typed "john 3:16-30" or chapter 3.5 went
        // straight to the Bible API.
        if (!index.exists(reference)) {
          logger.info({
            component: "app-core",
            event: "override.rejected",
            correlationId: message.correlationId,
            metadata: { reference: payload, reason: "unknown-reference" },
          })
          reportLookup(reference, "invalid", "override")
          return
        }
        // Section 146 (frontend pass): the operator may type a RANGE ("Jean
        // 3:16-18"). It resolves through the SAME guarded path as a detected
        // range (section 145) — clamped to contiguous known-valid verses,
        // capped, resolved verse by verse through resolveVerseDetailed — so
        // manual entry is never a second, weaker way to verse text.
        const range = operatorTypedRange(payload, reference, index)
        if (range) {
          const ticket = beginDisplayIntent()
          // resolveVerseRange reports every verse's failure through onLookup —
          // the same SF-03 lookup report the single path gives.
          const verse = await resolveVerseRange(
            range,
            source,
            cache,
            circuitBreaker,
            translationIdFor(source),
            logger,
            (ref, failure) => reportLookup(ref, failure, "override"),
          )
          if (verse && isSupersededIntent(ticket)) {
            dropStaleLookup("override", message.correlationId)
            reportLookup(reference, "superseded", "override") // TS-05: the operator is told, not left waiting
            return
          }
          if (verse) {
            markIntentApplied(ticket)
            broadcastVerse(verse, "override", message.correlationId)
            logCorrectionCandidateIfRecentNearMiss(reference, message.correlationId)
          } else {
            logger.info({
              component: "app-core",
              event: "override.rejected",
              correlationId: message.correlationId,
              metadata: { reference, range },
            })
          }
          return
        }
        const ticket = beginDisplayIntent()
        const lookup = await resolveVerseDetailed(reference, source, cache, circuitBreaker, translationIdFor(source), logger)
        reportLookup(reference, lookup.failure, "override")
        const verse = lookup.verse
        if (verse && isSupersededIntent(ticket)) {
          dropStaleLookup("override", message.correlationId)
          reportLookup(reference, "superseded", "override") // TS-05: the operator is told, not left waiting
          return
        }
        if (verse) {
          markIntentApplied(ticket)
          autoDisplayGuard.noteManualOverride()
          broadcastVerse(verse, "override", message.correlationId, highlight)
          logCorrectionCandidateIfRecentNearMiss(reference, message.correlationId)
        } else {
          logger.info({
            component: "app-core",
            event: "override.rejected",
            correlationId: message.correlationId,
            metadata: { reference },
          })
        }
        return
      }

      case "verse:preview": {
        // ARCHITECTURE.md section 131: a look-ahead for the operator's typing
        // box. Only ONE preview lookup runs at a time; while it runs, only the
        // newest request is kept (older ones are superseded and never answered,
        // the dashboard drops stale answers by seq anyway). That bounds the
        // load a typing burst or a buggy client can put on the Bible source
        // and its circuit breaker, which real verses share.
        if (previewRunning) {
          previewQueued = message
          return
        }
        previewRunning = true
        try {
          let next: WsMessage | null = message
          while (next !== null) {
            await answerPreview(next)
            next = takeQueuedPreview()
          }
        } finally {
          // A throw mid-loop must not leave a superseded request queued for the next burst.
          previewQueued = null
          previewRunning = false
        }
        return
      }

      case "bible:chapter":
        return bibleBrowser.handleChapter(message)

      case "bible:search":
        return bibleBrowser.handleSearch(message)

      case "verse:navigate": {
        // Bible Browser (audit-notes/bible-browser.md): the operator's next/previous verse or
        // chapter buttons. Resolved against the SERVER's own position (ARCHITECTURE.md section
        // 61.4, the same function voice navigation uses), then the same resolveVerse() path and
        // "navigation" trigger. With nothing on screen there is no position: a no-op, never a guess.
        const { direction } = message.payload as { direction: "next-verse" | "previous-verse" | "next-chapter" | "previous-chapter" }
        const resolution = resolveNavigationCommand({ kind: direction }, currentVersePosition, index)
        if (resolution.kind !== "reference") {
          logger.info({
            component: "app-core",
            event: "navigate.no-op",
            correlationId: message.correlationId,
            metadata: { direction, reason: resolution.kind === "no-op" ? resolution.reason : resolution.kind },
          })
          reportNavigateFailure(direction, resolution.kind === "no-op" && resolution.reason === "no_current_position" ? "no-position" : "boundary", message.correlationId)
          return
        }
        const ticket = beginDisplayIntent()
        const lookup = await resolveVerseDetailed(resolution.reference, source, cache, circuitBreaker, translationIdFor(source), logger)
        reportLookup(resolution.reference, lookup.failure, "navigate")
        const verse = lookup.verse
        if (verse && isSupersededIntent(ticket)) {
          dropStaleLookup("navigation", message.correlationId)
          reportLookup(resolution.reference, "superseded", "navigate")
          return
        }
        if (verse) {
          markIntentApplied(ticket)
          broadcastVerse(verse, "navigation", message.correlationId)
        } else {
          logger.warn({ component: "app-core", event: "navigate.rejected", correlationId: message.correlationId, metadata: { reference: resolution.reference } })
          reportNavigateFailure(direction, "unavailable", message.correlationId)
        }
        return
      }

      case "verse:confirm-pending": {
        // ARCHITECTURE.md section 65.3: confirming a pending suggestion
        // still shows it as "detected" (that's what it was), not a new
        // trigger kind of its own — confirmation is how review mode
        // delivers a detection, not a different way a verse got there.
        if (pendingVerse) {
          const { origin: _origin, suggestedBy: _suggestedBy, alternatives: _alternatives, heard: _heard, ...verse } = pendingVerse as Verse & { origin?: string; suggestedBy?: string; alternatives?: unknown; heard?: string }
          pendingVerse = null
          broadcastVerse(verse, "detected", message.correlationId)
        } else {
          logger.info({ component: "app-core", event: "verse.no-pending-to-confirm", correlationId: message.correlationId })
        }
        return
      }

      case "verse:dismiss-pending": {
        if (pendingVerse) {
          logger.info({
            component: "app-core",
            event: "verse.pending-dismissed",
            correlationId: message.correlationId,
            metadata: { reference: pendingVerse.reference },
          })
          pendingVerse = null
        }
        return
      }

      case "outline:show":
        broadcastOutline(message.payload as OutlineShowPayload, message.correlationId)
        return

      case "outline:clear":
        clearOutline(message.correlationId)
        return

      case "poster:set": {
        if (!mediaLibrary) {
          logger.warn({ component: "app-core", event: "poster.not-configured", correlationId: message.correlationId })
          return
        }
        const { mediaCueId } = message.payload as { mediaCueId: string }
        const cue = mediaLibrary.resolve(mediaCueId)
        // ARCHITECTURE.md section 67.1: a poster is a static graphic —
        // "image" is a business rule enforced here, not at the schema
        // layer (action-registry.ts only checks that mediaCueId is a
        // non-empty string, since it can't know the cue's kind without
        // resolving it).
        if (!cue || cue.kind !== "image") {
          logger.info({
            component: "app-core",
            event: "poster.set-rejected",
            correlationId: message.correlationId,
            metadata: { mediaCueId, resolvedKind: cue?.kind ?? null },
          })
          return
        }
        principalPosterCueId = cue.id
        // Confirmed with the user: appointing a poster also makes its
        // existing title (already unique, already the voice-trigger
        // phrase every MediaCue has) bring it back up by voice for the
        // rest of the session — see the posterCueIds declaration above.
        posterCueIds.add(cue.id)
        broadcastPoster(cue, message.correlationId)
        armPosterAutoClear(message.correlationId)
        return
      }

      case "poster:clear":
        principalPosterCueId = null
        cancelPosterAutoClear()
        broadcastPosterClear(message.correlationId)
        return

      case "poster:set-duration": {
        const { durationMs } = message.payload as { durationMs: number | null }
        posterAutoClearMs = durationMs
        // A duration change while a poster is already showing re-arms
        // immediately against the NEW duration (or cancels outright, for
        // null) — an operator adjusting this mid-service shouldn't have
        // to re-set the poster just to apply it.
        if (principalPosterCueId !== null) {
          armPosterAutoClear(message.correlationId)
        }
        return
      }

      case "layout:set": {
        const { layout } = message.payload as { layout: VerseLayout }
        verseLayout = layout
        onVerseLayoutChanged?.(layout)
        broadcastLayout(message.correlationId)
        return
      }

      case "media:audio-routing": {
        const routing = message.payload as unknown
        if (!isMediaAudioRouting(routing)) return // the registry validates; this keeps the type honest
        const byAppChanged = routing.byApp !== mediaAudioRouting.byApp
        mediaAudioRouting = { byApp: routing.byApp, holdAsrDuringMedia: routing.holdAsrDuringMedia }
        options.onMediaAudioRoutingChanged?.(mediaAudioRouting)
        logger.info({ component: "app-core", event: "media.audio-routing", correlationId: message.correlationId, metadata: { ...mediaAudioRouting } })
        // A clip already on air switches who plays it at once: every screen gets the new flag.
        const onAir = mediaPlayback.currentPayloadForSync()
        if (byAppChanged && onAir) broadcastMedia(onAir, message.correlationId)
        broadcastMicHealth()
        return
      }

      case "asr:noise-mode": {
        const { mode } = message.payload as { mode: unknown }
        if (!isNoiseMode(mode)) return // the registry validates; this keeps the type honest
        transcriptionPolicy.set(mode)
        silenceGate.setNoiseMode(mode)
        options.onNoiseModeChanged?.(mode)
        logger.info({ component: "app-core", event: "asr.noise-mode", correlationId: message.correlationId, metadata: { mode } })
        broadcastMicHealth()
        return
      }

      case "mic:auto-gain": {
        const { enabled } = message.payload as { enabled: boolean }
        adaptiveGain.setEnabled(enabled)
        options.onAutoGainChanged?.(enabled)
        broadcastMicHealth()
        return
      }

      case "asr:return-primary":
        if (typeof asr.returnToPrimary === "function") {
          await asr.returnToPrimary()
          asrIsFailedOver = false
          asrRateLimitedSustained = false
          broadcastAsrStatus({ asrHealth: "ok" })
        }
        return

      case "media:select": {
        if (!mediaLibrary) {
          logger.warn({ component: "app-core", event: "media.not-configured", correlationId: message.correlationId })
          return
        }
        const { id } = message.payload as { id: string }
        const cue = mediaLibrary.resolve(id)
        if (!cue) {
          logger.info({
            component: "app-core",
            event: "media.select-rejected",
            correlationId: message.correlationId,
            metadata: { id },
          })
          return
        }
        const payload = mediaPlayback.activate(cue)
        broadcastMedia(payload, message.correlationId)
        armMediaAutoClear(payload, message.correlationId)
        return
      }

      case "media:play": {
        const payload = mediaPlayback.play()
        if (payload) broadcastMedia(payload, message.correlationId)
        return
      }

      case "media:pause": {
        const payload = mediaPlayback.pause()
        if (payload) broadcastMedia(payload, message.correlationId)
        return
      }

      case "media:seek": {
        const { positionMs } = message.payload as { positionMs: number }
        const payload = mediaPlayback.seek(positionMs)
        if (payload) broadcastMedia(payload, message.correlationId)
        return
      }

      case "media:clear": {
        cancelMediaAutoClear()
        if (mediaPlayback.clear()) {
          wsServer.broadcast({
            id: generateUlid(),
            type: "media:clear",
            timestamp: Date.now(),
            correlationId: message.correlationId,
            payload: null,
          })
        }
        return
      }

      case "media:set-duration": {
        if (!mediaLibrary) {
          logger.warn({ component: "app-core", event: "media.not-configured", correlationId: message.correlationId })
          return
        }
        const { mediaCueId, durationMs } = message.payload as { mediaCueId: string; durationMs: number | null }
        const cue = await mediaLibrary.setAutoClearDuration(mediaCueId, durationMs)
        const activePayload = mediaPlayback.currentPayloadForSync()
        if (activePayload?.cue.id === cue.id) {
          if (durationMs === null) cancelMediaAutoClear()
          else armMediaAutoClear({ ...activePayload, cue }, message.correlationId)
        }
        return
      }

      case "rundown:load": {
        const { rundown } = message.payload as { rundown: Rundown }
        const state = rundownController.load(rundown)
        if (state) {
          await activateScene(state, message.correlationId)
          prefetchRundownVerses(rundown, message.correlationId)
          applyPlannedBooks(rundown)
          // ARCHITECTURE.md section 136: persist after successful load without
          // blocking live scene activation; a write error is logged and reported.
          rundownStore?.save(rundown).catch((err) => {
            const error = err instanceof Error ? err : new Error(String(err))
            logger.error({
              component: "app-core",
              event: "rundown.persist-failed",
              correlationId: message.correlationId,
              error: error.message,
            })
            options.onRundownPersistError?.(error)
          })
        } else {
          logger.info({
            component: "app-core",
            event: "rundown.load-rejected",
            correlationId: message.correlationId,
            metadata: { rundownId: rundown.id },
          })
        }
        return
      }

      case "scene:next": {
        const state = rundownController.next()
        if (state) await activateScene(state, message.correlationId)
        else logSceneNoOp("next", message.correlationId)
        return
      }

      case "scene:previous": {
        const state = rundownController.previous()
        if (state) await activateScene(state, message.correlationId)
        else logSceneNoOp("previous", message.correlationId)
        return
      }

      case "scene:goto": {
        const { index } = message.payload as { index: number }
        const state = rundownController.goto(index)
        if (state) await activateScene(state, message.correlationId)
        else logSceneNoOp("goto", message.correlationId, { index })
        return
      }

      // status:update / transcript:partial / transcript:final / verse:show /
      // verse:pending / media:show / rundown:state / announcement:show /
      // announcement:clear / definition:show / definition:clear /
      // sermonNotes:update / canvas:show / canvas:clear / poster:show are
      // all server-originated events; the action registry's role check
      // (empty allowedSenders) already refuses any client attempting to
      // send them inbound, so onCommand is never actually invoked for
      // these. Kept only so this switch stays exhaustive and explicit
      // rather than silently ignoring a case (AGENTS.md section 25).
      case "status:update":
      case "transcript:partial":
      case "transcript:final":
      case "verse:show":
      case "verse:pending":
      case "media:show":
      case "rundown:state":
      case "announcement:show":
      case "announcement:clear":
      case "definition:show":
      case "definition:clear":
      case "sermonNotes:update":
      case "canvas:show":
      case "canvas:clear":
      case "poster:show":
        logger.warn({
          component: "app-core",
          event: "unreachable-command",
          metadata: { type: message.type, role },
        })
        return
    }
  }

  function logSceneNoOp(action: "next" | "previous" | "goto", correlationId?: string, metadata?: Record<string, unknown>): void {
    logger.info({
      component: "app-core",
      event: "scene.no-op",
      correlationId,
      metadata: { action, ...metadata },
    })
  }

  /**
   * ARCHITECTURE.md section 61: resolves each detected navigation command
   * sequentially, not concurrently — the same reasoning
   * resolveTranscriptVerses already documents for multiple detected verse
   * references (keeps cache/circuit-breaker state changes easy to reason
   * about, and here also keeps currentVersePosition updates from racing
   * each other within one transcript).
   */
  /**
   * ARCHITECTURE.md section 65.4: an optional duck-typed capability check,
   * same pattern as translationIdFor() — a source with no setMode() (e.g.
   * a plain FreeApiSource/GetBibleVerseSource used standalone, not
   * wrapped in LocalizedVerseSource) simply has nothing to change here.
   */
  function setModeFor(mode: DisplayMode): boolean {
    const withMode = source as VerseSource & { setMode?: (mode: DisplayMode) => void }
    if (!withMode.setMode) return false
    withMode.setMode(mode)
    return true
  }

  /**
   * ARCHITECTURE.md section 121: the model proposes a reference for a
   * near-miss sentence. The proposal is only a candidate: it goes back through
   * the same detector, the known-valid index and the verse source, and lands as
   * a pending suggestion (origin "ai"), never on screen by itself.
   */
  async function suggestRepairedVerse(transcript: TranscriptResult): Promise<void> {
    if (!referenceRepairer || transcript.state !== "final" || !repairBudget.tryTake()) return
    const repaired = await referenceRepairer.repair(transcript.text, currentVersePosition?.book ?? null)
    if (!repaired) return
    const reference = detector
      .detect(`${repaired.book} ${repaired.chapter}:${repaired.verse}`)
      .find((candidate) => index.exists(candidate))
    if (!reference) {
      logger.info({ component: "app-core", event: "ai.repair-rejected", correlationId: transcript.correlationId, metadata: { proposed: repaired } })
      return
    }
    if (!canOfferSuggestion(reference)) return
    const verse = await resolveVerse(reference, source, cache, circuitBreaker, translationIdFor(source), logger)
    // Re-checked after the await: another helper may have offered the same verse meanwhile.
    if (!verse || !canOfferSuggestion(reference)) return
    markSuggestionOffered(reference)
    logger.info({ component: "app-core", event: "ai.repair-suggested", correlationId: transcript.correlationId, metadata: { reference: suggestionKey(reference) } })
    broadcastPendingVerse({ ...verse, origin: "ai" } as Verse, transcript.correlationId)
  }

  // Shared by every suggestion path (quotation, repair, cleanup, semantic): the rules live in
  // SuggestionArbiter (per-verse 60 s cooldown started only once a suggestion is really
  // offered, not on screen, and the 20 s hold protecting a DETECTED verse waiting for approval).
  function canOfferSuggestion(reference: VerseReference): boolean {
    return suggestionArbiter.canOffer(reference, currentVersePosition)
  }

  function markSuggestionOffered(reference: VerseReference): void {
    suggestionArbiter.markOffered(reference)
  }

  /** Display-only FR<->EN translation for the operator (section 121); never read by detection. */
  async function translateForOperator(transcript: TranscriptResult): Promise<void> {
    if (!liveTranslator || transcript.state !== "final" || transcript.text.length < 25) return
    const from = guessSpokenLanguage(transcript.text)
    if (from === "unknown" || !translateBudget.tryTake()) return
    const to = from === "fr" ? "en" : "fr"
    const text = await liveTranslator.translate(transcript.text, from, to)
    if (!text) return
    wsServer.broadcastToOperators({
      id: generateUlid(),
      type: "translation:final",
      timestamp: Date.now(),
      correlationId: transcript.correlationId,
      payload: { id: transcript.id, from, to, text },
    })
  }

  async function suggestQuotedVerse(transcript: TranscriptResult, windowText: string): Promise<void> {
    const match = options.quoteMatcher?.match(windowText)
    if (!match || !index.exists(match.reference)) return
    if (!canOfferSuggestion(match.reference)) return
    const verse = await resolveVerse(match.reference, source, cache, circuitBreaker, translationIdFor(source), logger)
    if (!verse || !canOfferSuggestion(match.reference)) return
    markSuggestionOffered(match.reference)
    logger.info({
      component: "app-core",
      event: "quote.suggested",
      correlationId: transcript.correlationId,
      metadata: { reference: suggestionKey(match.reference), matchedRuns: match.matchedRuns, coverage: match.coverage },
    })
    broadcastPendingVerse({ ...verse, origin: "quote" } as Verse, transcript.correlationId)
  }

  /**
   * Section 152: a range on screen that still has verses to read. The
   * preacher announced the span, so following it needs no global Reading
   * Mode toggle: the next verse is shown as the preacher reads it (auto
   * mode) or offered for approval (review mode), and never past the end.
   */
  function readingRangeToFollow(): { readonly end: number } | null {
    if (!activeReadingRange || !currentVersePosition) return null
    if (!inActiveReadingRange(currentVersePosition) || currentVersePosition.verse >= activeReadingRange.end) return null
    return { end: activeReadingRange.end }
  }

  async function followReadingMode(transcript: TranscriptResult): Promise<boolean> {
    const rangeFollow = readingRangeToFollow()
    if ((!readingModeEnabled && !rangeFollow) || !options.readingModeTracker) return false
    const match = options.readingModeTracker.matchNext(transcript.text, rangeFollow ? { maxVerse: rangeFollow.end } : {})
    if (!match || !index.exists(match.reference)) return false
    const verse = await resolveVerse(match.reference, source, cache, circuitBreaker, translationIdFor(source), logger)
    if (!verse) return false
    logger.info({
      component: "app-core",
      event: "reading-mode.matched",
      correlationId: transcript.correlationId,
      metadata: { reference: suggestionKey(match.reference), overlap: match.overlap, autoShow: readingModeAutoShow, inRange: rangeFollow !== null },
    })
    if ((rangeFollow !== null || readingModeAutoShow) && verseConfirmationMode === "auto") {
      broadcastVerse(verse, "navigation", transcript.correlationId)
    } else {
      broadcastPendingVerse({ ...verse, origin: "quote" } as Verse, transcript.correlationId)
    }
    return true
  }

  async function proposeOfflineVectorVerse(transcript: TranscriptResult): Promise<void> {
    if (!offlineVectorEnabled || !options.offlineVectorProposer) return
    const proposal = options.offlineVectorProposer.propose(transcript.text)
    if (!proposal || !index.exists(proposal.reference)) return
    if (!canOfferSuggestion(proposal.reference)) return
    const verse = await resolveVerse(proposal.reference, source, cache, circuitBreaker, translationIdFor(source), logger)
    if (!verse || !canOfferSuggestion(proposal.reference)) return
    markSuggestionOffered(proposal.reference)
    logger.info({
      component: "app-core",
      event: "vector.suggested",
      correlationId: transcript.correlationId,
      metadata: { reference: suggestionKey(proposal.reference), score: proposal.score },
    })
    // ALWAYS suggestion-only (AGENTS.md section 4 & 142.5) — never verse:show!
    broadcastPendingVerse({ ...verse, origin: "ai" } as Verse, transcript.correlationId)
  }

  /** A bare verse prefers a fresh announced chapter over the last displayed position. */
  function announcedChapterFor(command: { readonly kind: string }): typeof announcedChapter {
    if (command.kind === "goto-bare-verse" && announcedChapter !== null && Date.now() - announcedChapter.at <= ANNOUNCED_CHAPTER_TTL_MS) {
      return announcedChapter
    }
    return null
  }

  async function handleNavigationCommands(
    transcript: TranscriptResult,
    opts: { readonly onlyCommand?: NavigationCommand; readonly settled?: boolean } = {},
  ): Promise<void> {
    // An explicit, valid reference in the same utterance ("Romains 8 v. 28",
    // "Psaume 23 verset 1") is already being shown by the detection path.
    // Relative navigation parsed from the same words ("verset 28") would be
    // resolved against the *previous* position and race it — showing a
    // second, wrong verse. Explicit wins; cancel and display-mode commands
    // still apply.
    // A bare volume ("Corinthiens 5 verset 2") is explicit too once context names the volume:
    // the relative "verset 2" must not race it and show verse 2 of whatever is on screen.
    // With no context at all, either volume fitting is enough to know a book WAS named.
    const volumeTexts = [
      applyVolumeHints(transcript.text, buildVolumeHints(plannedBookIds, currentVersePosition?.book ?? null)),
      applyVolumeHints(transcript.text, allFamiliesAtVolume("1")),
      applyVolumeHints(transcript.text, allFamiliesAtVolume("2")),
    ]
    const hasExplicitReference =
      detector.detect(transcript.text).some((reference) => index.exists(reference)) ||
      volumeTexts.some((text) => text !== null && detector.detect(text).some((reference) => index.exists(reference)))
    // "Dans Esaïe 4, le verset 8": the chapter named in the sentence is the context for its bare verse.
    // (An explicit, valid reference is shown by the detection path, which resets the context itself.)
    if (!hasExplicitReference) {
      const announced = extractAnnouncedChapter(transcript.text)
      if (announced) {
        announcedChapter = { reference: { book: announced.book, chapter: announced.chapter, verse: 1 }, at: Date.now() }
      }
    }
    for (const command of opts.onlyCommand ? [opts.onlyCommand] : navigationCommandDetector.detect(transcript.text)) {
      if (hasExplicitReference && !opts.onlyCommand && command.kind !== "goto-display-mode" && command.kind !== "cancel") {
        logger.debug({
          component: "app-core",
          event: "navigation.superseded-by-explicit-reference",
          correlationId: transcript.correlationId,
          metadata: { command },
        })
        continue
      }
      if (command.kind === "goto-display-mode") {
        if (setModeFor(command.mode)) {
          onDisplayModeChanged?.(command.mode)
          logger.info({
            component: "app-core",
            event: "navigation.display-mode-changed",
            correlationId: transcript.correlationId,
            metadata: { mode: command.mode },
          })
        } else {
          logger.info({
            component: "app-core",
            event: "navigation.display-mode-not-configured",
            correlationId: transcript.correlationId,
          })
        }
        continue
      }

      const chapterContext = announcedChapterFor(command)
      const position = chapterContext?.reference ?? currentVersePosition
      const resolution = resolveNavigationCommand(command, position, index)

      if (resolution.kind === "cancel") {
        supersedeInFlightDisplay()
        broadcastVerseClear(transcript.correlationId)
        continue
      }
      if (resolution.kind === "no-op") {
        const contextless =
          position === null &&
          (command.kind === "goto-bare-verse" || command.kind === "goto-bare-chapter-verse")
        logger[contextless ? "debug" : "warn"]({
          component: "app-core",
          event: contextless ? "navigation.contextless-ignored" : "navigation.no-op",
          correlationId: transcript.correlationId,
          metadata: { command, reason: resolution.reason },
        })
        continue
      }

      // A number the ASR may still be completing ("verset 1" | "2") waits for the settle window first.
      const settleable = command.kind === "goto-chapter" || command.kind === "goto-bare-verse" || command.kind === "goto-bare-chapter-verse"
      if (settleable && !opts.settled && holdNavigationIfGrowing(command, transcript, resolution.reference)) continue

      // Still the full resolveVerse() pipeline (cache -> circuit breaker ->
      // source), not just the index.exists() check resolveNavigationCommand
      // already did — existence isn't the same as having real verse text
      // to display (invariant 17).
      const ticket = beginDisplayIntent()
      const lookup = await resolveVerseDetailed(resolution.reference, source, cache, circuitBreaker, translationIdFor(source), logger)
      reportLookup(resolution.reference, lookup.failure, "navigate")
      const verse = lookup.verse
      if (verse && command.kind === "goto-chapter") {
        // "In John 11 we read ..." names a chapter, not a verse: verse 1 was never spoken, so it is only
        // ever OFFERED (the operator approves it), never put on the overlay by itself. The chapter
        // becomes the context a following bare "verse N" resolves against.
        announcedChapter = { reference: resolution.reference, at: Date.now() }
        suggestionArbiter.noteDetectedWaiting()
        broadcastPendingVerse({ ...verse, heard: heardSnippet(transcript.text) } as Verse, transcript.correlationId)
        continue
      }
      if (verse && isSupersededIntent(ticket)) {
        dropStaleLookup("navigation", transcript.correlationId)
        continue
      }
      // Section 164.1: a bare "verset 1" heard again after the screen moved on (a late copy of an
      // earlier fragment) resolves against the verse on screen; it is offered, never shown by itself.
      const bare = command.kind === "goto-bare-verse" || command.kind === "goto-bare-chapter-verse"
      const staleBare = verse && bare ? staleReferenceGuard.evaluate(resolution.reference) : null
      if (bare) staleReferenceGuard.noteHeard(resolution.reference)
      if (verse && staleBare?.action === "hold-pending") {
        logger.info({
          component: "app-core",
          event: "verse.stale-reference-held",
          correlationId: transcript.correlationId,
          metadata: { reference: resolution.reference, heardMsBeforeScreen: staleBare.heardMsBeforeScreen, path: "navigation" },
        })
        suggestionArbiter.noteDetectedWaiting()
        broadcastPendingVerse({ ...verse, heard: heardSnippet(transcript.text) } as Verse, transcript.correlationId)
        continue
      }
      if (verse && command.kind === "goto-bare-verse" && chapterContext !== null) {
        suggestionArbiter.noteDetectedWaiting()
        broadcastPendingVerse({ ...verse, heard: heardSnippet(transcript.text) } as Verse, transcript.correlationId)
        continue
      }
      if (verse) {
        markIntentApplied(ticket)
        broadcastVerse(verse, "navigation", transcript.correlationId)
      }
    }
  }

  // Off-language transcripts dropped in a row; a warning is logged once when a run reaches this length.
  const OFF_LANGUAGE_WARN_AFTER = 5
  let consecutiveOffLanguageDrops = 0

  // AUDIT TS-06: one malformed transcript must never throw out of the provider callback.
  asr.onTranscript((incoming) => {
    try {
      handleAsrTranscript(incoming)
    } catch (err) {
      logger.error({
        component: "app-core",
        event: "transcript.handler-failed",
        correlationId: incoming.correlationId,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  })

  function handleAsrTranscript(transcript: TranscriptResult): void {
    micDiagnostics.observeTranscript() // the provider is alive, whatever the guards below decide
    // French and English only (ARCHITECTURE.md section 129): an engine that
    // hallucinates Hindi/Urdu/etc. over noise or silence must never reach a
    // detector or the dashboard.
    //
    // Spanish/Portuguese share the Latin alphabet, so they get a separate,
    // conservative word check, applied to final transcripts only, and never
    // to text that is clearly French or English (a sermon may quote "Señor").
    const offLanguage = hasForeignScript(transcript.text)
      ? "foreign-script"
      : transcript.state === "final" && isLikelyThirdLatinLanguage(transcript.text) && guessSpokenLanguage(transcript.text) === "unknown"
        ? "third-language"
        : null
    if (offLanguage !== null) {
      serviceHealth.recordDrop(Date.now(), offLanguage, transcript.text)
      const offNote = transcriptionPolicy.ledger.record("language", offLanguage)
      consecutiveOffLanguageDrops += 1
      // Debug for the first few; a run of drops means the mic is live but
      // nothing is being kept, which the operator must be able to see.
      const loud = consecutiveOffLanguageDrops === OFF_LANGUAGE_WARN_AFTER
      if (loud || offNote.log) {
        logger[loud ? "warn" : "info"]({
          component: "asr",
          event: `asr.${offLanguage}-dropped`,
          correlationId: transcript.correlationId,
          sequence: transcript.sequence,
          metadata: { textPreview: transcript.text.slice(0, 40), consecutive: consecutiveOffLanguageDrops, suppressed: offNote.suppressed },
        })
      }
      return
    }
    consecutiveOffLanguageDrops = 0
    // Section 132: a sentence heard twice within ~1.5 s suggests the laptop is
    // hearing its own output. Observation only: the transcript continues
    // below exactly as before, never muted, dropped or changed.
    if (transcript.state === "final") {
      const heardAt = Date.now()
      echoWatch.observeFinalTranscript(heardAt, transcript.text)
      syncEchoWarning(heardAt)
    }
    // TACHE UNIQUE (audit priorité absolue): apply deterministic phonetic
    // correction to the raw ASR text BEFORE any consumer sees it, so the
    // transcript.received log, every detector, and the operator dashboard
    // all act on corrected text — not the raw hallucinated text.
    //
    // Production evidence (agent-transcripts / sermon-notes buffer review):
    // "verset" was regularly hallucinated as "V.C."/"WC" (6 times in 34
    // transcripts in one real service), and "psaume" as "some"/"sam".
    // Because correctTranscription() was never wired into the pipeline,
    // those tokens reached RegexDetector / NavigationCommandDetector /
    // the dashboard uncorrected, so verse resolution failed silently and
    // the operator saw garbled text.
    //
    // correctTranscription() is conservative (table-driven, only touches
    // non-protected tokens); it returns the SAME text unchanged when there
    // is nothing to fix, so transcripts with no known confusion are a
    // no-op and cost a single regex split.
    //
    // Order matters here: correctTranscription() must run on the RAW text,
    // before postprocessTranscript(). Its table matches whole whitespace-
    // delimited tokens (e.g. "v.c." -> "verset"), and
    // normalizePunctuation() (part of postprocessTranscript) inserts a
    // space after punctuation like periods — running it first turns
    // "V.C." into "V. C." and silently breaks the token match, so the
    // exact hallucination this correction exists to catch would reach
    // every downstream consumer uncorrected.
    const corrected = correctTranscription(transcript.text)
    const correctedText = postprocessTranscript(corrected.correctedText)
    // Audit trail at debug so it never drowns the info-level transcript
    // log — but it IS greppable when tracing a "why did it detect X" case.
    if (corrected.corrections.length > 0) {
      logger.debug({
        component: "asr",
        event: "asr.correction-applied",
        correlationId: transcript.correlationId,
        sequence: transcript.sequence,
        metadata: {
          original: transcript.text,
          corrected: correctedText,
          corrections: corrected.corrections,
        },
      })
    }
    // Rebind the LOCAL parameter to a corrected copy. This does NOT mutate
    // the provider's object (spread creates a new one); it simply makes
    // every downstream transcript.text read — the log preview, the WS
    // broadcast payload, processTranscript(), handleNavigationCommands(),
    // media/glossary/sermon-notes — see the corrected text.
    transcript = { ...transcript, text: correctedText }
    // TASK 4: log transcript text (truncated to 120 chars for 30-day rotating logs)
    // and textLength. Full text goes to dashboard via WS broadcast.
    const textPreview = transcript.text.length > 120 ? transcript.text.slice(0, 120) + "…" : transcript.text
    logger.info({
      component: "asr",
      event: "transcript.received",
      correlationId: transcript.correlationId,
      sequence: transcript.sequence,
      metadata: {
        text: textPreview,
        // partial vs final: without it a log cannot tell which lines could ever trigger detection.
        state: transcript.state,
        textLength: transcript.text.length,
        // TASK 4: include SilenceGate metrics so VAD starvation is diagnosable from one session
        silenceGate: silenceGate.getMetrics(),
      },
    })
    // Production audit (2026-09): a class of Whisper hallucination
    // correctTranscription() above can't fix, because it isn't a
    // mis-heard WORD — it's an entire INVENTED sentence (YouTube-subtitle
    // boilerplate) or a degenerate repeated-word loop, both well-
    // documented Whisper failure modes on silence/noise. Checked here,
    // provider-agnostically, on every transcript from any provider —
    // previously this lived only inside GroqProvider itself, which meant
    // Deepgram's output (or any future provider's) got no protection at
    // all. Dropped the same way the (still per-provider,
    // audio-format-specific) non-Latin-script filter already is: no
    // broadcast, no detection, as if nothing was heard — but still logged
    // at debug level first, so it's diagnosable, never silently invisible
    // (AGENTS.md section 11).
    stallWatchdog.noteTranscript()
    // screenTranscript() = detectHallucination() plus the noise/tongues layer
    // (credits anywhere in the text, music symbols, syllable loops, share of
    // real French/English words by the operator's noise mode).
    const hallucinationCheck = screenTranscript(transcript.text, { state: transcript.state, mode: transcriptionPolicy.mode })
    if (!hallucinationCheck.ok) {
      screenDropCounts[hallucinationCheck.reason] = (screenDropCounts[hallucinationCheck.reason] ?? 0) + 1
      // Counted for the operator's mic panel; the log line is info (not debug) but rate-limited so it cannot flood.
      const note = transcriptionPolicy.ledger.record("screen", hallucinationCheck.reason)
      if (note.log) {
        logger.info({
          component: "asr",
          event: "transcript.hallucination-dropped",
          correlationId: transcript.correlationId,
          sequence: transcript.sequence,
          metadata: {
            reason: hallucinationCheck.reason,
            mode: transcriptionPolicy.mode,
            total: note.total,
            suppressed: note.suppressed,
            textPreview,
          },
        })
      }
      return
    }
    if (hallucinationCheck.cleaned !== undefined) {
      // A credit clause or a music symbol was cut out of text that also held speech: continue with the rest.
      logger.info({
        component: "asr",
        event: "transcript.screen-stripped",
        correlationId: transcript.correlationId,
        sequence: transcript.sequence,
        metadata: { before: transcript.text.length, after: hallucinationCheck.cleaned.length },
      })
      transcript = { ...transcript, text: hallucinationCheck.cleaned }
    }
    // ARCHITECTURE.md section 70: a production audit found that every
    // transcript was consumed internally (verse detection, media/glossary/
    // navigation matching) without the raw text ever reaching the
    // dashboard — the operator could see the mic level meter respond to
    // speech but had no way to see, or judge the accuracy or latency of,
    // what was actually transcribed. Broadcast first, before any of the
    // async work below, so this is the fastest possible signal back to
    // the operator, not something waiting behind verse resolution.
    // S-01: the raw microphone transcript goes to operator pages only, never to viewer-token clients.
    wsServer.broadcastToOperators({
      id: generateUlid(),
      type: transcript.state === "partial" ? "transcript:partial" : "transcript:final",
      timestamp: Date.now(),
      correlationId: transcript.correlationId,
      // `language` is a display hint for the operator's "Heard" badge only
      // (ARCHITECTURE.md section 120); nothing downstream reads it.
      payload: { ...transcript, language: guessSpokenLanguage(transcript.text) },
    })
    translateForOperator(transcript).catch((err) => logger.warn({
      component: "app-core",
      event: "ai.translate-failed",
      correlationId: transcript.correlationId,
      error: err instanceof Error ? err.message : String(err),
    }))
    aiSuggestions?.cleanupTranscript(transcript)
    // A transcript arriving at all means the ASR pipeline is working again
    // — the operator-facing recovery signal for whatever error, if any,
    // was last broadcast below.
    if (asrHasError || asrIsThrottled || asrRateLimitedSustained) {
      asrHasError = false
      asrIsThrottled = false
      asrRateLimitedSustained = false
      broadcastAsrStatus({ asrHealth: "ok" })
    }
    // A final that only completes a number the previous final left open ("verse 1" | "2") is merged
    // into it BEFORE anything is resolved, so the truncated verse never reaches the overlay.
    const merge = transcript.state === "final" ? mergeIntoSettleHold(transcript) : null
    if (transcript.state === "final" && merge === null) flushSettleHold()
    const mergedTranscript = merge?.transcript ?? null
    submitDetection({ detect: mergedTranscript ?? transcript, deliver: mergedTranscript ?? transcript, kind: "detection" })

    if (mergedTranscript !== null) {
      // The assembler must not re-join "verse 1" + "2" into a second, truncated detection.
      transcriptAssembler.reset()
    } else if (transcript.state === "final") {
      // Innovation pass (section 145): a detected RANGE is a complete
      // reference too — a range-tailed line must reset the assembler like
      // any single-reference line, never sit in the fragment window waiting
      // to be merged into the next sentence.
      const currentHasReference =
        detector.detect(transcript.text).length > 0 ||
        (rangeDetector?.detectRanges(transcript.text).length ?? 0) > 0
      const continuesAnnouncedChapter =
        announcedChapter !== null &&
        Date.now() - announcedChapter.at <= ANNOUNCED_CHAPTER_TTL_MS &&
        navigationCommandDetector.detect(transcript.text).some((command) => command.kind === "goto-bare-verse")
      if (currentHasReference || continuesAnnouncedChapter) {
        // Reset complete references to prevent later transcript fragments
        // from re-detecting them. A bare verse following a finalized chapter
        // announcement also resets the assembler: AppCore resolves that
        // continuation against the retained chapter and offers it for
        // approval, rather than auto-detecting an assembled reference.
        transcriptAssembler.reset()
        lastAssembledText = ""
      } else {
        const assembledText = transcriptAssembler.push({
          text: transcript.text,
          timestamp: transcript.timestamp,
        })
        if (!assembledText) {
          lastAssembledText = ""
        } else if (assembledText !== transcript.text && assembledText !== lastAssembledText) {
          lastAssembledText = assembledText
          submitDetection({ detect: { ...transcript, text: assembledText }, deliver: transcript, kind: "assembled-detection" })
        }
      }
    }

    // TASK 4: NEAR-MISS LOG — when a transcript contains chapter/verse keywords
    // but produced zero references AND zero commands, log event "detector.near-miss"
    // with the text. This turns every future pattern gap into a grep instead of
    // an investigation.
    // Use synchronous detector checks to avoid async in this callback.
    // PROD AUDIT 2026-09: extended — "Daniel 8" (no chapitre/verset keyword at
    // all) repeated 3 times in production and stayed invisible even to this
    // log. A word that IS a catalog book name now counts as a near-miss
    // trigger too (containsCatalogBookName, exported by the detector module).
    // The exact-matches-nothing guard (zero validated refs, zero commands) is
    // unchanged, so a successfully detected utterance still does NOT log a
    // near-miss.
    const hasChapterVerseKeywords = /chapitre|chapter|verset|verse/i.test(transcript.text)
    const hasReferenceNumbers = /\d+|premier|première|deuxième|troisième|quatrième|cinquième|one|two|three|four|five|six|seven|eight|nine|ten/i.test(transcript.text)
    const isNearMissCandidate = hasChapterVerseKeywords || (containsCatalogBookName(transcript.text) && hasReferenceNumbers)
    const detectorRefs = detector.detect(transcript.text)
    const validatedRefs = detectorRefs.filter((r) => index.exists(r))
    const navCommands = navigationCommandDetector.detect(transcript.text)
    const now = Date.now()
    if (
      isNearMissCandidate &&
      validatedRefs.length === 0 &&
      navCommands.length === 0 &&
      (transcript.text !== lastNearMissText || now - lastNearMissTime > 5000)
    ) {
      lastNearMissText = transcript.text
      lastNearMissTime = now
      logger.warn({
        component: "app-core",
        event: "detector.near-miss",
        correlationId: transcript.correlationId,
        metadata: { text: transcript.text },
      })
      // A reference the detector heard but the index rejected (Isaiah 4:8) offers its nearest valid
      // verse as an operator button, never as something shown on its own.
      const nearestSuggestions = detectorRefs
        .flatMap((reference) => suggestNearestReferences(reference, index))
        .slice(0, 3)
      recordAndBroadcastNearMiss(transcript.text, transcript.correlationId, nearestSuggestions)
      suggestRepairedVerse(transcript).catch((err) => logger.warn({
        component: "app-core",
        event: "ai.repair-failed",
        correlationId: transcript.correlationId,
        error: err instanceof Error ? err.message : String(err),
      }))
    }

    // Voice-triggered media (ARCHITECTURE.md section 60.3), running
    // alongside verse detection above, not instead of it — a sentence can
    // plausibly contain both a spoken verse reference and a spoken cue
    // title. Gated by the same transcript rule as verse detection
    // (invariant 1 / invariant 13, section 60.6): partial transcripts
    // never reach MediaCueDetector.
    if (mediaCueDetector && passesTranscriptGate(transcript)) {
      for (const cue of mediaCueDetector.detect(transcript.text)) {
        // ARCHITECTURE.md section 67.1's amendment: a cue once appointed
        // as a poster stays voice-triggerable by its own (already unique)
        // title for the rest of the session — speaking its name puts it
        // up as the persistent poster, not a temporary media:show scene.
        if (posterCueIds.has(cue.id)) {
          principalPosterCueId = cue.id
          broadcastPoster(cue, transcript.correlationId)
        } else {
          const payload = mediaPlayback.activate(cue)
          broadcastMedia(payload, transcript.correlationId)
          armMediaAutoClear(payload, transcript.correlationId)
        }
      }
    }

    // Voice-driven verse navigation (ARCHITECTURE.md section 61), also
    // running alongside verse detection and voice-triggered media, not
    // instead of either. Gated by the same transcript rule (invariant 18):
    // partial transcripts never reach NavigationCommandDetector.
    if (passesTranscriptGate(transcript)) {
      // A held navigation completed by this fragment is navigated once, as merged.
      const navMerged = merge?.heldKind === "navigation"
      handleNavigationCommands(navMerged ? mergedTranscript ?? transcript : transcript, { settled: navMerged }).catch((err) => {
        logger.error({
          component: "app-core",
          event: "navigation.failed",
          correlationId: transcript.correlationId,
          error: err instanceof Error ? err.message : String(err),
        })
      })
    }

    // On-demand glossary lookup by voice (ARCHITECTURE.md section 65.5),
    // also running alongside everything else above, not instead of it.
    // Gated by the same transcript rule as every other detector: partial
    // transcripts never reach GlossaryDetector.
    if (passesTranscriptGate(transcript)) {
      const definition = glossaryDetector.detect(transcript.text)
      if (definition) broadcastDefinition(definition, transcript.correlationId)
    }

    // ARCHITECTURE.md sections 124-125: the copilot window and the semantic proposer only ever
    // see validated finals, and only while their feature is on (gated inside the coordinator).
    aiSuggestions?.onFinalAnalyzed(transcript, validatedRefs.length > 0 || navCommands.length > 0)

    if (options.quoteMatcher && passesTranscriptGate(transcript)) {
      // Every final feeds the window (even one that carried a reference), so the
      // words either side of it still join up; only a final with no explicit
      // reference is allowed to trigger a suggestion.
      const windowText = quoteWindow.push(transcript.text, transcript.timestamp)
      if (validatedRefs.length === 0) {
        suggestQuotedVerse(transcript, windowText).catch((err) => {
          logger.error({
            component: "app-core",
            event: "quote.suggest-failed",
            correlationId: transcript.correlationId,
            error: err instanceof Error ? err.message : String(err),
          })
        })
      }
    }

    // ARCHITECTURE.md sections 142.1 & 142.5: Reading Mode follow-along runs first on finals;
    // Offline local vector proposer runs only if Reading Mode did not already match.
    if (passesTranscriptGate(transcript) && validatedRefs.length === 0 && navCommands.length === 0) {
      const runSmartOffline = async (): Promise<void> => {
        let handledByReading = false
        if ((readingModeEnabled || readingRangeToFollow() !== null) && options.readingModeTracker) {
          try {
            handledByReading = await followReadingMode(transcript)
          } catch (err) {
            logger.error({
              component: "app-core",
              event: "reading-mode.failed",
              correlationId: transcript.correlationId,
              error: err instanceof Error ? err.message : String(err),
            })
          }
        }
        if (!handledByReading && offlineVectorEnabled && options.offlineVectorProposer) {
          try {
            await proposeOfflineVectorVerse(transcript)
          } catch (err) {
            logger.error({
              component: "app-core",
              event: "vector.suggest-failed",
              correlationId: transcript.correlationId,
              error: err instanceof Error ? err.message : String(err),
            })
          }
        }
      }
      void runSmartOffline()
    }

    // ARCHITECTURE.md section 65.7: a read-only observer of the same
    // final-transcript stream every other detector sees — accumulated
    // text only, never consulted by or fed back into the guarded
    // verse-detection pipeline above.
    if (sermonNotesGenerator && sermonNotesEnabled && passesTranscriptGate(transcript)) {
      sermonNotesBuffer += (sermonNotesBuffer ? " " : "") + transcript.text
    }
  }

  asr.onError?.((err) => {
    logger.error({ component: "asr", event: "transcript.failed", error: err.message })
    // status:update also reaches viewer pages (overlay, stage, live), so the
    // provider's raw text must never carry a credential echoed by an
    // upstream error or proxy.
    const safeMessage = scrubSecrets(err.message)
    if (err instanceof RateLimitError && err.type === "throttling") {
      asrIsThrottled = true
      broadcastAsrStatus({ asrHealth: "throttled", error: safeMessage })
      return
    }
    // A local server-log line alone left the operator no way to know
    // transcription had failed mid-service — a real gap surfaced by web
    // research into how broadcast-captioning tooling treats ASR/network
    // health as a first-class, always-visible signal. Broadcasting it
    // gives the dashboard something concrete to show, without inventing
    // a policy for WHAT the operator should do about it (that stays a
    // human decision, per AGENTS.md section 39 — this only reports state).
    asrHasError = true
    broadcastAsrStatus({ asrHealth: "error", error: safeMessage })
  })

  if (typeof asr.onFailoverActivated === "function") {
    asr.onFailoverActivated((label?: string) => {
      asrIsFailedOver = true
      asrRateLimitedSustained = false
      broadcastAsrStatus({
        asrHealth: "failover",
        error: `Bascule automatique vers ${label ?? "Deepgram"} active`,
      })
    })
    // Without this the dashboard kept saying "failover" after the wrapper
    // had quietly gone back to the streaming primary.
    if (typeof asr.onAutoReturned === "function") {
      asr.onAutoReturned(() => {
        asrIsFailedOver = false
        asrRateLimitedSustained = false
        broadcastAsrStatus({ asrHealth: "ok" })
      })
    }
  } else if ("onRateLimitedSustained" in asr && typeof asr.onRateLimitedSustained === "function") {
    asr.onRateLimitedSustained(() => {
      asrRateLimitedSustained = true
      broadcastAsrStatus({
        asrHealth: "rate-limited",
        error: "Limite de débit Groq atteinte, envisagez une mise à jour du palier",
      })
    })
  }

  // ARCHITECTURE.md section 136: restore persisted scene list in standby
  // (cursor stays null so nothing appears on screen until the operator steps in).
  const restoredRundown = rundownStore?.get() ?? null
  if (restoredRundown && rundownController.restore(restoredRundown)) {
    applyPlannedBooks(restoredRundown)
    prefetchRundownVerses(restoredRundown)
    logger.info({
      component: "app-core",
      event: "rundown.restored",
      metadata: { rundownId: restoredRundown.id, scenes: restoredRundown.scenes.length },
    })
  }

  await wsServer.ready
  logger.info({ component: "app-core", event: "started", metadata: { port: wsServer.port } })

  return {
    wsServer,
    setVerseConfirmationMode(mode: VerseConfirmationMode) {
      verseConfirmationMode = mode
    },
    setOverlayStyle(settings: unknown) {
      overlayStyleSettings = normalizeOverlayStyleSettings(settings)
      overlayStyleRevision++
      const style = currentOverlayStyle()
      wsServer.broadcast({ id: generateUlid(), type: "overlay:style", timestamp: Date.now(), payload: style })
      return style
    },
    getOverlayStyle: currentOverlayStyle,
    setSermonNotesEnabled(enabled: boolean) {
      sermonNotesEnabled = enabled
      if (!enabled) sermonNotesBuffer = ""
    },
    setAiFeature(feature: AiFeature, enabled: boolean) {
      // No-op without an Anthropic key (no coordinator). Turning a feature off forgets what was buffered for it.
      aiSuggestions?.setFeature(feature, enabled)
    },
    getSessionEntries() {
      return sessionRecorder.getEntries()
    },
    getSessionTranscriptMarkdown() {
      return sessionRecorder.exportMarkdown()
    },
    getServiceHealth() {
      return serviceHealth.snapshot()
    },
    getSessionHistory() {
      return sessionHistoryStore?.getEntries() ?? []
    },
    getDiagnostics() {
      return {
        generatedAt: Date.now(),
        asrHealth: currentAsrHealth(),
        silenceGate: silenceGate.getMetrics(),
        sessionEntries: sessionRecorder.getEntries().length,
        sessionHistoryEntries: sessionHistoryStore?.getEntries().length ?? 0,
        pipelineLatency: pipelineLatency.snapshot(),
      }
    },
    getPipelineLatency() {
      return pipelineLatency.snapshot()
    },
    getWsClientLatency() {
      // Plain-data snapshot owned by the WS server (roles labeled, no
      // socket references), safe to cross the Electron IPC boundary to
      // the dashboard.
      return wsServer.getClientLatency()
    },
    importSermonPrep(text: unknown) {
      const outcome = parseSermonPrep(text, index)
      if (!outcome.ok) {
        logger.info({ component: "app-core", event: "sermon-prep.rejected", metadata: { reason: outcome.reason } })
        return outcome
      }
      sermonPrep = outcome.result
      pushPlannedBooks()
      // Counts only: the pasted notes are the pastor's private text (AGENTS.md section 24).
      logger.info({
        component: "app-core",
        event: "sermon-prep.imported",
        metadata: {
          references: outcome.result.references.length,
          books: outcome.result.bookIds.length,
          rejected: outcome.result.rejectedCount,
          truncated: outcome.result.truncated,
        },
      })
      return outcome
    },
    getSermonPrep() {
      return sermonPrep
    },
    clearSermonPrep() {
      if (sermonPrep === null) return
      sermonPrep = null
      pushPlannedBooks()
      logger.info({ component: "app-core", event: "sermon-prep.cleared" })
    },
    getSavedRundown() {
      return rundownController.getRundown()
    },
    isMicRunning() {
      return micRunning
    },
    setReadingMode(enabled: boolean, autoShow = false) {
      readingModeEnabled = enabled
      readingModeAutoShow = autoShow
      if (!enabled) options.readingModeTracker?.clear()
    },
    setOfflineVectorEnabled(enabled: boolean) {
      offlineVectorEnabled = enabled
    },
    externalControlHandlers: {
      clearVerse: () => {
        autoDisplayGuard.noteClear()
        interpreterEchoGuard.forget()
        broadcastVerseClear(generateUlid())
      },
      nextVerse: async () => {
        if (!currentVersePosition) return
        const resolved = resolveNavigationCommand({ kind: "next-verse" }, currentVersePosition, index)
        if (resolved.kind !== "reference") return
        const verse = await resolveVerse(resolved.reference, source, cache, circuitBreaker, translationIdFor(source), logger)
        if (verse) broadcastVerse(verse, "navigation", generateUlid())
      },
      prevVerse: async () => {
        if (!currentVersePosition) return
        const resolved = resolveNavigationCommand({ kind: "previous-verse" }, currentVersePosition, index)
        if (resolved.kind !== "reference") return
        const verse = await resolveVerse(resolved.reference, source, cache, circuitBreaker, translationIdFor(source), logger)
        if (verse) broadcastVerse(verse, "navigation", generateUlid())
      },
      showVerse: async (reference: string) => {
        const detected = detector.detect(reference)
        const valid = detected.find((ref) => index.exists(ref))
        if (!valid) return
        await handleCommand(
          { id: generateUlid(), type: "verse:override", timestamp: Date.now(), payload: valid },
          "operator"
        )
      },
      nextScene: async () => {
        await handleCommand(
          { id: generateUlid(), type: "scene:next", timestamp: Date.now(), payload: null },
          "operator"
        )
      },
      prevScene: async () => {
        await handleCommand(
          { id: generateUlid(), type: "scene:previous", timestamp: Date.now(), payload: null },
          "operator"
        )
      },
      startMic: async () => {
        await handleCommand(
          { id: generateUlid(), type: "mic:start", timestamp: Date.now(), payload: null },
          "operator"
        )
      },
      stopMic: async () => {
        await handleCommand(
          { id: generateUlid(), type: "mic:stop", timestamp: Date.now(), payload: null },
          "operator"
        )
      },
      getStatus: () => ({
        micRunning,
        verseVisible,
        currentVerse: currentVersePosition,
        readingModeEnabled,
        offlineVectorEnabled,
      }),
    },
    async stop() {
      stopped = true
      ++micLifecycleSeq
      micDesiredRunning = false
      micRunning = false
      stallWatchdog.stop()
      if (stallCheckTimer) {
        clearInterval(stallCheckTimer)
        stallCheckTimer = null
      }
      if (definitionClearTimer) clearTimeout(definitionClearTimer)
      if (outlineClearTimer) clearTimeout(outlineClearTimer)
      if (sermonNotesTimer) clearInterval(sermonNotesTimer)
      stopMicWatchdogTimer()
      aiSuggestions?.stop()
      // ARCHITECTURE.md section 82.1: verseAutoClearMs went from a
      // narrow, poster-gated condition (rarely armed in tests) to firing
      // on EVERY verse:show — a real, pre-existing gap (stop() never
      // cleared this timer even before that change) that was previously
      // easy to never trigger, and now hangs `node --test`'s process
      // exit on almost any test that shows a verse and stops before the
      // real ~2.5-minute default fires. posterAutoClearTimer is the same
      // class of leak for its own new feature.
      if (verseAutoClearTimer) clearTimeout(verseAutoClearTimer)
      if (posterAutoClearTimer) clearTimeout(posterAutoClearTimer)
      if (mediaAutoClearTimer) clearTimeout(mediaAutoClearTimer)
      dropSettleHold("stop")
      await asr.stop().catch((error: unknown) => {
        // Shutdown must continue, but a provider that failed to stop may leak a socket or process.
        logger.warn({
          component: "app-core",
          event: "asr.stop-failed",
          error: error instanceof Error ? error.message : String(error),
        })
      })
      await wsServer.close()
      await rundownStore?.flush?.()
      logger.info({ component: "app-core", event: "stopped" })
    },
  }
}
