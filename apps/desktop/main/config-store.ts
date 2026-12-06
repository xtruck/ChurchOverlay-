import { mkdir, open, readFile, rename, unlink } from "node:fs/promises"
import { dirname } from "node:path"
import type { DisplayMode, VerseConfirmationMode, VerseLayout } from "../../../packages/contracts"
import type { AudioProfile } from "../../server/audio/audio-profile"
import { ASR_STRATEGIES, type AsrStrategy } from "../../server/asr/asr-strategy"
import { AI_PROVIDERS, type AiProvider } from "../../server/ai/ai-provider"
import type { OverlayStyleSettings } from "../../../packages/contracts/overlay-style"
import { normalizeOverlayStyleSettings } from "../../server/overlay/overlay-style"
import { normalizeChurchGlossary } from "../../server/asr/church-glossary"
import { isNotFoundError, isPlainObject } from "../../../packages/shared/type-guards"

/** Desktop-app-only concern (not part of the WS protocol) — the operator dashboard/setup UI's own language, ARCHITECTURE.md section 63.5. */
export type UiLanguage = "en" | "fr"

export const DISPLAY_MODES: readonly DisplayMode[] = ["english", "french", "bilingual"]
export const UI_LANGUAGES: readonly UiLanguage[] = ["en", "fr"]
export const VERSE_CONFIRMATION_MODES: readonly VerseConfirmationMode[] = ["auto", "review"]
export const VERSE_LAYOUTS: readonly VerseLayout[] = ["fullscreen", "lower-third"]
/**
 * ARCHITECTURE.md section 107 — public-domain only (confirmed explicitly:
 * NIV/Segond 21 are copyrighted and excluded until a licensed API is
 * wired in). "ls1910" (Louis Segond 1910) was the only French translation
 * before this existed and stays the default; "darby" (J.N. Darby, French,
 * public domain) is the new second option.
 */
export const FRENCH_TRANSLATIONS: readonly string[] = ["ls1910", "darby"]
/**
 * ARCHITECTURE.md section 108 — preset visual styles for how a verse
 * appears on the overlay, independent of verseLayout (fullscreen/
 * lower-third is WHERE it sits; this is what it looks like there).
 */
export const OVERLAY_TEMPLATES: readonly string[] = ["classic", "banner", "minimal", "elegant"]

/**
 * Matches Electron's `safeStorage` API shape exactly
 * (`encryptString`/`decryptString`), injected rather than imported
 * directly so ConfigStore — and specifically its atomic-write guarantee,
 * the part that actually needs testing — is testable in plain Node
 * without a real Electron runtime. The real Electron main process passes
 * the actual `safeStorage` module here; tests pass a fake codec.
 */
export interface SecretCodec {
  encrypt(plaintext: string): Buffer
  decrypt(ciphertext: Buffer): string
}

