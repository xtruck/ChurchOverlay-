import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, powerMonitor, safeStorage, screen, shell, nativeTheme } from "electron"
import { validateCustomBibleApiUrl } from "./custom-bible-url"
import { dashboardQueryFor, windowOptionsFor, windowsChromeFor } from "./windows-chrome"
import { randomBytes } from "node:crypto"
import { cpus, networkInterfaces, release, totalmem } from "node:os"
import { join } from "node:path"
import { mkdir, readFile, stat, writeFile } from "node:fs/promises"
import { startAppCore, type AppCoreHandle } from "../../server/core/app-core"
import type { SessionEntry } from "../../server/core/session-recorder"
import { buildServiceHealthReport } from "../../server/core/service-health"
import { StaticServer } from "../../server/http/static-server"
import { RegexDetector } from "../../server/detector/regex-detector"
import { GLOSSARY } from "../../server/glossary/glossary"
import { KnownValidVerseIndex } from "../../server/verse/known-valid-verse-index"
import { FreeApiSource } from "../../server/verse/free-api-source"
import { GetBibleVerseSource } from "../../server/verse/get-bible-verse-source"
import { LocalizedVerseSource } from "../../server/verse/localized-verse-source"
import { loadOfflineBibleData, OfflineVerseSource, type OfflineBibleData } from "../../server/verse/offline-verse-source"
import { QuoteMatcher, type QuoteMatch } from "../../server/detector/quote-matcher"
import { ReadingModeTracker } from "../../server/detector/reading-mode"
import { OfflineVectorProposer, type VectorProposal } from "../../server/detector/offline-vector-proposer"
import { BibleSearchIndex } from "../../server/verse/bible-search-index"
import { CustomBibleStore } from "../../server/verse/custom-bible-source"
import { MAX_BIBLE_IMPORT_BYTES } from "../../server/verse/bible-importer"
import { normalizeChurchGlossary } from "../../server/asr/church-glossary"
import { runPreServiceHealthCheck } from "../../server/core/health-check"
import { ExternalControlServer, DEFAULT_CONTROL_HTTP_PORT, DEFAULT_OSC_PORT } from "../../server/control/external-control"
import { exportSanitizedLogs } from "../../../packages/shared/log-export"
import { renderQrSvg } from "../../../packages/shared/qr-svg"
import { ALLOWED_RELEASE_URL_PREFIX, checkForUpdates } from "./update-checker"
import { defaultDisplayModeForUiLanguage, defaultUiLanguageForLocale } from "./locale-defaults"
import { createLazyBibleWordSearch } from "../../server/verse/bible-word-search"
import { OfflineFallbackVerseSource } from "../../server/verse/offline-fallback-verse-source"
import { GroqProvider } from "../../server/asr/groq-provider"
import { DeepgramProvider } from "../../server/asr/deepgram-provider"
import { CallBudget } from "../../server/ai/claude-client"
import { AI_PROVIDERS, aiProviderReady, createTextCompleter, selectedAiProvider, type AiProvider } from "../../server/ai/ai-provider"
import type { GuardedTextCompleter } from "../../server/ai/guarded-text-completer"
import { normalizeAnthropicKeyInput, normalizeGroqKeyInput } from "../../server/ai/ai-key"
import { ServiceExtrasGenerator, buildServiceNotesMarkdown, type ServiceExtras } from "../../server/ai/service-extras"
import { buildOfflineServiceSheet } from "../../server/ai/offline-service-sheet"
import { isAiFeature, type AiFeature, type AiFeatureFlags } from "../../server/ai/ai-features"
import { FailoverAsrProvider } from "../../server/asr/failover-provider"
import { ASR_STRATEGIES, asrChain, canStartTranscription, deepgramLanguageFor, isKeylessConfig, planAsr, type AsrProviderId, type AsrStrategy } from "../../server/asr/asr-strategy"
import { LocalWhisperProvider } from "../../server/asr/local-whisper-provider"
import { WhisperServerProcess, localEngineThreads, watchSystemResume } from "../../server/asr/local-whisper-server"
import { LocalAsrInstaller, LOCAL_MODELS, type LocalAsrInstallState, type LocalModelId } from "./local-asr-installer"
import { FasterWhisperInstaller, type FasterWhisperInstallState } from "./faster-whisper-installer"
import { ParakeetInstaller, type ParakeetInstallState } from "./parakeet-installer"
import { PARAKEET_DOWNLOAD_MB } from "./parakeet-manifest"
import { resolveLocalEngine, type ResolvedLocalEngine } from "./local-engine-defaults"
import { spawnUtilityProcess } from "./utility-process-spawn"
import { SermonNotesGenerator } from "../../server/ai/sermon-notes-generator"
import { buildServiceSummaryInput, SERVICE_SUMMARY_SYSTEM_PROMPT } from "../../server/ai/service-summary"
import {
  buildSummaryPrintHtml,
  extractSermonPrepTextFromDocx,
  MAX_DOCX_COMPRESSED_BYTES,
  MAX_SUMMARY_PRINT_CHARS,
} from "../../server/ai/summary-document"
import { MediaImportError, MediaLibrary, isTitleErrorCode } from "../../server/media/media-library"
import { SessionHistoryStore } from "../../server/core/session-history-store"
import { RundownStore } from "../../server/core/rundown-store"
import {
  ConfigStore,
  DISPLAY_MODES,
  UI_LANGUAGES,
  VERSE_CONFIRMATION_MODES,
  FRENCH_TRANSLATIONS,
  OVERLAY_TEMPLATES,
  type AppConfig,
  type UiLanguage,
} from "./config-store"
import type { DisplayMode, MediaCueKind, VerseConfirmationMode, VerseLayout, VerseSource } from "../../../packages/contracts"
import { SerialQueue } from "./serial-queue"
import { checkDroppedPath, inferMediaKind, deriveTitleFromFilename } from "./media-import"
import { isAllowedNavigation, isExternalHttpsUrl } from "./navigation-guard"
import { Logger, scrubSecrets } from "../../../packages/shared/logger"
import { generateUlid } from "../../../packages/shared/ulid"
import { createLogSink, LogRing, RotatingLogFile } from "./log-file"
import {
  awaitWithTimeout,
  describeError,
  installProcessGuards,
  isBenignRendererExit,
  isIgnorableLoadFailure,
  NoticeBoard,
  ReloadBudget,
  startupDialogText,
} from "./resilience"
import { NDIOutput, type PaintSource } from "./ndi-output"
import { createNdiWindow } from "./ndi-window"
import { DEFAULT_OBS_PORT, isValidObsPort, ObsControl, type ObsControlConfig } from "./obs-control"
import { closePromptCopy, shouldPromptBeforeClose } from "./close-guard"
import { buildHallScreenUrl, pickHallDisplay, type HallDisplayInfo, type HallScreenStatus } from "./hall-screen"
import { PALETTES } from "../../server/overlay/palettes"
import { BRAND_NAME_SIZE, BRAND_SCALE, BRAND_TEXT_MAX } from "../../server/overlay/overlay-style"
import { OVERLAY_BACKGROUNDS, OVERLAY_BRAND_FONTS, OVERLAY_CARD_DESIGNS, OVERLAY_PALETTE_GROUPS, OVERLAY_TRANSITIONS } from "../../../packages/contracts/overlay-style"
import { OverlayStyleController } from "./overlay-style-controller"
import { TranscriptionPolicy } from "../../server/asr/noise-mode"
import { LogoRejectedError, type DecodedLogo } from "./brand-logo"
import { getAudioProfileSettings, type AudioProfile } from "../../server/audio/audio-profile"
import { SilenceGate } from "../../server/audio/silence-gate"
import { AdaptiveGain } from "../../server/audio/adaptive-gain"

/**
 * Electron main process entry point (ARCHITECTURE.md section 6.1). Owns
 * application lifecycle, window management, secure configuration, and
 * starting/stopping the local server — and, per section 6.1's own
 * explicit boundary, contains NO verse-detection or pipeline business
 * logic itself. All of that lives in AppCore, constructed with real
 * providers and handed a real WS server here.
 */

const WS_PORT = 8787
const OVERLAY_HTTP_PORT = 8788
const REMOTE_HTTP_PORT = 8789

// This compiled file lives at dist/apps/desktop/main/index.js (tsconfig's
// rootDir/outDir mirror the source tree exactly). The renderer HTML/JS and
// the overlay's static assets are plain files tsc never compiles or
// copies — they only exist under the repo root, not under dist/ — so
// paths into them must climb out of dist/apps/desktop/main entirely
// (4 levels) rather than just up within it, the same gap that had to be
// fixed for scripts/dev-preview.ts and scripts/dry-run.ts (each 2 levels
// under dist/, not 3).
const REPO_ROOT = join(__dirname, "..", "..", "..", "..")

// B1: every log line goes to stdout (as before), an in-memory ring (last 500
// lines, included in the diagnostics export) and a bounded rotating file in
// userData/logs. A failure to write the file is counted, never thrown.
const LOG_DIR = join(app.getPath("userData"), "logs")
const logRing = new LogRing()
const logSink = (() => {
  try {
    return createLogSink(new RotatingLogFile({ dir: LOG_DIR }), logRing)
  } catch {
    // Cannot even build the file sink (should not happen): stdout + ring only.
    return null
  }
})()
// A closed stdout pipe raises an async 'error' event; unhandled it would reach
// the uncaughtException handler below on every log line.
process.stdout?.on?.("error", () => {})

// ARCHITECTURE.md section 142.3: bounded in-memory ring buffer of structured
// JSONL logs so operators can export time-range-filtered, secret-scrubbed logs.
const MAX_RECENT_LOG_LINES = 5000
const recentLogLines: string[] = []
const baseLogWrite =
  logSink?.write ??
  ((line: string) => {
    try {
      console.log(line)
    } catch {
      // stdout unavailable: the ring below still keeps the line.
    }
    logRing.push(line)
  })
const logger = new Logger({
  minLevel: "info",
  write: (line: string) => {
    recentLogLines.push(line)
    if (recentLogLines.length > MAX_RECENT_LOG_LINES) {
      recentLogLines.splice(0, recentLogLines.length - MAX_RECENT_LOG_LINES)
    }
    baseLogWrite(line)
  },
})

let customBibleStore: CustomBibleStore | null = null
let externalControlServer: ExternalControlServer | null = null
let sharedBibleSearch: { readonly data: OfflineBibleData; readonly index: BibleSearchIndex } | null = null
let bibleSearchBuildPending = false
let sharedVectorProposer: { readonly data: OfflineBibleData; readonly proposer: OfflineVectorProposer } | null = null
let vectorProposerBuildPending = false

function getCustomBibleStore(): CustomBibleStore {
  if (!customBibleStore) {
    customBibleStore = new CustomBibleStore(join(app.getPath("userData"), "bibles"))
  }
  return customBibleStore
}

function warmBibleSearchIndex(data: OfflineBibleData): void {
  if (sharedBibleSearch?.data === data || bibleSearchBuildPending) return
  bibleSearchBuildPending = true
  setTimeout(() => {
    BibleSearchIndex.buildAsync(data)
      .then((index) => {
        sharedBibleSearch = { data, index }
        logger.info({ component: "main", event: "bible-search.ready", metadata: { verses: index.size } })
      })
      .catch((err: unknown) => {
        logger.error({ component: "main", event: "bible-search.failed", error: err instanceof Error ? err.message : String(err) })
      })
      .finally(() => {
        bibleSearchBuildPending = false
      })
  }, 50)
}

function lazyOfflineVectorProposer(data: OfflineBibleData): { propose(text: string): VectorProposal | null } {
  if (sharedVectorProposer?.data !== data && !vectorProposerBuildPending) {
    vectorProposerBuildPending = true
    setTimeout(() => {
      OfflineVectorProposer.buildAsync(data)
        .then((proposer) => {
          sharedVectorProposer = { data, proposer }
          logger.info({ component: "main", event: "offline-vector.ready" })
        })
        .catch((err: unknown) => {
          logger.error({ component: "main", event: "offline-vector.failed", error: err instanceof Error ? err.message : String(err) })
        })
        .finally(() => {
          vectorProposerBuildPending = false
        })
    }, 100)
  }
  return { propose: (text) => (sharedVectorProposer?.data === data ? sharedVectorProposer.proposer.propose(text) : null) }
}

async function syncExternalControlServer(config: AppConfig): Promise<void> {
  if (externalControlServer) {
    await externalControlServer.stop().catch(() => {})
    externalControlServer = null
  }
  if (!config.externalControlEnabled || !appCoreHandle || !currentTokens) return
  const srv = new ExternalControlServer({
    oscPort: config.externalControlOscPort ?? DEFAULT_OSC_PORT,
    httpPort: config.externalControlHttpPort ?? DEFAULT_CONTROL_HTTP_PORT,
    token: currentTokens.operatorToken,
    handlers: appCoreHandle.externalControlHandlers,
    onError: (err) => logger.warn({ component: "external-control", event: "error", error: scrubSecrets(err.message) }),
  })
  try {
    await srv.start()
    externalControlServer = srv
    logger.info({
      component: "external-control",
      event: "started",
      metadata: { oscPort: srv.oscPort, httpPort: srv.httpPort },
    })
  } catch (err) {
    logger.error({
      component: "external-control",
      event: "start-failed",
      error: err instanceof Error ? err.message : String(err),
    })
  }
}

let appCoreHandle: AppCoreHandle | null = null
let staticServer: StaticServer | null = null
let remoteStaticServer: StaticServer | null = null
let dashboardWindow: BrowserWindow | null = null
let forceQuitConfirmed = false
let currentTokens: { operatorToken: string; viewerToken: string } | null = null
let configStore: ConfigStore | null = null
let mediaLibrary: MediaLibrary | null = null
let sessionHistoryStore: SessionHistoryStore | null = null
let rundownStore: RundownStore | null = null
let localizedVerseSource: LocalizedVerseSource | null = null
let asrProvider: GroqProvider | DeepgramProvider | LocalWhisperProvider | FailoverAsrProvider | null = null
// One strictness switch (normal | noisy | tongues) shared by every ASR provider and AppCore; seeded from the saved config at each service start.
const transcriptionPolicy = new TranscriptionPolicy()
// The concrete providers behind asrProvider, kept so each gets the language
// code its own API expects (Whisper auto-detects when given none; Deepgram
// does not and would fall back to English).
let groqAsr: GroqProvider | null = null
let deepgramAsr: DeepgramProvider | null = null
let localAsr: LocalWhisperProvider | null = null
let localWhisperServer: WhisperServerProcess | null = null
// SF-22: set when the engine's automatic restarts are exhausted; the dashboard must stop advertising the backup.
let localEngineAbandoned = false
function markLocalEngineAbandoned(info: { attempts: number }): void {
  localEngineAbandoned = true
  logger.error({ component: "main", event: "local-whisper.backup-lost", metadata: { attempts: info.attempts } })
}
let localAsrInstaller: LocalAsrInstaller | null = null
let fasterWhisperInstaller: FasterWhisperInstaller | null = null
let parakeetInstaller: ParakeetInstaller | null = null
let bundledParakeetInstaller: ParakeetInstaller | null = null
/** Section 165: what the last service start used, defaults applied (for the dashboard). */
let resolvedLocalEngine: ResolvedLocalEngine | null = null

type LocalEngine = "whisper.cpp" | "faster-whisper" | "parakeet"

function setAsrLanguage(mode: DisplayMode): void {
  groqAsr?.setLanguage(whisperLanguageFor(mode))
  deepgramAsr?.setLanguage(deepgramLanguageFor(mode))
  localAsr?.setLanguage(whisperLanguageFor(mode))
}
let currentRemoteUrl: string | null = null
let currentOverlayUrl: string | null = null
let currentAllowPhoneRemote = false
let currentVerseConfirmationMode: VerseConfirmationMode = "auto"
let currentEnableSermonNotes = false
// ARCHITECTURE.md sections 123-125: live state of the optional AI features (default OFF).
let currentAiFeatures: AiFeatureFlags = { transcriptCleanup: false, semanticDetection: false, sermonCopilot: false }
// The running AI completer (undefined while no provider/key is ready): used by the operator's "test connection".
let currentAiCompleter: GuardedTextCompleter | undefined
const AI_CONFIG_KEY = {
  transcriptCleanup: "aiTranscriptCleanup",
  semanticDetection: "aiSemanticDetection",
  sermonCopilot: "aiSermonCopilot",
} as const satisfies Record<AiFeature, keyof AppConfig>
function aiFeaturesFromConfig(config: AppConfig): AiFeatureFlags {
  return {
    transcriptCleanup: config.aiTranscriptCleanup ?? false,
    semanticDetection: config.aiSemanticDetection ?? false,
    sermonCopilot: config.aiSermonCopilot ?? false,
  }
}
let currentVerseLayout: VerseLayout = "fullscreen"
let currentFrenchTranslation = "ls1910"
let currentOverlayTemplate = "classic"
let ndiWindow: BrowserWindow | null = null
let ndiOutput: NDIOutput | null = null
let hallScreenWindow: BrowserWindow | null = null
let hallScreenDisplayId: number | null = null
let obsControl: ObsControl | null = null
const logNdi = (event: string, error?: string): void => logger.error({ component: "ndi", event, error })

function obsConfigFromAppConfig(config: AppConfig): ObsControlConfig {
  return {
    enabled: config.obsEnabled ?? false,
    port: config.obsPort ?? DEFAULT_OBS_PORT,
    password: config.obsPassword ?? "",
    sceneFollowEnabled: config.obsSceneFollowEnabled ?? false,
    verseScene: config.obsVerseScene ?? "",
    normalScene: config.obsNormalScene ?? "",
  }
}

function getObsControl(): ObsControl {
  if (!obsControl) {
    obsControl = new ObsControl({ logger })
  }
  return obsControl
}

function listHallDisplays(): HallDisplayInfo[] {
  const primaryId = screen.getPrimaryDisplay().id
  return screen.getAllDisplays().map((d, index) => ({
    id: d.id,
    label: d.label || `Display ${index + 1}`,
    width: d.bounds.width,
    height: d.bounds.height,
    x: d.bounds.x,
    y: d.bounds.y,
    primary: d.id === primaryId,
  }))
}

function getHallScreenStatus(): HallScreenStatus {
  const displays = listHallDisplays()
  const active = Boolean(hallScreenWindow && !hallScreenWindow.isDestroyed())
  return {
    active,
    displayId: active ? hallScreenDisplayId : (pickHallDisplay(displays)?.id ?? null),
    displays,
    hallUrl: currentOverlayUrl ? buildHallScreenUrl(currentOverlayUrl) : null,
  }
}

function closeHallScreenWindow(): void {
  if (hallScreenWindow && !hallScreenWindow.isDestroyed()) {
    hallScreenWindow.destroy()
  }
  hallScreenWindow = null
  hallScreenDisplayId = null
}

