import { contextBridge, ipcRenderer, webUtils } from "electron"

/**
 * The one bridge between the fully-sandboxed dashboard renderer and the
 * main process (ARCHITECTURE.md section 7, section 27; AGENTS.md section
 * 27). Exposes a narrow, explicit, purpose-built API — never generic
 * ipcRenderer access — so the renderer cannot reach arbitrary main-
 * process capabilities.
 *
 * getOperatorConnectionInfo() and getStartupStatus() are the one place
 * this hands the renderer something secret-shaped: the operator token
 * needed to open the renderer's own WebSocket connection to the local
 * server, plus the port to connect on. This does not violate "renderer
 * must not access secrets" (ARCHITECTURE.md section 6.2) in the sense
 * that rule actually protects against: the renderer never touches the
 * filesystem, safeStorage, or any application secret beyond this one
 * token, and it receives that token only for its own sanctioned
 * connection to a server on the SAME machine, handed to it explicitly by
 * the main process it already trusts. The threat this token defends
 * against is an unrelated local process or web page connecting to the WS
 * server — not the dashboard renderer itself, which the main process
 * created and is choosing to talk to.
 *
 * completeSetup() carries the Groq API key from the first-run setup
 * screen to the main process, which is the only place that ever
 * persists it (via ConfigStore + safeStorage) — the renderer sends it
 * once and never stores or re-reads it itself.
 *
 * importMediaFile() is the same pattern applied to local files
 * (ARCHITECTURE.md section 60.4): the renderer asks, the main process
 * opens the native file dialog, and the renderer gets back a suggested
 * title (derived from the filename) plus nothing else identifying the
 * file — never the operator's original filesystem path. The renderer
 * shows its own confirmation dialog for that title (ARCHITECTURE.md
 * section 74 — it IS the voice-trigger phrase, so it must be
 * confirmable/editable, not silently accepted); confirmMediaImport()
 * is where the main process actually copies the file, using only the
 * title text handed back to it. cancelMediaImport() discards the
 * pending pick if the operator dismisses that dialog instead.
 *
 * renameMediaCue()/deleteMediaCue() (ARCHITECTURE.md section 74) let an
 * operator fix an import mistake directly — the wrong file imported, or
 * a typo'd title — without restarting the app. Same "id in, never a raw
 * path" shape as everything else here.
 *
 * setDisplayMode()/setUiLanguage() (ARCHITECTURE.md sections 63.2/63.5)
 * are the live-toggle half of "setup default + live dashboard toggle" —
 * completeSetup() carries the setup-time default for both.
 */