export type AppConfig = {
  readonly groqApiKey: string
  readonly deepgramApiKey?: string
  /** Optional Anthropic key for the AI helpers; absent means the helpers stay off. */
  readonly anthropicApiKey?: string
  /**
   * ARCHITECTURE.md section 128: which service runs the optional AI helpers. Absent means
   * Anthropic when an Anthropic key exists, otherwise no AI until the operator picks one.
   */
  readonly aiProvider?: AiProvider
  readonly microphoneId: string | null
  readonly operatorToken: string
  readonly viewerToken: string
  readonly displayMode: DisplayMode
  readonly uiLanguage: UiLanguage
  /**
   * ARCHITECTURE.md section 65.6 — confirmed explicitly with the user:
   * opt-in, off by default. When true, the WS server and the remote page's
   * StaticServer bind to 0.0.0.0 (reachable from the local network) instead
   * of 127.0.0.1-only, so a phone on the same WiFi can reach the operator
   * remote. A real network-exposure change, not a cosmetic setting — never
   * defaulted to true.
   */
  readonly allowPhoneRemote: boolean
  /**
   * ARCHITECTURE.md section 65.3 — confirmed explicitly: "auto" stays the
   * default, unchanged from every existing/new install unless the
   * operator explicitly switches to "review".
   */
  readonly verseConfirmationMode: VerseConfirmationMode
  /**
   * ARCHITECTURE.md section 65.7 — opt-in, off by default, mirroring
   * allowPhoneRemote's reasoning above but for real per-request Groq API
   * cost rather than network exposure: the AI sermon-notes copilot never
   * runs, and never makes an API call, unless explicitly turned on.
   */
  readonly enableSermonNotes: boolean
  /**
   * ARCHITECTURE.md section 82 — confirmed with the user: full-bleed
   * verse text should be the default (readable from across a room), with
   * lower-third available for when video/media shares the screen.
   */
  readonly verseLayout: VerseLayout
  readonly ndiEnabled?: boolean
  /**
   * ARCHITECTURE.md sections 123-125: live toggles of the optional Anthropic
   * features. Opt-in, off by default (absent = false); inert without an
   * Anthropic key.
   */
  readonly aiTranscriptCleanup?: boolean
  readonly aiSemanticDetection?: boolean
  readonly aiSermonCopilot?: boolean
  readonly audioProfile?: AudioProfile
  /**
   * ARCHITECTURE.md section 92 (AGENTS.md section 4 amendment: "a generic,
   * brandable audience... no church-specific defaults" — still a local
   * single-install app, not a hosted product). Both plain, non-secret
   * display strings, not encrypted like the API keys/tokens above.
   * Absent/blank means "use the app's own neutral default" (the
   * "ChurchOverlay" product name and the existing built-in accent color),
   * never a specific church's name or color baked in as a fallback.
   */
  readonly organizationName?: string
  readonly accentColor?: string
  /**
   * Which provider carries live audio when both keys exist (see
   * server/asr/asr-strategy.ts). Absent → streaming-first.
   */
  readonly asrStrategy?: AsrStrategy
  /** Adaptive gain on audio sent to ASR. Absent → on. */
  readonly autoGain?: boolean
  /** Offline whisper.cpp engine as the last fallback. Absent → off (it is a download). */
  readonly localAsrEnabled?: boolean
  readonly localAsrModel?: "base" | "small"
  readonly localAsrEngine?: "whisper.cpp" | "faster-whisper"
  /**
   * ARCHITECTURE.md section 107 — always present after decode() (defaults
   * to "ls1910", the sole French translation before this existed, same
   * required-with-a-default shape as verseLayout above), even though it's
   * optional in storage for backward compatibility with configs saved
   * before this field existed.
   */
  readonly frenchTranslation: string
  /**
   * ARCHITECTURE.md section 108 — always present after decode() (defaults
   * to "classic", the overlay's one and only look before this existed),
   * same shape as frenchTranslation above.
   */
  readonly overlayTemplate: string
  /**
   * ARCHITECTURE.md section 110: the overlay style. Optional (absent on every
   * pre-section-110 file; AppCore then seeds it from overlayTemplate and
   * organizationName). Normalized on decode(), so a corrupt stored value
   * degrades field-by-field to defaults instead of failing the whole load.
   */
  readonly overlayStyle?: OverlayStyleSettings
  /**
   * Custom Bible API endpoint for churches with their own Bible data servers.
   * Absent → use the default bible-api.com. Must be a valid HTTPS URL.
   */
  readonly customBibleApiUrl?: string
  /**
   * ARCHITECTURE.md section 137: optional OBS control over local obs-websocket v5.
   * Absent means disabled. Password is encrypted at rest via safeStorage, never
   * exposed to renderers.
   */
  readonly obsEnabled?: boolean
  readonly obsPort?: number
  readonly obsPassword?: string
  readonly obsSceneFollowEnabled?: boolean
  readonly obsVerseScene?: string
  readonly obsNormalScene?: string
  /** ARCHITECTURE.md section 142: opt-in Reading Mode, offline vector proposer, church glossary, external control, custom Bible. */
  readonly churchGlossary?: readonly string[]
  readonly readingModeEnabled?: boolean
  readonly readingModeAutoShow?: boolean
  readonly offlineVectorEnabled?: boolean
  readonly externalControlEnabled?: boolean
  readonly externalControlOscPort?: number
  readonly externalControlHttpPort?: number
  readonly activeCustomBibleId?: string
}