let activeConfig: AppConfig | null = null

/**
 * ARCHITECTURE.md section 110: live overlay style. Constructed lazily (needs
 * app.getPath, which is only valid after ready) and reads the CURRENT AppCore
 * on every call, so it survives a services restart without being rebuilt.
 */
let overlayStyleController: OverlayStyleController | null = null
function getOverlayStyleController(): OverlayStyleController {
  if (!overlayStyleController) {
    overlayStyleController = new OverlayStyleController({
      getCore: () => appCoreHandle,
      logoPath: join(app.getPath("userData"), "brand", "logo.png"),
      decodeLogo: (bytes) => {
        const image = nativeImage.createFromBuffer(bytes)
        if (image.isEmpty()) return null
        const { width, height } = image.getSize()
        const decoded: DecodedLogo = {
          width,
          height,
          toPng: (maxWidth) =>
            (width > maxWidth ? image.resize({ width: maxWidth, quality: "best" }) : image).toPNG(),
        }
        return decoded
      },
      persist: async (overlayStyle) => {
        await persistConfig((existing) => ({ ...existing, overlayStyle }))
      },
      log: (event, error) => logger.error({ component: "overlay-style", event, error }),
    })
  }
  return overlayStyleController
}
// ARCHITECTURE.md section 74 (production audit): the operator-picked file
// path, held here between the native file-picker dialog and the
// renderer's title confirmation step, so the actual import still happens
// entirely in the main process — the renderer never receives the raw
// filesystem path, only the derived suggested title (section 60.4's
// "never a raw path past this handler" boundary, unchanged).
let pendingMediaImport: { filePath: string; kind: MediaCueKind } | null = null

function generateToken(): string {
  return randomBytes(24).toString("hex")
}

/**
 * S-04: which token(s) a rotate-token IPC call rotates. "both" is the
 * full revocation path (every WS client everywhere must re-authenticate).
 */
type TokenKind = "operator" | "viewer" | "both"

function isTokenKind(value: unknown): value is TokenKind {
  return value === "operator" || value === "viewer" || value === "both"
}

/**
 * Rebuilds the two token-bearing URLs from the LIVE tokens without
 * restarting any server (S-04 rotation). Both builders are the exact
 * startServicesNow ones, so the dashboard never shows a stale link after
 * a rotation. remoteUrl stays null on loopback-only installs.
 */
function rebuildTokenUrls(): { overlayUrl: string | null; remoteUrl: string | null } {
  if (!appCoreHandle || !staticServer || !currentTokens) return { overlayUrl: null, remoteUrl: null }
  const overlayUrl =
    `http://127.0.0.1:${staticServer.port}/index.html` +
    `?wsPort=${appCoreHandle.wsServer.port}#token=${currentTokens.viewerToken}`
  let remoteUrl: string | null = null
  if (currentAllowPhoneRemote && remoteStaticServer) {
    const lanIp = getLanIpAddress()
    if (lanIp) {
      remoteUrl =
        `http://${lanIp}:${remoteStaticServer.port}/index.html` +
        `?wsPort=${appCoreHandle.wsServer.port}#token=${currentTokens.operatorToken}`
    }
  }
  return { overlayUrl, remoteUrl }
}

/**
 * ARCHITECTURE.md section 65.6: the address a phone on the same WiFi
 * would use to reach this machine — the first non-internal IPv4 address
 * Node reports. Returns null if none is found (e.g. no network adapter
 * up at all), in which case the remote feature has nothing reachable to
 * offer even though the operator opted in.
 */
function getLanIpAddress(): string | null {
  const interfaces = networkInterfaces()
  for (const entries of Object.values(interfaces)) {
    for (const entry of entries ?? []) {
      if (entry.family === "IPv4" && !entry.internal) return entry.address
    }
  }
  return null
}

/**
 * ARCHITECTURE.md section 81: maps the display/translation mode to a
 * Whisper language hint. "bilingual" deliberately has no single correct
 * hint (a genuinely mixed-language service), so it stays undefined —
 * Whisper's own per-chunk auto-detection is the least-wrong option there.
 */
function whisperLanguageFor(mode: DisplayMode): string | undefined {
  if (mode === "french") return "fr"
  if (mode === "english") return "en"
  return undefined
}

/**
 * Indexing the 31k LSG verses takes ~0.5 s: done off the startup path, on
 * the next macrotask, in ~15 ms time slices (QuoteMatcher.buildAsync), so the
 * dashboard appears first and audio/WS are never stalled. Until it is ready,
 * match() simply finds nothing — quote suggestions are a bonus, never a
 * dependency of the live pipeline.
 */
function lazyQuoteMatcher(data: OfflineBibleData): { match(text: string): QuoteMatch | null } {
  // The index is built once per process and reused across service restarts
  // (ASR strategy, local ASR, branding): each rebuild blocked the main
  // process for ~0.65 s, stalling audio, WS and the dashboard mid-service.
  if (sharedQuoteMatcher?.data !== data && !quoteMatcherBuildPending) {
    quoteMatcherBuildPending = true
    setTimeout(() => {
      const startedAt = performance.now()
      QuoteMatcher.buildAsync(data)
        .then((matcher) => {
          sharedQuoteMatcher = { data, matcher }
          logger.info({
            component: "main",
            event: "quote-matcher.ready",
            durationMs: Math.round(performance.now() - startedAt),
            metadata: { verses: matcher.size },
          })
        })
        .catch((err: unknown) => {
          logger.error({ component: "main", event: "quote-matcher.failed", error: err instanceof Error ? err.message : String(err) })
        })
        .finally(() => {
          quoteMatcherBuildPending = false
        })
    }, 0)
  }
  return { match: (text) => (sharedQuoteMatcher?.data === data ? sharedQuoteMatcher.matcher.match(text) : null) }
}

let sharedQuoteMatcher: { readonly data: OfflineBibleData; readonly matcher: QuoteMatcher } | null = null
let quoteMatcherBuildPending = false

/**
 * The bundled Bible is immutable for the life of the process: parse it once
 * and share it across service restarts. A failed load is not cached, so the
 * next restart retries.
 */
let offlineBibleDataPromise: Promise<OfflineBibleData> | null = null
function getOfflineBibleData(): Promise<OfflineBibleData> {
  if (!offlineBibleDataPromise) {
    offlineBibleDataPromise = loadOfflineBibleData().catch((err: unknown) => {
      offlineBibleDataPromise = null
      throw err
    })
  }
  return offlineBibleDataPromise
}

/**
 * ARCHITECTURE.md section 107 — shared by startServices() (at launch/setup)
 * and set-french-translation (a live switch) so the two never drift: the
 * bundled offline fallback (ARCHITECTURE.md section 77) is Louis Segond
 * 1910-specific data, so it only ever wraps the "ls1910" source. Any other
 * translation (currently just "darby") is live-API-only — a real,
 * documented limitation (AGENTS.md section 46: an honest gap, not a silent
 * one), surfaced the same way section 77's own "degrades to the plain live
 * source" comment already documents for when the bundle itself fails to
 * load.
 */
async function buildFrenchSource(translation: string): Promise<VerseSource> {
  if (translation !== "ls1910") return new GetBibleVerseSource(undefined, translation)
  try {
    const offlineData = await getOfflineBibleData()
    return new OfflineFallbackVerseSource({
      primary: new GetBibleVerseSource(undefined, "ls1910"),
      offline: new OfflineVerseSource(offlineData),
      logger,
    })
  } catch (err) {
    logger.error({
      component: "main",
      event: "offline-bible-data.load-failed",
      error: err instanceof Error ? err.message : String(err),
    })
    return new GetBibleVerseSource(undefined, "ls1910")
  }
}

function getConfigStore(): ConfigStore {
  if (!configStore) {
    throw new Error("configStore accessed before initialization")
  }
  return configStore
}

/**
 * Starts AppCore + StaticServer for a config that already has a Groq key
 * — called either at launch (if a key was already saved from a previous
 * run) or once the operator finishes the setup screen for the first time.
 */
type StartedServices = {
  port: number
  token: string
  remoteUrl: string | null
  allowPhoneRemote: boolean
  overlayUrl: string
  ndi: ReturnType<NDIOutput["getStatus"]>
  organizationName?: string
  accentColor?: string
  frenchTranslation: string
  overlayTemplate: string
}

/**
 * startServices/shutdown run one at a time (audit TS-07): two overlapping settings changes used to
 * run two start-ups concurrently, double-shut-down and fight over port 8787. Code already INSIDE a
 * lifecycle step must call startServicesNow/shutdownNow, never these (it would wait on itself).
 */
const serviceLifecycle = new SerialQueue()
function startServices(config: AppConfig): Promise<StartedServices> {
  return serviceLifecycle.run(() => startServicesNow(config))
}
function shutdown(): Promise<void> {
  return serviceLifecycle.run(() => shutdownNow())
}