contextBridge.exposeInMainWorld("churchOverlay", {
  getOperatorConnectionInfo: () => ipcRenderer.invoke("get-operator-connection-info"),
  getStartupStatus: () => ipcRenderer.invoke("get-startup-status"),
  completeSetup: (groqApiKey: string, deepgramApiKey: string, displayMode: string, uiLanguage: string, allowPhoneRemote: boolean, audioProfile?: string, organizationName?: string, accentColor?: string, anthropicApiKey?: string) =>
    ipcRenderer.invoke("complete-setup", { groqApiKey, deepgramApiKey, displayMode, uiLanguage, allowPhoneRemote, audioProfile, organizationName, accentColor, anthropicApiKey }),
  importMediaFile: () => ipcRenderer.invoke("import-media-file"),
  confirmMediaImport: (title: string) => ipcRenderer.invoke("confirm-media-import", title),
  cancelMediaImport: () => ipcRenderer.invoke("cancel-media-import"),
  // ARCHITECTURE.md section 112: drag-and-drop import. The File's path is
  // resolved here, in the preload, and goes straight to the main process;
  // the renderer only ever gets back the suggested title, as with the picker.
  importDroppedMedia: (file: File) => {
    let droppedPath = ""
    try {
      droppedPath = webUtils.getPathForFile(file)
    } catch {
      droppedPath = ""
    }
    return ipcRenderer.invoke("import-media-drop", droppedPath)
  },
  listMediaCues: () => ipcRenderer.invoke("list-media-cues"),
  listGlossaryTerms: () => ipcRenderer.invoke("list-glossary-terms"),
  renameMediaCue: (id: string, newTitle: string) => ipcRenderer.invoke("rename-media-cue", id, newTitle),
  deleteMediaCue: (id: string) => ipcRenderer.invoke("delete-media-cue", id),
  setDisplayMode: (mode: string) => ipcRenderer.invoke("set-display-mode", mode),
  setUiLanguage: (language: string) => ipcRenderer.invoke("set-ui-language", language),
  setVerseConfirmationMode: (mode: string) => ipcRenderer.invoke("set-verse-confirmation-mode", mode),
  exportSession: () => ipcRenderer.invoke("export-session"),
  exportRehearsal: () => ipcRenderer.invoke("export-rehearsal"),
  exportDiagnostics: () => ipcRenderer.invoke("export-diagnostics"),
  // B1: persistent log folder, and non-blocking notices from the main process
  // (uncaught errors, crash recovery, failed service start). The history is
  // what a freshly loaded dashboard reads; live notices arrive through the callback.
  openLogsFolder: () => ipcRenderer.invoke("open-logs-folder"),
  getMainNotices: () => ipcRenderer.invoke("get-main-notices"),
  onMainNotice: (callback: (notice: unknown) => void) => {
    ipcRenderer.removeAllListeners("main-notice")
    ipcRenderer.on("main-notice", (_event, notice) => callback(notice))
  },
  generateServiceSummary: (sermonNotesText: string) => ipcRenderer.invoke("generate-service-summary", sermonNotesText),
  exportServiceSummaryPdf: (summaryText: string, title?: string) => ipcRenderer.invoke("export-service-summary-pdf", { summaryText, title }),
  generateServiceExtras: (sermonNotesText: string) => ipcRenderer.invoke("generate-service-extras", sermonNotesText),
  exportServiceExtras: () => ipcRenderer.invoke("export-service-extras"),
  exportSessionTranscript: () => ipcRenderer.invoke("export-session-transcript"),
  getSessionHistory: () => ipcRenderer.invoke("get-session-history"),
  getPipelineLatency: () => ipcRenderer.invoke("get-pipeline-latency"),
  getWsClientLatency: () => ipcRenderer.invoke("get-ws-client-latency"),
  importSermonPrep: (text: string) => ipcRenderer.invoke("import-sermon-prep", text),
  importSermonPrepFile: () => ipcRenderer.invoke("import-sermon-prep-file"),
  getSermonPrep: () => ipcRenderer.invoke("get-sermon-prep"),
  clearSermonPrep: () => ipcRenderer.invoke("clear-sermon-prep"),
  setEnableSermonNotes: (enabled: boolean) => ipcRenderer.invoke("set-enable-sermon-notes", enabled),
  setAiFeature: (feature: string, enabled: boolean) => ipcRenderer.invoke("set-ai-feature", { feature, enabled }),
  setAiProvider: (provider: string) => ipcRenderer.invoke("set-ai-provider", provider),
  setAiKey: (key: string) => ipcRenderer.invoke("set-ai-key", key),
  setGroqKey: (key: string) => ipcRenderer.invoke("set-groq-key", key),
  testAiConnection: () => ipcRenderer.invoke("test-ai-connection"),
  setNdiEnabled: (enabled: boolean) => ipcRenderer.invoke("set-ndi-enabled", enabled),
  getNdiStatus: () => ipcRenderer.invoke("get-ndi-status"),
  getHallScreenStatus: () => ipcRenderer.invoke("get-hall-screen-status"),
  setHallScreen: (payload: unknown) => ipcRenderer.invoke("set-hall-screen", payload),
  getObsStatus: () => ipcRenderer.invoke("get-obs-status"),
  setObsConfig: (config: unknown) => ipcRenderer.invoke("set-obs-config", config),
  obsSetScene: (sceneName: string) => ipcRenderer.invoke("obs-set-scene", sceneName),
  setReadingMode: (enabled: boolean, autoShow?: boolean) => ipcRenderer.invoke("set-reading-mode", { enabled, autoShow }),
  setOfflineVector: (enabled: boolean) => ipcRenderer.invoke("set-offline-vector", enabled),
  searchBibleKeywords: (query: string, limit?: number) => ipcRenderer.invoke("search-bible-keywords", { query, limit }),
  setChurchGlossary: (terms: string | readonly string[]) => ipcRenderer.invoke("set-church-glossary", terms),
  runPreServiceHealthCheck: () => ipcRenderer.invoke("run-pre-service-health-check"),
  exportSanitizedLogs: (minutes?: number) => ipcRenderer.invoke("export-sanitized-logs", minutes),
  generateQrSvg: (url: string) => ipcRenderer.invoke("generate-qr-svg", url),
  listCustomBibles: () => ipcRenderer.invoke("list-custom-bibles"),
  importCustomBible: () => ipcRenderer.invoke("import-custom-bible"),
  removeCustomBible: (id: string) => ipcRenderer.invoke("remove-custom-bible", id),
  getExternalControlStatus: () => ipcRenderer.invoke("get-external-control-status"),
  setExternalControl: (payload: unknown) => ipcRenderer.invoke("set-external-control", payload),
  checkForUpdates: () => ipcRenderer.invoke("check-for-updates"),
  openReleaseUrl: (url: string) => ipcRenderer.invoke("open-release-url", url),
  setAllowPhoneRemote: (enabled: boolean) => ipcRenderer.invoke("set-allow-phone-remote", enabled),
  // S-04: the dashboard's explicit first-enable "trusted network" warning
  // persists its acknowledgment through this call, and the token rotation
  // buttons go through rotateToken() — both narrow, purpose-built calls,
  // same shape as every other bridge method here.
  acknowledgeRemoteNetworkWarning: () => ipcRenderer.invoke("acknowledge-remote-network-warning"),
  rotateToken: (kind: "operator" | "viewer" | "both") => ipcRenderer.invoke("rotate-token", { kind }),
  setFrenchTranslation: (translation: string) => ipcRenderer.invoke("set-french-translation", translation),
  getCustomBibleApiUrl: () => ipcRenderer.invoke("get-custom-bible-api-url"),
  setCustomBibleApiUrl: (url: string) => ipcRenderer.invoke("set-custom-bible-api-url", url),
  getOverlayStyleMeta: () => ipcRenderer.invoke("get-overlay-style-meta"),
  getOverlayStyle: () => ipcRenderer.invoke("get-overlay-style"),
  setOverlayStyle: (style: unknown) => ipcRenderer.invoke("set-overlay-style", style),
  pickBrandLogo: () => ipcRenderer.invoke("pick-brand-logo"),
  clearBrandLogo: () => ipcRenderer.invoke("clear-brand-logo"),
  setOverlayTemplate: (template: string) => ipcRenderer.invoke("set-overlay-template", template),
  setAsrStrategy: (strategy: string) => ipcRenderer.invoke("set-asr-strategy", strategy),
  getLocalAsrStatus: (model?: string, engine?: string) => ipcRenderer.invoke("get-local-asr-status", model, engine),
  installLocalAsr: (model: string, engine?: string) => ipcRenderer.invoke("install-local-asr", model, engine),
  setLocalAsr: (enabled: boolean, model: string, engine?: string) => ipcRenderer.invoke("set-local-asr", { enabled, model, engine }),
  onLocalAsrProgress: (callback: (state: unknown) => void) => {
    ipcRenderer.removeAllListeners("local-asr-progress")
    ipcRenderer.on("local-asr-progress", (_event, state) => callback(state))
  },
})