type StoredConfig = {
  readonly groqApiKeyEncrypted: string
  readonly deepgramApiKeyEncrypted?: string
  readonly anthropicApiKeyEncrypted?: string
  readonly microphoneId: string | null
  readonly operatorTokenEncrypted: string
  readonly viewerTokenEncrypted: string
  /** Optional in storage: absent in configs saved before ARCHITECTURE.md section 63 existed. */
  readonly displayMode?: string
  readonly uiLanguage?: string
  /** Optional in storage: absent in configs saved before ARCHITECTURE.md section 65.6 existed. */
  readonly allowPhoneRemote?: boolean
  /** Optional in storage: absent in configs saved before ARCHITECTURE.md section 65.3 existed. */
  readonly verseConfirmationMode?: string
  /** Optional in storage: absent in configs saved before ARCHITECTURE.md section 65.7 existed. */
  readonly enableSermonNotes?: boolean
  /** Optional in storage: absent in configs saved before ARCHITECTURE.md section 82 existed. */
  readonly verseLayout?: string
  readonly ndiEnabled?: boolean
  readonly aiTranscriptCleanup?: boolean
  readonly aiSemanticDetection?: boolean
  readonly aiSermonCopilot?: boolean
  readonly audioProfile?: string
  readonly organizationName?: string
  readonly accentColor?: string
  readonly asrStrategy?: string
  readonly aiProvider?: string
  readonly autoGain?: boolean
  readonly localAsrEnabled?: boolean
  readonly localAsrModel?: string
  readonly localAsrEngine?: string
  readonly frenchTranslation?: string
  readonly overlayTemplate?: string
  readonly overlayStyle?: unknown
  readonly customBibleApiUrl?: string
  readonly obsEnabled?: boolean
  readonly obsPort?: number
  readonly obsPasswordEncrypted?: string
  readonly obsSceneFollowEnabled?: boolean
  readonly obsVerseScene?: string
  readonly obsNormalScene?: string
  readonly churchGlossary?: readonly string[]
  readonly readingModeEnabled?: boolean
  readonly readingModeAutoShow?: boolean
  readonly offlineVectorEnabled?: boolean
  readonly externalControlEnabled?: boolean
  readonly externalControlOscPort?: number
  readonly externalControlHttpPort?: number
  readonly activeCustomBibleId?: string
}

/**
 * Secure, crash-safe configuration storage (ARCHITECTURE.md sections
 * 37-38, AGENTS.md section 29). Secrets (the Groq API key and both WS
 * tokens) are encrypted at rest via the injected SecretCodec; only
 * microphoneId is stored in plaintext, since it identifies a device, not
 * a credential.
 *
 * Writes are atomic: write to a uniquely-named temp file in the same
 * directory, fsync it so the bytes are actually durable on disk, close
 * it, then rename over the real path. A crash or failure partway through
 * a write can never leave the previous valid configuration corrupted or
 * missing — the rename is the only step that can affect the real file,
 * and a rename either fully happens or fully doesn't.
 */
export class ConfigStore {
  // Saves run one at a time (ARCHITECTURE.md section 112): several
  // handlers save in response to independent events, and two saves in the
  // same millisecond used to share a temp-file name and race each other.
  private saveChain: Promise<unknown> = Promise.resolve()
  private tempCounter = 0

  constructor(
    private readonly filePath: string,
    private readonly codec: SecretCodec
  ) {}

  async load(): Promise<AppConfig | null> {
    let raw: string
    try {
      raw = await readFile(this.filePath, "utf8")
    } catch (err) {
      if (isNotFoundError(err)) return null
      throw err
    }

    let stored: unknown
    try {
      stored = JSON.parse(raw)
    } catch {
      throw new Error(`ConfigStore: ${this.filePath} contains invalid JSON`)
    }

    return this.decode(stored)
  }

  save(config: AppConfig): Promise<void> {
    const run = this.saveChain.then(
      () => this.write(config),
      () => this.write(config)
    )
    this.saveChain = run.catch(() => undefined)
    return run
  }