async function startServicesNow(config: AppConfig): Promise<StartedServices> {
  if (appCoreHandle && activeConfig && sameServiceConfig(activeConfig, config) && currentTokens && currentOverlayUrl) {
    return {
      port: appCoreHandle.wsServer.port,
      token: currentTokens.operatorToken,
      remoteUrl: currentRemoteUrl,
      allowPhoneRemote: currentAllowPhoneRemote,
      overlayUrl: currentOverlayUrl,
      ndi: ndiOutput?.getStatus() ?? { state: "disabled" as const },
      organizationName: config.organizationName,
      accentColor: config.accentColor,
      frenchTranslation: currentFrenchTranslation,
      overlayTemplate: currentOverlayTemplate,
    }
  }
  // Setup can be submitted again after a partial startup failure. Tear down
  // any previous listeners first so a retry never inherits 8787/8788.
  if (appCoreHandle || staticServer || remoteStaticServer || ndiOutput) {
    await shutdownNow()
  }
  currentTokens = { operatorToken: config.operatorToken, viewerToken: config.viewerToken }
  // ARCHITECTURE.md section 77: a live-API outage (the venue's own
  // internet, or the API itself) no longer means the French source stops
  // resolving verses at all — a bundled, always-available offline Bible
  // backs it up. Degrades to the plain live source, unwrapped, if the
  // bundled data somehow fails to load (a real packaging bug worth
  // logging loudly, but not worth failing the entire app over — the live
  // source alone is exactly what shipped before this feature existed).
  // quoteSource (post-service quote-matching, ARCHITECTURE.md section 65.8)
  // always wants the bundled LSG data regardless of which French
  // translation is actively displayed — a separate, unrelated consumer of
  // the same file buildFrenchSource() also reads for its own offline
  // fallback.
  let quoteSource: OfflineBibleData | null = null
  try {
    quoteSource = await getOfflineBibleData()
  } catch (err) {
    // buildFrenchSource() only logs when the French translation is ls1910, so
    // log here too: otherwise a Darby install silently loses quote matching.
    // quoteSource stays null (section 65.8 treats a missing quoteMatcher as an
    // optional capability).
    logger.error({
      component: "main",
      event: "offline-bible-data.quote-source-failed",
      error: err instanceof Error ? err.message : String(err),
    })
  }
  const frenchTranslation = config.frenchTranslation ?? "ls1910"
  const frenchSource = await buildFrenchSource(frenchTranslation)
  localizedVerseSource = new LocalizedVerseSource(
    new FreeApiSource(undefined, storedCustomBibleUrl(config.customBibleApiUrl)),
    frenchSource,
    config.displayMode,
    logger,
    frenchTranslation
  )

  // ARCHITECTURE.md section 65.6: opt-in, off by default — binding to
  // 0.0.0.0 (reachable from the local network) only ever happens when the
  // operator explicitly enabled the phone remote. Otherwise this stays
  // undefined, so ChurchOverlayWsServer keeps its existing 127.0.0.1-only
  // default (section 24) exactly as before this feature existed.
  const wsHost = config.allowPhoneRemote ? "0.0.0.0" : undefined

  transcriptionPolicy.set(config.noiseMode ?? "normal")
  const plan = planAsr({
    groqApiKey: config.groqApiKey,
    deepgramApiKey: config.deepgramApiKey,
    preferred: config.asrStrategy,
  })
  groqAsr = config.groqApiKey
    ? new GroqProvider({
        apiKey: config.groqApiKey,
        logger,
        chunkDurationMs: getAudioProfileSettings(config.audioProfile).chunkDurationMs,
        language: whisperLanguageFor(config.displayMode),
        policy: transcriptionPolicy,
      })
    : null
  deepgramAsr = config.deepgramApiKey
    ? new DeepgramProvider({
        apiKey: config.deepgramApiKey,
        language: deepgramLanguageFor(config.displayMode),
        logger,
        policy: transcriptionPolicy,
      })
    : null
  // Offline last resort, only when the operator enabled it AND the engine
  // is actually installed — never a surprise download at service start.
  // Section 165: the installer ships Parakeet; an unset choice uses it on a PC with room for it.
  const resolvedLocal = await resolveLocalEngineForStart(config)
  const localModel: LocalModelId = resolvedLocal.model
  const localEngine: LocalEngine = resolvedLocal.engine
  // Section 139. When the engine carries every sentence it is limited to half the
  // logical cores so OBS, NDI and the dashboard keep the rest (measured, section 139).
  const offlineFirst = config.asrStrategy === "offline-first"
  const localThreads = localEngineThreads(cpus().length)
  const localStatus = resolvedLocal.enabled ? await getLocalEngineStatus(localEngine, localModel) : null
  resolvedLocalEngine = resolvedLocal
  await localWhisperServer?.stop()
  localWhisperServer = null
  localAsr = null
  localEngineAbandoned = false
  if (localStatus?.state === "ready") {
    localWhisperServer =
      "modulesDir" in localStatus
        ? new WhisperServerProcess({
            // Section 161: Parakeet runs in an Electron utility process (the RunAsNode fuse stays off).
            serverPath: join(__dirname, "..", "..", "server", "asr", "parakeet-sidecar.js"),
            modelPath: localStatus.modelDir,
            buildArgs: (port, threads) => ["--modules-dir", localStatus.modulesDir, "--model-dir", localStatus.modelDir, "--port", String(port), "--threads", String(threads)],
            spawnImpl: spawnUtilityProcess as unknown as typeof import("node:child_process").spawn,
            // Loading 650 MB of model and a warm-up decode; antivirus scans make the first start slower.
            readyTimeoutMs: 120_000,
            logger,
            threads: localThreads,
            onRestartAbandoned: markLocalEngineAbandoned,
          })
        : "pythonPath" in localStatus
        ? new WhisperServerProcess({
            serverPath: localStatus.pythonPath,
            modelPath: localStatus.modelDir,
            buildArgs: (port, threads) => [localStatus.sidecarPath, "--model-dir", localStatus.modelDir, "--port", String(port), "--threads", String(threads)],
            // First start imports numpy/ctranslate2 and runs a warm-up inference; antivirus scans make it slower.
            readyTimeoutMs: 180_000,
            logger,
            threads: localThreads,
            onRestartAbandoned: markLocalEngineAbandoned,
          })
        : new WhisperServerProcess({ serverPath: localStatus.serverPath, modelPath: localStatus.modelPath, logger, threads: localThreads, onRestartAbandoned: markLocalEngineAbandoned })
    localAsr = new LocalWhisperProvider({ server: localWhisperServer, language: whisperLanguageFor(config.displayMode), logger, policy: transcriptionPolicy })
    // Warm up now, in the background: loading the model takes seconds, and
    // the moment the internet drops is exactly when there are none to spare.
    localWhisperServer.ensureStarted().catch((err) => {
      logger.error({ component: "main", event: "local-whisper.warmup-failed", error: err instanceof Error ? err.message : String(err) })
    })
  }
  // Section 139: offline-first is opt-in and only takes effect while the local
  // engine is ready. When it is selected but not ready the chain stays cloud-first,
  // and that is reported (log here, note in the dashboard), never silent (AGENTS.md 46).
  if (offlineFirst && localAsr === null) {
    logger.warn({
      component: "main",
      event: "asr.offline-first-unavailable",
      metadata: { reason: localStatus?.state ?? "local engine not enabled" },
    })
  }
  const chain = asrChain(plan, localAsr !== null, offlineFirst)
  // Section 166: a keyless install has nothing to fall back on when the offline engine is not ready.
  if (chain.length === 0) throw new Error(NO_TRANSCRIPTION_ENGINE_MESSAGE)
  // SF-19: nothing can take over after Deepgram when it is the last link: let it reopen its own socket.
  deepgramAsr?.setReconnectOnClose(chain[chain.length - 1] === "deepgram")
  const providers: Record<AsrProviderId, GroqProvider | DeepgramProvider | LocalWhisperProvider | null> = {
    groq: groqAsr,
    deepgram: deepgramAsr,
    local: localAsr,
  }
  const labels: Record<AsrProviderId, string> = { groq: "Groq", deepgram: "Deepgram", local: "Whisper local" }
  // Build from the end: each link wraps "itself → everything after it".
  let composed: GroqProvider | DeepgramProvider | LocalWhisperProvider | FailoverAsrProvider = providers[chain[chain.length - 1] as AsrProviderId]!
  for (let i = chain.length - 2; i >= 0; i--) {
    const id = chain[i] as AsrProviderId
    composed = new FailoverAsrProvider({
      primary: providers[id]!,
      secondary: composed,
      logger,
      // A streaming socket either works or it doesn't: fail over on any
      // error. A batch provider only after sustained 429s or sustained
      // network errors (GroqProvider signals both the same way).
      // The local engine is only ever a primary in offline-first mode (it is the
      // last link otherwise); like a streaming socket it either works or it doesn't.
      trigger: id === "deepgram" || id === "local" ? "primary-error" : "sustained-rate-limit",
      secondaryLabel: labels[chain[i + 1] as AsrProviderId],
      // Streaming primary only: come back to Deepgram on our own after a
      // hiccup (ARCHITECTURE.md section 115). Groq's sustained-429 failover
      // stays operator-controlled (section 86).
      ...(id === "deepgram" || id === "local"
        ? {
            autoReturn: {
              onAttempt: (result) =>
                logger.info({
                  component: "main",
                  event: result.ok ? "asr.auto-return.ok" : "asr.auto-return.failed",
                  metadata: { nextDelayMs: result.nextDelayMs, reason: result.error ? scrubSecrets(result.error.message) : undefined },
                }),
            },
          }
        : {}),
    })
  }
  asrProvider = composed
  if (config.churchGlossary && config.churchGlossary.length > 0) {
    groqAsr?.setGlossaryTerms(config.churchGlossary)
    deepgramAsr?.setGlossaryTerms(config.churchGlossary)
  }
  if (quoteSource) warmBibleSearchIndex(quoteSource)
  logger.info({ component: "main", event: "asr.plan", metadata: { ...plan, chain } })

  appCoreHandle = await startAppCore({
    asr: asrProvider!,
    detector: new RegexDetector(),
    index: new KnownValidVerseIndex(),
    source: localizedVerseSource,
    logger,
    ...(quoteSource ? { quoteMatcher: lazyQuoteMatcher(quoteSource) } : {}),
    ...(quoteSource ? { readingModeTracker: new ReadingModeTracker(quoteSource) } : {}),
    readingModeEnabled: config.readingModeEnabled ?? false,
    readingModeAutoShow: config.readingModeAutoShow ?? false,
    ...(quoteSource ? { offlineVectorProposer: lazyOfflineVectorProposer(quoteSource) } : {}),
    offlineVectorEnabled: config.offlineVectorEnabled ?? false,
    ...(quoteSource
      ? {
          bibleWordSearch: createLazyBibleWordSearch(
            quoteSource,
            (info) => logger.info({ component: "main", event: "bible-word-search.ready", durationMs: info.durationMs, metadata: { verses: info.verses } }),
            (err) => logger.error({ component: "main", event: "bible-word-search.failed", error: err instanceof Error ? err.message : String(err) })
          ),
        }
      : {}),
    // robust: speech-band level + adaptive noise floor, so a loud service does not flood the cloud ASR with room noise.
    silenceGate: new SilenceGate({ threshold: getAudioProfileSettings(config.audioProfile).silenceThreshold, robust: true }),
    adaptiveGain: new AdaptiveGain({ enabled: config.autoGain ?? true }),
    transcriptionPolicy,
    ...(config.mediaAudioRouting === undefined ? {} : { mediaAudioRouting: config.mediaAudioRouting }),
    onMediaAudioRoutingChanged: (routing) => {
      if (activeConfig) activeConfig = { ...activeConfig, mediaAudioRouting: routing }
      getConfigStore()
        .update((existing) => ({ ...existing, mediaAudioRouting: routing }))
        .catch((err) => {
          logger.error({
            component: "main",
            event: "media-audio-routing-persist-failed",
            error: err instanceof Error ? err.message : String(err),
          })
        })
    },
    onNoiseModeChanged: (mode) => {
      if (activeConfig) activeConfig = { ...activeConfig, noiseMode: mode }
      getConfigStore()
        .update((existing) => ({ ...existing, noiseMode: mode }))
        .catch((err) => {
          logger.error({
            component: "main",
            event: "noise-mode-persist-failed",
            error: err instanceof Error ? err.message : String(err),
          })
        })
    },
    onAutoGainChanged: (enabled) => {
      if (activeConfig) activeConfig = { ...activeConfig, autoGain: enabled }
      getConfigStore()
        .update((existing) => ({ ...existing, autoGain: enabled }))
        .catch((err) => {
          logger.error({
            component: "main",
            event: "auto-gain-persist-failed",
            error: err instanceof Error ? err.message : String(err),
          })
        })
    },
    // ARCHITECTURE.md section 137 (Tier 2): main process wires validated verse
    // visibility to OBS scene follow; AppCore knows nothing about OBS.
    onVerseVisibilityChanged: (visible, correlationId) => {
      void obsControl?.onVerseVisibilityChanged(visible, correlationId)
    },
    host: wsHost,
    port: WS_PORT,
    tokens: currentTokens,
    mediaLibrary: mediaLibrary ?? undefined,
    sessionHistoryStore: sessionHistoryStore ?? undefined,
    rundownStore: rundownStore ?? undefined,
    verseConfirmationMode: config.verseConfirmationMode,
    organizationName: config.organizationName,
    accentColor: config.accentColor,
    overlayTemplate: config.overlayTemplate,
    ...(config.overlayStyle ? { overlayStyle: config.overlayStyle } : {}),
    // ARCHITECTURE.md section 65.7: always constructed (it makes no
    // network call until summarize() is actually invoked, and holding it
    // ready costs nothing) — reuses the same Groq API key already
    // established for ASR, not a second AI vendor. Gated by
    // sermonNotesEnabled below, so a live dashboard toggle can turn it on
    // mid-service without reconstructing AppCore.
    ...(config.groqApiKey ? { sermonNotesGenerator: new SermonNotesGenerator({ apiKey: config.groqApiKey }) } : {}),
    // ARCHITECTURE.md section 128: the AI helpers run on the provider the operator chose
    // (Anthropic, or the free Groq text models) and stay off (undefined) when that provider has no key.
    claudeClient: (currentAiCompleter = createTextCompleter(config, undefined, {
      // Observable bounded failure (AGENTS.md sections 37, 38): the helpers pause instead of failing on every transcript.
      onStateChange: (state, error) =>
        logger.warn({ component: "ai", event: `ai.circuit-${state}`, ...(error !== undefined ? { error } : {}) }),
    })),
    sermonNotesEnabled: config.enableSermonNotes,
    aiFeatures: aiFeaturesFromConfig(config),
    // ARCHITECTURE.md section 65.4: a voice-triggered display-mode switch
    // persists exactly like the set-display-mode IPC handler below does,
    // so it survives a restart identically to a dashboard-toggled one.
    onDisplayModeChanged: (mode) => {
      setAsrLanguage(mode)
      if (activeConfig) activeConfig = { ...activeConfig, displayMode: mode }
      getConfigStore()
        .update((existing) => ({ ...existing, displayMode: mode }))
        .catch((err) => {
          logger.error({
            component: "main",
            event: "display-mode-persist-failed",
            error: err instanceof Error ? err.message : String(err),
          })
        })
    },
    verseLayout: config.verseLayout,
    onVerseLayoutChanged: (layout) => {
      currentVerseLayout = layout
      getConfigStore()
        .update((existing) => ({ ...existing, verseLayout: layout }))
        .catch((err) => {
          logger.error({
            component: "main",
            event: "verse-layout-persist-failed",
            error: err instanceof Error ? err.message : String(err),
          })
        })
    },
  })

  staticServer = new StaticServer({
    port: OVERLAY_HTTP_PORT,
    rootDir: join(REPO_ROOT, "apps", "overlay", "public"),
    // Without this, "/media/<id>" 404s regardless of what the overlay
    // itself tries to render (ARCHITECTURE.md section 60.4) — found
    // missing entirely during a full-codebase audit, alongside the
    // overlay never having any media-rendering code to call it in the
    // first place (both fixed together).
    mediaResolver: mediaLibrary ?? undefined,
    // ARCHITECTURE.md section 110.6: the church logo, served at /brand/logo.
    brandLogoPath: () => getOverlayStyleController().currentLogoPath(),
  })
  await staticServer.ready

  // ARCHITECTURE.md section 65.6: the remote page's own StaticServer only
  // ever runs when the operator opted in — no point exposing a second
  // HTTP server on the network for a feature nobody enabled. Loopback-only
  // installs (the default) are completely unaffected by this block.
  let remoteUrl: string | null = null
  if (config.allowPhoneRemote) {
    remoteStaticServer = new StaticServer({
      host: "0.0.0.0",
      port: REMOTE_HTTP_PORT,
      rootDir: join(REPO_ROOT, "apps", "remote", "public"),
      // P1-4 (S-08): the phone remote is a CONTROL page exposed to the whole
      // LAN — exactly the clickjacking target the overlay is not. The overlay
      // instance below stays framable on purpose: the dashboard's Live view
      // embeds it from a file:// null origin (frame-ancestors cannot express
      // that), and OBS loads it top-level.
      frameDeny: true,
    })
    await remoteStaticServer.ready
    const lanIp = getLanIpAddress()
    if (lanIp) {
      remoteUrl =
        `http://${lanIp}:${remoteStaticServer.port}/index.html` +
        `?wsPort=${appCoreHandle.wsServer.port}#token=${config.operatorToken}`
    } else {
      logger.warn({ component: "main", event: "remote.no-lan-ip-found" })
    }
  }
  // ARCHITECTURE.md section 69: this same URL now drives both the "OBS
  // Overlay" settings card (a copyable link for a real OBS Browser
  // Source) and the Live view's embedded preview iframe — one URL, two
  // consumers, never a value the operator has to construct by hand.
  const overlayUrl =
    `http://127.0.0.1:${staticServer.port}/index.html` +
    `?wsPort=${appCoreHandle.wsServer.port}#token=${config.viewerToken}`
  currentOverlayUrl = overlayUrl
  currentRemoteUrl = remoteUrl
  currentAllowPhoneRemote = config.allowPhoneRemote
  currentVerseConfirmationMode = config.verseConfirmationMode
  currentEnableSermonNotes = config.enableSermonNotes
  currentAiFeatures = aiFeaturesFromConfig(config)
  currentVerseLayout = config.verseLayout
  currentFrenchTranslation = frenchTranslation
  currentOverlayTemplate = config.overlayTemplate ?? "classic"

  ndiOutput = new NDIOutput("ChurchOverlay", undefined, (event, error) => {
    logger.error({ component: "ndi", event, error })
  })
  if (config.ndiEnabled) {
    ndiWindow = await createNdiWindow(overlayUrl, logNdi)
    const status = await ndiOutput.start(ndiWindow.webContents as unknown as PaintSource)
    if (status.state !== "running") {
      logger.warn({ component: "ndi", event: "output.unavailable", error: status.reason })
      ndiWindow.destroy()
      ndiWindow = null
    }
  }

  // ARCHITECTURE.md section 137: OBS control starts asynchronously and never
  // blocks startup or affects detection/overlay/NDI if OBS is absent or slow.
  getObsControl().configure(obsConfigFromAppConfig(config))
  // ARCHITECTURE.md section 142.7: optional loopback OSC/HTTP control (default OFF).
  await syncExternalControlServer(config)

  logger.info({
    component: "main",
    event: "services.started",
    metadata: {
      wsPort: appCoreHandle.wsServer.port,
      httpPort: staticServer.port,
      remoteHttpPort: remoteStaticServer?.port,
    },
  })

  activeConfig = config
  return {
    port: appCoreHandle.wsServer.port,
    token: currentTokens.operatorToken,
    remoteUrl,
    allowPhoneRemote: config.allowPhoneRemote,
    overlayUrl,
    ndi: ndiOutput?.getStatus() ?? { state: "disabled" as const },
    organizationName: config.organizationName,
    accentColor: config.accentColor,
    frenchTranslation,
    overlayTemplate: currentOverlayTemplate,
  }

  function sameServiceConfig(left: AppConfig, right: AppConfig): boolean {
    return left.groqApiKey === right.groqApiKey &&
      left.deepgramApiKey === right.deepgramApiKey &&
      left.anthropicApiKey === right.anthropicApiKey &&
      left.aiProvider === right.aiProvider &&
      left.displayMode === right.displayMode &&
      left.uiLanguage === right.uiLanguage &&
      left.allowPhoneRemote === right.allowPhoneRemote &&
      left.verseConfirmationMode === right.verseConfirmationMode &&
      left.enableSermonNotes === right.enableSermonNotes &&
      left.aiTranscriptCleanup === right.aiTranscriptCleanup &&
      left.aiSemanticDetection === right.aiSemanticDetection &&
      left.aiSermonCopilot === right.aiSermonCopilot &&
      left.verseLayout === right.verseLayout &&
      left.ndiEnabled === right.ndiEnabled
      && left.audioProfile === right.audioProfile
      // ARCHITECTURE.md section 94: AppCore now bakes these into its own
      // branding:update sync-on-connect broadcast, so a branding-only
      // change must trigger a fresh AppCore (like every other field here),
      // not silently keep serving stale values from whenever the cached
      // instance was first constructed.
      && left.organizationName === right.organizationName
      && left.accentColor === right.accentColor
      && left.asrStrategy === right.asrStrategy
      && left.localAsrEnabled === right.localAsrEnabled
      && left.localAsrModel === right.localAsrModel
      && left.localAsrEngine === right.localAsrEngine
      // ARCHITECTURE.md section 108: overlayTemplate is baked into
      // AppCore's own branding:update sync-on-connect broadcast exactly
      // like organizationName/accentColor above, so it needs the same
      // fresh-AppCore treatment on change.
      && left.overlayTemplate === right.overlayTemplate
      // frenchTranslation deliberately NOT compared here: unlike every
      // field above, it hot-swaps live (setFrenchSource()) without
      // requiring a new AppCore, so a difference must NOT force the
      // restart this function exists to avoid — see
      // set-french-translation, the only thing that ever changes it
      // outside of this function.
  }
}

// ARCHITECTURE.md section 162: Windows title bar and Mica, decided once from the OS.
const windowsChrome = windowsChromeFor(process.platform, release())

function createDashboardWindow(): void {
  // Dark Mica and dark caption buttons, matching the console (it has no light theme).
  if (windowsChrome.titleBar) nativeTheme.themeSource = "dark"
  dashboardWindow = new BrowserWindow({
    ...windowOptionsFor(windowsChrome),
    // ARCHITECTURE.md section 66, Phase 1: sized for the sidebar app shell
    // (each view gets the full window) rather than the old 3-column bento
    // grid this size was originally tuned for.
    width: 1440,
    height: 900,
    // Belt and braces with Menu.setApplicationMenu(null) in whenReady: even if a menu is restored for
    // debugging, it stays hidden until Alt is pressed.
    autoHideMenuBar: true,
    // Window/taskbar icon on Windows and Linux (macOS takes the Dock icon
    // from the packaged .icns). Without it, `npm start` shows Electron's own.
    icon: join(REPO_ROOT, "assets", "icons", "icon.png"),
    webPreferences: {
      // ARCHITECTURE.md section 7 / AGENTS.md section 27: never enable
      // nodeIntegration merely to simplify implementation.
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      preload: join(__dirname, "..", "preload", "index.js"),
      // The dashboard captures the microphone and runs the reconnect/watchdog
      // timers: a minimised or occluded window must not throttle them (SF-15).
      backgroundThrottling: false,
    },
  })

  loadDashboard(dashboardWindow)
  watchDashboardHealth(dashboardWindow)

  // ARCHITECTURE.md section 141.1: confirm before closing while the mic is live
  // so an accidental click mid-service cannot silently kill detection.
  dashboardWindow.on("close", (event) => {
    if (!dashboardWindow) return
    if (!shouldPromptBeforeClose({ micRunning: Boolean(appCoreHandle?.isMicRunning()), forceQuit: forceQuitConfirmed })) {
      return
    }
    event.preventDefault()
    const copy = closePromptCopy(activeConfig?.uiLanguage ?? "en")
    const choice = dialog.showMessageBoxSync(dashboardWindow, {
      type: "warning",
      buttons: [copy.cancelLabel, copy.quitLabel],
      defaultId: 0,
      cancelId: 0,
      title: copy.title,
      message: copy.message,
      detail: copy.detail,
    })
    if (choice === 1) {
      forceQuitConfirmed = true
      dashboardWindow.close()
    }
  })

  dashboardWindow.on("closed", () => {
    dashboardWindow = null
  })
}

// ---- B1: failure reporting and dashboard recovery -------------------------

let startupComplete = false
let startupDialogShown = false

/** Non-blocking operator notices. Live ones are sent to a loaded dashboard; a fresh load reads the history. */
const mainNotices = new NoticeBoard((notice) => {
  const win = dashboardWindow
  if (!win || win.isDestroyed()) return false
  const contents = win.webContents
  if (contents.isDestroyed() || contents.isLoading()) return false
  contents.send("main-notice", notice)
  return true
})

/** Fatal startup failure: the operator sees nothing else yet, so a native dialog is the only honest channel. */
function failStartup(key: "safeStorageUnavailable" | "startupFailed", detail = ""): void {
  if (startupDialogShown) return
  startupDialogShown = true
  const text = startupDialogText(key, app.getLocale(), detail)
  try {
    dialog.showErrorBox(text.title, text.body)
  } catch (err) {
    logger.error({ component: "main", event: "startup.dialog-failed", error: String(err) })
  }
  logSink?.file.flushSync()
  app.quit()
}

installProcessGuards({
  proc: process,
  logger,
  notify: (notice) => {
    mainNotices.push(notice)
  },
  // Fatal only while the operator has no window yet; afterwards an exception is a notice, never a quit.
  isStarting: () => !startupComplete && dashboardWindow === null,
  onFatalStartup: (error) => failStartup("startupFailed", describeError(error).message),
  flushLogs: () => logSink?.file.flushSync(),
})

function loadDashboard(win: BrowserWindow): void {
  const query = dashboardQueryFor(windowsChrome)
  win.loadFile(join(REPO_ROOT, "apps", "desktop", "renderer", "index.html"), query ? { query } : undefined).catch(() => {
    // did-fail-load (watched below) already logged this and decides about a retry.
  })
}

const dashboardReloadBudget = new ReloadBudget()

function recoverDashboard(win: BrowserWindow, reason: string, resumeMic: boolean): void {
  const decision = dashboardReloadBudget.next()
  if (!decision.allowed) {
    logger.error({ component: "main", event: "dashboard.recovery-exhausted", error: reason, metadata: { attempts: decision.attempts } })
    mainNotices.push({ level: "fatal", code: "renderer-unrecoverable", detail: reason })
    const text = startupDialogText("dashboardUnrecoverable", app.getLocale(), reason)
    // Non-blocking: the server and overlay must keep running while the operator reads this.
    void dialog.showMessageBox({ type: "error", title: text.title, message: text.title, detail: text.body }).catch(() => {})
    return
  }
  logger.warn({
    component: "main",
    event: "dashboard.reload-scheduled",
    error: reason,
    metadata: { attempt: decision.attempt, delayMs: decision.delayMs },
  })
  setTimeout(() => {
    if (win.isDestroyed() || dashboardWindow !== win) return
    mainNotices.push({ level: "warn", code: "renderer-recovered", detail: reason, ...(resumeMic ? { resumeMic: true } : {}) })
    loadDashboard(win)
  }, decision.delayMs)
}

function watchDashboardHealth(win: BrowserWindow): void {
  const contents = win.webContents
  let unresponsiveSince: number | null = null
  contents.on("render-process-gone", (_event, details) => {
    if (isBenignRendererExit(details.reason)) return
    logger.error({
      component: "main",
      event: "dashboard.render-process-gone",
      error: details.reason,
      metadata: { exitCode: details.exitCode },
    })
    // The renderer owned the microphone: it is gone until the page is back and capture restarts.
    recoverDashboard(win, `render-process-gone: ${details.reason}`, true)
  })
  contents.on("did-fail-load", (_event, errorCode, errorDescription, _url, isMainFrame) => {
    if (isIgnorableLoadFailure(errorCode, isMainFrame)) return
    logger.error({ component: "main", event: "dashboard.did-fail-load", error: errorDescription, metadata: { errorCode } })
    recoverDashboard(win, `did-fail-load: ${errorDescription} (${errorCode})`, false)
  })
  win.on("unresponsive", () => {
    unresponsiveSince = Date.now()
    logger.warn({ component: "main", event: "dashboard.unresponsive" })
  })
  win.on("responsive", () => {
    const seconds = unresponsiveSince === null ? 0 : Math.round((Date.now() - unresponsiveSince) / 1000)
    unresponsiveSince = null
    logger.info({ component: "main", event: "dashboard.responsive", durationMs: seconds * 1000 })
    // Short stalls stay in the log; a long one is worth telling the operator about.
    if (seconds >= 5) mainNotices.push({ level: "warn", code: "renderer-unresponsive", detail: String(seconds) })
  })
}