  /**
   * Load, change, save as one step on the same queue as save(). Callers
   * that load() and then save() separately can overwrite each other's
   * field when two handlers interleave; this cannot. Returns the saved
   * config, or null when no config exists yet (nothing is created).
   */
  update(mutate: (current: AppConfig) => AppConfig): Promise<AppConfig | null> {
    const step = async (): Promise<AppConfig | null> => {
      const current = await this.load()
      if (!current) return null
      const next = mutate(current)
      await this.write(next)
      return next
    }
    const run = this.saveChain.then(step, step)
    this.saveChain = run.catch(() => undefined)
    return run
  }

  private async write(config: AppConfig): Promise<void> {
    const stored: StoredConfig = {
      groqApiKeyEncrypted: this.codec.encrypt(config.groqApiKey).toString("base64"),
      ...(config.deepgramApiKey ? { deepgramApiKeyEncrypted: this.codec.encrypt(config.deepgramApiKey).toString("base64") } : {}),
      ...(config.anthropicApiKey ? { anthropicApiKeyEncrypted: this.codec.encrypt(config.anthropicApiKey).toString("base64") } : {}),
      microphoneId: config.microphoneId,
      operatorTokenEncrypted: this.codec.encrypt(config.operatorToken).toString("base64"),
      viewerTokenEncrypted: this.codec.encrypt(config.viewerToken).toString("base64"),
      displayMode: config.displayMode,
      uiLanguage: config.uiLanguage,
      allowPhoneRemote: config.allowPhoneRemote,
      verseConfirmationMode: config.verseConfirmationMode,
      enableSermonNotes: config.enableSermonNotes,
      verseLayout: config.verseLayout,
      ...(config.ndiEnabled === undefined ? {} : { ndiEnabled: config.ndiEnabled }),
      ...(config.aiTranscriptCleanup === undefined ? {} : { aiTranscriptCleanup: config.aiTranscriptCleanup }),
      ...(config.aiSemanticDetection === undefined ? {} : { aiSemanticDetection: config.aiSemanticDetection }),
      ...(config.aiSermonCopilot === undefined ? {} : { aiSermonCopilot: config.aiSermonCopilot }),
      ...(config.audioProfile === undefined ? {} : { audioProfile: config.audioProfile }),
      ...(config.organizationName === undefined ? {} : { organizationName: config.organizationName }),
      ...(config.accentColor === undefined ? {} : { accentColor: config.accentColor }),
      ...(config.asrStrategy === undefined ? {} : { asrStrategy: config.asrStrategy }),
      ...(config.aiProvider === undefined ? {} : { aiProvider: config.aiProvider }),
      ...(config.autoGain === undefined ? {} : { autoGain: config.autoGain }),
      ...(config.localAsrEnabled === undefined ? {} : { localAsrEnabled: config.localAsrEnabled }),
      ...(config.localAsrModel === undefined ? {} : { localAsrModel: config.localAsrModel }),
      ...(config.localAsrEngine === undefined ? {} : { localAsrEngine: config.localAsrEngine }),
      ...(config.frenchTranslation === undefined ? {} : { frenchTranslation: config.frenchTranslation }),
      ...(config.overlayTemplate === undefined ? {} : { overlayTemplate: config.overlayTemplate }),
      ...(config.overlayStyle === undefined ? {} : { overlayStyle: normalizeOverlayStyleSettings(config.overlayStyle) }),
      ...(config.customBibleApiUrl === undefined ? {} : { customBibleApiUrl: config.customBibleApiUrl }),
      ...(config.obsEnabled === undefined ? {} : { obsEnabled: config.obsEnabled }),
      ...(config.obsPort === undefined ? {} : { obsPort: config.obsPort }),
      ...(config.obsPassword ? { obsPasswordEncrypted: this.codec.encrypt(config.obsPassword).toString("base64") } : {}),
      ...(config.obsSceneFollowEnabled === undefined ? {} : { obsSceneFollowEnabled: config.obsSceneFollowEnabled }),
      ...(config.obsVerseScene === undefined ? {} : { obsVerseScene: config.obsVerseScene }),
      ...(config.obsNormalScene === undefined ? {} : { obsNormalScene: config.obsNormalScene }),
      ...(config.churchGlossary === undefined ? {} : { churchGlossary: normalizeChurchGlossary(config.churchGlossary) }),
      ...(config.readingModeEnabled === undefined ? {} : { readingModeEnabled: config.readingModeEnabled }),
      ...(config.readingModeAutoShow === undefined ? {} : { readingModeAutoShow: config.readingModeAutoShow }),
      ...(config.offlineVectorEnabled === undefined ? {} : { offlineVectorEnabled: config.offlineVectorEnabled }),
      ...(config.externalControlEnabled === undefined ? {} : { externalControlEnabled: config.externalControlEnabled }),
      ...(config.externalControlOscPort === undefined ? {} : { externalControlOscPort: config.externalControlOscPort }),
      ...(config.externalControlHttpPort === undefined ? {} : { externalControlHttpPort: config.externalControlHttpPort }),
      ...(config.activeCustomBibleId === undefined ? {} : { activeCustomBibleId: config.activeCustomBibleId }),
    }

    await mkdir(dirname(this.filePath), { recursive: true })

    this.tempCounter += 1
    const tempPath = `${this.filePath}.${process.pid}.${Date.now()}.${this.tempCounter}.tmp`
    try {
      const handle = await open(tempPath, "w")
      try {
        await handle.writeFile(JSON.stringify(stored, null, 2))
        await handle.sync()
      } finally {
        await handle.close()
      }
      await rename(tempPath, this.filePath)
    } catch (err) {
      await unlink(tempPath).catch(() => undefined)
      throw err
    }
  }