ipcMain.handle("get-main-notices", () => mainNotices.snapshot())

ipcMain.handle("open-logs-folder", async () => {
  try {
    await mkdir(LOG_DIR, { recursive: true })
    const failure = await shell.openPath(LOG_DIR)
    if (failure) {
      logger.warn({ component: "main", event: "logs.open-failed", error: failure })
      return { ok: false as const, path: LOG_DIR, error: scrubSecrets(failure) }
    }
    return { ok: true as const, path: LOG_DIR }
  } catch (err) {
    const message = scrubSecrets(err instanceof Error ? err.message : String(err))
    logger.warn({ component: "main", event: "logs.open-failed", error: message })
    return { ok: false as const, path: LOG_DIR, error: message }
  }
})

/**
 * The dashboard renderer calls this once on load to decide whether to
 * show its normal operator UI or a first-run setup screen. Deliberately
 * minimal (ARCHITECTURE.md section 2.1 item 21, "minimal operator
 * dashboard"): a single API-key field, not a general settings panel —
 * rotating the key or changing other settings later isn't built yet.
 */
ipcMain.handle("get-startup-status", async () => {
  // Read fresh from disk rather than cached module state, so the setup
  // screen's own language (and, once services are running, the live
  // display-mode toggle's initial value) always reflects whatever was
  // last actually saved — including on a fresh launch, before
  // startServices() has necessarily run at all.
  // No saved settings yet (a genuine first run): follow the system language,
  // so a French Windows opens the setup screen in French with French verses.
  let uiLanguage: UiLanguage = defaultUiLanguageForLocale(app.getLocale())
  let hasSavedConfig = false
  let organizationName: string | undefined
  let accentColor: string | undefined
  try {
    const existing = await getConfigStore().load()
    if (existing) {
      hasSavedConfig = true
      uiLanguage = existing.uiLanguage
      organizationName = existing.organizationName
      accentColor = existing.accentColor
    }
  } catch (err) {
    // Corrupt/unreadable config: fall back to defaults for this read-only status
    // check, but leave a trace. complete-setup's own recovery path (section on
    // setup.existing-config-unreadable) is where it actually gets fixed.
    logger.warn({
      component: "main",
      event: "setup.status-config-unreadable",
      error: err instanceof Error ? err.message : String(err),
    })
  }

  if (appCoreHandle && currentTokens && localizedVerseSource) {
    return {
      ready: true,
      port: appCoreHandle.wsServer.port,
      token: currentTokens.operatorToken,
      displayMode: localizedVerseSource.getMode(),
      uiLanguage,
      remoteUrl: currentRemoteUrl,
      overlayUrl: currentOverlayUrl,
      allowPhoneRemote: currentAllowPhoneRemote,
      // S-04: the dashboard's first-enable warning and token-age display
      // both read from the config, not from module state. One load, not three.
      ...(await getConfigStore()
        .load()
        .then((c) => ({
          remoteWarningAcked: c?.allowPhoneRemoteWarningAck === true,
          ...(c?.operatorTokenGeneratedAt ? { operatorTokenGeneratedAt: c.operatorTokenGeneratedAt } : {}),
          ...(c?.viewerTokenGeneratedAt ? { viewerTokenGeneratedAt: c.viewerTokenGeneratedAt } : {}),
        }))
        .catch(() => ({ remoteWarningAcked: false }))),
      verseConfirmationMode: currentVerseConfirmationMode,
      enableSermonNotes: currentEnableSermonNotes,
      aiFeatures: currentAiFeatures,
      verseLayout: currentVerseLayout,
      frenchTranslation: currentFrenchTranslation,
      overlayTemplate: currentOverlayTemplate,
      ndi: ndiOutput?.getStatus() ?? { state: "disabled" as const },
      hallScreen: getHallScreenStatus(),
      obs: getObsControl().getStatus(),
      readingModeEnabled: Boolean(activeConfig?.readingModeEnabled),
      readingModeAutoShow: Boolean(activeConfig?.readingModeAutoShow),
      offlineVectorEnabled: Boolean(activeConfig?.offlineVectorEnabled),
      churchGlossary: activeConfig?.churchGlossary ?? [],
      externalControl: {
        enabled: Boolean(activeConfig?.externalControlEnabled),
        listening: externalControlServer?.listening ?? false,
        oscPort: externalControlServer?.oscPort ?? activeConfig?.externalControlOscPort ?? DEFAULT_OSC_PORT,
        httpPort: externalControlServer?.httpPort ?? activeConfig?.externalControlHttpPort ?? DEFAULT_CONTROL_HTTP_PORT,
      },
      organizationName,
      accentColor,
      asr: currentAsrStatus(),
      savedRundown: appCoreHandle.getSavedRundown(),
      configRecovered: getConfigStore().getRecovery(),
    }
  }
  return {
    ready: false,
    uiLanguage,
    // Section 166: the setup screen offers to start without any key when this is true.
    offlineEngineReady: await offlineEngineReadyFor({}),
    // Only a suggestion for the setup screen's verse-language choice.
    ...(hasSavedConfig ? {} : { suggestedDisplayMode: defaultDisplayModeForUiLanguage(uiLanguage) }),
    ndi: { state: "disabled" as const },
    organizationName,
    accentColor,
    configRecovered: getConfigStore().getRecovery(),
  }
})


/**
 * What the dashboard's transcription settings need to render: which keys
 * exist (so it only offers a strategy choice when both do), the saved
 * preference, and whether auto-gain is on.
 */
function currentAsrStatus(): {
  hasGroq: boolean
  hasDeepgram: boolean
  hasAnthropic: boolean
  /** The provider selected for the AI helpers (explicit choice, or Anthropic by default when its key exists). */
  aiProvider: AiProvider | null
  /** True when the selected provider has the key it needs, i.e. the helpers can run. */
  aiReady: boolean
  strategy: AsrStrategy
  autoGain: boolean
  localEnabled: boolean
  localModel: LocalModelId
  localEngine: LocalEngine
  localActive: boolean
} {
  return {
    hasGroq: Boolean(activeConfig?.groqApiKey),
    hasDeepgram: Boolean(activeConfig?.deepgramApiKey),
    hasAnthropic: Boolean(activeConfig?.anthropicApiKey),
    aiProvider: activeConfig ? selectedAiProvider(activeConfig) : null,
    aiReady: activeConfig ? aiProviderReady(activeConfig) : false,
    strategy: activeConfig?.asrStrategy ?? "streaming-first",
    autoGain: activeConfig?.autoGain ?? true,
    localEnabled: resolvedLocalEngine?.enabled ?? activeConfig?.localAsrEnabled ?? false,
    localModel: resolvedLocalEngine?.model ?? activeConfig?.localAsrModel ?? "base",
    localEngine: resolvedLocalEngine?.engine ?? activeConfig?.localAsrEngine ?? "whisper.cpp",
    localActive: localAsr !== null && !localEngineAbandoned,
  }
}

function getLocalAsrInstaller(): LocalAsrInstaller {
  if (!localAsrInstaller) localAsrInstaller = new LocalAsrInstaller({ rootDir: join(app.getPath("userData"), "local-asr") })
  return localAsrInstaller
}

function getFasterWhisperInstaller(): FasterWhisperInstaller {
  if (!fasterWhisperInstaller) {
    fasterWhisperInstaller = new FasterWhisperInstaller({
      rootDir: join(app.getPath("userData"), "faster-whisper"),
      // dist/apps/desktop/main -> app root; packaged builds ship the script via electron-builder "files".
      sidecarSource: join(__dirname, "..", "..", "..", "..", "apps", "server", "asr", "faster-whisper-sidecar", "server.py"),
    })
  }
  return fasterWhisperInstaller
}

function getDownloadedParakeetInstaller(): ParakeetInstaller {
  if (!parakeetInstaller) parakeetInstaller = new ParakeetInstaller({ rootDir: join(app.getPath("userData"), "parakeet") })
  return parakeetInstaller
}

/**
 * Section 165: the copy shipped by the installer (resources/parakeet, read-only).
 * Null in development or when the build did not include it.
 */
function getBundledParakeetInstaller(): ParakeetInstaller | null {
  if (!app.isPackaged) return null
  if (!bundledParakeetInstaller) bundledParakeetInstaller = new ParakeetInstaller({ rootDir: join(process.resourcesPath, "parakeet") })
  return bundledParakeetInstaller
}

async function bundledParakeetReady(): Promise<boolean> {
  const bundled = getBundledParakeetInstaller()
  return bundled !== null && (await bundled.status()).state === "ready"
}

/** The bundled copy when it is complete, otherwise the one downloaded into the user's data. */
async function getParakeetInstaller(): Promise<ParakeetInstaller> {
  const bundled = getBundledParakeetInstaller()
  if (bundled && (await bundled.status()).state === "ready") return bundled
  return getDownloadedParakeetInstaller()
}

async function resolveLocalEngineFor(config: Pick<AppConfig, "localAsrEnabled" | "localAsrEngine" | "localAsrModel">): Promise<ResolvedLocalEngine> {
  return resolveLocalEngine(config, { bundledReady: await bundledParakeetReady(), totalMemBytes: totalmem() })
}

/** Shown when a keyless install has no ready offline engine (section 166). */
const NO_TRANSCRIPTION_ENGINE_MESSAGE =
  "No transcription engine is available: add a Groq or Deepgram key, or install the offline engine in Settings."

type LocalEngineChoice = Pick<AppConfig, "localAsrEnabled" | "localAsrEngine" | "localAsrModel" | "groqApiKey" | "deepgramApiKey">

/**
 * Section 166: the offline engine a configuration can use right now. An
 * explicit engine choice is kept; with none saved, the first installed engine
 * wins (the bundled one first), so a church that downloaded Parakeet or a
 * Whisper model earlier is not sent to a download it does not need.
 */
async function readyLocalEngineFor(config: Pick<AppConfig, "localAsrEngine" | "localAsrModel">): Promise<ResolvedLocalEngine | null> {
  const resolved = await resolveLocalEngineFor({ ...config, localAsrEnabled: true })
  const candidates: LocalEngine[] = config.localAsrEngine
    ? [resolved.engine]
    : [...new Set<LocalEngine>([resolved.engine, "parakeet", "whisper.cpp", "faster-whisper"])]
  for (const engine of candidates) {
    try {
      if ((await getLocalEngineStatus(engine, resolved.model)).state === "ready") return { ...resolved, engine }
    } catch (err) {
      logger.warn({ component: "main", event: "local-engine.status-failed", error: err instanceof Error ? err.message : String(err), metadata: { engine } })
    }
  }
  return null
}

/** True when an offline engine is installed and ready for this configuration (no download needed). */
async function offlineEngineReadyFor(config: Pick<AppConfig, "localAsrEngine" | "localAsrModel">): Promise<boolean> {
  return (await readyLocalEngineFor(config)) !== null
}

/**
 * Section 166: with no cloud key the offline engine is the only way to
 * transcribe, so it is used whatever the saved on/off toggle says.
 */
async function resolveLocalEngineForStart(config: LocalEngineChoice): Promise<ResolvedLocalEngine> {
  if (!isKeylessConfig(config)) return resolveLocalEngineFor(config)
  return (await readyLocalEngineFor(config)) ?? { ...(await resolveLocalEngineFor(config)), enabled: true }
}

function toModelId(value: unknown): LocalModelId {
  return value === "small" ? "small" : "base"
}

function toEngine(value: unknown): LocalEngine {
  return value === "faster-whisper" || value === "parakeet" ? value : "whisper.cpp"
}

type LocalEngineState = LocalAsrInstallState | FasterWhisperInstallState | ParakeetInstallState

function getLocalEngineStatus(engine: LocalEngine, model: LocalModelId): Promise<LocalEngineState> {
  if (engine === "parakeet") return getParakeetInstaller().then((i) => i.status()) // one model: base/small does not apply
  return engine === "faster-whisper" ? getFasterWhisperInstaller().status(model) : getLocalAsrInstaller().status(model)
}

/** Approximate download size shown before the operator commits (engine + model). */
const LOCAL_DOWNLOAD_MB: Readonly<Record<LocalEngine, Readonly<Record<LocalModelId, number>>>> = {
  "whisper.cpp": { base: LOCAL_MODELS.base.approxMb, small: LOCAL_MODELS.small.approxMb },
  "faster-whisper": { base: 330, small: 640 },
  parakeet: { base: PARAKEET_DOWNLOAD_MB, small: PARAKEET_DOWNLOAD_MB },
}

ipcMain.handle("get-local-asr-status", async (_event, model: unknown, engine: unknown) => {
  const id = toModelId(model ?? activeConfig?.localAsrModel)
  const kind = toEngine(engine ?? activeConfig?.localAsrEngine ?? resolvedLocalEngine?.engine)
  return { install: await getLocalEngineStatus(kind, id), sizeMb: LOCAL_DOWNLOAD_MB[kind][id], engine: kind, asr: currentAsrStatus() }
})

/** Downloads the engine + model, streaming progress to the dashboard. */
ipcMain.handle("install-local-asr", async (event, model: unknown, engine: unknown) => {
  const id = toModelId(model)
  const kind = toEngine(engine)
  const sender = event.sender
  const onProgress = (state: LocalEngineState) => {
    if (!sender.isDestroyed()) sender.send("local-asr-progress", state)
  }
  const result: LocalEngineState =
    kind === "parakeet"
      ? await (await getParakeetInstaller()).install(onProgress)
      : kind === "faster-whisper"
        ? await getFasterWhisperInstaller().install(id, onProgress)
        : await getLocalAsrInstaller().install(id, onProgress)
  return result
})

/** Enabling or changing the model rebuilds the provider chain (services restart). */
ipcMain.handle("set-local-asr", async (_event, payload: unknown) => {
  const body = typeof payload === "object" && payload !== null ? (payload as Record<string, unknown>) : {}
  const updated = await getConfigStore().update((existing) => ({
    ...existing,
    localAsrEnabled: body.enabled === true,
    localAsrModel: toModelId(body.model ?? existing.localAsrModel),
    localAsrEngine: toEngine(body.engine ?? existing.localAsrEngine ?? resolvedLocalEngine?.engine),
  }))
  if (!updated) throw new Error("Services are not configured yet.")
  await startServices(updated)
  return currentAsrStatus()
})

/**
 * Switches which provider carries live audio. The provider graph is built
 * once at service start, so this saves and restarts the services; the
 * dashboard's WS client reconnects on its own (same token, same port).
 */
ipcMain.handle("set-asr-strategy", async (_event, payload: unknown) => {
  if (!ASR_STRATEGIES.includes(payload as AsrStrategy)) throw new Error("Invalid ASR strategy.")
  const updated = await getConfigStore().update((existing) => ({ ...existing, asrStrategy: payload as AsrStrategy }))
  if (!updated) throw new Error("Services are not configured yet.")
  await startServices(updated)
  return currentAsrStatus()
})

/**
 * ARCHITECTURE.md section 128: which service runs the optional AI helpers (Anthropic, or the
 * free Groq text models). The client is built once at service start, so this saves and restarts
 * the services, exactly like set-asr-strategy. A provider whose key is missing is accepted: the
 * helpers then stay inert and the dashboard says why (no silent switch to the other provider).
 */
ipcMain.handle("set-ai-provider", async (_event, payload: unknown) => {
  if (!AI_PROVIDERS.includes(payload as AiProvider)) throw new Error("Invalid AI provider.")
  const updated = await getConfigStore().update((existing) => ({ ...existing, aiProvider: payload as AiProvider }))
  if (!updated) throw new Error("Services are not configured yet.")
  await startServices(updated)
  return currentAsrStatus()
})

/**
 * Add, replace or remove (empty string) the Anthropic key after setup. Before this existed the key
 * could only be typed on the first-run setup screen, so a church that skipped the optional field
 * had no way to turn the AI features on. Shape-validated (ai-key.ts), stored encrypted by the
 * ConfigStore like every key, and never logged or echoed back. Saving a key is an explicit choice of
 * Anthropic as the AI service; removing it leaves the provider choice alone (the helpers then say
 * "no key" instead of silently switching). Services restart, like set-ai-provider.
 */
ipcMain.handle("set-ai-key", async (_event, payload: unknown) => {
  const remove = typeof payload === "string" && payload.trim() === ""
  const parsed = remove ? null : normalizeAnthropicKeyInput(payload)
  if (parsed && !parsed.ok) return { ok: false as const, error: parsed.error }
  const updated = await getConfigStore().update((existing) => {
    const { anthropicApiKey: _previous, ...rest } = existing
    return parsed && parsed.ok ? { ...rest, anthropicApiKey: parsed.key, aiProvider: "anthropic" as const } : rest
  })
  if (!updated) throw new Error("Services are not configured yet.")
  await startServices(updated)
  logger.info({ component: "main", event: remove ? "ai.key-removed" : "ai.key-saved" })
  return { ok: true as const, status: currentAsrStatus() }
})

/**
 * Replace the Groq key after setup (it is both the transcription key and the free AI service's
 * key). Replace-only: an empty value is refused, so this can never leave the app without a way to
 * transcribe. Same rules as set-ai-key: shape-validated, stored encrypted, never logged or echoed.
 * Restarts the services.
 */
ipcMain.handle("set-groq-key", async (_event, payload: unknown) => {
  const parsed = normalizeGroqKeyInput(payload)
  if (!parsed.ok) return { ok: false as const, error: parsed.error }
  const updated = await getConfigStore().update((existing) => ({ ...existing, groqApiKey: parsed.key }))
  if (!updated) throw new Error("Services are not configured yet.")
  await startServices(updated)
  logger.info({ component: "main", event: "ai.groq-key-saved" })
  return { ok: true as const, status: currentAsrStatus() }
})

/**
 * Operator-triggered "Test connection" for the selected AI service: one tiny request (never
 * automatic, never carrying transcript text). Returns a fixed result code, never the provider's
 * error text.
 */
ipcMain.handle("test-ai-connection", async () => {
  if (!currentAiCompleter) return { ok: false as const, reason: "no-key" as const }
  const result = await currentAiCompleter.testConnection()
  logger.info({ component: "main", event: "ai.connection-test", metadata: { ok: result.ok, ...(result.ok ? {} : { reason: result.reason }) } })
  return result
})

/** ARCHITECTURE.md section 63.2: the live dashboard toggle, via IPC — an operator configuration action, not something that needs to round-trip through the WS server. */
ipcMain.handle("set-display-mode", async (_event, payload: unknown) => {
  const mode = DISPLAY_MODES.includes(payload as DisplayMode) ? (payload as DisplayMode) : null
  if (!mode) {
    throw new Error("Invalid display mode.")
  }
  if (!localizedVerseSource) {
    throw new Error("Services are not started yet.")
  }
  localizedVerseSource.setMode(mode)
  setAsrLanguage(mode)
  if (activeConfig) activeConfig = { ...activeConfig, displayMode: mode }

  await persistConfig((existing) => ({ ...existing, displayMode: mode }))
  return { displayMode: mode }
})

/** ARCHITECTURE.md section 63.5: same setup-default + live-toggle pattern as display mode, for the dashboard/setup UI's own language. */
ipcMain.handle("set-ui-language", async (_event, payload: unknown) => {
  const uiLanguage = UI_LANGUAGES.includes(payload as UiLanguage) ? (payload as UiLanguage) : null
  if (!uiLanguage) {
    throw new Error("Invalid UI language.")
  }

  await persistConfig((existing) => ({ ...existing, uiLanguage }))
  return { uiLanguage }
})

/**
 * ARCHITECTURE.md section 65.3: the live-toggle half of "auto-send vs.
 * review-and-approve" — no setup-screen control for this one (unlike
 * display mode/UI language), only this live dashboard toggle, since
 * "auto" is the confirmed default every install starts with regardless.
 */
ipcMain.handle("set-verse-confirmation-mode", async (_event, payload: unknown) => {
  const mode = VERSE_CONFIRMATION_MODES.includes(payload as VerseConfirmationMode)
    ? (payload as VerseConfirmationMode)
    : null
  if (!mode) {
    throw new Error("Invalid verse confirmation mode.")
  }
  if (!appCoreHandle) {
    throw new Error("Services are not started yet.")
  }
  appCoreHandle.setVerseConfirmationMode(mode)
  currentVerseConfirmationMode = mode

  await persistConfig((existing) => ({ ...existing, verseConfirmationMode: mode }))
  return { verseConfirmationMode: mode }
})

/**
 * ARCHITECTURE.md section 65.7: the live-toggle half of the AI sermon-
 * notes copilot — no setup-screen control (same reasoning as
 * set-verse-confirmation-mode above), since this is an ongoing per-
 * service choice, not a one-time install decision. "off" is the
 * confirmed default every install starts with regardless.
 */
ipcMain.handle("set-enable-sermon-notes", async (_event, payload: unknown) => {
  if (typeof payload !== "boolean") {
    throw new Error("Invalid enableSermonNotes value.")
  }
  if (!appCoreHandle) {
    throw new Error("Services are not started yet.")
  }
  appCoreHandle.setSermonNotesEnabled(payload)
  currentEnableSermonNotes = payload

  await persistConfig((existing) => ({ ...existing, enableSermonNotes: payload }))
  return { enableSermonNotes: payload }
})

/**
 * ARCHITECTURE.md sections 123-125: live toggle of one optional Anthropic
 * feature (transcript cleanup, semantic suggestions, sermon copilot). Both
 * arguments are validated; the setting is persisted and applied to the running
 * AppCore. Without an Anthropic key it is stored but does nothing.
 */
ipcMain.handle("set-ai-feature", async (_event, payload: unknown) => {
  const { feature, enabled } = (payload ?? {}) as { feature?: unknown; enabled?: unknown }
  if (!isAiFeature(feature) || typeof enabled !== "boolean") {
    throw new Error("Invalid AI feature toggle.")
  }
  if (!appCoreHandle) {
    throw new Error("Services are not started yet.")
  }
  appCoreHandle.setAiFeature(feature, enabled)
  currentAiFeatures = { ...currentAiFeatures, [feature]: enabled }
  const key = AI_CONFIG_KEY[feature]
  if (activeConfig) activeConfig = { ...activeConfig, [key]: enabled }
  const persisted = await persistConfig((existing) => ({ ...existing, [key]: enabled }))
  return { aiFeatures: currentAiFeatures, persisted }
})

/**
 * ARCHITECTURE.md section 107: the live-toggle half of French translation
 * choice — no setup-screen control (same reasoning as
 * set-verse-confirmation-mode above). Unlike allowPhoneRemote (which must
 * tear down and rebuild AppCore because the WS server's listen host is
 * fixed at construction), this swaps LocalizedVerseSource's underlying
 * French VerseSource directly — no restart, no dropped connections.
 */
ipcMain.handle("set-french-translation", async (_event, payload: unknown) => {
  if (!FRENCH_TRANSLATIONS.includes(payload as string)) {
    throw new Error("Invalid French translation.")
  }
  const translation = payload as string
  if (!localizedVerseSource) {
    throw new Error("Services are not started yet.")
  }
  const source = await buildFrenchSource(translation)
  localizedVerseSource.setFrenchSource(source, translation)
  currentFrenchTranslation = translation
  if (activeConfig) activeConfig = { ...activeConfig, frenchTranslation: translation }

  await persistConfig((existing) => ({ ...existing, frenchTranslation: translation }))
  return { frenchTranslation: translation }
})

/** A custom URL saved by an older version is re-validated; an unsafe one is ignored, not used. */
function storedCustomBibleUrl(stored: string | undefined): string | undefined {
  if (!stored) return undefined
  const checked = validateCustomBibleApiUrl(stored)
  return checked.ok ? checked.url : undefined
}

/** Custom Bible API endpoint for English verse lookups. */
ipcMain.handle("get-custom-bible-api-url", () => {
  return activeConfig?.customBibleApiUrl ?? ""
})

ipcMain.handle("set-custom-bible-api-url", async (_event, payload: unknown) => {
  const input = typeof payload === "string" ? payload.trim() : ""
  let customBibleApiUrl: string | undefined
  if (input !== "") {
    const checked = validateCustomBibleApiUrl(input)
    if (!checked.ok) throw new Error(checked.reason)
    customBibleApiUrl = checked.url
  }
  if (activeConfig) {
    activeConfig = { ...activeConfig, customBibleApiUrl }
  }
  await persistConfig((existing) => {
    const copy = { ...existing }
    if (customBibleApiUrl) {
      copy.customBibleApiUrl = customBibleApiUrl
    } else {
      delete copy.customBibleApiUrl
    }
    return copy
  })
  if (localizedVerseSource) {
    // In place, never a new LocalizedVerseSource: AppCore holds the instance it was given at startup,
    // so a replacement would be an orphan (URL unused, display-mode/translation toggles silently dead).
    localizedVerseSource.setEnglishSource(new FreeApiSource(undefined, customBibleApiUrl), customBibleApiUrl ?? "")
  }
  return { customBibleApiUrl: customBibleApiUrl ?? null }
})

/**
 * ARCHITECTURE.md section 108 (superseded by section 110.4): the verse card
 * design now applies LIVE through the overlay style path, so the restart and
 * operator confirmation this used to need are gone. The channel and its
 * four-name validation are kept so existing renderers keep working.
 */
ipcMain.handle("set-overlay-template", async (_event, payload: unknown) => {
  if (!OVERLAY_TEMPLATES.includes(payload as string)) {
    throw new Error("Invalid overlay template.")
  }
  const controller = getOverlayStyleController()
  const style = controller.apply({ ...controller.get(), card: payload })
  await persistConfig((existing) => ({ ...existing, overlayTemplate: payload as string }))
  return { overlayTemplate: style.card }
})

/** ARCHITECTURE.md section 110.4: dashboard-only IPC; the overlay itself never calls these (section 20). */
ipcMain.handle("get-overlay-style", () => getOverlayStyleController().get())
/** The renderer cannot import the TypeScript catalog, so it asks once for it (single source of truth). */
ipcMain.handle("get-overlay-style-meta", () => ({
  palettes: PALETTES,
  groups: OVERLAY_PALETTE_GROUPS,
  cards: OVERLAY_CARD_DESIGNS,
  transitions: OVERLAY_TRANSITIONS,
  backgrounds: OVERLAY_BACKGROUNDS,
  fonts: OVERLAY_BRAND_FONTS,
  limits: { textMax: BRAND_TEXT_MAX, size: BRAND_NAME_SIZE, scale: BRAND_SCALE },
}))
ipcMain.handle("set-overlay-style", (_event, payload: unknown) => getOverlayStyleController().apply(payload))
ipcMain.handle("pick-brand-logo", async () => {
  if (!dashboardWindow) throw new Error("Dashboard window is not available.")
  const result = await dialog.showOpenDialog(dashboardWindow, {
    title: "Choose your church logo",
    properties: ["openFile"],
    filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "webp"] }],
  })
  const picked = result.filePaths[0]
  if (result.canceled || !picked) return { canceled: true as const }
  try {
    return { canceled: false as const, style: await getOverlayStyleController().setLogo(picked) }
  } catch (error) {
    // A bad file is the operator's input problem, not an app fault: return the reason for the UI.
    if (error instanceof LogoRejectedError) return { canceled: false as const, error: { reason: error.reason, message: error.message } }
    throw error
  }
})
ipcMain.handle("clear-brand-logo", () => getOverlayStyleController().clearLogo())

/** Cheap read for the dashboard's NDI status line (no config load, unlike get-startup-status). */
ipcMain.handle("get-ndi-status", () => ndiOutput?.getStatus() ?? { state: "disabled" as const })

// ARCHITECTURE.md section 141.3: dedicated Hall Screen (2nd-monitor projector)
// loading the same read-only viewer overlay URL with ?bg=black and ZERO preload.
ipcMain.handle("get-hall-screen-status", () => getHallScreenStatus())

ipcMain.handle("set-hall-screen", async (_event, payload: unknown) => {
  if (typeof payload !== "object" || payload === null) {
    throw new Error("Invalid hall screen payload.")
  }
  const body = payload as Record<string, unknown>
  if (typeof body.enabled !== "boolean") {
    throw new Error("Invalid hall screen enabled flag.")
  }
  if (body.displayId !== undefined && body.displayId !== null && typeof body.displayId !== "number") {
    throw new Error("Invalid hall screen displayId.")
  }
  if (!body.enabled) {
    closeHallScreenWindow()
    return getHallScreenStatus()
  }
  if (!currentOverlayUrl) {
    throw new Error("Services are not started yet.")
  }
  const displays = listHallDisplays()
  const chosen = pickHallDisplay(displays, typeof body.displayId === "number" ? body.displayId : null)
  if (!chosen) {
    throw new Error("No display available for Hall Screen.")
  }

  closeHallScreenWindow()
  const win = new BrowserWindow({
    x: chosen.x,
    y: chosen.y,
    width: chosen.width,
    height: chosen.height,
    frame: false,
    fullscreen: true,
    autoHideMenuBar: true,
    backgroundColor: "#000000",
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  })
  win.setMenuBarVisibility(false)
  hallScreenWindow = win
  hallScreenDisplayId = chosen.id
  win.on("closed", () => {
    if (hallScreenWindow === win) {
      hallScreenWindow = null
      hallScreenDisplayId = null
    }
  })
  await win.loadURL(buildHallScreenUrl(currentOverlayUrl))
  return getHallScreenStatus()
})

// ARCHITECTURE.md section 137: OBS control IPC (desktop-only, named handlers,
// no raw IPC, password never returned to renderer).
ipcMain.handle("get-obs-status", () => getObsControl().getStatus())

ipcMain.handle("set-obs-config", async (_event, payload: unknown) => {
  if (typeof payload !== "object" || payload === null) {
    throw new Error("Invalid OBS config payload.")
  }
  const body = payload as Record<string, unknown>
  if (body.enabled !== undefined && typeof body.enabled !== "boolean") {
    throw new Error("Invalid OBS enabled value.")
  }
  if (body.port !== undefined && !isValidObsPort(body.port)) {
    throw new Error("Invalid OBS WebSocket port (1-65535).")
  }
  if (body.password !== undefined && body.password !== null && typeof body.password !== "string") {
    throw new Error("Invalid OBS password value.")
  }
  if (body.sceneFollowEnabled !== undefined && typeof body.sceneFollowEnabled !== "boolean") {
    throw new Error("Invalid OBS sceneFollowEnabled value.")
  }
  if (body.verseScene !== undefined && typeof body.verseScene !== "string") {
    throw new Error("Invalid OBS verseScene value.")
  }
  if (body.normalScene !== undefined && typeof body.normalScene !== "string") {
    throw new Error("Invalid OBS normalScene value.")
  }
  if (body.reconnect !== undefined && typeof body.reconnect !== "boolean") {
    throw new Error("Invalid OBS reconnect value.")
  }

  const saved = await getConfigStore().update((existing) => {
    const nextPassword: string | undefined =
      body.password === undefined
        ? existing.obsPassword
        : body.password === null || body.password === ""
          ? undefined
          : (body.password as string)
    const next: AppConfig = {
      ...existing,
      obsEnabled: body.enabled !== undefined ? (body.enabled as boolean) : (existing.obsEnabled ?? false),
      obsPort: body.port !== undefined ? (body.port as number) : (existing.obsPort ?? DEFAULT_OBS_PORT),
      ...(nextPassword ? { obsPassword: nextPassword } : {}),
      obsSceneFollowEnabled:
        body.sceneFollowEnabled !== undefined
          ? (body.sceneFollowEnabled as boolean)
          : (existing.obsSceneFollowEnabled ?? false),
      obsVerseScene: body.verseScene !== undefined ? (body.verseScene as string).trim() : (existing.obsVerseScene ?? ""),
      obsNormalScene: body.normalScene !== undefined ? (body.normalScene as string).trim() : (existing.obsNormalScene ?? ""),
    }
    if (!nextPassword) delete (next as { obsPassword?: string }).obsPassword
    return next
  })

  if (!saved) {
    throw new Error("Services are not started yet.")
  }
  if (activeConfig) activeConfig = saved
  return getObsControl().configure(obsConfigFromAppConfig(saved), body.reconnect === true)
})

ipcMain.handle("obs-set-scene", async (_event, payload: unknown) => {
  if (typeof payload !== "string" || payload.length === 0) {
    throw new Error("Invalid OBS scene name.")
  }
  return await getObsControl().setScene(payload, generateUlid())
})

ipcMain.handle("set-ndi-enabled", async (_event, payload: unknown) => {
  if (typeof payload !== "boolean") throw new Error("Invalid ndiEnabled value.")
  if (!appCoreHandle || !currentOverlayUrl) throw new Error("Services are not started yet.")
  if (!ndiOutput) {
    ndiOutput = new NDIOutput("ChurchOverlay", undefined, (event, error) => {
      logger.error({ component: "ndi", event, error })
    })
  }

  if (payload) {
    // A retry from the error state must tear the old attempt down first: start() is a no-op while attached.
    if (ndiOutput.getStatus().state === "error") {
      await ndiOutput.stop()
      ndiWindow?.destroy()
      ndiWindow = null
    }
    if (!ndiWindow) ndiWindow = await createNdiWindow(currentOverlayUrl, logNdi)
    const status = await ndiOutput.start(ndiWindow.webContents as unknown as PaintSource)
    if (status.state !== "running") {
      ndiWindow.destroy()
      ndiWindow = null
    }
    await persistConfig((existing) => ({ ...existing, ndiEnabled: status.state === "running" }))
    return status
  }

  await ndiOutput.stop()
  ndiWindow?.destroy()
  ndiWindow = null
  await persistConfig((existing) => ({ ...existing, ndiEnabled: false }))
  return ndiOutput.getStatus()
})

// ARCHITECTURE.md section 65.6's original toggle only ever existed on the
// first-run setup screen — no way to turn it on/off afterward short of
// hand-editing config.json. Unlike set-ndi-enabled/set-enable-sermon-notes
// above, this can't just flip a running service's own flag: the WS server's
// listen host (127.0.0.1 vs 0.0.0.0) and the remote page's own StaticServer
// are both fixed at construction time (ARCHITECTURE.md section 24/65.6), so
// changing this genuinely requires tearing down and restarting AppCore —
// the same shutdown()-then-startServices() cycle complete-setup already
// runs on any other service-affecting config change. This is a real,
// visible interruption (mic/ASR/all WS clients briefly disconnect), which
// the dashboard confirms with the operator before calling this.
ipcMain.handle("set-allow-phone-remote", async (_event, payload: unknown) => {
  if (typeof payload !== "boolean") throw new Error("Invalid allowPhoneRemote value.")
  const store = getConfigStore()
  const existing = await store.load().catch(() => null)
  if (!existing) throw new Error("Services are not started yet.")
  // S-04: enabling the exposure IS the operator acknowledging the
  // trusted-network warning (the dashboard shows it before this call;
  // complete-setup's checkbox carries the same warning). Persisted so the
  // full warning text is never repeated at every later activation.
  const config: AppConfig = {
    ...existing,
    allowPhoneRemote: payload,
    ...(payload ? { allowPhoneRemoteWarningAck: true } : {}),
  }
  await store.save(config)
  try {
    return await startServices(config)
  } catch (error) {
    // Mirrors complete-setup's own recovery path: startServices opens
    // resources in stages, so a later listener failing must not leave
    // earlier ones (e.g. the old WS server) still bound.
    await shutdown()
    throw error
  }
})

// S-04: the dashboard's explicit first-enable warning calls this so the
// "trusted network" acknowledgment outlives the session. Harmless when
// the ack already exists.
ipcMain.handle("acknowledge-remote-network-warning", async () => {
  await persistConfig((existing) => ({ ...existing, allowPhoneRemoteWarningAck: true }))
  return { acknowledged: true }
})

/**
 * S-04: rotate and revoke the WS tokens from the dashboard, without a
 * service restart. Persisted first (ConfigStore.update, on the save
 * queue), then swapped into the RUNNING server — every session
 * authenticated with the rotated token is terminated by setTokens and
 * reported via the server's own onRejected path, and the token-bearing
 * URLs (OBS overlay link, phone remote link) are rebuilt from the new
 * values. Returns the same shape the dashboard's status handlers render,
 * so the UI refreshes from one response.
 */