  private decode(stored: unknown): AppConfig {
    if (!isPlainObject(stored)) {
      throw new Error(`ConfigStore: ${this.filePath} does not contain a valid config object`)
    }

    const {
      groqApiKeyEncrypted,
      deepgramApiKeyEncrypted,
      anthropicApiKeyEncrypted,
      microphoneId,
      operatorTokenEncrypted,
      viewerTokenEncrypted,
      displayMode,
      uiLanguage,
      allowPhoneRemote,
      verseConfirmationMode,
      enableSermonNotes,
      verseLayout,
      ndiEnabled,
      aiTranscriptCleanup,
      aiSemanticDetection,
      aiSermonCopilot,
      audioProfile,
      organizationName,
      accentColor,
      asrStrategy,
      aiProvider,
      autoGain,
      localAsrEnabled,
      localAsrModel,
      localAsrEngine,
      frenchTranslation,
      overlayTemplate,
      overlayStyle,
      customBibleApiUrl,
      obsEnabled,
      obsPort,
      obsPasswordEncrypted,
      obsSceneFollowEnabled,
      obsVerseScene,
      obsNormalScene,
      churchGlossary,
      readingModeEnabled,
      readingModeAutoShow,
      offlineVectorEnabled,
      externalControlEnabled,
      externalControlOscPort,
      externalControlHttpPort,
      activeCustomBibleId,
    } = stored

    if (
      typeof groqApiKeyEncrypted !== "string" ||
      typeof operatorTokenEncrypted !== "string" ||
      typeof viewerTokenEncrypted !== "string"
    ) {
      throw new Error(`ConfigStore: ${this.filePath} is missing required encrypted fields`)
    }
    if (microphoneId !== null && typeof microphoneId !== "string") {
      throw new Error(`ConfigStore: ${this.filePath} has an invalid microphoneId`)
    }
    // Absent (a config saved before section 63 existed) defaults rather than
    // fails — this is expected for an older file, not corruption. A present
    // but invalid value IS corruption and still throws.
    if (displayMode !== undefined && !DISPLAY_MODES.includes(displayMode as DisplayMode)) {
      throw new Error(`ConfigStore: ${this.filePath} has an invalid displayMode`)
    }
    if (uiLanguage !== undefined && !UI_LANGUAGES.includes(uiLanguage as UiLanguage)) {
      throw new Error(`ConfigStore: ${this.filePath} has an invalid uiLanguage`)
    }
    if (allowPhoneRemote !== undefined && typeof allowPhoneRemote !== "boolean") {
      throw new Error(`ConfigStore: ${this.filePath} has an invalid allowPhoneRemote`)
    }
    if (
      verseConfirmationMode !== undefined &&
      !VERSE_CONFIRMATION_MODES.includes(verseConfirmationMode as VerseConfirmationMode)
    ) {
      throw new Error(`ConfigStore: ${this.filePath} has an invalid verseConfirmationMode`)
    }
    if (enableSermonNotes !== undefined && typeof enableSermonNotes !== "boolean") {
      throw new Error(`ConfigStore: ${this.filePath} has an invalid enableSermonNotes`)
    }
    if (verseLayout !== undefined && !VERSE_LAYOUTS.includes(verseLayout as VerseLayout)) {
      throw new Error(`ConfigStore: ${this.filePath} has an invalid verseLayout`)
    }
    if (ndiEnabled !== undefined && typeof ndiEnabled !== "boolean") {
      throw new Error(`ConfigStore: ${this.filePath} has an invalid ndiEnabled`)
    }
    for (const [name, value] of [
      ["aiTranscriptCleanup", aiTranscriptCleanup],
      ["aiSemanticDetection", aiSemanticDetection],
      ["aiSermonCopilot", aiSermonCopilot],
    ] as const) {
      if (value !== undefined && typeof value !== "boolean") {
        throw new Error(`ConfigStore: ${this.filePath} has an invalid ${name}`)
      }
    }
    if (
      audioProfile !== undefined &&
      (typeof audioProfile !== "string" || !["responsive", "balanced", "robust"].includes(audioProfile))
    ) {
      throw new Error(`ConfigStore: ${this.filePath} has an invalid audioProfile`)
    }
    if (organizationName !== undefined && typeof organizationName !== "string") {
      throw new Error(`ConfigStore: ${this.filePath} has an invalid organizationName`)
    }
    if (accentColor !== undefined && typeof accentColor !== "string") {
      throw new Error(`ConfigStore: ${this.filePath} has an invalid accentColor`)
    }
    if (localAsrEnabled !== undefined && typeof localAsrEnabled !== "boolean") {
      throw new Error(`ConfigStore: ${this.filePath} has an invalid localAsrEnabled`)
    }
    if (localAsrEngine !== undefined && localAsrEngine !== "whisper.cpp" && localAsrEngine !== "faster-whisper") {
      throw new Error(`ConfigStore: ${this.filePath} has an invalid localAsrEngine`)
    }
    if (localAsrModel !== undefined && localAsrModel !== "base" && localAsrModel !== "small") {
      throw new Error(`ConfigStore: ${this.filePath} has an invalid localAsrModel`)
    }
    if (autoGain !== undefined && typeof autoGain !== "boolean") {
      throw new Error(`ConfigStore: ${this.filePath} has an invalid autoGain`)
    }
    if (asrStrategy !== undefined && !ASR_STRATEGIES.includes(asrStrategy as AsrStrategy)) {
      throw new Error(`ConfigStore: ${this.filePath} has an invalid asrStrategy`)
    }
    if (aiProvider !== undefined && !AI_PROVIDERS.includes(aiProvider as AiProvider)) {
      throw new Error(`ConfigStore: ${this.filePath} has an invalid aiProvider`)
    }
    if (frenchTranslation !== undefined && !FRENCH_TRANSLATIONS.includes(frenchTranslation as string)) {
      throw new Error(`ConfigStore: ${this.filePath} has an invalid frenchTranslation`)
    }
    if (overlayTemplate !== undefined && !OVERLAY_TEMPLATES.includes(overlayTemplate as string)) {
      throw new Error(`ConfigStore: ${this.filePath} has an invalid overlayTemplate`)
    }
    if (customBibleApiUrl !== undefined && typeof customBibleApiUrl !== "string") {
      throw new Error(`ConfigStore: ${this.filePath} has an invalid customBibleApiUrl`)
    }
    if (customBibleApiUrl !== undefined && !customBibleApiUrl.startsWith("https://")) {
      throw new Error(`ConfigStore: ${this.filePath} customBibleApiUrl must be an HTTPS URL`)
    }
    if (obsEnabled !== undefined && typeof obsEnabled !== "boolean") {
      throw new Error(`ConfigStore: ${this.filePath} has an invalid obsEnabled`)
    }
    if (
      obsPort !== undefined &&
      (typeof obsPort !== "number" || !Number.isInteger(obsPort) || obsPort < 1 || obsPort > 65535)
    ) {
      throw new Error(`ConfigStore: ${this.filePath} has an invalid obsPort`)
    }
    if (obsPasswordEncrypted !== undefined && typeof obsPasswordEncrypted !== "string") {
      throw new Error(`ConfigStore: ${this.filePath} has an invalid obsPasswordEncrypted`)
    }
    if (obsSceneFollowEnabled !== undefined && typeof obsSceneFollowEnabled !== "boolean") {
      throw new Error(`ConfigStore: ${this.filePath} has an invalid obsSceneFollowEnabled`)
    }
    if (obsVerseScene !== undefined && typeof obsVerseScene !== "string") {
      throw new Error(`ConfigStore: ${this.filePath} has an invalid obsVerseScene`)
    }
    if (obsNormalScene !== undefined && typeof obsNormalScene !== "string") {
      throw new Error(`ConfigStore: ${this.filePath} has an invalid obsNormalScene`)
    }
    if (churchGlossary !== undefined && (!Array.isArray(churchGlossary) || !churchGlossary.every((t) => typeof t === "string"))) {
      throw new Error(`ConfigStore: ${this.filePath} has an invalid churchGlossary`)
    }
    if (readingModeEnabled !== undefined && typeof readingModeEnabled !== "boolean") {
      throw new Error(`ConfigStore: ${this.filePath} has an invalid readingModeEnabled`)
    }
    if (readingModeAutoShow !== undefined && typeof readingModeAutoShow !== "boolean") {
      throw new Error(`ConfigStore: ${this.filePath} has an invalid readingModeAutoShow`)
    }
    if (offlineVectorEnabled !== undefined && typeof offlineVectorEnabled !== "boolean") {
      throw new Error(`ConfigStore: ${this.filePath} has an invalid offlineVectorEnabled`)
    }
    if (externalControlEnabled !== undefined && typeof externalControlEnabled !== "boolean") {
      throw new Error(`ConfigStore: ${this.filePath} has an invalid externalControlEnabled`)
    }
    if (
      externalControlOscPort !== undefined &&
      (typeof externalControlOscPort !== "number" || !Number.isInteger(externalControlOscPort) || externalControlOscPort < 1 || externalControlOscPort > 65535)
    ) {
      throw new Error(`ConfigStore: ${this.filePath} has an invalid externalControlOscPort`)
    }
    if (
      externalControlHttpPort !== undefined &&
      (typeof externalControlHttpPort !== "number" || !Number.isInteger(externalControlHttpPort) || externalControlHttpPort < 1 || externalControlHttpPort > 65535)
    ) {
      throw new Error(`ConfigStore: ${this.filePath} has an invalid externalControlHttpPort`)
    }
    if (activeCustomBibleId !== undefined && typeof activeCustomBibleId !== "string") {
      throw new Error(`ConfigStore: ${this.filePath} has an invalid activeCustomBibleId`)
    }

    return {
      groqApiKey: this.codec.decrypt(Buffer.from(groqApiKeyEncrypted, "base64")),
      ...(typeof deepgramApiKeyEncrypted === "string"
        ? { deepgramApiKey: this.codec.decrypt(Buffer.from(deepgramApiKeyEncrypted, "base64")) }
        : {}),
      ...(typeof anthropicApiKeyEncrypted === "string"
        ? { anthropicApiKey: this.codec.decrypt(Buffer.from(anthropicApiKeyEncrypted, "base64")) }
        : {}),
      microphoneId,
      operatorToken: this.codec.decrypt(Buffer.from(operatorTokenEncrypted, "base64")),
      viewerToken: this.codec.decrypt(Buffer.from(viewerTokenEncrypted, "base64")),
      displayMode: (displayMode as DisplayMode | undefined) ?? "english",
      uiLanguage: (uiLanguage as UiLanguage | undefined) ?? "en",
      // Absent (a config saved before section 65.6 existed) defaults to
      // false — the opt-in, off-by-default confirmed decision applies
      // just as much to an existing install upgrading as to a fresh one.
      allowPhoneRemote: allowPhoneRemote ?? false,
      // Absent (a config saved before section 65.3 existed) defaults to
      // "auto" — the confirmed unchanged-behavior default applies just as
      // much to an existing install upgrading as to a fresh one.
      verseConfirmationMode: (verseConfirmationMode as VerseConfirmationMode | undefined) ?? "auto",
      // Absent (a config saved before section 65.7 existed) defaults to
      // false — same opt-in-for-cost reasoning as allowPhoneRemote above.
      enableSermonNotes: enableSermonNotes ?? false,
      // Absent (a config saved before section 82 existed) defaults to
      // "fullscreen" — the confirmed default for every existing install
      // upgrading, not just fresh ones.
      verseLayout: (verseLayout as VerseLayout | undefined) ?? "fullscreen",
      ...(ndiEnabled === undefined ? {} : { ndiEnabled }),
      // Absent (saved before sections 123-125) stays absent and means off: the opt-in default applies to upgrades too.
      ...(aiTranscriptCleanup === undefined ? {} : { aiTranscriptCleanup: aiTranscriptCleanup as boolean }),
      ...(aiSemanticDetection === undefined ? {} : { aiSemanticDetection: aiSemanticDetection as boolean }),
      ...(aiSermonCopilot === undefined ? {} : { aiSermonCopilot: aiSermonCopilot as boolean }),
      ...(audioProfile === undefined ? {} : { audioProfile: audioProfile as AudioProfile }),
      ...(organizationName === undefined ? {} : { organizationName }),
      ...(accentColor === undefined ? {} : { accentColor }),
      ...(asrStrategy === undefined ? {} : { asrStrategy: asrStrategy as AsrStrategy }),
      ...(aiProvider === undefined ? {} : { aiProvider: aiProvider as AiProvider }),
      ...(autoGain === undefined ? {} : { autoGain }),
      ...(localAsrEnabled === undefined ? {} : { localAsrEnabled }),
      ...(localAsrModel === undefined ? {} : { localAsrModel: localAsrModel as "base" | "small" }),
      ...(localAsrEngine === undefined ? {} : { localAsrEngine: localAsrEngine as "whisper.cpp" | "faster-whisper" }),
      // Absent (a config saved before section 107 existed) defaults to
      // "ls1910" — the confirmed unchanged-behavior default, same shape as
      // verseLayout/verseConfirmationMode above.
      frenchTranslation: (frenchTranslation as string | undefined) ?? "ls1910",
      // Absent (a config saved before section 108 existed) defaults to
      // "classic" — the overlay's existing appearance, unchanged.
      overlayTemplate: (overlayTemplate as string | undefined) ?? "classic",
      ...(overlayStyle === undefined ? {} : { overlayStyle: normalizeOverlayStyleSettings(overlayStyle) }),
      ...(customBibleApiUrl === undefined ? {} : { customBibleApiUrl }),
      ...(obsEnabled === undefined ? {} : { obsEnabled }),
      ...(obsPort === undefined ? {} : { obsPort }),
      ...(typeof obsPasswordEncrypted === "string"
        ? { obsPassword: this.codec.decrypt(Buffer.from(obsPasswordEncrypted, "base64")) }
        : {}),
      ...(obsSceneFollowEnabled === undefined ? {} : { obsSceneFollowEnabled }),
      ...(obsVerseScene === undefined ? {} : { obsVerseScene }),
      ...(obsNormalScene === undefined ? {} : { obsNormalScene }),
      ...(churchGlossary === undefined ? {} : { churchGlossary: normalizeChurchGlossary(churchGlossary as string[]) }),
      ...(readingModeEnabled === undefined ? {} : { readingModeEnabled }),
      ...(readingModeAutoShow === undefined ? {} : { readingModeAutoShow }),
      ...(offlineVectorEnabled === undefined ? {} : { offlineVectorEnabled }),
      ...(externalControlEnabled === undefined ? {} : { externalControlEnabled }),
      ...(externalControlOscPort === undefined ? {} : { externalControlOscPort }),
      ...(externalControlHttpPort === undefined ? {} : { externalControlHttpPort }),
      ...(activeCustomBibleId === undefined ? {} : { activeCustomBibleId }),
    }
  }
}