ipcMain.handle("rotate-token", async (_event, payload: unknown) => {
  const kind = typeof payload === "object" && payload !== null ? (payload as Record<string, unknown>).kind : payload
  if (!isTokenKind(kind)) throw new Error("Invalid token kind.")
  if (!appCoreHandle || !currentTokens) throw new Error("Services are not started yet.")

  const rotatedAt = new Date().toISOString()
  const saved = await getConfigStore().update((existing) => ({
    ...existing,
    ...(kind === "operator" || kind === "both" ? { operatorToken: generateToken(), operatorTokenGeneratedAt: rotatedAt } : {}),
    ...(kind === "viewer" || kind === "both" ? { viewerToken: generateToken(), viewerTokenGeneratedAt: rotatedAt } : {}),
  }))
  if (!saved) throw new Error("Services are not started yet.")

  // Swap the LIVE tokens and revoke every session holding the old ones.
  // The old object must be replaced, not mutated: setTokens() keeps the
  // server's reference and the revocation report in one place.
  const nextTokens = { operatorToken: saved.operatorToken, viewerToken: saved.viewerToken }
  appCoreHandle.wsServer.setTokens(nextTokens)
  currentTokens = nextTokens

  const { overlayUrl, remoteUrl } = rebuildTokenUrls()
  currentOverlayUrl = overlayUrl ?? currentOverlayUrl
  currentRemoteUrl = remoteUrl
  // The NDI output embeds the overlay URL (viewer token): a rotated viewer
  // token would otherwise leave that page reconnecting forever with the
  // dead token until a full app restart.
  if (overlayUrl && ndiWindow && (kind === "viewer" || kind === "both")) {
    await ndiWindow.loadURL(overlayUrl).catch((err: unknown) => {
      logger.warn({
        component: "main",
        event: "ndi.reload-after-rotation-failed",
        error: err instanceof Error ? err.message : String(err),
      })
    })
  }

  logger.info({
    component: "main",
    event: "tokens.rotated",
    metadata: { kind },
  })

  return {
    port: appCoreHandle.wsServer.port,
    token: currentTokens.operatorToken,
    overlayUrl: currentOverlayUrl,
    remoteUrl: currentRemoteUrl,
    allowPhoneRemote: currentAllowPhoneRemote,
    operatorTokenGeneratedAt: saved.operatorTokenGeneratedAt,
    viewerTokenGeneratedAt: saved.viewerTokenGeneratedAt,
  }
})

ipcMain.handle("complete-setup", async (_event, payload: unknown) => {
  const payloadObject = typeof payload === "object" && payload !== null ? (payload as Record<string, unknown>) : {}

  const groqApiKey = String(payloadObject.groqApiKey ?? "").trim()
  const deepgramApiKey = String(payloadObject.deepgramApiKey ?? "").trim()
  const anthropicApiKey = String(payloadObject.anthropicApiKey ?? "").trim()
  // Section 166: keys are optional when the offline engine is installed (the installer ships it).
  if (!groqApiKey && !deepgramApiKey && !(await offlineEngineReadyFor({}))) {
    throw new Error(NO_TRANSCRIPTION_ENGINE_MESSAGE)
  }

  // ARCHITECTURE.md section 63.2/63.5: both default to the existing
  // established default (english/en) when the setup screen doesn't send
  // one — never trust an unrecognized value from the renderer, since it's
  // going straight into ConfigStore.
  const displayMode = DISPLAY_MODES.includes(payloadObject.displayMode as DisplayMode)
    ? (payloadObject.displayMode as DisplayMode)
    : "english"
  const uiLanguage = UI_LANGUAGES.includes(payloadObject.uiLanguage as UiLanguage)
    ? (payloadObject.uiLanguage as UiLanguage)
    : "en"
  // ARCHITECTURE.md section 65.6: opt-in, off by default — anything other
  // than a literal boolean true from the renderer is treated as false,
  // never trusted as "the operator meant to enable network exposure."
  const allowPhoneRemote = payloadObject.allowPhoneRemote === true
  const audioProfile = ["responsive", "balanced", "robust"].includes(String(payloadObject.audioProfile))
    ? (String(payloadObject.audioProfile) as AudioProfile)
    : "balanced"
  // ARCHITECTURE.md section 92: plain display strings, not secrets. Blank
  // input clears back to "no override" (the app's own neutral default),
  // rather than persisting an empty string forever.
  const organizationName = String(payloadObject.organizationName ?? "").trim()
  const accentColor = String(payloadObject.accentColor ?? "").trim()
  const asrStrategy = ASR_STRATEGIES.includes(payloadObject.asrStrategy as AsrStrategy)
    ? (payloadObject.asrStrategy as AsrStrategy)
    : undefined

  const store = getConfigStore()
  // A corrupt or unreadable existing config must not permanently block
  // setup — this handler's whole purpose is to write a fresh, valid one.
  // The exact failure the app hit on a real first run: a stale/malformed
  // config.json made ConfigStore.load() throw, which is correct for
  // load()'s own contract (fail loud on corruption) but would otherwise
  // make every subsequent complete-setup attempt fail the same way,
  // forever, with no way for the operator to recover short of manually
  // deleting the file.
  let existing: AppConfig | null = null
  try {
    existing = await store.load()
  } catch (err) {
    logger.warn({
      component: "main",
      event: "setup.existing-config-unreadable",
      error: err instanceof Error ? err.message : String(err),
    })
  }
  const config: AppConfig = {
    groqApiKey,
    ...(deepgramApiKey || existing?.deepgramApiKey
      ? { deepgramApiKey: deepgramApiKey || existing?.deepgramApiKey }
      : {}),
    ...(anthropicApiKey || existing?.anthropicApiKey
      ? { anthropicApiKey: anthropicApiKey || existing?.anthropicApiKey }
      : {}),
    microphoneId: existing?.microphoneId ?? null,
    operatorToken: existing?.operatorToken ?? generateToken(),
    // S-04: the age the dashboard shows comes from these timestamps; a
    // token carried over from a previous install keeps its original date.
    ...(existing?.operatorToken === undefined && existing?.operatorTokenGeneratedAt === undefined
      ? { operatorTokenGeneratedAt: new Date().toISOString() }
      : existing?.operatorTokenGeneratedAt ? { operatorTokenGeneratedAt: existing.operatorTokenGeneratedAt } : {}),
    // ARCHITECTURE.md section 65.3: not a setup-screen control (unlike
    // displayMode/uiLanguage) — "auto" is the confirmed default for every
    // fresh install; changeable afterward via the live dashboard toggle
    // only (set-verse-confirmation-mode), which persists it from then on.
    verseConfirmationMode: existing?.verseConfirmationMode ?? "auto",
    // ARCHITECTURE.md section 65.7: not a setup-screen control (same
    // reasoning as verseConfirmationMode above) — "off" is the confirmed
    // default for every fresh install; changeable afterward only via the
    // live dashboard toggle (set-enable-sermon-notes).
    enableSermonNotes: existing?.enableSermonNotes ?? false,
    // ARCHITECTURE.md sections 123-125: not setup-screen controls; live
    // toggles only (set-ai-feature), off by default for every install.
    ...(existing?.aiTranscriptCleanup === undefined ? {} : { aiTranscriptCleanup: existing.aiTranscriptCleanup }),
    ...(existing?.aiSemanticDetection === undefined ? {} : { aiSemanticDetection: existing.aiSemanticDetection }),
    ...(existing?.aiSermonCopilot === undefined ? {} : { aiSermonCopilot: existing.aiSermonCopilot }),
    // Re-running setup must not silently reset the operator's explicit AI service choice.
    ...(existing?.aiProvider === undefined ? {} : { aiProvider: existing.aiProvider }),
    // ARCHITECTURE.md section 82: not a setup-screen control (same
    // reasoning as verseConfirmationMode above) — "fullscreen" is the
    // confirmed default for every fresh install; changeable afterward
    // only via the live dashboard toggle (layout:set).
    verseLayout: existing?.verseLayout ?? "fullscreen",
    // ARCHITECTURE.md section 107: not a setup-screen control (same
    // reasoning as verseConfirmationMode above) — "ls1910" is the
    // confirmed default for every fresh install; changeable afterward via
    // the live dashboard toggle (set-french-translation).
    frenchTranslation: existing?.frenchTranslation ?? "ls1910",
    // ARCHITECTURE.md section 108: same reasoning — "classic" is the
    // confirmed default; changeable afterward via the live dashboard
    // toggle (set-overlay-template).
    overlayTemplate: existing?.overlayTemplate ?? "classic",
    viewerToken: existing?.viewerToken ?? generateToken(),
    ...(existing?.viewerToken === undefined && existing?.viewerTokenGeneratedAt === undefined
      ? { viewerTokenGeneratedAt: new Date().toISOString() }
      : existing?.viewerTokenGeneratedAt ? { viewerTokenGeneratedAt: existing.viewerTokenGeneratedAt } : {}),
    displayMode,
    uiLanguage,
    allowPhoneRemote,
    // The setup screen's checkbox itself spells out the network exposure
    // (S-04): enabling here records that acknowledgment, same as the
    // dashboard toggle does.
    ...(allowPhoneRemote ? { allowPhoneRemoteWarningAck: true } : {}),
    audioProfile: existing?.audioProfile ?? audioProfile,
    ndiEnabled: existing?.ndiEnabled ?? false,
    ...(organizationName || existing?.organizationName
      ? { organizationName: organizationName || existing?.organizationName }
      : {}),
    ...(accentColor || existing?.accentColor ? { accentColor: accentColor || existing?.accentColor } : {}),
    ...(asrStrategy || existing?.asrStrategy ? { asrStrategy: asrStrategy ?? existing?.asrStrategy } : {}),
  }
  await store.save(config)

  try {
    return await startServices(config)
  } catch (error) {
    // startServices opens resources in stages. If a later listener fails,
    // release every earlier listener before returning the IPC error.
    await shutdown()
    throw error
  }
})

/**
 * Persists one config change without clobbering concurrent ones
 * (ConfigStore.update is serialized). A failure is logged, not thrown:
 * the live setting already applied, and refusing the toggle because the
 * file could not be written would be worse than losing persistence once.
 * Returns whether the change reached the disk, so a caller whose setting is an
 * opt-in (cost, privacy) can tell the operator it will not survive a restart.
 */
async function persistConfig(mutate: (current: AppConfig) => AppConfig): Promise<boolean> {
  try {
    await getConfigStore().update(mutate)
    return true
  } catch (err) {
    logger.error({ component: "main", event: "config.persist-failed", error: err instanceof Error ? err.message : String(err) })
    return false
  }
}

ipcMain.handle("get-operator-connection-info", () => {
  if (!appCoreHandle || !currentTokens) {
    throw new Error("services are not started yet")
  }
  return { port: appCoreHandle.wsServer.port, token: currentTokens.operatorToken }
})

/**
 * ARCHITECTURE.md section 60.4 points 1-2: the renderer only ever asks
 * for a file to be picked — it never receives a raw filesystem path
 * back. dialog.showOpenDialog happens here in the main process, and the
 * actual file copy is deferred to confirm-media-import below: this
 * handler now only picks the file and returns a suggested title for the
 * renderer's confirmation step (ARCHITECTURE.md section 74) — the
 * title IS the voice-trigger phrase (section 60.3), so silently
 * defaulting to a filename-derived one without ever asking was a real
 * missing-feature gap, not a style choice.
 */
ipcMain.handle("import-media-file", async () => {
  if (!dashboardWindow) {
    throw new Error("dashboard window is not available")
  }
  if (!mediaLibrary) {
    throw new Error("media library is not initialized yet")
  }

  const result = await dialog.showOpenDialog(dashboardWindow, {
    title: "Import media",
    properties: ["openFile"],
    filters: [
      { name: "Images", extensions: ["jpg", "jpeg", "png", "webp"] },
      { name: "Video", extensions: ["mp4", "webm"] },
      { name: "Audio", extensions: ["mp3", "wav", "m4a"] },
    ],
  })
  if (result.canceled || result.filePaths.length === 0) {
    return { canceled: true as const }
  }

  const filePath = result.filePaths[0] as string
  const kind = inferMediaKind(filePath)
  if (!kind) {
    return { canceled: false as const, error: "That file type isn't supported." }
  }

  pendingMediaImport = { filePath, kind }
  return { canceled: false as const, needsTitle: true as const, suggestedTitle: deriveTitleFromFilename(filePath) }
})

/**
 * ARCHITECTURE.md section 112: a file dragged from Windows Explorer onto
 * the dashboard. The preload turns the dropped File into its path with
 * webUtils.getPathForFile() (the renderer itself never sees it) and sends
 * it here, where it is checked before any filesystem access, then joins
 * the exact same pending-import -> title confirmation -> copy flow as the
 * file picker. Content, size and title are validated by MediaLibrary.
 */
ipcMain.handle("import-media-drop", async (_event, droppedPath: unknown) => {
  if (!mediaLibrary) {
    throw new Error("media library is not initialized yet")
  }
  const check = checkDroppedPath(droppedPath)
  if (!check.ok) {
    logger.info({ component: "main", event: "media.drop-rejected", metadata: { reason: check.error } })
    return { canceled: false as const, error: check.error }
  }
  let isFile = false
  try {
    isFile = (await stat(check.filePath)).isFile()
  } catch {
    isFile = false
  }
  if (!isFile) {
    return { canceled: false as const, error: "That item is not a file (folders can't be imported)." }
  }
  pendingMediaImport = { filePath: check.filePath, kind: check.kind }
  return { canceled: false as const, needsTitle: true as const, suggestedTitle: deriveTitleFromFilename(check.filePath) }
})

/**
 * ARCHITECTURE.md section 74: completes the import started by
 * import-media-file above, once the operator has confirmed or edited
 * the suggested title in the renderer's own dialog. Still the only place
 * the actual file copy happens — the renderer supplies just the final
 * title text, never a path.
 */
ipcMain.handle("confirm-media-import", async (_event, title: string) => {
  if (!mediaLibrary) {
    throw new Error("media library is not initialized yet")
  }
  const pending = pendingMediaImport
  if (!pending) {
    return { error: "No import is pending — pick a file again." }
  }

  // A title problem keeps the file pending so the operator can fix the
  // title in the still-open dialog and confirm again. It used to clear the
  // pending file first, so a duplicate title forced re-picking the file.
  const trimmedTitle = typeof title === "string" ? title.trim() : ""
  if (!trimmedTitle) {
    return { error: "Title cannot be empty." }
  }

  try {
    const cue = await mediaLibrary.import(pending.filePath, trimmedTitle, pending.kind)
    pendingMediaImport = null
    logger.info({ component: "main", event: "media.imported", metadata: { id: cue.id, kind: cue.kind } })
    return { cue }
  } catch (err) {
    const retryable = err instanceof MediaImportError && isTitleErrorCode(err.code)
    if (!retryable) pendingMediaImport = null
    logger.warn({
      component: "main",
      event: "media.import-failed",
      metadata: { code: err instanceof MediaImportError ? err.code : "io", retryable },
      error: err instanceof Error ? err.message : String(err),
    })
    return { error: err instanceof Error ? err.message : String(err) }
  }
})

/** ARCHITECTURE.md section 74: the operator dismissed the title dialog without confirming — discard the pending file, nothing is imported. */
ipcMain.handle("cancel-media-import", async () => {
  pendingMediaImport = null
})

ipcMain.handle("list-media-cues", () => {
  return mediaLibrary?.list() ?? []
})

/**
 * ARCHITECTURE.md section 78: the dashboard's Voice Commands reference
 * needs to show what to actually SAY, not just which terms exist — each
 * entry's own first trigger phrase (glossary.ts's own "each entry is its
 * own English or French trigger phrase" — English entries use "define
 * X", French ones use "definis X"/"que veut dire X", never a single
 * universal template across both). GLOSSARY is a fixed, compiled-in
 * dataset, so this is a plain read, no live state to manage.
 */
ipcMain.handle("list-glossary-terms", () => {
  return GLOSSARY.map((entry) => ({ term: entry.term, examplePhrase: entry.phrases[0] }))
})

/**
 * ARCHITECTURE.md section 74: the operator confirmed a real bug — an
 * import made with the wrong file, or a title with a typo, had no fix
 * short of restarting the app and hoping the stale metadata didn't
 * survive. Rename and delete let a mistake be corrected directly.
 */
ipcMain.handle("rename-media-cue", async (_event, id: string, newTitle: string) => {
  if (!mediaLibrary) {
    throw new Error("media library is not initialized yet")
  }
  try {
    const cue = await mediaLibrary.rename(id, newTitle)
    logger.info({ component: "main", event: "media.renamed", metadata: { id: cue.id } })
    return { cue }
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) }
  }
})

ipcMain.handle("delete-media-cue", async (_event, id: string) => {
  if (!mediaLibrary) {
    throw new Error("media library is not initialized yet")
  }
  try {
    const removed = await mediaLibrary.remove(id)
    if (removed) logger.info({ component: "main", event: "media.deleted", metadata: { id } })
    return { removed }
  } catch (err) {
    return { removed: false, error: err instanceof Error ? err.message : String(err) }
  }
})

function capitalizeBookName(book: string): string {
  return book.replace(/\b\w/g, (c) => c.toUpperCase())
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
}

/**
 * ARCHITECTURE.md section 65.8: a "quote card" image (verse text +
 * reference), rendered by loading a small standalone HTML page into a
 * hidden BrowserWindow and screenshotting it via Electron's own
 * capturePage() — no new dependency (a hand-rolled image-encoding library
 * would need one), and no custom rendering logic of its own to get wrong,
 * unlike e.g. a hand-vendored QR encoder (section 65.6's own reasoning for
 * why THAT idea was simplified instead). Colors/typography are a
 * simplified, system-font approximation of the overlay's own card styling
 * (Georgia serif, not the overlay's Google-Fonts Instrument Serif) — a
 * static export image loaded via a data: URL can't reliably wait on a
 * network font fetch before capture, so this avoids that race entirely.
 */
async function renderQuoteCardPng(entry: SessionEntry): Promise<Buffer> {
  const reference = `${capitalizeBookName(entry.reference.book)} ${entry.reference.chapter}:${entry.reference.verse}`
  return renderCardPng(entry.text, reference)
}

/** The shared renderer behind verse cards (section 65.8) and the AI-selected cards of section 126. */
async function renderCardPng(text: string, label: string): Promise<Buffer> {
  const html = `<!DOCTYPE html>
<html><head><style>
  * { margin: 0; padding: 0; box-sizing: border-box; }
  body {
    width: 1920px; height: 1080px;
    display: flex; align-items: center; justify-content: center;
    background: #0a0a12;
    background-image:
      radial-gradient(at 15% 20%, rgba(124, 107, 255, 0.35) 0px, transparent 45%),
      radial-gradient(at 85% 85%, rgba(255, 111, 174, 0.3) 0px, transparent 45%);
  }
  .card { max-width: 1400px; padding: 80px; text-align: center; }
  .text { font-family: Georgia, "Times New Roman", serif; font-size: 56px; line-height: 1.5; color: #f5f5fb; }
  .ref {
    margin-top: 40px; font-family: Consolas, monospace; font-size: 26px;
    letter-spacing: 0.1em; text-transform: uppercase; color: #a996ff; font-weight: 700;
  }
</style></head>
<body>
  <div class="card">
    <div class="text">${escapeHtml(text)}</div>
    <div class="ref">${escapeHtml(label)}</div>
  </div>
</body></html>`

  // Renders already-escaped static HTML only: no script needed, so none allowed.
  const win = new BrowserWindow({
    width: 1920,
    height: 1080,
    show: false,
    webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, javascript: false },
  })
  try {
    await win.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(html))
    const image = await win.webContents.capturePage()
    return image.toPNG()
  } finally {
    win.destroy()
  }
}

/**
 * ARCHITECTURE.md section 65.8: a plain-text transcript plus one quote-
 * card PNG per shown verse, saved to an operator-chosen folder — this
 * only repackages already-verified data the pipeline produced, nothing
 * inferred or AI-picked (the research's own "poor fit" finding for
 * AI-selected highlight moments).
 */
/**
 * ARCHITECTURE.md section 79: the dashboard's History view reads the raw
 * entries and aggregates them itself (most-shown verses, per-day
 * grouping) — main.ts stays a thin passthrough, same division of
 * responsibility as list-media-cues.
 */
ipcMain.handle("get-pipeline-latency", () => {
  return appCoreHandle?.getPipelineLatency() ?? null
})

/**
 * The set of connected WebSocket clients and their per-client round-trip
 * latency history, read by the dashboard's network diagnostics panel over
 * Electron IPC. Same "main process only, renderer reads only" boundary as
 * get-pipeline-latency.
 */
ipcMain.handle("get-ws-client-latency", () => {
  return appCoreHandle?.getWsClientLatency() ?? []
})

/**
 * ARCHITECTURE.md section 130: sermon-prep import. The renderer sends only
 * the pasted text; parsing, bounding and known-valid validation happen in
 * AppCore. The result is references only — showing one is an ordinary
 * verse:override from the dashboard.
 */
ipcMain.handle("import-sermon-prep", (_event, text: unknown) => {
  if (!appCoreHandle) throw new Error("services are not started yet")
  return appCoreHandle.importSermonPrep(text)
})

ipcMain.handle("get-sermon-prep", () => {
  return appCoreHandle?.getSermonPrep() ?? null
})

ipcMain.handle("clear-sermon-prep", () => {
  appCoreHandle?.clearSermonPrep()
})

// ARCHITECTURE.md section 141.4: import sermon notes from .txt / .md / .docx
// via native file dialog (host path never returned to renderer; bounded <= 5 MiB).
ipcMain.handle("import-sermon-prep-file", async () => {
  if (!appCoreHandle || !dashboardWindow) throw new Error("Services are not started yet.")
  const picked = await dialog.showOpenDialog(dashboardWindow, {
    properties: ["openFile"],
    filters: [{ name: "Sermon notes", extensions: ["txt", "md", "docx"] }],
  })
  if (picked.canceled || picked.filePaths.length === 0) return { canceled: true as const }
  const filePath = picked.filePaths[0] as string
  const info = await stat(filePath)
  if (info.size > MAX_DOCX_COMPRESSED_BYTES) {
    return { canceled: false as const, error: "File exceeds the 5 MiB limit." }
  }
  const lower = filePath.toLowerCase()
  let text: string
  try {
    if (lower.endsWith(".docx")) {
      text = extractSermonPrepTextFromDocx(await readFile(filePath))
    } else {
      text = await readFile(filePath, "utf8")
    }
  } catch (err) {
    return { canceled: false as const, error: err instanceof Error ? err.message : String(err) }
  }
  const trimmed = text.slice(0, 20_000)
  const outcome = appCoreHandle.importSermonPrep(trimmed)
  return { canceled: false as const, text: trimmed, outcome }
})

// ARCHITECTURE.md section 141.4: export edited/generated service summary to PDF
// via Electron's built-in printToPDF() on a hidden sandboxed window (zero new deps).
ipcMain.handle("export-service-summary-pdf", async (_event, payload: unknown) => {
  if (!appCoreHandle || !dashboardWindow) throw new Error("Services are not started yet.")
  if (typeof payload !== "object" || payload === null) throw new Error("Invalid summary PDF payload.")
  const body = payload as Record<string, unknown>
  const summaryText = typeof body.summaryText === "string" ? body.summaryText.trim() : ""
  if (!summaryText || summaryText.length > MAX_SUMMARY_PRINT_CHARS) {
    return { canceled: false as const, error: "Summary text is empty or too long." }
  }
  const dateStamp = new Date().toISOString().slice(0, 10)
  const saveResult = await dialog.showSaveDialog(dashboardWindow, {
    defaultPath: `service-summary-${dateStamp}.pdf`,
    filters: [{ name: "PDF", extensions: ["pdf"] }],
  })
  if (saveResult.canceled || !saveResult.filePath) return { canceled: true as const }

  const language = activeConfig?.uiLanguage ?? "en"
  const html = buildSummaryPrintHtml({
    title: typeof body.title === "string" && body.title.trim() ? body.title.trim() : (language === "fr" ? "Résumé de la prédication" : "Service Summary"),
    organizationName: activeConfig?.organizationName,
    dateLabel: dateStamp,
    summaryText,
    verses: appCoreHandle.getSessionEntries(),
    language,
  })

  const printWin = new BrowserWindow({
    show: false,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  })
  try {
    await printWin.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
    const pdfBytes = await printWin.webContents.printToPDF({ printBackground: true, pageSize: "A4" })
    await writeFile(saveResult.filePath, pdfBytes)
    logger.info({ component: "main", event: "service-summary.pdf-exported" })
    return { canceled: false as const, path: saveResult.filePath }
  } finally {
    if (!printWin.isDestroyed()) printWin.destroy()
  }
})

// ARCHITECTURE.md section 142.1: Reading Mode Auto-Follow toggle
ipcMain.handle("set-reading-mode", async (_event, payload: unknown) => {
  const body = typeof payload === "object" && payload !== null ? (payload as Record<string, unknown>) : {}
  const enabled = Boolean(body.enabled)
  const autoShow = Boolean(body.autoShow)
  appCoreHandle?.setReadingMode(enabled, autoShow)
  if (activeConfig) activeConfig = { ...activeConfig, readingModeEnabled: enabled, readingModeAutoShow: autoShow }
  await getConfigStore().update((existing) => ({ ...existing, readingModeEnabled: enabled, readingModeAutoShow: autoShow }))
  return { enabled, autoShow }
})

// ARCHITECTURE.md section 142.5: Offline local vector proposer toggle (suggestion-only)
ipcMain.handle("set-offline-vector", async (_event, enabled: unknown) => {
  const flag = Boolean(enabled)
  appCoreHandle?.setOfflineVectorEnabled(flag)
  if (activeConfig) activeConfig = { ...activeConfig, offlineVectorEnabled: flag }
  await getConfigStore().update((existing) => ({ ...existing, offlineVectorEnabled: flag }))
  return { enabled: flag }
})

// ARCHITECTURE.md section 142.5: Instant offline BM25 keyword search over local Bible
ipcMain.handle("search-bible-keywords", async (_event, payload: unknown) => {
  const body = typeof payload === "object" && payload !== null ? (payload as Record<string, unknown>) : {}
  const query = typeof body.query === "string" ? body.query.trim() : ""
  const limit = typeof body.limit === "number" ? body.limit : 10
  if (!query) return { hits: [] }
  if (!sharedBibleSearch) {
    const data = await getOfflineBibleData().catch(() => null)
    if (data) {
      const idx = await BibleSearchIndex.buildAsync(data)
      sharedBibleSearch = { data, index: idx }
    }
  }
  return { hits: sharedBibleSearch ? sharedBibleSearch.index.search(query, limit) : [] }
})

// ARCHITECTURE.md section 142.3: Church domain glossary (ASR boosting)
ipcMain.handle("set-church-glossary", async (_event, rawTerms: unknown) => {
  const terms = normalizeChurchGlossary(
    typeof rawTerms === "string" || Array.isArray(rawTerms) ? (rawTerms as string | readonly string[]) : []
  )
  groqAsr?.setGlossaryTerms(terms)
  deepgramAsr?.setGlossaryTerms(terms)
  if (activeConfig) activeConfig = { ...activeConfig, churchGlossary: terms }
  await getConfigStore().update((existing) => ({ ...existing, churchGlossary: terms }))
  return { terms }
})

// ARCHITECTURE.md section 142.3: One-click pre-service health check
ipcMain.handle("run-pre-service-health-check", async () => {
  const displays = screen.getAllDisplays()
  const primaryId = screen.getPrimaryDisplay().id
  const externalDisplays = displays.filter((d) => d.id !== primaryId).length
  const wsClients = appCoreHandle?.getWsClientLatency() ?? []
  const viewerClients = wsClients.filter((c) => c.role === "viewer").length
  return runPreServiceHealthCheck({
    hasCloudAsrKey: Boolean(activeConfig?.groqApiKey || activeConfig?.deepgramApiKey),
    localAsrReady: localAsr !== null,
    offlineBibleLoaded: sharedBibleSearch !== null || offlineBibleDataPromise !== null,
    bibleLookupProbe: localizedVerseSource
      ? async () => (await localizedVerseSource!.getVerse({ book: "john", chapter: 3, verse: 16 })) !== null
      : undefined,
    wsRunning: appCoreHandle !== null,
    overlayClients: viewerClients,
    obsEnabled: Boolean(activeConfig?.obsEnabled),
    obsConnected: obsControl?.getStatus().state === "CONNECTED",
    externalDisplays,
    externalControlEnabled: Boolean(activeConfig?.externalControlEnabled),
    externalControlListening: externalControlServer?.listening ?? false,
  })
})

// ARCHITECTURE.md section 142.3: Sanitized time-range diagnostic log export
ipcMain.handle("export-sanitized-logs", async (_event, minutesRaw: unknown) => {
  if (!dashboardWindow) throw new Error("Dashboard window unavailable.")
  const minutes = typeof minutesRaw === "number" && Number.isFinite(minutesRaw) && minutesRaw > 0 ? Math.min(minutesRaw, 1440) : 60
  const sinceMs = Date.now() - minutes * 60_000
  const result = exportSanitizedLogs(recentLogLines.join("\n"), { sinceMs })
  const dateStamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-")
  const saveResult = await dialog.showSaveDialog(dashboardWindow, {
    defaultPath: `churchoverlay-logs-${dateStamp}.jsonl`,
    filters: [{ name: "JSON Lines", extensions: ["jsonl", "log", "txt"] }],
  })
  if (saveResult.canceled || !saveResult.filePath) return { canceled: true as const }
  await writeFile(saveResult.filePath, result.content, "utf8")
  return { canceled: false as const, path: saveResult.filePath, lineCount: result.lineCount, truncated: result.truncated }
})

// ARCHITECTURE.md section 142.4: Offline pure-TS QR SVG generator for /live & /remote
ipcMain.handle("generate-qr-svg", (_event, urlRaw: unknown) => {
  const url = typeof urlRaw === "string" ? urlRaw.trim() : ""
  if (!url || url.length > 270 || (!url.startsWith("http://") && !url.startsWith("https://"))) {
    throw new Error("Invalid URL for QR generation.")
  }
  return { svg: renderQrSvg(url) }
})

// ARCHITECTURE.md section 142.6: Multi-format local Bible importer
ipcMain.handle("list-custom-bibles", async () => {
  return { bibles: await getCustomBibleStore().list() }
})

ipcMain.handle("import-custom-bible", async () => {
  if (!dashboardWindow) throw new Error("Dashboard window unavailable.")
  const picked = await dialog.showOpenDialog(dashboardWindow, {
    title: "Import Bible (Zefania / OSIS / OpenSong XML / JSON)",
    properties: ["openFile"],
    filters: [{ name: "Bible files", extensions: ["xml", "json", "xmm", "osis"] }],
  })
  if (picked.canceled || picked.filePaths.length === 0) return { canceled: true as const }
  const filePath = picked.filePaths[0] as string
  const fileStats = await stat(filePath)
  if (fileStats.size > MAX_BIBLE_IMPORT_BYTES) {
    return { canceled: false as const, error: "File exceeds the 15 MiB limit." }
  }
  try {
    const raw = await readFile(filePath)
    const fallbackName = filePath.split(/[\\/]/).pop()?.replace(/\.[^.]+$/, "") ?? "Imported Bible"
    const meta = await getCustomBibleStore().importFile(raw, fallbackName)
    logger.info({ component: "main", event: "custom-bible.imported", metadata: { id: meta.id, verses: meta.verseCount, format: meta.format } })
    return { canceled: false as const, bible: meta }
  } catch (err) {
    return { canceled: false as const, error: err instanceof Error ? err.message : "Could not parse Bible file." }
  }
})

ipcMain.handle("remove-custom-bible", async (_event, idRaw: unknown) => {
  const id = typeof idRaw === "string" ? idRaw.trim() : ""
  const removed = await getCustomBibleStore().remove(id)
  return { removed }
})

// ARCHITECTURE.md section 142.7: Loopback OSC & HTTP external control (Stream Deck / Companion)
ipcMain.handle("get-external-control-status", () => {
  return {
    enabled: Boolean(activeConfig?.externalControlEnabled),
    listening: externalControlServer?.listening ?? false,
    oscPort: externalControlServer?.oscPort ?? activeConfig?.externalControlOscPort ?? DEFAULT_OSC_PORT,
    httpPort: externalControlServer?.httpPort ?? activeConfig?.externalControlHttpPort ?? DEFAULT_CONTROL_HTTP_PORT,
  }
})

ipcMain.handle("set-external-control", async (_event, payload: unknown) => {
  const body = typeof payload === "object" && payload !== null ? (payload as Record<string, unknown>) : {}
  const enabled = Boolean(body.enabled)
  const oscPort =
    typeof body.oscPort === "number" && Number.isInteger(body.oscPort) && body.oscPort >= 1024 && body.oscPort <= 65535
      ? body.oscPort
      : DEFAULT_OSC_PORT
  const httpPort =
    typeof body.httpPort === "number" && Number.isInteger(body.httpPort) && body.httpPort >= 1024 && body.httpPort <= 65535
      ? body.httpPort
      : DEFAULT_CONTROL_HTTP_PORT
  const updated = await getConfigStore().update((existing) => ({
    ...existing,
    externalControlEnabled: enabled,
    externalControlOscPort: oscPort,
    externalControlHttpPort: httpPort,
  }))
  if (updated) {
    activeConfig = updated
    await syncExternalControlServer(updated)
  }
  return {
    enabled,
    listening: externalControlServer?.listening ?? false,
    oscPort: externalControlServer?.oscPort ?? oscPort,
    httpPort: externalControlServer?.httpPort ?? httpPort,
  }
})

// ARCHITECTURE.md section 142.8: On-demand release update checker
ipcMain.handle("check-for-updates", async () => {
  return checkForUpdates({ currentVersion: app.getVersion() })
})

ipcMain.handle("open-release-url", async (_event, urlRaw: unknown) => {
  const url = typeof urlRaw === "string" ? urlRaw.trim() : ""
  if (!url.startsWith(ALLOWED_RELEASE_URL_PREFIX)) {
    throw new Error("Refusing to open untrusted release URL.")
  }
  await shell.openExternal(url)
  return { ok: true }
})

ipcMain.handle("get-session-history", () => {
  return appCoreHandle?.getSessionHistory() ?? []
})

ipcMain.handle("export-session", async () => {
  if (!dashboardWindow) {
    throw new Error("dashboard window is not available")
  }
  if (!appCoreHandle) {
    throw new Error("services are not started yet")
  }

  const entries = appCoreHandle.getSessionEntries()
  if (entries.length === 0) {
    return { canceled: false as const, error: "Nothing was shown this session yet." }
  }

  const result = await dialog.showOpenDialog(dashboardWindow, {
    title: "Choose a folder to export to",
    properties: ["openDirectory", "createDirectory"],
  })

  if (result.canceled || result.filePaths.length === 0) {
    return { canceled: true as const }
  }
  const targetDir = result.filePaths[0] as string

  const transcriptLines = entries.map((entry) => {
    const reference = `${capitalizeBookName(entry.reference.book)} ${entry.reference.chapter}:${entry.reference.verse}`
    const time = new Date(entry.timestamp).toLocaleTimeString()
    return `[${time}] ${reference} (${entry.translation})\n${entry.text}\n`
  })
  await writeFile(join(targetDir, "transcript.txt"), transcriptLines.join("\n"), "utf8")
  const uniqueReferences = new Set(entries.map((entry) =>
    `${entry.reference.book} ${entry.reference.chapter}:${entry.reference.verse}`))
  // ARCHITECTURE.md section 132: verses with times, dropped transcripts, mic
  // dropouts, latency and echo warnings, in the JSON and as a short FR/EN text.
  const healthReport = buildServiceHealthReport({
    entries,
    health: appCoreHandle.getServiceHealth(),
    latency: appCoreHandle.getPipelineLatency(),
  })
  const report = {
    generatedAt: new Date().toISOString(),
    shownVerseCount: entries.length,
    uniqueReferenceCount: uniqueReferences.size,
    startedAt: entries[0]?.timestamp ?? null,
    lastShownAt: entries.at(-1)?.timestamp ?? null,
    references: [...uniqueReferences],
    health: healthReport.json,
  }
  await writeFile(join(targetDir, "service-report.json"), JSON.stringify(report, null, 2), "utf8")
  await writeFile(join(targetDir, "service-health.txt"), healthReport.text, "utf8")

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]
    if (!entry) continue
    const png = await renderQuoteCardPng(entry)
    await writeFile(join(targetDir, `quote-card-${i + 1}.png`), png)
  }

  logger.info({ component: "main", event: "session.exported", metadata: { count: entries.length, targetDir } })
  return { canceled: false as const, count: entries.length, targetDir }
})

ipcMain.handle("export-rehearsal", async () => {
  if (!dashboardWindow) {
    throw new Error("dashboard window is not available")
  }
  if (!appCoreHandle) {
    throw new Error("services are not started yet")
  }

  const entries = appCoreHandle.getSessionEntries()
  if (entries.length === 0) {
    return { canceled: false as const, error: "Nothing was shown this session yet." }
  }

  const result = await dialog.showOpenDialog(dashboardWindow, {
    title: "Choose a folder to export rehearsal report to",
    properties: ["openDirectory", "createDirectory"],
  })

  if (result.canceled || result.filePaths.length === 0) {
    return { canceled: true as const }
  }
  const targetDir = result.filePaths[0] as string

  const uniqueReferences = new Set(entries.map((entry) =>
    `${entry.reference.book} ${entry.reference.chapter}:${entry.reference.verse}`))
  const report = {
    generatedAt: new Date().toISOString(),
    shownVerseCount: entries.length,
    uniqueReferenceCount: uniqueReferences.size,
    startedAt: entries[0]?.timestamp ?? null,
    lastShownAt: entries.at(-1)?.timestamp ?? null,
    references: [...uniqueReferences],
  }
  await writeFile(join(targetDir, "rehearsal-report.json"), JSON.stringify(report, null, 2), "utf8")

  logger.info({ component: "main", event: "rehearsal.exported", metadata: { count: entries.length, targetDir } })
  return { canceled: false as const, count: entries.length, targetDir }
})

ipcMain.handle("export-diagnostics", async () => {
  if (!dashboardWindow) throw new Error("dashboard window is not available")
  // Exportable even when the services never started: that is exactly when the log is needed.
  const result = await dialog.showOpenDialog(dashboardWindow, {
    title: "Choose a folder to export diagnostics to",
    properties: ["openDirectory", "createDirectory"],
  })
  if (result.canceled || result.filePaths.length === 0) return { canceled: true as const }
  const targetDir = result.filePaths[0] as string
  const path = join(targetDir, "churchoverlay-diagnostics.json")
  const recentLines = logRing.lines()
  const desktopLog = {
    path: logSink?.file.path ?? null,
    ...(logSink ? { file: logSink.file.stats(), consoleFailures: logSink.consoleFailures() } : {}),
    recentLines: recentLines.length,
  }
  const diagnostics = appCoreHandle ? appCoreHandle.getDiagnostics() : { servicesStarted: false }
  await writeFile(path, JSON.stringify({ ...diagnostics, desktopLog }, null, 2), "utf8")
  // The in-memory ring (already secret-redacted) travels with the export.
  await writeFile(join(targetDir, "churchoverlay-recent-log.jsonl"), recentLines.join("\n") + "\n", "utf8").catch((err) => {
    logger.warn({ component: "main", event: "diagnostics.recent-log-failed", error: String(err) })
  })
  logger.info({ component: "main", event: "diagnostics.exported", metadata: { targetDir } })
  return { canceled: false as const, path }
})

/**
 * ARCHITECTURE.md section 93: the post-service AI copilot summary — a
 * strictly one-shot, operator-triggered digest of already-validated data
 * (verses actually shown, plus sermon notes text the dashboard already
 * accumulated), never a live agent. Requires the same Groq API key
 * already configured for ASR/sermon notes — no new credential, no new
 * vendor. Errors are returned, never silently swallowed (AGENTS.md
 * section 46) — a missing key or a failed Groq call surfaces to the
 * operator exactly like any other setup/runtime error in this file.
 */
ipcMain.handle("generate-service-summary", async (_event, sermonNotesText: unknown) => {
  if (!appCoreHandle || !activeConfig) {
    throw new Error("services are not started yet")
  }
  const entries = appCoreHandle.getSessionEntries()
  const notesText = typeof sermonNotesText === "string" ? sermonNotesText : ""
  if (entries.length === 0 && !notesText.trim()) {
    return { error: "Nothing was shown or noted this session yet." }
  }
  if (!activeConfig.groqApiKey) {
    // Section 169: with no key, the service sheet is built here, offline,
    // from the verses actually shown. Nothing is sent anywhere.
    const summary = buildOfflineServiceSheet(entries, {
      language: activeConfig.uiLanguage === "fr" ? "fr" : "en",
      organizationName: activeConfig.organizationName,
      date: new Date(),
    })
    logger.info({ component: "main", event: "service-summary.offline", metadata: { verseCount: entries.length } })
    return { summary, offline: true as const }
  }
  try {
    const generator = new SermonNotesGenerator({ apiKey: activeConfig.groqApiKey })
    const input = buildServiceSummaryInput(entries, notesText)
    const summary = await generator.summarize(input, SERVICE_SUMMARY_SYSTEM_PROMPT)
    logger.info({ component: "main", event: "service-summary.generated", metadata: { verseCount: entries.length } })
    return { summary }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    logger.error({ component: "main", event: "service-summary.failed", error: message })
    return { error: message }
  }
})

/**
 * ARCHITECTURE.md section 126: post-service extras (French + English recap,
 * AI-selected quote cards, notes export), a strictly one-shot extension of the
 * section 93 summary. Needs the Anthropic key; built only from the verses
 * actually shown plus the notes text the dashboard already holds. The
 * validated result is kept in memory so the export writes exactly what the
 * operator saw. Errors are returned, scrubbed (AGENTS.md sections 24, 46).
 */
const serviceExtrasBudget = new CallBudget(3)
let serviceExtrasBusy = false
let lastServiceExtras: { extras: ServiceExtras; entries: readonly SessionEntry[]; notesText: string } | null = null
const MAX_EXTRAS_NOTES_IPC_CHARS = 20_000

function describeExtrasCard(card: ServiceExtras["cards"][number]): { kind: "verse" | "note"; label: string; text: string } {
  return card.kind === "verse"
    ? {
        kind: "verse",
        label: `${capitalizeBookName(card.entry.reference.book)} ${card.entry.reference.chapter}:${card.entry.reference.verse}`,
        text: card.entry.text,
      }
    : { kind: "note", label: "Sermon note (AI)", text: card.text }
}

ipcMain.handle("generate-service-extras", async (_event, sermonNotesText: unknown) => {
  if (!appCoreHandle || !activeConfig) {
    throw new Error("services are not started yet")
  }
  const entries = appCoreHandle.getSessionEntries()
  const notesText = typeof sermonNotesText === "string" ? sermonNotesText.slice(-MAX_EXTRAS_NOTES_IPC_CHARS) : ""
  if (entries.length === 0 && !notesText.trim()) {
    return { error: "Nothing was shown or noted this session yet." }
  }
  const extrasCompleter = createTextCompleter(activeConfig)
  if (!extrasCompleter) {
    return { error: "An AI provider with its API key (Anthropic, or the free Groq option) is required for the recap, quote cards and notes export." }
  }
  if (serviceExtrasBusy) return { error: "A recap is already being generated." }
  if (!serviceExtrasBudget.tryTake()) return { error: "Too many requests. Try again in a minute." }
  serviceExtrasBusy = true
  try {
    const extras = await new ServiceExtrasGenerator(extrasCompleter).generate(entries, notesText)
    lastServiceExtras = { extras, entries, notesText }
    logger.info({ component: "main", event: "service-extras.generated", metadata: { verseCount: entries.length, cards: extras.cards.length } })
    return { extras: { recap: extras.recap, cards: extras.cards.map(describeExtrasCard) } }
  } catch (err) {
    const message = scrubSecrets(err instanceof Error ? err.message : String(err))
    logger.error({ component: "main", event: "service-extras.failed", error: message })
    return { error: message }
  } finally {
    serviceExtrasBusy = false
  }
})

/** Export the current session transcript as Markdown for post-service review. */
ipcMain.handle("export-session-transcript", async () => {
  if (!appCoreHandle) {
    throw new Error("services are not started yet")
  }
  const markdown = appCoreHandle.getSessionTranscriptMarkdown()
  if (!dashboardWindow) {
    throw new Error("dashboard window is not available")
  }
  const result = await dialog.showSaveDialog(dashboardWindow, {
    title: "Export Session Transcript",
    defaultPath: `church-overlay-transcript-${new Date().toISOString().split("T")[0]}.md`,
    filters: [{ name: "Markdown", extensions: ["md"] }],
  })
  if (result.canceled || !result.filePath) {
    return { canceled: true as const }
  }
  try {
    await writeFile(result.filePath, markdown, "utf8")
    logger.info({ component: "main", event: "transcript.exported", metadata: { path: result.filePath } })
    return { canceled: false as const, path: result.filePath }
  } catch (err) {
    const message = scrubSecrets(err instanceof Error ? err.message : String(err))
    logger.error({ component: "main", event: "transcript.export.failed", error: message })
    return { canceled: false as const, error: message }
  }
})

ipcMain.handle("export-service-extras", async () => {
  if (!dashboardWindow) {
    throw new Error("dashboard window is not available")
  }
  if (!lastServiceExtras) {
    return { error: "Generate the recap first." }
  }
  const result = await dialog.showOpenDialog(dashboardWindow, {
    title: "Choose a folder to export to",
    properties: ["openDirectory", "createDirectory"],
  })
  if (result.canceled || result.filePaths.length === 0) {
    return { canceled: true as const }
  }
  const targetDir = result.filePaths[0] as string
  try {
    const { extras, entries, notesText } = lastServiceExtras
    const cardFiles = extras.cards.map((_card, i) => `quote-card-ai-${i + 1}.png`)
    for (let i = 0; i < extras.cards.length; i++) {
      const card = describeExtrasCard(extras.cards[i] as ServiceExtras["cards"][number])
      await writeFile(join(targetDir, cardFiles[i] as string), await renderCardPng(card.text, card.label))
    }
    const markdown = buildServiceNotesMarkdown({
      title: activeConfig?.organizationName?.trim() || "Service notes",
      date: new Date().toISOString().slice(0, 10),
      extras,
      entries,
      notesText,
      cardFiles,
    })
    await writeFile(join(targetDir, "service-notes.md"), markdown, "utf8")
    logger.info({ component: "main", event: "service-extras.exported", metadata: { cards: cardFiles.length, targetDir } })
    return { canceled: false as const, targetDir, count: cardFiles.length }
  } catch (err) {
    const message = scrubSecrets(err instanceof Error ? err.message : String(err))
    logger.error({ component: "main", event: "service-extras.export-failed", error: message })
    return { error: message }
  }
})

async function shutdownNow(): Promise<void> {
  // The last overlay edit should reach disk before AppCore (and its state) goes away, but a failed
  // flush must never leave the core, the ports or the engine running: best effort, always continue.
  try {
    await overlayStyleController?.flush()
  } catch (err) {
    logger.error({ component: "main", event: "shutdown.overlay-style-flush-failed", error: err instanceof Error ? err.message : String(err) })
  }
  // The offline engine is a separate OS process: always stopped here so it
  // can never outlive the app and squat a port (this project has been
  // bitten by zombie child processes before).
  const whisper = localWhisperServer
  localWhisperServer = null
  localAsr = null
  await whisper?.stop().catch(() => {})
  const output = ndiOutput
  ndiOutput = null
  await output?.stop().catch((err) => {
    logger.error({ component: "ndi", event: "shutdown.failed", error: String(err) })
  })
  ndiWindow?.destroy()
  ndiWindow = null
  closeHallScreenWindow()
  if (externalControlServer) {
    const ext = externalControlServer
    externalControlServer = null
    await ext.stop().catch(() => {})
  }
  obsControl?.stop()
  obsControl = null
  const core = appCoreHandle
  appCoreHandle = null
  await core?.stop().catch((err) => {
    logger.error({ component: "main", event: "shutdown.app-core-failed", error: String(err) })
  })
  const overlayServer = staticServer
  staticServer = null
  await overlayServer?.close().catch((err) => {
    logger.error({ component: "main", event: "shutdown.static-server-failed", error: String(err) })
  })
  const remoteServer = remoteStaticServer
  remoteStaticServer = null
  await remoteServer?.close().catch((err) => {
    logger.error({ component: "main", event: "shutdown.remote-static-server-failed", error: String(err) })
  })
  currentOverlayUrl = null
  currentRemoteUrl = null
  activeConfig = null
}

/**
 * Defense in depth for every window/webContents this app creates (dashboard,
 * NDI offscreen renderer, quote-card renderer). The dashboard's preload
 * exposes the operator IPC bridge: if any link, redirect or injected markup
 * ever navigated that window to an external page, that page would inherit
 * the bridge. So: no cross-origin navigation, and window.open never creates
 * an Electron window — https links go to the system browser instead.
 */
app.on("web-contents-created", (_event, contents) => {
  contents.setWindowOpenHandler(({ url }) => {
    if (isExternalHttpsUrl(url)) void shell.openExternal(url)
    return { action: "deny" }
  })
  contents.on("will-navigate", (event, url) => {
    if (!isAllowedNavigation(contents.getURL(), url)) event.preventDefault()
  })
})

// One instance only: a second launch would fight the first over the config
// file and the server ports. Hand control to the running window and exit.
const gotSingleInstanceLock = app.requestSingleInstanceLock()
if (!gotSingleInstanceLock) {
  app.quit()
} else {
  app.on("second-instance", () => {
    if (dashboardWindow) {
      if (dashboardWindow.isMinimized()) dashboardWindow.restore()
      dashboardWindow.focus()
    }
  })
}

app.whenReady().then(async () => {
  if (!gotSingleInstanceLock) return // quitting: never start services or open a window
  // The default File / Edit / View / Window bar is Electron's own, not part of the operator console: it
  // eats screen space on a live-production machine and offers items (reload, close, devtools) that
  // should not be one stray click away mid-service. Removed on Windows and Linux; macOS keeps its menu
  // because Cmd+C / Cmd+V / Cmd+Q are wired through it there. CHURCHOVERLAY_SHOW_MENU=1 brings it back for debugging.
  if (process.platform !== "darwin" && process.env.CHURCHOVERLAY_SHOW_MENU !== "1") {
    Menu.setApplicationMenu(null)
  }

  if (!safeStorage.isEncryptionAvailable()) {
    // ARCHITECTURE.md section 38: "The application must never write
    // plaintext secrets to disk." If the OS can't back safeStorage (no
    // keychain/credential store available), we must not silently fall
    // back to writing the config unencrypted, and there is no safe
    // degraded mode to run in instead — quit with a clear logged reason
    // rather than open a window that can never save a working config.
    logger.error({
      component: "main",
      event: "startup.failed",
      error: "safeStorage encryption is not available on this system.",
    })
    // Quitting silently looked like a crash on launch: tell the operator why and what to do (EN/FR).
    failStartup("safeStorageUnavailable")
    return
  }

  configStore = new ConfigStore(join(app.getPath("userData"), "config.json"), {
    encrypt: (plaintext) => safeStorage.encryptString(plaintext),
    decrypt: (ciphertext) => safeStorage.decryptString(ciphertext),
  }, logger)
  mediaLibrary = new MediaLibrary({ mediaDir: join(app.getPath("userData"), "media") })
  try {
    const report = await mediaLibrary.load()
    if (report.quarantinedPath || report.skipped > 0) {
      logger.warn({
        component: "main",
        event: "media-library.load-recovered",
        metadata: { loaded: report.loaded, skipped: report.skipped, quarantined: report.quarantinedPath !== null },
      })
    }
  } catch (err) {
    // A corrupt/unreadable metadata file must not block startup — the
    // operator can always re-import (same reasoning as the setup-time
    // config-unreadable recovery path below).
    logger.warn({
      component: "main",
      event: "media-library.load-failed",
      error: err instanceof Error ? err.message : String(err),
    })
  }

  // ARCHITECTURE.md section 79: a persistent, cross-restart verse history
  // for the dashboard's own History view — a corrupt/unreadable file is,
  // same as media-library.load-failed above, not worth blocking startup
  // over (history just starts fresh; nothing about live verse display
  // depends on it).
  sessionHistoryStore = new SessionHistoryStore({ historyDir: app.getPath("userData") })
  try {
    const report = await sessionHistoryStore.load()
    if (report.quarantinedPath || report.skipped > 0) {
      logger.warn({
        component: "main",
        event: "session-history.load-recovered",
        metadata: { loaded: report.loaded, skipped: report.skipped, quarantined: report.quarantinedPath !== null },
      })
    }
  } catch (err) {
    logger.warn({
      component: "main",
      event: "session-history.load-failed",
      error: err instanceof Error ? err.message : String(err),
    })
  }

  // ARCHITECTURE.md section 136: restore saved rundown scene list (never live cursor).
  rundownStore = new RundownStore({ rundownDir: app.getPath("userData") })
  try {
    const report = await rundownStore.load()
    if (report.quarantinedPath) {
      logger.warn({
        component: "main",
        event: "rundown.load-recovered",
        metadata: { loaded: report.loaded, quarantined: true },
      })
    }
  } catch (err) {
    logger.warn({
      component: "main",
      event: "rundown.load-failed",
      error: err instanceof Error ? err.message : String(err),
    })
  }

  // The dashboard window opens immediately either way — get-startup-status
  // (above) is what tells its renderer whether to show the setup screen
  // or connect normally, rather than main deciding that before any window
  // exists (the previous design, which quit the whole app with only a log
  // line if no key was configured — unusable for anyone without an
  // environment variable already set).
  createDashboardWindow()

  // After sleep/wake the offline engine can be alive but hung: re-check its
  // /health and restart it if needed (ARCHITECTURE.md section 117). Reads the
  // current engine at fire time, so service restarts need no re-wiring.
  watchSystemResume(powerMonitor, () => localWhisperServer, { logger })

  try {
    const existing = await configStore.load()
    // Section 166: a keyless install starts too, as long as its offline engine is ready.
    if (existing && canStartTranscription(existing, isKeylessConfig(existing) ? await offlineEngineReadyFor(existing) : true)) {
      await startServices(existing)
    }
  } catch (err) {
    logger.error({
      component: "main",
      event: "startup.services-failed",
      error: err instanceof Error ? err.message : String(err),
    })
    // Log-only used to leave the operator on a setup screen with no idea why: say it in the dashboard.
    mainNotices.push({ level: "error", code: "services-failed", detail: describeError(err).message })
  }

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createDashboardWindow()
    }
  })
  startupComplete = true
}).catch((err: unknown) => {
  // Anything thrown before the dashboard exists is fatal (nothing else would tell the operator);
  // afterwards it is a notice, the app keeps running.
  logger.error({ component: "main", event: "startup.failed", error: describeError(err).message, metadata: { stack: describeError(err).stack } })
  if (dashboardWindow === null) {
    failStartup("startupFailed", describeError(err).message)
  } else {
    mainNotices.push({ level: "error", code: "startup-failed", detail: describeError(err).message })
  }
})

app.on("window-all-closed", async () => {
  await shutdown()
  if (process.platform !== "darwin") app.quit()
})

// Quitting waits for shutdown() (overlay style flush, local engine, servers) but never for long:
// a hung step must not keep the app open. The second before-quit (from app.quit() below) passes through.
let quitShutdownStarted = false
let quitShutdownDone = false
app.on("before-quit", (event) => {
  if (quitShutdownDone) return
  event.preventDefault()
  if (quitShutdownStarted) return
  quitShutdownStarted = true
  void (async () => {
    const outcome = await awaitWithTimeout(shutdown(), 5000)
    if (outcome !== "done") {
      logger.error({ component: "main", event: "shutdown.incomplete", error: outcome })
    }
    await awaitWithTimeout(logSink?.file.flush() ?? Promise.resolve(), 1000)
    quitShutdownDone = true
    app.quit()
  })()
})
