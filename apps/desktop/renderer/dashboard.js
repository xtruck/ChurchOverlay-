// Plain browser JS (no build step) loaded into the Electron dashboard
// BrowserWindow via file loadFile() + a local relative <script src>. Runs
// with nodeIntegration:false/contextIsolation:true — its only path to
// main-process capability is window.churchOverlay, exposed by
// apps/desktop/preload/index.ts.
;(function () {
  const CANONICAL_SAMPLE_RATE = 16000

  // Duplicated from packages/shared/pcm-convert.ts and
  // audio-frame-codec.ts rather than imported: this file has no build
  // step (no bundler is set up in this project, and adding one solely to
  // share ~20 lines of pure math between a Node backend and a browser
  // frontend would be a disproportionate architectural decision for a
  // "small v1" — AGENTS.md sections 40-41). These two functions MUST stay
  // byte-for-byte identical to those files; if either changes, update
  // both. This tradeoff is called out explicitly rather than silently
  // duplicated and forgotten.
  function float32ToInt16(samples) {
    const output = new Int16Array(samples.length)
    for (let i = 0; i < samples.length; i++) {
      const clamped = Math.max(-1, Math.min(1, samples[i]))
      output[i] = Math.round(clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff)
    }

    return output
  }

  // Same RMS formula as apps/server/audio/silence-gate.ts's computeRms(),
  // duplicated deliberately (no build step to share it — see this file's
  // own float32ToInt16 comment for the established precedent) so the
  // mic-visual bars reflect the exact same scale the server's
  // SilenceGate threshold is actually evaluated against.
  function computeRmsInt16(samples) {
    if (samples.length === 0) return 0
    let sumOfSquares = 0
    for (let i = 0; i < samples.length; i++) {
      sumOfSquares += samples[i] * samples[i]
    }
    return Math.sqrt(sumOfSquares / samples.length)
  }

  // A real level meter, not a canned animation (a production audit found
  // the old version bounced unconditionally whenever the mic was merely
  // "on," giving no way to tell actual silence from actual speech). Peak-
  // hold with linear decay reads more like a genuine VU meter than a
  // frame-to-frame jump would. MIC_LEVEL_REFERENCE_RMS is a rough ceiling
  // for normal speaking volume on the Int16 scale — not a precise
  // calibration, just enough range for the bars to visibly move.
  const MIC_LEVEL_REFERENCE_RMS = 4000
  const MIC_LEVEL_DECAY_PER_FRAME = 0.08
  let micLevelDisplayed = 0
  const micBarEls = () => micVisualEl.querySelectorAll(".mic-bar")

  function updateMicLevel(rms) {
    const target = Math.max(0, Math.min(1, rms / MIC_LEVEL_REFERENCE_RMS))
    micLevelDisplayed = Math.max(target, micLevelDisplayed - MIC_LEVEL_DECAY_PER_FRAME)
    const bars = micBarEls()
    bars.forEach((bar, index) => {
      // A slight per-bar falloff from center so it reads as a level
      // meter, not five identical bars moving in lockstep.
      const centerDistance = Math.abs(index - (bars.length - 1) / 2)
      const barLevel = Math.max(0, micLevelDisplayed - centerDistance * 0.08)
      bar.style.height = Math.max(6, barLevel * 100) + "%"
    })

  }

  function resetMicLevel() {
    micLevelDisplayed = 0
    micBarEls().forEach((bar) => {
      bar.style.height = ""
    })
  }

  let lastAudioTransportAnnouncementState = "idle"
  function renderAudioTransportStatus() {
    if (!audioTransportStatusEl) return
    const metrics = audioFrameSender.snapshot()
    const dropped = metrics.droppedDisconnected + metrics.droppedBackpressure + metrics.sendFailures
    let key
    let state
    switch (metrics.lastOutcome) {
      case "disconnected":
        key = "mic.audioTransport.disconnected"
        state = "disconnected"
        break
      case "backpressure":
        key = "mic.audioTransport.backpressure"
        state = "backpressure"
        break
      case "send-failed":
        key = "mic.audioTransport.sendFailed"
        state = "error"
        break
      case "sent":
        key = "mic.audioTransport.sending"
        state = dropped > 0 || metrics.captureGaps > 0 ? "degraded" : "sending"
        break
      default:
        key = "mic.audioTransport.idle"
        state = "idle"
    }
    const lines = []
    if (micRunning || metrics.framesReceived > 0) {
      lines.push(t(key, { sent: metrics.framesSent, dropped }))
    } else {
      lines.push(t("mic.audioTransport.idle"))
    }
    if (metrics.captureGaps > 0) {
      lines.push(t("mic.audioTransport.gaps", { count: metrics.captureGaps }))
    }
    audioTransportStatusEl.dataset.state = state
    audioTransportStatusEl.textContent = lines.join(" · ")
    if (state !== lastAudioTransportAnnouncementState) {
      lastAudioTransportAnnouncementState = state
      const announcementKey = {
        sending: "mic.audioTransport.announce.sending",
        degraded: "mic.audioTransport.announce.degraded",
        disconnected: "mic.audioTransport.announce.disconnected",
        backpressure: "mic.audioTransport.announce.backpressure",
        error: "mic.audioTransport.announce.error",
      }[state]
      const announcementEl = document.getElementById("audio-transport-announcement")
      if (announcementEl && announcementKey) announcementEl.textContent = t(announcementKey)
    }
  }

  window.addEventListener("churchoverlay:languagechange", () => {
    renderAudioTransportStatus()
    const announcementEl = document.getElementById("audio-transport-announcement")
    if (announcementEl && lastAudioTransportAnnouncementState !== "idle") {
      const key = "mic.audioTransport.announce." + lastAudioTransportAnnouncementState
      announcementEl.textContent = t(key)
    }
  })

  function encodeAudioFrame(samples, sequence) {
    const buffer = new ArrayBuffer(4 + samples.length * 2)
    const view = new DataView(buffer)
    view.setUint32(0, sequence, true)
    for (let i = 0; i < samples.length; i++) {
      view.setInt16(4 + i * 2, samples[i], true)
    }
    return buffer
  }

  // Vespers 2 icon set: the same 24px / 1.75-stroke family as the inline
  // SVGs in index.html (stroke, fill and caps come from the .icon class).
  // Static strings only — never built from data.
  const svgIcon = (paths) => '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">' + paths + "</svg>"
  const ICONS = {
    close: svgIcon('<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>'),
    plus: svgIcon('<path d="M12 5v14M5 12h14"/>'),
    arrowUp: svgIcon('<path d="M12 19V5m0 0-5.5 5.5M12 5l5.5 5.5"/>'),
    arrowDown: svgIcon('<path d="M12 5v14m0 0-5.5-5.5M12 19l5.5-5.5"/>'),
    duplicate: svgIcon('<rect x="8.5" y="8.5" width="11" height="11" rx="2"/><path d="M15.5 8.5V6a1.5 1.5 0 0 0-1.5-1.5H6A1.5 1.5 0 0 0 4.5 6v8A1.5 1.5 0 0 0 6 15.5h2.5"/>'),
  }

  const statusPillEl = document.getElementById("status-pill")
  const statusTextEl = document.getElementById("status-text")
  const logEl = document.getElementById("log")
  const transcriptEl = document.getElementById("transcript")
  const transcriptLangEl = document.getElementById("transcript-lang")
  const transcriptTranslationEl = document.getElementById("transcript-translation")
  let lastFinalTranscriptId = null
  const nearMissIndicatorEl = document.getElementById("near-miss-indicator")
  const audioDiagnosticsEl = document.getElementById("audio-diagnostics")
  const audioTransportStatusEl = document.getElementById("audio-transport-status")
  const audioFrameSender = globalThis.ChurchOverlayAudioStream.createAudioFrameSender()
  let micRunning = false
  let serverMicMayBeRunning = false
  let lastAudioTransportRenderAt = 0
  const referenceInput = document.getElementById("reference")
  const showBtn = document.getElementById("show-btn")
  const clearBtn = document.getElementById("clear-btn")
  const micStartBtn = document.getElementById("mic-start-btn")
  const micStopBtn = document.getElementById("mic-stop-btn")
  const micVisualEl = document.getElementById("mic-visual")
  const asrHealthWarningEl = document.getElementById("asr-health-warning")
  const asrHealthWarningTextEl = document.getElementById("asr-health-warning-text")
  const asrReturnPrimaryBtn = document.getElementById("asr-return-primary-btn")
  const micCalibratingStatusEl = document.getElementById("mic-calibrating-status")
  const overlayPreviewFrameEl = document.getElementById("overlay-preview-frame")
  const setupScreenEl = document.getElementById("setup-screen")
  const appShellEl = document.getElementById("app-shell")
  const setupKeyInput = document.getElementById("setup-groq-key")
  const setupDeepgramKeyInput = document.getElementById("setup-deepgram-key")
  const setupAnthropicKeyInput = document.getElementById("setup-anthropic-key")
  const setupErrorEl = document.getElementById("setup-error")
  const setupSaveBtn = document.getElementById("setup-save-btn")
  const mediaGridEl = document.getElementById("media-grid")
  const mediaImportBtn = document.getElementById("media-import-btn")
  const mediaTitleModalEl = document.getElementById("media-title-modal")
  const mediaTitleModalHeadingEl = document.getElementById("media-title-modal-heading")
  const mediaTitleInput = document.getElementById("media-title-input")
  const mediaTitleCancelBtn = document.getElementById("media-title-cancel-btn")
  const mediaTitleConfirmBtn = document.getElementById("media-title-confirm-btn")
  const voiceCommandsBtn = document.getElementById("voice-commands-btn")
  const voiceCommandsModalEl = document.getElementById("voice-commands-modal")
  const voiceCommandsCloseBtn = document.getElementById("voice-commands-close-btn")
  const voiceCommandsMediaListEl = document.getElementById("voice-commands-media-list")
  const voiceCommandsGlossaryListEl = document.getElementById("voice-commands-glossary-list")
  const historySummaryEl = document.getElementById("history-summary")
  const historyMostShownEl = document.getElementById("history-most-shown")
  const historyRecentServicesEl = document.getElementById("history-recent-services")
  const displayModeToggleEl = document.getElementById("display-mode-toggle")
  const uiLanguageToggleEl = document.getElementById("ui-language-toggle")
  const verseConfirmationToggleEl = document.getElementById("verse-confirmation-toggle")
  const verseLayoutToggleEl = document.getElementById("verse-layout-toggle")
  const frenchTranslationToggleEl = document.getElementById("french-translation-toggle")
  const posterDurationInputEl = document.getElementById("poster-duration-input")
  const posterDurationApplyBtn = document.getElementById("poster-duration-apply-btn")
  const versePendingBannerEl = document.getElementById("verse-pending-banner")
  const pendingAnnounceEl = document.getElementById("pending-announce")
  const versePendingTextEl = document.getElementById("verse-pending-text")
  const versePendingRefEl = document.getElementById("verse-pending-ref")
  const versePendingConfirmBtn = document.getElementById("verse-pending-confirm-btn")
  const versePendingDismissBtn = document.getElementById("verse-pending-dismiss-btn")
  const versePendingAgeEl = document.getElementById("verse-pending-age")
  const setupDisplayModeEl = document.getElementById("setup-display-mode")
  const setupUiLanguageEl = document.getElementById("setup-ui-language")
  const setupAllowPhoneRemoteEl = document.getElementById("setup-allow-phone-remote")
  const setupAudioProfileEl = document.getElementById("setup-audio-profile")
  const setupOrganizationNameEl = document.getElementById("setup-organization-name")
  const setupAccentColorEl = document.getElementById("setup-accent-color")
  const setupAccentColorResetBtn = document.getElementById("setup-accent-color-reset")
  const DEFAULT_ACCENT_COLOR = "#e0a93b"
  // New elements from the operator-console redesign.
  const livePreviewEl = document.getElementById("live-preview")
  const tallyChipEl = document.getElementById("tally-chip")
  const versePendingOriginEl = document.getElementById("verse-pending-origin")
  const versePendingHeardEl = document.getElementById("verse-pending-heard")
  const micHealthEl = document.getElementById("mic-health")
  const micHealthTextEl = document.getElementById("mic-health-text")
  const micStatSpeechEl = document.getElementById("mic-stat-speech")
  const micStatNoiseEl = document.getElementById("mic-stat-noise")
  const micStatGainEl = document.getElementById("mic-stat-gain")
  const autoGainToggleEl = document.getElementById("auto-gain-toggle")
  const asrProviderLineEl = document.getElementById("asr-provider-line")
  const asrStrategyToggleEl = document.getElementById("asr-strategy-toggle")
  const asrStrategyNoteEl = document.getElementById("asr-strategy-note")
  const brandMarkEl = document.getElementById("brand-mark")
  const brandTitleEl = document.getElementById("brand-title")
  const remoteDisabledEl = document.getElementById("remote-disabled")
  const remoteEnabledEl = document.getElementById("remote-enabled")
  const remoteNoLanEl = document.getElementById("remote-no-lan")
  const remoteUrlInput = document.getElementById("remote-url")
  const remoteCopyBtn = document.getElementById("remote-copy-btn")
  const remoteToggleBtn = document.getElementById("remote-toggle-btn")
  const obsUrlInput = document.getElementById("obs-url")
  const obsCopyBtn = document.getElementById("obs-copy-btn")
  // S-04: per-token rotation buttons and age lines (viewer = OBS panel, operator = remote panel).
  const obsRotateBtn = document.getElementById("obs-rotate-btn")
  const obsTokenAgeEl = document.getElementById("obs-token-age")
  const remoteRotateBtn = document.getElementById("remote-rotate-btn")
  const remoteTokenAgeEl = document.getElementById("remote-token-age")
  const ndiToggleBtn = document.getElementById("ndi-toggle-btn")
  const ndiStatusEl = document.getElementById("ndi-status")
  // ARCHITECTURE.md section 109: the output reports stats and an error/retry state, so the operator
  // can see it is really streaming (size, measured fps) instead of trusting a one-time "running".
  let ndiPollTimer = null
  function renderNdiStatus(status) {
    currentNdiStatus = status || { state: "disabled" }
    const state = currentNdiStatus.state || "disabled"
    // "error" while still attached means the output is retrying: offer Disable (stop retrying), not Enable.
    ndiEnabled = state === "running" || state === "starting" || (state === "error" && currentNdiStatus.active === true)
    ndiToggleBtn.disabled = state === "starting"
    ndiToggleBtn.textContent = t(ndiEnabled ? "ndi.disable" : "ndi.enable")
    const stats = currentNdiStatus.stats
    if (state === "running") {
      ndiStatusEl.textContent = stats && stats.width
        ? t("ndi.runningStats", { size: stats.width + "×" + stats.height, fps: stats.fps, sent: stats.framesSent })
        : t("ndi.running")
    } else if (state === "error") {
      ndiStatusEl.textContent = t("ndi.error", { reason: currentNdiStatus.reason || "" })
    } else {
      ndiStatusEl.textContent = state === "unavailable" ? t("ndi.unavailable") : ""
    }
    // Poll cheaply only while there is something live to show; stop as soon as NDI is off.
    if (ndiEnabled && !ndiPollTimer) {
      ndiPollTimer = setInterval(() => {
        window.churchOverlay.getNdiStatus().then(renderNdiStatus).catch(() => {})
      }, 2000)
    } else if (!ndiEnabled && ndiPollTimer) {
      clearInterval(ndiPollTimer)
      ndiPollTimer = null
    }
  }
  ndiToggleBtn.addEventListener("click", () => {
    const shouldEnable = !ndiEnabled
    ndiToggleBtn.disabled = true
    window.churchOverlay
      .setNdiEnabled(shouldEnable)
      .then(renderNdiStatus)
      .catch((err) => {
        log(err.message, "error")
        ndiToggleBtn.disabled = false
      })
  })

  // ARCHITECTURE.md section 137: OBS Studio control over local obs-websocket v5.
  // Renderer never receives the password (only hasPassword boolean) and never
  // sends arbitrary scene names — only names from OBS's last validated scene list.
  const obsControlEnabledEl = document.getElementById("obs-control-enabled")
  const obsControlPortEl = document.getElementById("obs-control-port")
  const obsControlPasswordEl = document.getElementById("obs-control-password")
  const obsControlSaveBtn = document.getElementById("obs-control-save-btn")
  const obsControlStatusEl = document.getElementById("obs-control-status")
  const obsControlErrorEl = document.getElementById("obs-control-error")
  const obsControlScenesWrapEl = document.getElementById("obs-control-scenes-wrap")
  const obsControlScenesEl = document.getElementById("obs-control-scenes")
  const obsControlFollowEnabledEl = document.getElementById("obs-control-follow-enabled")
  const obsControlVerseSceneEl = document.getElementById("obs-control-verse-scene")
  const obsControlNormalSceneEl = document.getElementById("obs-control-normal-scene")
  let currentObsStatus = null
  let obsPollTimer = null

  function populateObsSceneSelect(selectEl, scenes, selected) {
    selectEl.textContent = ""
    const noneOpt = document.createElement("option")
    noneOpt.value = ""
    noneOpt.textContent = t("obsControl.noneScene")
    selectEl.appendChild(noneOpt)
    const options = scenes.slice()
    if (selected && !options.includes(selected)) options.push(selected)
    options.forEach((name) => {
      const opt = document.createElement("option")
      opt.value = name
      opt.textContent = name
      selectEl.appendChild(opt)
    })
    selectEl.value = selected || ""
  }

  function renderObsControlStatus(status) {
    if (!status) return
    currentObsStatus = status
    obsControlEnabledEl.checked = Boolean(status.enabled)
    if (document.activeElement !== obsControlPortEl) {
      obsControlPortEl.value = String(status.port || 4455)
    }
    obsControlPasswordEl.placeholder = status.hasPassword
      ? t("obsControl.passwordSaved")
      : t("obsControl.passwordPlaceholder")
    obsControlFollowEnabledEl.checked = Boolean(status.sceneFollowEnabled)

    const stateKey =
      status.state === "CONNECTED"
        ? "obsControl.state.connected"
        : status.state === "CONNECTING" || status.state === "AUTHENTICATING"
          ? "obsControl.state.connecting"
          : status.state === "RECONNECTING"
            ? "obsControl.state.reconnecting"
            : "obsControl.state.disconnected"
    const liveSuffix = status.state === "CONNECTED" && status.currentScene ? " · " + status.currentScene : ""
    obsControlStatusEl.textContent = t(stateKey) + liveSuffix

    if (status.lastError && status.state !== "CONNECTED") {
      obsControlErrorEl.textContent = status.lastError
      obsControlErrorEl.hidden = false
    } else {
      obsControlErrorEl.textContent = ""
      obsControlErrorEl.hidden = true
    }

    const scenes = Array.isArray(status.scenes) ? status.scenes : []
    obsControlScenesWrapEl.hidden = status.state !== "CONNECTED" || scenes.length === 0
    obsControlScenesEl.textContent = ""
    scenes.forEach((sceneName) => {
      const btn = document.createElement("button")
      btn.type = "button"
      btn.className = sceneName === status.currentScene ? "btn-primary btn-small" : "btn-secondary btn-small"
      btn.textContent = sceneName
      btn.addEventListener("click", () => {
        btn.disabled = true
        window.churchOverlay
          .obsSetScene(sceneName)
          .then((result) => {
            if (result && result.status) renderObsControlStatus(result.status)
            if (result && !result.ok) log(result.error || t("obsControl.switchFailed"), "error")
          })
          .catch((err) => log(err.message, "error"))
          .finally(() => {
            btn.disabled = false
          })
      })
      obsControlScenesEl.appendChild(btn)
    })

    populateObsSceneSelect(obsControlVerseSceneEl, scenes, status.verseScene || "")
    populateObsSceneSelect(obsControlNormalSceneEl, scenes, status.normalScene || "")

    if (status.enabled && !obsPollTimer) {
      obsPollTimer = setInterval(() => {
        window.churchOverlay.getObsStatus().then(renderObsControlStatus).catch(() => {})
      }, 2000)
    } else if (!status.enabled && obsPollTimer) {
      clearInterval(obsPollTimer)
      obsPollTimer = null
    }
  }

  function saveObsControlConfig(reconnect) {
    const portNum = Number(obsControlPortEl.value)
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      log(t("obsControl.invalidPort"), "error")
      return
    }
    const payload = {
      enabled: obsControlEnabledEl.checked,
      port: portNum,
      sceneFollowEnabled: obsControlFollowEnabledEl.checked,
      verseScene: obsControlVerseSceneEl.value,
      normalScene: obsControlNormalSceneEl.value,
      reconnect: Boolean(reconnect),
    }
    const enteredPassword = obsControlPasswordEl.value
    if (enteredPassword.length > 0) {
      payload.password = enteredPassword
    }
    window.churchOverlay
      .setObsConfig(payload)
      .then((status) => {
        obsControlPasswordEl.value = ""
        renderObsControlStatus(status)
      })
      .catch((err) => log(err.message, "error"))
  }

  obsControlEnabledEl.addEventListener("change", () => saveObsControlConfig(false))
  obsControlSaveBtn.addEventListener("click", () => saveObsControlConfig(true))
  obsControlFollowEnabledEl.addEventListener("change", () => saveObsControlConfig(false))
  obsControlVerseSceneEl.addEventListener("change", () => saveObsControlConfig(false))
  obsControlNormalSceneEl.addEventListener("change", () => saveObsControlConfig(false))

  // ARCHITECTURE.md section 141.3: dedicated Hall Screen (2nd monitor projector).
  const hallScreenDisplayEl = document.getElementById("hall-screen-display")
  const hallScreenToggleBtn = document.getElementById("hall-screen-toggle-btn")
  const hallScreenStatusEl = document.getElementById("hall-screen-status")
  const hallScreenUrlEl = document.getElementById("hall-screen-url")
  const hallScreenCopyBtn = document.getElementById("hall-screen-copy-btn")
  let currentHallScreenStatus = null

  function renderHallScreenStatus(status) {
    if (!status) return
    currentHallScreenStatus = status
    const displays = Array.isArray(status.displays) ? status.displays : []
    hallScreenDisplayEl.textContent = ""
    displays.forEach((d) => {
      const opt = document.createElement("option")
      opt.value = String(d.id)
      opt.textContent = d.label + " (" + d.width + "×" + d.height + (d.primary ? " · " + t("hallScreen.primaryTag") : "") + ")"
      hallScreenDisplayEl.appendChild(opt)
    })
    if (status.displayId !== null && status.displayId !== undefined) {
      hallScreenDisplayEl.value = String(status.displayId)
    }
    hallScreenToggleBtn.textContent = t(status.active ? "hallScreen.close" : "hallScreen.open")
    hallScreenStatusEl.textContent = t(status.active ? "hallScreen.stateOpen" : "hallScreen.stateClosed")
    hallScreenUrlEl.value = status.hallUrl || ""
  }

  hallScreenToggleBtn.addEventListener("click", () => {
    const active = Boolean(currentHallScreenStatus && currentHallScreenStatus.active)
    const displayId = Number(hallScreenDisplayEl.value)
    hallScreenToggleBtn.disabled = true
    window.churchOverlay
      .setHallScreen({ enabled: !active, ...(Number.isFinite(displayId) ? { displayId } : {}) })
      .then(renderHallScreenStatus)
      .catch((err) => log(err.message, "error"))
      .finally(() => {
        hallScreenToggleBtn.disabled = false
      })
  })
  hallScreenCopyBtn.addEventListener("click", () => {
    if (!hallScreenUrlEl.value) return
    navigator.clipboard
      .writeText(hallScreenUrlEl.value)
      .then(() => log(t("log.obsLinkCopied"), "sent", { toast: true }))
      .catch((err) => log(t("log.importFailed", { error: err.message }), "error"))
  })
  const exportSessionBtn = document.getElementById("export-session-btn")
  const exportRehearsalBtn = document.getElementById("export-rehearsal-btn")
  const exportDiagnosticsBtn = document.getElementById("export-diagnostics-btn")
  const exportTranscriptBtn = document.getElementById("export-transcript-btn")
  const generateServiceSummaryBtn = document.getElementById("generate-service-summary-btn")
  const serviceSummaryResultEl = document.getElementById("service-summary-result")
  const sermonNotesToggleEl = document.getElementById("sermon-notes-toggle")
  const sidebarEl = document.getElementById("sidebar")
  const viewEls = {
    live: document.getElementById("view-live"),
    rundown: document.getElementById("view-rundown"),
    media: document.getElementById("view-media"),
    history: document.getElementById("view-history"),
    overlay: document.getElementById("view-overlay"),
    settings: document.getElementById("view-settings"),
    bible: document.getElementById("view-bible"),
  }
  const sermonNotesFeedEl = document.getElementById("sermon-notes-feed")
  const mediaNowPlayingEl = document.getElementById("media-now-playing")
  const mediaNowPlayingTitleEl = document.getElementById("media-now-playing-title")
  const mediaPlayPauseBtn = document.getElementById("media-play-pause-btn")
  const mediaStopBtn = document.getElementById("media-stop-btn")
  const rundownSceneListEl = document.getElementById("rundown-scene-list")
  const rundownPrevBtn = document.getElementById("rundown-prev-btn")
  const rundownNextBtn = document.getElementById("rundown-next-btn")
  const rundownBuilderToggleBtn = document.getElementById("rundown-builder-toggle-btn")
  const rundownBuilderEl = document.getElementById("rundown-builder")
  const rundownSceneKindEl = document.getElementById("rundown-scene-kind")
  const rundownFieldVerseEl = document.getElementById("rundown-field-verse")
  const rundownFieldMediaEl = document.getElementById("rundown-field-media")
  const rundownFieldAnnouncementEl = document.getElementById("rundown-field-announcement")
  const rundownFieldCanvasEl = document.getElementById("rundown-field-canvas")
  const canvasAddTextBtn = document.getElementById("canvas-add-text-btn")
  const canvasAddImageBtn = document.getElementById("canvas-add-image-btn")
  const canvasAddBackgroundBtn = document.getElementById("canvas-add-background-btn")
  const canvasStageEl = document.getElementById("canvas-stage")
  const canvasInspectorEmptyEl = document.getElementById("canvas-inspector-empty")
  const canvasInspectorFieldsEl = document.getElementById("canvas-inspector-fields")
  const canvasLayerXInput = document.getElementById("canvas-layer-x")
  const canvasLayerYInput = document.getElementById("canvas-layer-y")
  const canvasLayerWidthInput = document.getElementById("canvas-layer-width")
  const canvasLayerHeightInput = document.getElementById("canvas-layer-height")
  const canvasFieldTextEl = document.getElementById("canvas-field-text")
  const canvasLayerTextInput = document.getElementById("canvas-layer-text")
  const canvasLayerFontEl = document.getElementById("canvas-layer-font")
  const canvasLayerFontSizeInput = document.getElementById("canvas-layer-font-size")
  const canvasLayerColorInput = document.getElementById("canvas-layer-color")
  const canvasLayerAlignEl = document.getElementById("canvas-layer-align")
  const canvasFieldImageEl = document.getElementById("canvas-field-image")
  const canvasLayerMediaSelect = document.getElementById("canvas-layer-media")
  const canvasFieldBackgroundEl = document.getElementById("canvas-field-background")
  const canvasLayerFillModeEl = document.getElementById("canvas-layer-fill-mode")
  const canvasBackgroundColorFieldEl = document.getElementById("canvas-background-color-field")
  const canvasLayerBgColorInput = document.getElementById("canvas-layer-bg-color")
  const canvasBackgroundMediaFieldEl = document.getElementById("canvas-background-media-field")
  const canvasLayerBgMediaSelect = document.getElementById("canvas-layer-bg-media")
  const canvasLayerBackBtn = document.getElementById("canvas-layer-back-btn")
  const canvasLayerFrontBtn = document.getElementById("canvas-layer-front-btn")
  const canvasLayerDeleteBtn = document.getElementById("canvas-layer-delete-btn")
  const rundownVerseInput = document.getElementById("rundown-verse-input")
  const rundownMediaSelectEl = document.getElementById("rundown-media-select")
  const rundownAnnouncementTitleInput = document.getElementById("rundown-announcement-title")
  const rundownAnnouncementBodyInput = document.getElementById("rundown-announcement-body")
  const rundownAddSceneBtn = document.getElementById("rundown-add-scene-btn")
  const rundownDraftListEl = document.getElementById("rundown-draft-list")
  const rundownLoadBtn = document.getElementById("rundown-load-btn")

  const t = (key, params) => window.i18n.t(key, params)

  let ws = null
  let audioContext = null
  let mediaStream = null
  let knownCues = []
  let activeCueId = null
  let principalPosterCueId = null
  // ARCHITECTURE.md production audit: this renderer is loaded via file://
  // (apps/desktop/main/index.ts's loadFile()), a different origin from the
  // static server that actually serves "/media/<id>" — a bare relative
  // path here would resolve against file:// and fail. Set once the real
  // overlayUrl is known (see setMediaOrigin below), giving the media grid
  // an absolute base to build real thumbnail URLs from.
  let mediaOrigin = null
  let activePlaybackState = null // "playing" | "paused" | null (null: no active cue, or an image with no playback concept)
  let setupSelectedMode = "english"
  let setupSelectedUiLanguage = "en"
  let ndiEnabled = false
  let currentNdiStatus = { state: "disabled" }
  let allowPhoneRemoteEnabled = false
  // S-04: whether the trusted-network warning was already acknowledged
  // (persisted in config); refreshed from get-startup-status on load.
  let remoteWarningAcked = false

  // ARCHITECTURE.md section 64.5's authoring UI. `rundown:state` broadcasts
  // only the CURRENT scene (ARCHITECTURE.md section 64.4), not the whole
  // scene list — so the full list rendered here is whatever this dashboard
  // itself last loaded via rundown:load. If a rundown was loaded some other
  // way (or before this dashboard connected), loadedRundownScenes won't
  // match and the scene list falls back to showing just the one active
  // scene rather than guessing at a list it never actually saw.
  let draftScenes = []
  let draftSelectedKind = "verse"
  // ARCHITECTURE.md section 66, Phase 4: the in-progress canvas scene
  // being built in the builder's canvas field — mirrors draftScenes' own
  // "dashboard-only, in-memory, until Load rundown" pattern. Committed
  // into draftScenes (and reset) when "+ Add scene" fires while "canvas"
  // is the selected kind.
  let draftCanvasLayers = []
  let selectedCanvasLayerId = null
  let loadedRundownScenes = []
  let loadedRundownId = null
  let currentRundownState = null // last rundown:state payload, or null if no rundown is active

  // Bounded, backoff-aware reconnect (ARCHITECTURE.md section 48, AGENTS.md
  // section 37 — "infinite retry loops" specifically forbidden). This is
  // the operator's always-on console for a live service, so it must keep
  // trying indefinitely rather than give up after N attempts — "bounded"
  // here means the DELAY is capped and grows via backoff, not that
  // reconnection ever stops. Duplicated (not shared) with overlay.js's
  // identical copy — same no-build-step reasoning as float32ToInt16 above.
  const BASE_RECONNECT_DELAY_MS = 1000
  const MAX_RECONNECT_DELAY_MS = 30000
  let reconnectAttempts = 0

  function nextReconnectDelay() {
    const delay = Math.min(BASE_RECONNECT_DELAY_MS * 2 ** reconnectAttempts, MAX_RECONNECT_DELAY_MS)
    reconnectAttempts += 1
    return delay
  }

  // Errors also surface as a toast: the Activity log lives in a drawer that
  // is collapsed for most of a service. Pass { toast: false } for errors
  // the UI already shows elsewhere (the reconnect cycle drives the status
  // pill), so a dropped connection does not stack a toast every retry.
  function log(text, kind, options) {
    const wantsToast = options && typeof options.toast === "boolean" ? options.toast : kind === "error"
    if (wantsToast) showToast(text, kind === "error" ? "error" : "info")
    const line = document.createElement("div")
    line.className = "log-line" + (kind ? " event-" + kind : "")
    const time = document.createElement("span")
    time.className = "log-time"
    time.textContent = clockTime(new Date())
    const body = document.createElement("span")
    body.className = "log-text"
    body.textContent = text
    // Very long entries stay readable on hover (the row itself wraps).
    if (typeof text === "string" && text.length > 120) body.title = text
    line.append(time, body)
    logEl.prepend(line)
    // Bounded DOM; 200 lines (not 50) now that telemetry no longer fills it, and
    // off-screen lines are skipped by content-visibility in the stylesheet.
    while (logEl.children.length > 200) logEl.removeChild(logEl.lastChild)
  }

  // Bounded (AGENTS.md section 36): at most MAX_TOASTS on screen, and an
  // identical message already showing is refreshed instead of duplicated.
  const toastRegionEl = document.getElementById("toast-region")
  const MAX_TOASTS = 3
  const TOAST_LIFETIME_MS = 4500
  // Errors stay long enough to be read and announce assertively; hovering or
  // focusing a toast pauses its timer; every toast can be dismissed.
  const TOAST_ERROR_LIFETIME_MS = 9000
  function showToast(text, kind) {
    if (!toastRegionEl || !text) return
    const existing = Array.from(toastRegionEl.children).find((el) => el.dataset.text === text)
    if (existing) {
      clearTimeout(existing._timer)
      existing.remove()
    }
    const toast = document.createElement("div")
    const isError = kind === "error"
    toast.className = "toast toast-" + (kind || "info")
    toast.dataset.text = text
    toast.setAttribute("role", isError ? "alert" : "status")
    const message = document.createElement("span")
    message.className = "toast-message"
    message.textContent = text
    const close = document.createElement("button")
    close.type = "button"
    close.className = "toast-close"
    close.innerHTML = ICONS.close
    close.setAttribute("aria-label", t("toast.dismiss"))
    toast.append(message, close)
    toastRegionEl.appendChild(toast)
    while (toastRegionEl.children.length > MAX_TOASTS) {
      const oldest = toastRegionEl.firstElementChild
      clearTimeout(oldest._timer)
      oldest.remove()
    }
    const lifetime = isError ? TOAST_ERROR_LIFETIME_MS : TOAST_LIFETIME_MS
    const dismiss = () => {
      clearTimeout(toast._timer)
      toast.classList.add("leaving")
      setTimeout(() => toast.remove(), 200)
    }
    const arm = () => {
      clearTimeout(toast._timer)
      toast._timer = setTimeout(dismiss, lifetime)
    }
    close.addEventListener("click", dismiss)
    toast.addEventListener("mouseenter", () => clearTimeout(toast._timer))
    toast.addEventListener("mouseleave", arm)
    toast.addEventListener("focusin", () => clearTimeout(toast._timer))
    toast.addEventListener("focusout", arm)
    arm()
  }

  // ARCHITECTURE.md section 65.7: dashboard-only feed of AI-generated
  // sermon-notes summaries, newest first — same prepend/cap pattern as
  // the Activity log above, since both are append-only running feeds.
  function appendSermonNote(text) {
    const empty = sermonNotesFeedEl.querySelector(".sermon-notes-empty")
    if (empty) empty.remove()

    const entry = document.createElement("div")
    entry.className = "sermon-notes-entry"
    const time = document.createElement("div")
    time.className = "sermon-notes-time"
    time.textContent = clockTime(new Date())
    const body = document.createElement("div")
    body.className = "sermon-notes-text"
    body.textContent = text
    entry.append(time, body)
    sermonNotesFeedEl.prepend(entry)
    while (sermonNotesFeedEl.children.length > 20) sermonNotesFeedEl.removeChild(sermonNotesFeedEl.lastChild)
  }

  function setStatus(text, state) {
    statusTextEl.textContent = text
    statusPillEl.className = "status-pill " + state
  }

  // P1-2 (ARCHITECTURE.md section 149): the PURE reference formatting (book
  // tables, capitalize, the "Book C:V-E" formatters) lives in its own
  // unit-tested globalThis module (reference-format.js, the
  // parse-reference.js convention — no build step). Only the
  // display-mode-aware wrapper stays here, because it reads dashboard state
  // (the mode toggle) and can never be a pure function.
  const { capitalize, FRENCH_BOOK_NAMES, FRENCH_TRANSLATIONS, rangeSuffix, formatReference, formatBilingualReference } =
    globalThis.ChurchOverlayReferenceFormat
  // Section 170: the History aggregation and reference keys (history-view.js).
  const historyModel = globalThis.ChurchOverlayHistory
  const { referenceKey } = historyModel


  function currentDisplayMode() {
    const active = displayModeToggleEl.querySelector("button.active")
    return active ? active.dataset.mode : "english"
  }

  /** The reference as the congregation will read it: French names in French mode. */
  function formatDisplayedReference(verse) {
    // Section 152: a verse read inside an announced range labels the span.
    const r = verse.readingRange
    const inRange = r && Number.isInteger(r.start) && Number.isInteger(r.end) && r.end > r.start
    const ref = inRange ? Object.assign({}, verse.reference, { verse: r.start }) : verse.reference
    const verseEnd = inRange ? r.end : verse.verseEnd
    if (verse.secondary) return formatBilingualReference(ref, verseEnd)
    // Same rule as the overlay: the translation says the language.
    if (FRENCH_TRANSLATIONS.has(String(verse.translation || "").toLowerCase()) || currentDisplayMode() === "french") {
      return (FRENCH_BOOK_NAMES[ref.book] || capitalize(ref.book)) + " " + ref.chapter + ":" + ref.verse + rangeSuffix(ref, verseEnd)
    }
    return formatReference(ref, verseEnd)
  }


  // ARCHITECTURE.md section 69: the embedded overlay-preview-frame iframe
  // now shows what's actually live (a real, independent WS connection —
  // see renderOverlayPreview below), so a real verse:show has nothing
  // left to render dashboard-side beyond clearing any pending-confirmation
  // prompt it supersedes.
  function showLiveVerse() {
    clearPendingVerse()
  }

  // ARCHITECTURE.md section 65.3: review mode's holding prompt for a
  // DETECTED reference — a fresh verse:pending REPLACES whatever was
  // showing before (the server itself already enforces "most recent
  // wins"; this mirrors that on the display side too).
  let currentPendingVerse = null

  function showPendingVerse(verse) {
    currentPendingVerse = verse
    versePendingTextEl.textContent = verse.text
    versePendingRefEl.textContent = formatDisplayedReference(verse)
    // A verse recognised from a reading (no reference spoken) is always a
    // suggestion, even in auto mode — say why it is waiting.
    const originKey = verse.corroboratedBy === "interpreter"
      ? "livePreview.pendingCorroborated"
      : verse.origin === "ai" ? (verse.suggestedBy === "cleanup" ? "livePreview.pendingFromAiCleanup" : verse.suggestedBy === "semantic" ? "livePreview.pendingFromAiSemantic" : "livePreview.pendingFromAi") : verse.origin === "quote" ? "livePreview.pendingFromQuote" : verse.origin === "inferred" ? "livePreview.pendingFromVolume" : null
    versePendingOriginEl.style.display = originKey ? "block" : "none"
    if (originKey) {
      versePendingOriginEl.dataset.i18n = originKey // stays right if the UI language changes
      versePendingOriginEl.textContent = t(originKey)
    }
    // What the preacher actually said: lets the operator judge a detection at a glance.
    const heard = typeof verse.heard === "string" ? verse.heard.trim() : ""
    versePendingHeardEl.style.display = heard ? "block" : "none"
    versePendingHeardEl.textContent = heard ? t("livePreview.pendingHeard", { text: heard }) : ""
    renderPendingAlternatives(verse)
    versePendingBannerEl.style.display = "flex"
    livePreviewEl.classList.add("has-pending")
    globalPendingBtn.style.display = ""
    pendingStartedAt = Date.now()
    renderPendingAge()
    if (pendingAgeTimer !== null) clearInterval(pendingAgeTimer)
    pendingAgeTimer = setInterval(renderPendingAge, 1000)
    // One sentence in an always-present live region (the banner itself is not announced).
    const waiting = t("livePreview.pendingLabel") + ": " + versePendingRefEl.textContent
    pendingAnnounceEl.textContent = ""
    requestAnimationFrame(() => {
      pendingAnnounceEl.textContent = waiting + ". " + t("livePreview.pendingConfirm") + " (Ctrl+Enter)"
    })
    globalPendingBtn.setAttribute("aria-label", waiting)
  }

  // Header shortcut to a waiting verse, so it is noticed from any view.
  // It only navigates: confirming stays the Live view's own button.
  const globalPendingBtn = document.getElementById("global-pending")
  globalPendingBtn.addEventListener("click", () => {
    showView("live")
    versePendingConfirmBtn.focus()
  })

  // The server found the same words fit more than one verse (e.g. 1 and 2 Corinthians
  // when no volume was said and no context names one). One button per alternative;
  // choosing one is a normal manual override, so it takes the same validated path.
  const versePendingAlternativesEl = document.getElementById("verse-pending-alternatives")
  function renderPendingAlternatives(verse) {
    versePendingAlternativesEl.textContent = ""
    const alternatives = Array.isArray(verse.alternatives) ? verse.alternatives : []
    for (const alternative of alternatives) {
      const label = formatDisplayedReference(alternative)
      const button = document.createElement("button")
      button.type = "button"
      button.className = "btn-secondary"
      button.textContent = t("livePreview.pendingAlternative", { reference: label })
      button.addEventListener("click", () => {
        sendJson({ id: crypto.randomUUID(), type: "verse:override", timestamp: Date.now(), payload: alternative.reference })
        log(t("log.sentVerseOverride", { reference: JSON.stringify(alternative.reference) }), "sent")
      })
      versePendingAlternativesEl.appendChild(button)
    }
  }

  let pendingStartedAt = null
  let pendingAgeTimer = null
  function renderPendingAge() {
    if (!versePendingAgeEl || pendingStartedAt === null) return
    const elapsed = Math.floor((Date.now() - pendingStartedAt) / 1000)
    const age = Math.floor(elapsed / 60) + ":" + String(elapsed % 60).padStart(2, "0")
    versePendingAgeEl.textContent = t("livePreview.pendingAge", { time: age })
  }

  function clearPendingVerse() {
    currentPendingVerse = null
    if (pendingAgeTimer !== null) clearInterval(pendingAgeTimer)
    pendingAgeTimer = null
    pendingStartedAt = null
    versePendingBannerEl.style.display = "none"
    livePreviewEl.classList.remove("has-pending")
    globalPendingBtn.style.display = "none"
    pendingAnnounceEl.textContent = ""
    if (versePendingAgeEl) versePendingAgeEl.textContent = ""
    globalPendingBtn.removeAttribute("aria-label")
  }

  function dismissPendingVerse() {
    if (!sendJson({ id: crypto.randomUUID(), type: "verse:dismiss-pending", timestamp: Date.now(), payload: null })) return
    log(t("livePreview.pendingDismissed"), "sent")
    clearPendingVerse()
  }

  versePendingConfirmBtn.addEventListener("click", () => {
    sendJson({ id: crypto.randomUUID(), type: "verse:confirm-pending", timestamp: Date.now(), payload: null })
    log(t("log.sentVerseConfirmPending"), "sent")
  })
  versePendingDismissBtn.addEventListener("click", dismissPendingVerse)

  // ARCHITECTURE.md section 141.2: quick edit or add-to-rundown on pending cards.
  const versePendingEditBtn = document.getElementById("verse-pending-edit-btn")
  const versePendingRundownBtn = document.getElementById("verse-pending-rundown-btn")
  versePendingEditBtn.addEventListener("click", () => {
    if (!currentPendingVerse || !currentPendingVerse.reference) return
    const r = currentPendingVerse.reference
    referenceInput.value = formatDisplayedReference(currentPendingVerse).split(" · ")[0] || (r.book + " " + r.chapter + ":" + r.verse)
    schedulePreview(referenceInput.value.trim())
    referenceInput.focus()
    referenceInput.select()
  })
  versePendingRundownBtn.addEventListener("click", () => {
    if (!currentPendingVerse || !currentPendingVerse.reference) return
    const r = currentPendingVerse.reference
    draftScenes.push({ kind: "verse", reference: { book: r.book, chapter: r.chapter, verse: r.verse } })
    renderDraftSceneList()
    log(t("livePreview.pendingAddedRundown", { reference: formatDisplayedReference(currentPendingVerse) }), "sent", { toast: true })
  })

  // ASR/transcription health (status:update) — see ARCHITECTURE.md's
  // action-registry comment: a real producer now exists (AppCore
  // broadcasts this on a GroqProvider error, and again on the next
  // successful transcript as the recovery signal).
  // ARCHITECTURE.md section 132: absent echoWarning means "no change", null clears it.
  const echoWarningEl = document.getElementById("echo-warning")
  let echoReason = null

  function renderEchoWarning() {
    if (!echoWarningEl) return
    echoWarningEl.hidden = echoReason === null
    echoWarningEl.textContent = echoReason === null ? "" : t(echoReason === "media-loud" ? "echo.mediaLoud" : "echo.repeated")
  }

  window.addEventListener("churchoverlay:languagechange", renderEchoWarning)

  // The optional AI helpers (cleanup, translate, copilot, notes) pause themselves after repeated
  // failures, or are found unusable at startup. Say so, with a fixed message per reason; the server
  // never sends provider error text here. Absent aiHelpers means "no change".
  const aiHelpersIndicatorEl = document.getElementById("ai-helpers-indicator")
  let aiHelpersStatus = { state: "ok" }
  function renderAiHelpersStatus() {
    renderAiStatusLine() // the Settings status line mirrors the same server state
    if (!aiHelpersIndicatorEl) return
    const { state, reason } = aiHelpersStatus
    aiHelpersIndicatorEl.hidden = state === "ok"
    if (state === "ok") {
      aiHelpersIndicatorEl.textContent = ""
      return
    }
    const key =
      reason === "auth"
        ? "ai.helpers.auth"
        : reason === "model-unavailable"
          ? "ai.helpers.model"
          : reason === "rate-limited"
            ? "ai.helpers.rateLimited"
            : "ai.helpers.paused"
    aiHelpersIndicatorEl.textContent = t(key)
  }
  window.addEventListener("churchoverlay:languagechange", renderAiHelpersStatus)

  // SF-03: a verse that was asked for but could not be looked up (the server sends verse:lookup-failed to the
  // operator only). A toast says which verse; a persistent indicator says the Bible source is degraded, and
  // clears by itself the next time a verse loads (verse:show or verse:pending). textContent only.
  const bibleSourceIndicatorEl = document.getElementById("bible-source-indicator")
  let bibleSourceDegraded = false
  function renderBibleSourceIndicator() {
    if (!bibleSourceIndicatorEl) return
    bibleSourceIndicatorEl.hidden = !bibleSourceDegraded
    bibleSourceIndicatorEl.textContent = bibleSourceDegraded ? t("verse.source.degraded") : ""
  }
  function setBibleSourceDegraded(degraded) {
    if (bibleSourceDegraded === degraded) return
    bibleSourceDegraded = degraded
    renderBibleSourceIndicator()
  }
  function handleVerseLookupFailed(payload) {
    if (!payload || !payload.reference) return
    const reason = payload.reason
    const key = reason === "unavailable" ? "verse.lookupFailed.unavailable" : reason === "invalid" ? "verse.lookupFailed.invalid" : reason === "superseded" ? "verse.lookupFailed.superseded" : "verse.lookupFailed.notFound"
    log(t(key, { reference: formatReference(payload.reference) }), "error")
    if (reason === "unavailable") setBibleSourceDegraded(true)
  }
  window.addEventListener("churchoverlay:languagechange", renderBibleSourceIndicator)

  function handleStatusUpdate(payload) {
    if (!payload) return
    if (payload.aiHelpers !== undefined && payload.aiHelpers !== null && typeof payload.aiHelpers.state === "string") {
      aiHelpersStatus = payload.aiHelpers
      renderAiHelpersStatus()
    }
    if (payload.echoWarning !== undefined) {
      echoReason = payload.echoWarning === null ? null : payload.echoWarning.reason
      renderEchoWarning()
    }
    if (payload.audioMetrics && audioDiagnosticsEl) {
      const m = payload.audioMetrics
      audioDiagnosticsEl.textContent = t("mic.framesForwarded", { forwarded: m.framesForwarded, received: m.framesReceived })
    }
    asrHealthWarningEl.classList.remove("asr-health-warning-throttled", "asr-health-warning-rate-limited", "asr-health-warning-failover")
    asrReturnPrimaryBtn.style.display = "none"
    if (typeof payload.asrHealth === "string") statusbarAsrEl.dataset.health = payload.asrHealth
    if (payload.asrHealth === "error") {
      asrHealthWarningTextEl.textContent = t("mic.transcriptionError", { error: payload.error || "" })
      asrHealthWarningEl.style.display = "block"
    } else if (payload.asrHealth === "throttled") {
      asrHealthWarningEl.classList.add("asr-health-warning-throttled")
      asrHealthWarningTextEl.textContent = t("mic.transcriptionThrottled", { error: payload.error || "" })
      asrHealthWarningEl.style.display = "block"
    } else if (payload.asrHealth === "rate-limited") {
      asrHealthWarningEl.classList.add("asr-health-warning-rate-limited")
      asrHealthWarningTextEl.textContent = t("mic.transcriptionRateLimited", { error: payload.error || "" })
      asrHealthWarningEl.style.display = "block"
    } else if (payload.asrHealth === "failover") {
      asrHealthWarningEl.classList.add("asr-health-warning-failover")
      asrHealthWarningTextEl.textContent = t("mic.failoverActive")
      asrReturnPrimaryBtn.textContent = t("mic.returnPrimary")
      asrReturnPrimaryBtn.setAttribute("aria-label", t("mic.returnPrimary"))
      asrReturnPrimaryBtn.style.display = "inline-block"
      asrHealthWarningEl.style.display = "block"
    } else if (payload.asrHealth === "ok") {
      asrHealthWarningEl.style.display = "none"
    }

    // ARCHITECTURE.md section 76: the ~1.5s auto-calibration window
    // deliberately forwards nothing yet — without this status line,
    // that looks identical to "the mic doesn't work."
    if (payload.micCalibrating === true) {
      micCalibratingStatusEl.style.display = "block"
    } else if (payload.micCalibrating === false) {
      micCalibratingStatusEl.style.display = "none"
      if (typeof payload.micThreshold === "number") {
        log(t("log.micCalibrated", { threshold: Math.round(payload.micThreshold) }), "received")
      }
    }
  }

  // Registered once. It used to be attached inside the calibration branch
  // above: never attached if no calibration had finished yet (a dead
  // button), and attached again on every calibration (duplicate commands).
  asrReturnPrimaryBtn.addEventListener("click", () => {
    sendJson({ id: crypto.randomUUID(), type: "asr:return-primary", timestamp: Date.now(), payload: null })
  })

  // ARCHITECTURE.md section 91: detector:near-miss's dashboard surface —
  // transient, not persistent like the ASR health warning, since it
  // describes one utterance rather than an ongoing condition. A new
  // near-miss resets (does not queue behind) an earlier one still
  // showing, the same "most recent wins" pattern verseAutoClearTimer
  // already uses server-side.
  // ARCHITECTURE.md section 92: applies the operator's optional branding —
  // absent/blank means "leave the app's own neutral defaults alone"
  // ('ChurchOverlay' / 'CO' / the built-in accent), never a church-
  // specific fallback baked into the app itself.
  function applyBranding(organizationName, accentColor) {
    if (organizationName) {
      brandTitleEl.textContent = organizationName
      const initials = organizationName
        .trim()
        .split(/\s+/)
        .slice(0, 2)
        .map((word) => word.charAt(0).toUpperCase())
        .join("")
      brandMarkEl.textContent = initials || "CO"
    }
    if (accentColor) {
      const accent = window.BrandAccent.clampBrandAccent(accentColor)
      if (accent) {
        document.documentElement.style.setProperty("--accent", accent.color)
        document.documentElement.style.setProperty("--accent-ink", accent.ink)
      }
    }
  }

  // ---- Congregation-screen tally ----------------------------------------
  // Red frame while anything is on the congregation's screen, amber while a
  // verse waits for confirmation. The poster is a persistent backdrop under
  // everything, so it never lights the tally on its own.
  const onScreen = { verse: null, media: null, announcement: false, canvas: false }
  // When the current item went live, for the on-air timer. Restarts
  // whenever what is on screen changes, not only when it first goes live.
  let onAirSince = null
  let onAirKey = null
  const globalTallyEl = document.getElementById("global-tally")
  const globalTallyLabelEl = document.getElementById("global-tally-label")
  function renderTally() {
    const live = Boolean(onScreen.verse || onScreen.media || onScreen.announcement || onScreen.canvas)
    livePreviewEl.classList.toggle("on-air", live)
    const key = live ? [onScreen.verse, onScreen.media, onScreen.announcement, onScreen.canvas].join("|") : null
    if (key !== onAirKey) {
      onAirKey = key
      onAirSince = live ? Date.now() : null
    }
    renderClocks()
    renderRecentVerses()
    let text = t("livePreview.offAir")
    if (onScreen.verse) text = t("livePreview.onAirVerse", { reference: onScreen.verse })
    else if (onScreen.media) text = t("livePreview.onAirMedia", { title: onScreen.media })
    else if (live) text = t("livePreview.onAir")
    tallyChipEl.textContent = text
    // The header tally mirrors the program monitor's state from every view.
    const tallyKey = live ? "tally.onAir" : "tally.offAir"
    globalTallyEl.dataset.state = live ? "on" : "off"
    globalTallyLabelEl.dataset.i18n = tallyKey // stays right if the UI language changes
    globalTallyLabelEl.textContent = t(tallyKey)
    globalTallyEl.title = text
  }

  // ---- Microphone health (mic:health, ~1/s while listening) ---------------
  function formatDb(value) {
    return typeof value === "number" ? Math.round(value) + " dB" : "–"
  }
  // Status bar: a short mirror of the mic card's state, readable from any view.
  const statusbarMicEl = document.getElementById("statusbar-mic")
  const statusbarMicTextEl = document.getElementById("statusbar-mic-text")
  const statusbarAsrEl = document.getElementById("statusbar-asr")
  const statusbarAsrTextEl = document.getElementById("statusbar-asr-text")
  function renderStatusbarMic(state) {
    statusbarMicEl.dataset.state = state
    statusbarMicTextEl.dataset.i18n = "statusbar.mic." + state
    statusbarMicTextEl.textContent = t("statusbar.mic." + state)
  }

  function renderMicHealth(payload) {
    renderStatusbarMic(payload ? payload.state : "idle")
    if (!payload) {
      micHealthEl.dataset.state = "idle"
      micHealthTextEl.textContent = t("micHealth.idle")
      micStatSpeechEl.textContent = "–"
      micStatNoiseEl.textContent = "–"
      micStatGainEl.textContent = "–"
      return
    }
    micHealthEl.dataset.state = payload.state
    micHealthTextEl.textContent = t("micHealth." + payload.state)
    micStatSpeechEl.textContent = formatDb(payload.speechDbfs)
    micStatNoiseEl.textContent = formatDb(payload.noiseDbfs)
    micStatGainEl.textContent = payload.autoGain ? "+" + Math.round(payload.gainDb) + " dB" : t("micHealth.gainOff")
    autoGainToggleEl.checked = payload.autoGain
    const noiseModeSelectEl = document.getElementById("noise-mode-select")
    if (noiseModeSelectEl && payload.noiseMode && noiseModeSelectEl.value !== payload.noiseMode) {
      noiseModeSelectEl.value = payload.noiseMode
    }
    if (payload.mediaAudio) renderMediaAudioRouting(payload.mediaAudio)
    renderMicDiagnostics(payload)
  }
  // What the gate and the guards are doing, so a deaf app is visibly different from a quiet room.
  function renderMicDiagnostics(payload) {
    const diagEl = document.getElementById("mic-diag")
    if (!diagEl) return
    const drops = payload.dropsPerMinute
    if (typeof payload.gateThreshold !== "number" || !drops) {
      diagEl.style.display = "none"
      return
    }
    diagEl.style.display = ""
    document.getElementById("mic-diag-stats").textContent = t("micHealth.diagStats", {
      threshold: payload.gateThreshold,
      floor: payload.noiseFloor,
      screen: drops.screen,
      segment: drops.segment,
      language: drops.language,
      offLanguage: drops.offLanguage,
    })
    const warnings = Array.isArray(payload.warnings) ? payload.warnings : []
    const warnEl = document.getElementById("mic-diag-warn")
    warnEl.textContent = warnings.map((code) => t("micHealth.warn." + code)).join(" ")
    diagEl.dataset.warn = warnings.length > 0 ? "true" : "false"
  }
  // ============================================================
  // Section 160: media sound to the mixing desk, desk feed in.
  // Server-side switches (who plays media sound, hold transcription during
  // media) travel as media:audio-routing and come back in mic:health. Device
  // choices are kept on this PC only (localStorage): a device id means
  // nothing on another machine.
  // ============================================================
  const mediaAudio = globalThis.ChurchOverlayMediaAudio
  let audioSettings = mediaAudio.parseLocalSettings(readLocalAudioSettings())
  let mediaAudioRouting = { byApp: false, holdAsrDuringMedia: false }

  function readLocalAudioSettings() {
    try {
      return localStorage.getItem(mediaAudio.STORAGE_KEY)
    } catch (_err) {
      return null
    }
  }

  function saveLocalAudioSettings(patch) {
    audioSettings = Object.assign({}, audioSettings, patch)
    try {
      localStorage.setItem(mediaAudio.STORAGE_KEY, JSON.stringify(audioSettings))
    } catch (_err) {
      // Private storage unavailable: the choice still holds until the app closes.
    }
  }

  async function listAudioDevices() {
    try {
      return await navigator.mediaDevices.enumerateDevices()
    } catch (_err) {
      return []
    }
  }

  /** The saved choices, with device ids re-found by label after a USB replug. */
  async function resolvedAudioSettings() {
    const devices = await listAudioDevices()
    return Object.assign({}, audioSettings, {
      inputDeviceId: mediaAudio.pickDeviceId(devices, "audioinput", audioSettings.inputDeviceId, audioSettings.inputDeviceLabel),
    })
  }

  // The dashboard's own media player: makes sound only when the server marked
  // the cue audioByApp, on the output the operator picked (setSinkId).
  const mediaSound = (function () {
    const el = document.createElement("audio")
    el.preload = "auto"
    el.hidden = true
    document.body.appendChild(el)
    let currentCueId = null
    let appliedSinkId = null

    async function routeOutput() {
      if (typeof el.setSinkId !== "function") return
      const devices = await listAudioDevices()
      const sinkId = mediaAudio.pickDeviceId(devices, "audiooutput", audioSettings.outputDeviceId, audioSettings.outputDeviceLabel)
      if (sinkId === appliedSinkId) return
      try {
        await el.setSinkId(sinkId)
        appliedSinkId = sinkId
      } catch (err) {
        log(t("mediaAudio.outputFailed", { error: err && err.message ? err.message : String(err) }), "error")
      }
    }

    function apply(payload) {
      const plan = mediaAudio.playerPlan(payload, Date.now())
      if (plan.action === "stop" || !mediaOrigin) {
        el.pause()
        if (currentCueId !== null) el.removeAttribute("src")
        currentCueId = null
        return
      }
      if (currentCueId !== plan.cueId) {
        currentCueId = plan.cueId
        el.src = mediaOrigin + plan.url
      }
      routeOutput().then(() => {
        const seek = () => {
          if (Math.abs(el.currentTime - plan.positionSeconds) > 0.4) el.currentTime = plan.positionSeconds
        }
        if (el.readyState < 1) el.addEventListener("loadedmetadata", seek, { once: true })
        else seek()
        if (plan.action === "play") {
          el.play().catch((err) => log(t("mediaAudio.playBlocked", { error: err && err.name ? err.name : String(err) }), "error"))
        } else {
          el.pause()
        }
      })
    }

    return { apply, routeOutput, element: el }
  })()

  function renderMediaAudioRouting(routing) {
    mediaAudioRouting = { byApp: routing.byApp === true, holdAsrDuringMedia: routing.holdAsrDuringMedia === true }
    const byAppEl = document.getElementById("media-audio-by-app")
    const holdEl = document.getElementById("media-audio-hold-asr")
    const heldEl = document.getElementById("media-audio-held")
    if (byAppEl) byAppEl.checked = mediaAudioRouting.byApp
    if (holdEl) holdEl.checked = mediaAudioRouting.holdAsrDuringMedia
    if (heldEl) heldEl.hidden = routing.asrHeld !== true
    const outputRow = document.getElementById("media-audio-output-row")
    if (outputRow) outputRow.hidden = !mediaAudioRouting.byApp
  }

  function sendMediaAudioRouting(patch) {
    const payload = Object.assign({}, mediaAudioRouting, patch)
    sendJson({ id: crypto.randomUUID(), type: "media:audio-routing", timestamp: Date.now(), payload })
    log(t("log.mediaAudioRouting"), "sent", { toast: false })
  }

  async function fillAudioDeviceSelects() {
    const devices = await listAudioDevices()
    const fill = (selectId, kind, wantedId, wantedLabel) => {
      const select = document.getElementById(selectId)
      if (!select) return
      const chosen = mediaAudio.pickDeviceId(devices, kind, wantedId, wantedLabel)
      select.textContent = ""
      const fallback = document.createElement("option")
      fallback.value = ""
      fallback.textContent = t("mediaAudio.systemDefault")
      select.appendChild(fallback)
      devices
        .filter((d) => d.kind === kind && d.deviceId && d.deviceId !== "default" && d.deviceId !== "communications")
        .forEach((d, index) => {
          const option = document.createElement("option")
          option.value = d.deviceId
          option.textContent = d.label || t("mediaAudio.unnamedDevice", { n: index + 1 })
          select.appendChild(option)
        })
      select.value = chosen
    }
    fill("media-audio-input", "audioinput", audioSettings.inputDeviceId, audioSettings.inputDeviceLabel)
    fill("media-audio-output", "audiooutput", audioSettings.outputDeviceId, audioSettings.outputDeviceLabel)
  }

  function selectedLabel(select) {
    const option = select.options[select.selectedIndex]
    return option && option.value ? option.textContent : ""
  }

  function noteRestartNeeded() {
    if (micWanted) log(t("mediaAudio.restartMic"), "received")
  }

  // Feedback (larsen) self-test: a short tone on the media output, listened
  // for on the transcription input. Heard back means the desk returns the
  // PC's own channel to the PC (the AUX sent to the PC needs that channel at zero).
  async function runLoopbackTest() {
    const resultEl = document.getElementById("media-audio-test-result")
    const button = document.getElementById("media-audio-test")
    if (!resultEl || !button) return
    button.disabled = true
    resultEl.textContent = t("mediaAudio.testRunning")
    let stream = null
    let context = null
    try {
      const settings = await resolvedAudioSettings()
      // Echo cancelling would hide the very loop we look for: always off for the test.
      stream = await navigator.mediaDevices.getUserMedia(mediaAudio.buildCaptureConstraints(Object.assign({}, settings, { lineInput: true })))
      context = new AudioContext()
      const devices = await listAudioDevices()
      const sinkId = mediaAudio.pickDeviceId(devices, "audiooutput", audioSettings.outputDeviceId, audioSettings.outputDeviceLabel)
      if (sinkId && typeof context.setSinkId === "function") await context.setSinkId(sinkId)
      const analyser = context.createAnalyser()
      analyser.fftSize = 2048
      context.createMediaStreamSource(stream).connect(analyser)
      const buffer = new Float32Array(analyser.fftSize)
      const measure = async (ms) => {
        let peak = -Infinity
        const end = Date.now() + ms
        while (Date.now() < end) {
          analyser.getFloatTimeDomainData(buffer)
          let sum = 0
          for (let i = 0; i < buffer.length; i++) sum += buffer[i] * buffer[i]
          const db = 20 * Math.log10(Math.sqrt(sum / buffer.length) || 1e-9)
          if (db > peak) peak = db
          await new Promise((resolve) => setTimeout(resolve, 50))
        }
        return peak
      }
      const baseline = await measure(800)
      const tone = context.createOscillator()
      const gain = context.createGain()
      tone.frequency.value = 1000
      gain.gain.value = 0.25 // about -12 dBFS: clearly audible on the desk, not loud in the room
      tone.connect(gain).connect(context.destination)
      tone.start()
      const during = await measure(1000)
      tone.stop()
      const verdict = mediaAudio.judgeLoopback(baseline, during)
      resultEl.textContent = t("mediaAudio.test." + verdict)
      resultEl.dataset.verdict = verdict
      log(t("mediaAudio.test." + verdict), verdict === "clean" ? "received" : "error", { toast: false })
    } catch (err) {
      resultEl.textContent = t("mediaAudio.testFailed", { error: err && err.message ? err.message : String(err) })
      resultEl.dataset.verdict = "failed"
    } finally {
      if (stream) stream.getTracks().forEach((track) => track.stop())
      if (context) context.close().catch(() => {})
      button.disabled = false
    }
  }

  ;(function wireMediaAudioSettings() {
    const inputEl = document.getElementById("media-audio-input")
    const lineEl = document.getElementById("media-audio-line")
    const channelEl = document.getElementById("media-audio-channel")
    const outputEl = document.getElementById("media-audio-output")
    const byAppEl = document.getElementById("media-audio-by-app")
    const holdEl = document.getElementById("media-audio-hold-asr")
    const testEl = document.getElementById("media-audio-test")
    const detailsEl = document.getElementById("media-audio-settings")
    if (!inputEl || !outputEl) return
    if (lineEl) lineEl.checked = audioSettings.lineInput
    if (channelEl) channelEl.value = audioSettings.inputChannel
    fillAudioDeviceSelects()
    // Labels only appear once the microphone permission was granted: refresh when opened.
    if (detailsEl) detailsEl.addEventListener("toggle", () => detailsEl.open && fillAudioDeviceSelects())
    if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) {
      navigator.mediaDevices.addEventListener("devicechange", () => fillAudioDeviceSelects())
    }
    inputEl.addEventListener("change", () => {
      saveLocalAudioSettings({ inputDeviceId: inputEl.value, inputDeviceLabel: selectedLabel(inputEl) })
      noteRestartNeeded()
    })
    if (lineEl) {
      lineEl.addEventListener("change", () => {
        saveLocalAudioSettings({ lineInput: lineEl.checked })
        noteRestartNeeded()
      })
    }
    if (channelEl) {
      channelEl.addEventListener("change", () => {
        if (!mediaAudio.isChannelMode(channelEl.value)) return
        saveLocalAudioSettings({ inputChannel: channelEl.value })
        noteRestartNeeded()
      })
    }
    outputEl.addEventListener("change", () => {
      saveLocalAudioSettings({ outputDeviceId: outputEl.value, outputDeviceLabel: selectedLabel(outputEl) })
      mediaSound.routeOutput()
    })
    if (byAppEl) byAppEl.addEventListener("change", () => sendMediaAudioRouting({ byApp: byAppEl.checked }))
    if (holdEl) holdEl.addEventListener("change", () => sendMediaAudioRouting({ holdAsrDuringMedia: holdEl.checked }))
    if (testEl) testEl.addEventListener("click", () => runLoopbackTest())
  })()

  const noiseModeSelectInitEl = document.getElementById("noise-mode-select")
  if (noiseModeSelectInitEl) {
    noiseModeSelectInitEl.addEventListener("change", () => {
      sendJson({ id: crypto.randomUUID(), type: "asr:noise-mode", timestamp: Date.now(), payload: { mode: noiseModeSelectInitEl.value } })
      log(t("log.noiseMode") + ": " + noiseModeSelectInitEl.value, "sent")
    })
  }
  autoGainToggleEl.addEventListener("change", () => {
    sendJson({ id: crypto.randomUUID(), type: "mic:auto-gain", timestamp: Date.now(), payload: { enabled: autoGainToggleEl.checked } })
    log(t(autoGainToggleEl.checked ? "log.autoGainOn" : "log.autoGainOff"), "sent")
  })

  // ---- Pipeline latency (final transcript -> verse:show / verse:pending) ---
  // Read over IPC, not WS: operator diagnostics, not part of the overlay
  // protocol. Polled slowly — the numbers only move when a verse is shown.
  const latencyLastEl = document.getElementById("latency-last")
  const latencyMedianEl = document.getElementById("latency-median")
  const latencyP95El = document.getElementById("latency-p95")
  const wsLatencyClientsEl = document.getElementById("ws-latency-clients")
  const wsLatencyRoundtripEl = document.getElementById("ws-latency-roundtrip")
  const wsLatencyQualityEl = document.getElementById("ws-latency-quality")
  function formatLatency(ms) {
    if (typeof ms !== "number") return "–"
    return ms < 1000 ? Math.round(ms) + " ms" : (ms / 1000).toFixed(1) + " s"
  }
  function refreshLatency() {
    if (!window.churchOverlay || !window.churchOverlay.getPipelineLatency) return
    window.churchOverlay
      .getPipelineLatency()
      .then((snapshot) => {
        latencyLastEl.textContent = formatLatency(snapshot && snapshot.lastMs)
        latencyMedianEl.textContent = formatLatency(snapshot && snapshot.p50Ms)
        latencyP95El.textContent = formatLatency(snapshot && snapshot.p95Ms)
      })
      .catch((err) => console.error("pipeline latency unavailable", err))
    if (window.churchOverlay && window.churchOverlay.getWsClientLatency) {
      window.churchOverlay
        .getWsClientLatency()
        .then((clients) => {
          if (!Array.isArray(clients) || clients.length === 0) {
            if (wsLatencyClientsEl) wsLatencyClientsEl.textContent = "0"
            if (wsLatencyRoundtripEl) wsLatencyRoundtripEl.textContent = "–"
            if (wsLatencyQualityEl) {
              wsLatencyQualityEl.textContent = "–"
              wsLatencyQualityEl.style.color = ""
            }
            return
          }
          if (wsLatencyClientsEl) wsLatencyClientsEl.textContent = String(clients.length)
          const measured = clients.filter((c) => typeof c.lastMs === "number")
          if (measured.length === 0) {
            if (wsLatencyRoundtripEl) wsLatencyRoundtripEl.textContent = "–"
            if (wsLatencyQualityEl) {
              wsLatencyQualityEl.textContent = "–"
              wsLatencyQualityEl.style.color = ""
            }
            return
          }
          const avgMs = measured.reduce((acc, c) => acc + (c.lastMs || 0), 0) / measured.length
          if (wsLatencyRoundtripEl) wsLatencyRoundtripEl.textContent = formatLatency(avgMs)
          if (wsLatencyQualityEl) {
            if (avgMs < 50) {
              wsLatencyQualityEl.textContent = t("latency.qualityGood")
              wsLatencyQualityEl.style.color = "var(--color-success, #22c55e)"
            } else if (avgMs < 200) {
              wsLatencyQualityEl.textContent = t("latency.qualityFair")
              wsLatencyQualityEl.style.color = "var(--color-warning, #eab308)"
            } else {
              wsLatencyQualityEl.textContent = t("latency.qualitySlow")
              wsLatencyQualityEl.style.color = "var(--color-danger, #ef4444)"
            }
          }
        })
        .catch((err) => console.error("ws client latency unavailable", err))
    }
  }
  setInterval(refreshLatency, 5000)

  // ---- Sermon-prep import (ARCHITECTURE.md section 130) --------------------
  // The server parses and validates; this only renders the references it returns.
  // Imported text never reaches innerHTML: every node is built with textContent.
  // "Show" is an ordinary verse:override, validated again on the server.
  const sermonPrepInputEl = document.getElementById("sermon-prep-input")
  const sermonPrepImportBtn = document.getElementById("sermon-prep-import-btn")
  const sermonPrepFileBtn = document.getElementById("sermon-prep-file-btn")
  const sermonPrepClearBtn = document.getElementById("sermon-prep-clear-btn")
  const sermonPrepStatusEl = document.getElementById("sermon-prep-status")
  const sermonPrepListEl = document.getElementById("sermon-prep-list")
  const sermonPrepAvailable = Boolean(window.churchOverlay && window.churchOverlay.importSermonPrep)

  function renderSermonPrep(result) {
    sermonPrepListEl.textContent = ""
    const references = result && Array.isArray(result.references) ? result.references : []
    references.forEach((r) => {
      const item = document.createElement("li")
      item.className = "sermon-prep-item"
      const label = document.createElement("span")
      label.className = "sermon-prep-ref"
      label.textContent = formatDisplayedReference({ reference: r })
      const show = document.createElement("button")
      show.type = "button"
      show.className = "btn-secondary btn-small"
      show.textContent = t("sermonPrep.show")
      show.addEventListener("click", () => {
        const payload = { book: r.book, chapter: r.chapter, verse: r.verse }
        sendJson({ id: crypto.randomUUID(), type: "verse:override", timestamp: Date.now(), payload })
        item.classList.add("shown")
        log(t("log.sentVerseOverride", { reference: JSON.stringify(payload) }), "sent")
      })
      item.append(label, show)
      sermonPrepListEl.appendChild(item)
    })
    if (!result) {
      sermonPrepStatusEl.textContent = ""
      return
    }
    let status = t("sermonPrep.found", { count: references.length })
    if (result.rejectedCount > 0) status += " " + t("sermonPrep.rejected", { count: result.rejectedCount })
    if (result.truncated) status += " " + t("sermonPrep.truncated", { count: references.length })
    sermonPrepStatusEl.textContent = status
  }

  if (!sermonPrepAvailable) {
    sermonPrepImportBtn.disabled = true
    sermonPrepFileBtn.disabled = true
    sermonPrepClearBtn.disabled = true
  } else {
    sermonPrepFileBtn.addEventListener("click", () => {
      if (!window.churchOverlay.importSermonPrepFile) return
      sermonPrepFileBtn.disabled = true
      window.churchOverlay
        .importSermonPrepFile()
        .then((res) => {
          if (!res || res.canceled) return
          if (res.error) {
            sermonPrepStatusEl.textContent = res.error
            log(res.error, "error")
            return
          }
          if (typeof res.text === "string") sermonPrepInputEl.value = res.text
          if (res.outcome && res.outcome.ok) {
            renderSermonPrep(res.outcome.result)
          } else {
            sermonPrepStatusEl.textContent = t("sermonPrep.failed")
          }
        })
        .catch((err) => {
          sermonPrepStatusEl.textContent = err.message || t("sermonPrep.failed")
          log(err.message || t("sermonPrep.failed"), "error")
        })
        .finally(() => {
          sermonPrepFileBtn.disabled = false
        })
    })
    sermonPrepImportBtn.addEventListener("click", () => {
      window.churchOverlay
        .importSermonPrep(String(sermonPrepInputEl.value))
        .then((outcome) => {
          if (outcome && outcome.ok) {
            renderSermonPrep(outcome.result)
            return
          }
          sermonPrepStatusEl.textContent = t(outcome && outcome.reason === "too-long" ? "sermonPrep.tooLong" : "sermonPrep.failed")
        })
        .catch((err) => {
          console.error("sermon prep import failed", err)
          sermonPrepStatusEl.textContent = t("sermonPrep.failed")
        })
    })
    sermonPrepClearBtn.addEventListener("click", () => {
      window.churchOverlay
        .clearSermonPrep()
        .then(() => {
          sermonPrepInputEl.value = ""
          renderSermonPrep(null)
        })
        .catch((err) => console.error("sermon prep clear failed", err))
    })
    // A reloaded dashboard rebuilds its queue from the server's copy (the server is authoritative).
    window.churchOverlay
      .getSermonPrep()
      .then((result) => renderSermonPrep(result))
      .catch((err) => console.error("sermon prep unavailable", err))
  }

  // ---- Offline backup (Settings) -----------------------------------------
  const localAsrModelToggleEl = document.getElementById("local-asr-model-toggle")
  const localAsrEngineToggleEl = document.getElementById("local-asr-engine-toggle")
  const localAsrEngineHintEl = document.getElementById("local-asr-engine-hint")
  const localAsrStatusEl = document.getElementById("local-asr-status")
  const localAsrProgressEl = document.getElementById("local-asr-progress")
  const localAsrInstallBtn = document.getElementById("local-asr-install-btn")
  const localAsrEnabledEl = document.getElementById("local-asr-enabled")
  let localModel = "base"
  let localEngine = "whisper.cpp"
  let localInstall = null
  let localSizeMb = 0

  function renderLocalEngineHint() {
    const key = localEngine === "parakeet" ? "localAsr.engineHintParakeet" : localEngine === "faster-whisper" ? "localAsr.engineHintFw" : "localAsr.engineHintCpp"
    localAsrEngineHintEl.dataset.i18n = key // keeps the hint right when the UI language changes
    localAsrEngineHintEl.textContent = t(key)
    // Parakeet ships one model (section 161): the Standard / More accurate choice does not apply.
    localAsrModelToggleEl.hidden = localEngine === "parakeet"
  }

  function renderLocalAsr(install, asr) {
    localInstall = install || localInstall
    if (asr) {
      localAsrEnabledEl.checked = Boolean(asr.localEnabled)
      if (asr.localModel && asr.localModel !== localModel) {
        localModel = asr.localModel
        setActiveOption(localAsrModelToggleEl, "localModel", localModel)
      }
      if (asr.localEngine && asr.localEngine !== localEngine) {
        localEngine = asr.localEngine
        setActiveOption(localAsrEngineToggleEl, "localEngine", localEngine)
        renderLocalEngineHint()
      }
    }
    const state = localInstall ? localInstall.state : "not-installed"
    localAsrProgressEl.style.display = state === "downloading" ? "block" : "none"
    localAsrInstallBtn.style.display = state === "ready" || state === "unsupported" ? "none" : ""
    localAsrInstallBtn.disabled = state === "downloading"
    localAsrInstallBtn.textContent = localSizeMb ? t("localAsr.installSize", { size: localSizeMb }) : t("localAsr.install")
    localAsrEnabledEl.disabled = state !== "ready"
    if (state === "downloading") {
      localAsrProgressEl.value = localInstall.progress || 0
      localAsrStatusEl.textContent = t(localInstall.step === "engine" ? "localAsr.downloadingEngine" : "localAsr.downloadingModel", {
        percent: Math.round((localInstall.progress || 0) * 100),
      })
    } else if (state === "ready") {
      localAsrStatusEl.textContent = localAsrEnabledEl.checked ? t("localAsr.readyOn") : t("localAsr.readyOff")
    } else if (state === "unsupported") {
      localAsrStatusEl.textContent = t("localAsr.unsupported")
    } else if (state === "error") {
      localAsrStatusEl.textContent = t("localAsr.error", { error: localInstall.error })
    } else {
      localAsrStatusEl.textContent = t("localAsr.notInstalled")
    }
  }

  function refreshLocalAsr() {
    if (!window.churchOverlay.getLocalAsrStatus) return
    window.churchOverlay
      .getLocalAsrStatus(localModel, localEngine)
      .then((status) => {
        localSizeMb = status.sizeMb || 0
        renderLocalAsr(status.install, status.asr)
      })
      .catch(() => {})
  }

  if (window.churchOverlay.onLocalAsrProgress) {
    window.churchOverlay.onLocalAsrProgress((state) => renderLocalAsr(state, null))
  }

  wireOptionGroup(localAsrModelToggleEl, "localModel", (model) => {
    localModel = model
    localInstall = null
    refreshLocalAsr()
  })

  wireOptionGroup(localAsrEngineToggleEl, "localEngine", (engine) => {
    localEngine = engine
    localInstall = null
    renderLocalEngineHint()
    refreshLocalAsr()
  })
  renderLocalEngineHint()

  localAsrInstallBtn.addEventListener("click", () => {
    renderLocalAsr({ state: "downloading", step: "engine", progress: 0 }, null)
    window.churchOverlay
      .installLocalAsr(localModel, localEngine)
      .then((state) => {
        renderLocalAsr(state, null)
        log(t(state.state === "ready" ? "log.localAsrInstalled" : "log.localAsrInstallFailed"), state.state === "ready" ? "received" : "error")
      })
      .catch((err) => renderLocalAsr({ state: "error", error: err.message }, null))
  })

  localAsrEnabledEl.addEventListener("change", () => {
    const enabled = localAsrEnabledEl.checked
    localAsrEnabledEl.disabled = true
    localAsrStatusEl.textContent = t("asrSettings.restarting")
    window.churchOverlay
      .setLocalAsr(enabled, localModel, localEngine)
      .then((status) => {
        renderAsrStatus(status)
        renderLocalAsr(null, status)
        log(t(enabled ? "log.localAsrOn" : "log.localAsrOff"), "sent")
      })
      .catch((err) => {
        localAsrEnabledEl.checked = !enabled
        renderLocalAsr({ state: "error", error: err.message }, null)
      })
  })

  // ---- Transcription strategy (Settings) ---------------------------------
  let asrStatus = null
  // ARCHITECTURE.md sections 123-126: the optional AI features. The server is the source of
  // truth; this only mirrors it. Disabled (not hidden) without an Anthropic key.
  const aiNoKeyHintEl = document.getElementById("ai-no-key-hint")
  const aiFeatureToggleEls = [...document.querySelectorAll(".ai-feature-toggle")]
  function renderAiFeatures(flags) {
    aiFeatureToggleEls.forEach((groupEl) => {
      setActiveOption(groupEl, "aiEnabled", flags && flags[groupEl.dataset.aiFeature] ? "on" : "off")
    })
    setCopilotFeatureOn(Boolean(flags && flags.sermonCopilot))
  }

  // ARCHITECTURE.md section 125: the copilot card. Suggestions are operator-only text; everything
  // is rendered with textContent, and "Show" is an ordinary verse:override (validated again).
  const copilotEmptyEl = document.getElementById("copilot-empty")
  const copilotBodyEl = document.getElementById("copilot-body")
  const copilotVersesSectionEl = document.getElementById("copilot-verses-section")
  const copilotVersesEl = document.getElementById("copilot-verses")
  const copilotPointSectionEl = document.getElementById("copilot-point-section")
  const copilotCaptionEl = document.getElementById("copilot-caption")
  const copilotSlideEl = document.getElementById("copilot-slide")
  const copilotCopyBtn = document.getElementById("copilot-copy-btn")
  let copilotFeatureOn = false
  let copilotCopyText = ""

  function setCopilotEmpty() {
    copilotBodyEl.hidden = true
    copilotEmptyEl.hidden = false
    const key = copilotFeatureOn ? "copilot.emptyOn" : "copilot.emptyOff"
    copilotEmptyEl.dataset.i18n = key // stays right if the UI language changes
    copilotEmptyEl.textContent = t(key)
  }

  function setCopilotFeatureOn(on) {
    copilotFeatureOn = on
    setCopilotEmpty()
  }

  function renderCopilotSuggestions(payload) {
    if (!copilotFeatureOn || !payload) return
    const verses = Array.isArray(payload.relatedVerses) ? payload.relatedVerses : []
    copilotVersesEl.textContent = ""
    verses.forEach((verse) => {
      const row = document.createElement("div")
      row.className = "copilot-verse"
      const ref = document.createElement("div")
      ref.className = "copilot-verse-ref"
      ref.textContent = formatDisplayedReference(verse)
      const text = document.createElement("div")
      text.className = "copilot-verse-text"
      text.textContent = verse.text
      const show = document.createElement("button")
      show.type = "button"
      show.className = "btn-secondary btn-small"
      show.textContent = t("copilot.show")
      show.addEventListener("click", () => {
        const r = verse.reference
        sendJson({ id: crypto.randomUUID(), type: "verse:override", timestamp: Date.now(), payload: { book: r.book, chapter: r.chapter, verse: r.verse } })
      })
      row.append(ref, text, show)
      copilotVersesEl.appendChild(row)
    })
    copilotVersesSectionEl.hidden = verses.length === 0
    const point = payload.keyPoint
    copilotSlideEl.textContent = ""
    if (point) {
      copilotCaptionEl.textContent = point.caption
      point.slide.forEach((line) => {
        const li = document.createElement("li")
        li.textContent = line
        copilotSlideEl.appendChild(li)
      })
      copilotCopyText = [point.caption].concat(point.slide).join("\n")
    } else {
      copilotCopyText = ""
    }
    copilotPointSectionEl.hidden = !point
    copilotEmptyEl.hidden = true
    copilotBodyEl.hidden = false
  }

  copilotCopyBtn.addEventListener("click", () => {
    navigator.clipboard
      .writeText(copilotCopyText)
      .then(() => log(t("copilot.copied"), "sent", { toast: true }))
      .catch((err) => log(t("log.importFailed", { error: err.message }), "error"))
  })
  // ARCHITECTURE.md section 128: which service runs the helpers (an explicit choice, never a silent switch).
  const aiProviderToggleEl = document.getElementById("ai-provider-toggle")
  function renderAiProvider(status) {
    setActiveOption(aiProviderToggleEl, "aiProvider", status.aiProvider || "")
    const hintKey = status.aiProvider ? "ai.noKey" : "ai.noProvider"
    aiNoKeyHintEl.dataset.i18n = hintKey // stays right if the UI language changes
    aiNoKeyHintEl.textContent = t(hintKey)
  }
  aiProviderToggleEl.querySelectorAll("button").forEach((button) => {
    button.addEventListener("click", () => {
      const provider = button.dataset.aiProvider
      if (!asrStatus || provider === asrStatus.aiProvider) return
      aiProviderToggleEl.querySelectorAll("button").forEach((b) => (b.disabled = true))
      log(t("ai.provider.restarting"), "sent")
      window.churchOverlay
        .setAiProvider(provider)
        .then((status) => {
          aiProviderToggleEl.querySelectorAll("button").forEach((b) => (b.disabled = false))
          renderAsrStatus(status)
          log(t("log.aiProviderChanged", { provider }), "sent")
        })
        .catch((err) => {
          aiProviderToggleEl.querySelectorAll("button").forEach((b) => (b.disabled = false))
          log(t("ai.toggleFailed", { error: err.message }), "error")
          renderAsrStatus(asrStatus)
        })
    })
  })
  function renderAiAvailability(hasKey) {
    aiNoKeyHintEl.hidden = Boolean(hasKey)
    aiFeatureToggleEls.forEach((groupEl) => {
      groupEl.querySelectorAll("button").forEach((button) => {
        button.disabled = !hasKey
      })
    })
    if (aiTestBtnEl) aiTestBtnEl.disabled = !hasKey || aiTesting
    renderAiStatusLine()
  }

  // Operator-facing AI status: off / needs key / key refused / rate limited / working. Built only
  // from fixed codes (server state + the test result), never provider error text.
  const aiStatusLineEl = document.getElementById("ai-status-line")
  const aiTestBtnEl = document.getElementById("ai-test-btn")
  const aiKeyInputEl = document.getElementById("ai-key-input")
  const aiKeySaveBtnEl = document.getElementById("ai-key-save-btn")
  const aiKeyRemoveBtnEl = document.getElementById("ai-key-remove-btn")
  let aiTesting = false
  let aiTestResult = null // { ok: true, at: Date } | { ok: false, reason }
  const AI_FAILURE_KEYS = {
    auth: "ai.status.auth",
    "model-unavailable": "ai.status.model",
    "rate-limited": "ai.status.rateLimited",
    "repeated-failures": "ai.status.paused",
    timeout: "ai.status.timeout",
    network: "ai.status.network",
    empty: "ai.status.empty",
  }
  function renderAiStatusLine() {
    if (!aiStatusLineEl) return
    let key = "ai.status.ready"
    let params
    if (!asrStatus || !asrStatus.aiProvider) key = "ai.status.noProvider"
    else if (!asrStatus.aiReady) key = "ai.status.noKey"
    else if (aiTesting) key = "ai.status.testing"
    else if (aiTestResult && aiTestResult.ok) {
      key = "ai.status.working"
      params = { time: clockTime(aiTestResult.at) }
    } else if (aiTestResult && !aiTestResult.ok) key = AI_FAILURE_KEYS[aiTestResult.reason] || "ai.status.failed"
    else if (aiHelpersStatus.state !== "ok") key = AI_FAILURE_KEYS[aiHelpersStatus.reason] || "ai.status.paused"
    aiStatusLineEl.textContent = t(key, params)
  }
  function resetAiTestState() {
    aiTestResult = null
    aiHelpersStatus = { state: "ok" } // the server restates a non-ok state after the restart
    renderAiHelpersStatus()
  }
  if (aiTestBtnEl) {
    aiTestBtnEl.addEventListener("click", () => {
      if (aiTesting) return
      aiTesting = true
      aiTestBtnEl.disabled = true
      renderAiStatusLine()
      window.churchOverlay
        .testAiConnection()
        .then((result) => {
          aiTestResult = result && result.ok ? { ok: true, at: new Date() } : { ok: false, reason: (result && result.reason) || "failed" }
        })
        .catch(() => {
          aiTestResult = { ok: false, reason: "failed" }
        })
        .finally(() => {
          aiTesting = false
          aiTestBtnEl.disabled = !(asrStatus && asrStatus.aiReady)
          renderAiStatusLine()
        })
    })
  }
  function saveAiKey(value, successKey) {
    if (!aiKeySaveBtnEl) return
    const confirmationKey = value ? "ai.key.confirmSave" : "ai.key.confirmRemove"
    if (!window.confirm(t(confirmationKey))) return
    aiKeySaveBtnEl.disabled = true
    if (aiKeyRemoveBtnEl) aiKeyRemoveBtnEl.disabled = true
    window.churchOverlay
      .setAiKey(value)
      .then((result) => {
        if (!result || !result.ok) {
          log(t(result && result.error === "empty" ? "ai.key.empty" : "ai.key.invalid"), "error", { toast: true })
          return
        }
        aiKeyInputEl.value = ""
        resetAiTestState()
        renderAsrStatus(result.status)
        log(t(successKey), "sent", { toast: true })
      })
      .catch((err) => log(t("ai.toggleFailed", { error: err.message }), "error"))
      .finally(() => {
        aiKeySaveBtnEl.disabled = false
        if (aiKeyRemoveBtnEl) aiKeyRemoveBtnEl.disabled = false
      })
  }
  // Groq key: replace-only (it is also the transcription key). Never echoed back; the field is cleared on success.
  const aiGroqKeyInputEl = document.getElementById("ai-groq-key-input")
  const aiGroqKeySaveBtnEl = document.getElementById("ai-groq-key-save-btn")
  if (aiGroqKeyInputEl && aiGroqKeySaveBtnEl) {
    aiGroqKeySaveBtnEl.addEventListener("click", () => {
      if (!window.confirm(t("ai.groqKey.confirmSave"))) return
      aiGroqKeySaveBtnEl.disabled = true
      window.churchOverlay
        .setGroqKey(aiGroqKeyInputEl.value)
        .then((result) => {
          if (!result || !result.ok) {
            log(t(result && result.error === "empty" ? "ai.key.empty" : "ai.groqKey.invalid"), "error", { toast: true })
            return
          }
          aiGroqKeyInputEl.value = ""
          resetAiTestState()
          renderAsrStatus(result.status)
          log(t("ai.groqKey.saved"), "sent", { toast: true })
        })
        .catch((err) => log(t("ai.toggleFailed", { error: err.message }), "error"))
        .finally(() => {
          aiGroqKeySaveBtnEl.disabled = false
        })
    })
  }
  if (aiKeySaveBtnEl && aiKeyInputEl) aiKeySaveBtnEl.addEventListener("click", () => saveAiKey(aiKeyInputEl.value, "ai.key.saved"))
  if (aiKeyRemoveBtnEl) aiKeyRemoveBtnEl.addEventListener("click", () => saveAiKey("", "ai.key.removed"))
  window.addEventListener("churchoverlay:languagechange", renderAiStatusLine)

  function renderAsrStatus(status) {
    asrStatus = status || null
    if (!asrStatus) return
    renderAiAvailability(asrStatus.aiReady)
    renderAiProvider(asrStatus)
    const both = asrStatus.hasGroq && asrStatus.hasDeepgram
    // Offline first (ARCHITECTURE.md section 139) only works while the local engine is ready.
    const offlineFirst = asrStatus.strategy === "offline-first"
    const localReady = Boolean(asrStatus.localActive)
    setActiveOption(asrStrategyToggleEl, "asrStrategy", asrStatus.strategy)
    asrStrategyToggleEl.querySelectorAll("button").forEach((button) => {
      // Streaming/batch need both cloud keys; offline-first needs a ready local engine (or is already on, so it can be turned off).
      button.disabled = button.dataset.asrStrategy === "offline-first" ? !(localReady || offlineFirst) : !both
    })
    if (offlineFirst && !localReady) asrStrategyNoteEl.textContent = t("asrSettings.offlineFirstUnavailable")
    else if (offlineFirst) asrStrategyNoteEl.textContent = t("asrSettings.offlineFirstNote")
    else asrStrategyNoteEl.textContent = both ? "" : t("asrSettings.needsBothKeys")
    let provider
    if (!asrStatus.hasDeepgram) provider = t("asrSettings.providerGroq")
    else if (!asrStatus.hasGroq) provider = t("asrSettings.providerDeepgram")
    else provider = asrStatus.strategy === "batch-first" ? t("asrSettings.providerBatchFirst") : t("asrSettings.providerStreamingFirst")
    // The provider line names what is really carrying audio: local first only while it is ready.
    if (!asrStatus.hasGroq && !asrStatus.hasDeepgram) {
      // Section 166: a keyless install transcribes on this computer only.
      provider = localReady ? t("asrSettings.providerOfflineOnly") : t("asrSettings.providerNone")
    } else if (offlineFirst && localReady) provider = t("asrSettings.providerOfflineFirst")
    else if (localReady) provider += t("asrSettings.plusOffline")
    asrProviderLineEl.textContent = provider
    statusbarAsrTextEl.textContent = provider
  }
  asrStrategyToggleEl.querySelectorAll("button").forEach((button) => {
    button.addEventListener("click", () => {
      const strategy = button.dataset.asrStrategy
      if (!asrStatus || strategy === asrStatus.strategy) return
      if (micRunning && !window.confirm(t("asrSettings.confirmChange"))) return
      asrStrategyToggleEl.querySelectorAll("button").forEach((b) => (b.disabled = true))
      asrStrategyNoteEl.textContent = t("asrSettings.restarting")
      window.churchOverlay
        .setAsrStrategy(strategy)
        .then((status) => {
          renderAsrStatus(status)
          log(t("log.asrStrategyChanged", { strategy }), "sent")
        })
        .catch((err) => {
          asrStrategyNoteEl.textContent = err.message
          renderAsrStatus(asrStatus)
        })
    })
  })

  let nearMissHideTimer = null
  const NEAR_MISS_DISPLAY_MS = 6000
  // "Did you mean?" buttons: server-computed, already-valid candidates. Textual
  // content only (never innerHTML). Picking one is an ordinary verse:override, so
  // it is validated and looked up like a typed reference (AGENTS.md section 50).
  function suggestionLabel(reference) {
    return formatDisplayedReference({ reference })
  }
  function appendSuggestionButtons(container, suggestions, onPick) {
    if (!Array.isArray(suggestions) || suggestions.length === 0) return
    const label = document.createElement("span")
    label.className = "suggestion-label"
    label.textContent = t("suggest.didYouMean")
    container.appendChild(label)
    for (const reference of suggestions) {
      const button = document.createElement("button")
      button.type = "button"
      button.className = "suggestion-chip"
      button.textContent = suggestionLabel(reference)
      button.addEventListener("click", () => onPick(reference))
      container.appendChild(button)
    }
  }

  function showNearMiss(text, suggestions) {
    if (!nearMissIndicatorEl || !text) return
    nearMissIndicatorEl.textContent = t("mic.nearMiss", { text })
    const hasSuggestions = Array.isArray(suggestions) && suggestions.length > 0
    appendSuggestionButtons(nearMissIndicatorEl, suggestions, (reference) => {
      sendJson({ id: crypto.randomUUID(), type: "verse:override", timestamp: Date.now(), payload: reference })
      log(t("log.sentVerseOverride", { reference: JSON.stringify(reference) }), "sent")
      nearMissIndicatorEl.style.display = "none"
    })
    nearMissIndicatorEl.style.display = "block"
    if (nearMissHideTimer) clearTimeout(nearMissHideTimer)
    nearMissHideTimer = setTimeout(() => {
      nearMissHideTimer = null
      nearMissIndicatorEl.style.display = "none"
    }, hasSuggestions ? NEAR_MISS_DISPLAY_MS * 3 : NEAR_MISS_DISPLAY_MS)
  }

  // One icon per MediaCueKind (apps/server/media's own "kind" discriminant,
  // packages/contracts/media.ts) — plain inline SVG, never an emoji, per
  // the design system's own icon rule.
  const MEDIA_ICONS = {
    image:
      '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="m21 15-5-5-9 9"/>',
    video: '<rect x="2.5" y="5.5" width="14" height="13" rx="2"/><path d="m20.5 9 v6 l-4-3z"/>',
    audio:
      '<path d="M9 18V5l10-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="16" cy="16" r="3"/>',
  }

  function mediaIconSvg(kind) {
    const paths = MEDIA_ICONS[kind] || MEDIA_ICONS.image
    return (
      '<svg class="icon media-tile-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">' +
      paths +
      "</svg>"
    )
  }

  // Production audit finding: every tile showed the same generic per-kind
  // icon, never the actual imported content — impossible to tell two
  // images or two videos apart at a glance. Real thumbnails for image
  // (an <img>) and video (a <video preload="metadata">, showing its first
  // frame without autoplaying); audio keeps the icon, since there is no
  // meaningful still frame for it. Falls back to the icon for image/video
  // too if mediaOrigin isn't known yet (the brief window before the app
  // shell's startup status resolves).
  function mediaThumbnailHtml(cue) {
    if (mediaOrigin && cue.kind === "image") {
      return `<img class="media-tile-thumb" src="${mediaOrigin}/media/${cue.id}" alt="" />`
    }
    if (mediaOrigin && cue.kind === "video") {
      return `<video class="media-tile-thumb" src="${mediaOrigin}/media/${cue.id}" preload="metadata" muted></video>`
    }
    return mediaIconSvg(cue.kind)
  }

  // Section 67.1: a plain pin outline, filled solid when this cue is the
  // current principal poster — same convention as MEDIA_ICONS/SCENE_ICONS
  // above (inline SVG, no emoji).
  const POSTER_PIN_ICON =
    '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">' +
    '<path d="M12 2v6.5M12 2 8 8.5h8L12 2Z"/><path d="M8.5 8.5 6 21l6-4 6 4-2.5-12.5"/>' +
    "</svg>"

  // ARCHITECTURE.md section 74 (production audit): an operator who
  // imported the wrong file, or named it wrong, needs a way to fix it
  // directly — not just prevented from repeating the mistake next time.
  const RENAME_ICON =
    '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">' +
    '<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/>' +
    "</svg>"
  const DELETE_ICON =
    '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">' +
    '<path d="M3 6h18"/><path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2"/>' +
    '<path d="M19 6l-1 14a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1L5 6"/>' +
    "</svg>"

  // Library browsing state: per-view, in memory. Density alone is
  // remembered (a per-viewer convenience, same as the active view).
  let mediaFilterKind = "all"
  let mediaSearchQuery = ""
  let mediaSortMode = "library"
  const mediaSearchEl = document.getElementById("media-search")
  const mediaKindFilterEl = document.getElementById("media-kind-filter")
  const mediaSortEl = document.getElementById("media-sort")
  const mediaDensityEl = document.getElementById("media-density")
  const mediaCountEl = document.getElementById("media-count")

  function normalizeForSearch(text) {
    return String(text).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase()
  }

  function visibleCues() {
    const query = normalizeForSearch(mediaSearchQuery.trim())
    const cues = knownCues.filter(
      (cue) => (mediaFilterKind === "all" || cue.kind === mediaFilterKind) && (!query || normalizeForSearch(cue.title).includes(query))
    )
    if (mediaSortMode === "name") cues.sort((a, b) => a.title.localeCompare(b.title))
    else if (mediaSortMode === "kind") cues.sort((a, b) => a.kind.localeCompare(b.kind) || a.title.localeCompare(b.title))
    return cues
  }

  function renderMediaCounts() {
    const counts = { all: knownCues.length, image: 0, video: 0, audio: 0 }
    for (const cue of knownCues) counts[cue.kind] = (counts[cue.kind] || 0) + 1
    mediaKindFilterEl.querySelectorAll(".seg-count").forEach((el) => {
      el.textContent = String(counts[el.dataset.count] || 0)
    })
    mediaCountEl.textContent = t(knownCues.length === 1 ? "media.countOne" : "media.countMany", { count: knownCues.length })
  }

  function renderMediaGrid() {
    mediaGridEl.innerHTML = ""
    mediaGridEl.removeAttribute("aria-busy")
    renderMediaCounts()
    if (knownCues.length === 0) {
      const empty = document.createElement("div")
      empty.className = "media-empty"
      empty.innerHTML = mediaIconSvg("image")
      const text = document.createElement("div")
      text.textContent = t("media.empty")
      const cta = document.createElement("button")
      cta.type = "button"
      cta.className = "btn-pill"
      cta.textContent = t("media.importButton")
      cta.addEventListener("click", () => mediaImportBtn.click())
      const dropHint = document.createElement("div")
      dropHint.className = "media-empty-hint"
      dropHint.textContent = t("media.dropHint")
      empty.append(text, cta, dropHint)
      mediaGridEl.appendChild(empty)
      return
    }
    const cues = visibleCues()
    if (cues.length === 0) {
      const empty = document.createElement("div")
      empty.className = "media-empty"
      empty.textContent = t("media.noMatches")
      mediaGridEl.appendChild(empty)
      return
    }
    cues.forEach((cue, order) => {
      const isPoster = cue.id === principalPosterCueId
      const tile = document.createElement("div")
      tile.className = "media-tile kind-" + cue.kind + (cue.id === activeCueId ? " active" : "") + (isPoster ? " poster" : "")
      tile.style.setProperty("--stagger", String(Math.min(order, 12)))
      tile.title = cue.title
      tile.dataset.cueId = cue.id
      tile.innerHTML =
        '<div class="media-tile-frame">' + mediaThumbnailHtml(cue) + '<span class="media-kind-badge"></span></div>' +
        '<div class="media-tile-meta"><div class="media-tile-title"></div><div class="media-tile-sub"></div></div>'
      const frame = tile.querySelector(".media-tile-frame")
      frame.dataset.liveLabel = t("media.badge.live")
      frame.dataset.posterLabel = t("media.badge.poster")
      tile.querySelector(".media-kind-badge").textContent = t("media.kind." + cue.kind)
      tile.querySelector(".media-tile-title").textContent = cue.title
      tile.querySelector(".media-tile-sub").textContent = cue.autoClearMs
        ? t("media.autoClearsAfter", { minutes: Math.round(cue.autoClearMs / 60000) })
        : t("media.clickToShow")
      tile.setAttribute("aria-label", cue.title)
      // Muted, local hover preview of a video's motion. It plays only in
      // this tile; nothing is sent until the tile is clicked.
      const video = tile.querySelector("video")
      if (video) {
        tile.addEventListener("mouseenter", () => video.play().catch(() => {}))
        tile.addEventListener("mouseleave", () => {
          video.pause()
          video.currentTime = 0
        })
      }
      makeInteractive(tile, () => {
        sendJson({ id: crypto.randomUUID(), type: "media:select", timestamp: Date.now(), payload: { id: cue.id } })
        log(t("log.sentMediaSelect", { title: cue.title }), "sent")
      })
      // Only an image cue can be the principal poster (section 67.1/67.3 —
      // the overlay's poster layer only ever renders a still image). The
      // cue's existing title is also its voice-trigger phrase, per the
      // user's explicit correction: naming a cue IS appointing its trigger.
      if (cue.kind === "image") {
        const posterBtn = document.createElement("button")
        posterBtn.type = "button"
        posterBtn.className = "media-tile-poster-btn" + (isPoster ? " active" : "")
        posterBtn.innerHTML = POSTER_PIN_ICON
        posterBtn.title = isPoster
          ? t("media.posterUnsetTooltip", { title: cue.title })
          : t("media.posterSetTooltip", { title: cue.title })
        posterBtn.setAttribute("aria-label", posterBtn.title)
        posterBtn.addEventListener("click", (event) => {
          event.stopPropagation()
          // Read at click time: updateMediaGridState() flips the poster in
          // place without rebuilding tiles, so a value captured at render
          // time would be stale.
          if (cue.id === principalPosterCueId) {
            sendJson({ id: crypto.randomUUID(), type: "poster:clear", timestamp: Date.now(), payload: null })
            log(t("log.sentPosterClear"), "sent")
          } else {
            sendJson({
              id: crypto.randomUUID(),
              type: "poster:set",
              timestamp: Date.now(),
              payload: { mediaCueId: cue.id },
            })
            log(t("log.sentPosterSet", { title: cue.title }), "sent")
          }
        })
        tile.appendChild(posterBtn)
      }

      const timer = document.createElement("div")
      timer.className = "media-tile-timer"
      const timerInput = document.createElement("input")
      timerInput.type = "number"
      timerInput.min = "1"
      timerInput.step = "1"
      timerInput.value = cue.autoClearMs ? String(Math.round(cue.autoClearMs / 60000)) : ""
      timerInput.placeholder = t("media.timerManual")
      timerInput.title = t("media.timerTooltip")
      timerInput.setAttribute("aria-label", t("media.timerTooltip"))
      const timerButton = document.createElement("button")
      timerButton.type = "button"
      timerButton.className = "media-tile-action-btn"
      timerButton.textContent = t("media.timerApply")
      timerButton.addEventListener("click", (event) => {
        event.stopPropagation()
        const minutes = timerInput.value.trim() === "" ? null : Number(timerInput.value)
        if (minutes !== null && (!Number.isFinite(minutes) || minutes <= 0)) return
        sendJson({
          id: crypto.randomUUID(),
          type: "media:set-duration",
          timestamp: Date.now(),
          payload: { mediaCueId: cue.id, durationMs: minutes === null ? null : minutes * 60000 },
        })
      })
      timer.append(timerInput, timerButton)
      tile.appendChild(timer)

      const tileActions = document.createElement("div")
      tileActions.className = "media-tile-actions"
      const renameBtn = document.createElement("button")
      renameBtn.type = "button"
      renameBtn.className = "media-tile-action-btn"
      renameBtn.innerHTML = RENAME_ICON
      renameBtn.title = t("media.renameTooltip", { title: cue.title })
      renameBtn.setAttribute("aria-label", renameBtn.title)
      renameBtn.addEventListener("click", (event) => {
        event.stopPropagation()
        showMediaTitleModal("rename", cue.title, cue.id)
      })
      const deleteBtn = document.createElement("button")
      deleteBtn.type = "button"
      deleteBtn.className = "media-tile-action-btn media-tile-action-btn-danger"
      deleteBtn.innerHTML = DELETE_ICON
      deleteBtn.title = t("media.deleteTooltip", { title: cue.title })
      deleteBtn.setAttribute("aria-label", deleteBtn.title)
      deleteBtn.addEventListener("click", (event) => {
        event.stopPropagation()
        deleteMediaCue(cue)
      })
      tileActions.append(renameBtn, deleteBtn)
      tile.querySelector(".media-tile-frame").appendChild(tileActions)
      const posterBtnEl = tile.querySelector(".media-tile-poster-btn")
      if (posterBtnEl) tile.querySelector(".media-tile-frame").appendChild(posterBtnEl)
      tile.querySelector(".media-tile-meta").appendChild(timer)

      mediaGridEl.appendChild(tile)
    })
  }

  mediaSearchEl.addEventListener("input", () => {
    mediaSearchQuery = mediaSearchEl.value
    renderMediaGrid()
  })
  wireOptionGroup(mediaKindFilterEl, "filter", (kind) => {
    mediaFilterKind = kind
    renderMediaGrid()
  })
  mediaSortEl.addEventListener("change", () => {
    mediaSortMode = mediaSortEl.value
    renderMediaGrid()
  })
  function applyMediaDensity(value) {
    mediaGridEl.style.setProperty("--tile-min", value + "px")
  }
  mediaDensityEl.addEventListener("input", () => {
    applyMediaDensity(mediaDensityEl.value)
    try {
      localStorage.setItem("churchOverlay.mediaDensity", mediaDensityEl.value)
    } catch {
      // Blocked storage: density still applies for this session.
    }
  })
  try {
    const saved = localStorage.getItem("churchOverlay.mediaDensity")
    if (saved) mediaDensityEl.value = saved
  } catch {
    // Blocked storage: keep the default density.
  }
  applyMediaDensity(mediaDensityEl.value)

  /**
   * Active/poster changes arrive on every verse-adjacent media event. They only
   * flip a class and a tooltip, so they must not tear down and rebuild every
   * tile (thumbnails, inputs with half-typed values, focus). The full
   * renderMediaGrid() stays for changes to the cue list itself.
   */
  function updateMediaGridState() {
    for (const tile of mediaGridEl.querySelectorAll(".media-tile")) {
      const id = tile.dataset.cueId
      const isPoster = id === principalPosterCueId
      tile.classList.toggle("active", id === activeCueId)
      tile.classList.toggle("poster", isPoster)
      const btn = tile.querySelector(".media-tile-poster-btn")
      if (!btn) continue
      const cue = knownCues.find((c) => c.id === id)
      if (!cue) continue
      btn.classList.toggle("active", isPoster)
      btn.title = isPoster ? t("media.posterUnsetTooltip", { title: cue.title }) : t("media.posterSetTooltip", { title: cue.title })
      btn.setAttribute("aria-label", btn.title)
    }
  }

  function loadMediaCues() {
    window.churchOverlay
      .listMediaCues()
      .then((cues) => {
        knownCues = cues
        renderMediaGrid()
        renderRundownMediaOptions()
      })
      .catch((err) => log(t("log.mediaLoadFailed", { error: err.message }), "error"))
  }

  // One icon per RundownScene kind (packages/contracts/rundown.ts) — same
  // plain-inline-SVG convention as MEDIA_ICONS above, sized for the smaller
  // chip context via the .chip-icon class rather than .media-tile-icon.
  const SCENE_ICONS = {
    verse: '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/>',
    media: '<rect x="2.5" y="5.5" width="14" height="13" rx="2"/><path d="m20.5 9 v6 l-4-3z"/>',
    announcement: '<path d="M3 11v2a2 2 0 0 0 2 2h1l4 4V5L6 9H5a2 2 0 0 0-2 2z"/><path d="M17 8a5 5 0 0 1 0 8"/>',
    blank: '<rect x="4" y="4" width="16" height="16" rx="2"/>',
    // ARCHITECTURE.md section 66, Phase 2 stopgap: a canvas scene's real
    // editor UI ships in Phase 4 — this icon just distinguishes it in the
    // scene-chip lists until then.
    canvas: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 15l4-4 3 3 5-5 6 6"/>',
  }

  function sceneIconSvg(kind) {
    const paths = SCENE_ICONS[kind] || SCENE_ICONS.blank
    return (
      '<svg class="icon chip-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">' +
      paths +
      "</svg>"
    )
  }

  function sceneSummary(scene) {
    switch (scene.kind) {
      case "verse":
        return capitalize(scene.reference.book) + " " + scene.reference.chapter + ":" + scene.reference.verse
      case "media": {
        const cue = knownCues.find((c) => c.id === scene.mediaCueId)
        return cue ? cue.title : t("rundown.unknownMedia")
      }
      case "announcement":
        return scene.title
      case "blank":
        return t("rundown.blankLabel")
      case "canvas":
        return t("rundown.canvasLabel") + " (" + scene.canvas.layers.length + ")"
    }
  }

  function populateMediaSelect(selectEl, cues) {
    selectEl.innerHTML = ""
    if (cues.length === 0) {
      const option = document.createElement("option")
      option.value = ""
      option.textContent = t("rundown.builder.noMediaOption")
      selectEl.appendChild(option)
      return
    }
    for (const cue of cues) {
      const option = document.createElement("option")
      option.value = cue.id
      option.textContent = cue.title
      selectEl.appendChild(option)
    }
  }

  function renderRundownMediaOptions() {
    populateMediaSelect(rundownMediaSelectEl, knownCues)
    // ARCHITECTURE.md section 66.3: a canvas image/background layer only
    // ever holds an image or video cue (mediaKind) — never audio, which
    // has no visual to place on a stage.
    const visualCues = knownCues.filter((cue) => cue.kind === "image" || cue.kind === "video")
    populateMediaSelect(canvasLayerMediaSelect, visualCues)
    populateMediaSelect(canvasLayerBgMediaSelect, visualCues)
  }

  // The currently-active rundown (this dashboard's own scene list, click-
  // to-jump via scene:goto). Rendered separately from the builder's draft
  // list below, even though both use the same .rundown-scene-chip look.
  // One timeline row: number, kind icon, summary, kind label. Shared by the
  // live running order and the builder's draft so both read the same way.
  function buildSceneRow(scene, index) {
    const row = document.createElement("div")
    row.className = "scene-row"
    row.setAttribute("role", "listitem")
    const num = document.createElement("span")
    num.className = "scene-num"
    num.textContent = String(index + 1).padStart(2, "0")
    const icon = document.createElement("span")
    icon.className = "scene-icon scene-icon-" + scene.kind
    icon.innerHTML = sceneIconSvg(scene.kind)
    const text = document.createElement("span")
    text.className = "scene-text"
    const title = document.createElement("span")
    title.className = "scene-title"
    title.textContent = sceneSummary(scene)
    const kind = document.createElement("span")
    kind.className = "scene-kind"
    kind.textContent = t("rundown.builder.kind." + scene.kind)
    text.append(title, kind)
    row.append(num, icon, text)
    return row
  }

  function renderSlot(titleEl, kindEl, scene) {
    titleEl.textContent = scene ? sceneSummary(scene) : "—"
    kindEl.innerHTML = ""
    if (!scene) return
    kindEl.innerHTML = sceneIconSvg(scene.kind)
    const label = document.createElement("span")
    label.textContent = t("rundown.builder.kind." + scene.kind)
    kindEl.appendChild(label)
  }

  // The currently-active rundown: Now/Next slots, progress, and the
  // running order (click-to-jump via scene:goto). Everything here is
  // derived from the last rundown:state; nothing is predicted locally.
  function renderRundownSceneList() {
    rundownSceneListEl.innerHTML = ""
    const nowEl = document.getElementById("rundown-now")
    if (!currentRundownState) {
      const hasRestored = loadedRundownScenes.length > 0
      if (!hasRestored) {
        const empty = document.createElement("div")
        empty.className = "rundown-empty"
        empty.textContent = t("rundown.empty")
        rundownSceneListEl.appendChild(empty)
        rundownPrevBtn.disabled = true
        rundownNextBtn.disabled = true
        renderSlot(document.getElementById("rundown-now-title"), document.getElementById("rundown-now-kind"), null)
        renderSlot(document.getElementById("rundown-next-title"), document.getElementById("rundown-next-kind"), null)
        document.getElementById("rundown-now-index").textContent = ""
        document.getElementById("rundown-progress-text").textContent = t("rundown.empty")
        document.getElementById("rundown-progress-bar").style.transform = "scaleX(0)"
        nowEl.classList.remove("live", "interrupted")
        return
      }
      // ARCHITECTURE.md section 136: restored scene list in standby — nothing
      // on screen yet; Next enters scene 0 and any row jumps via scene:goto.
      rundownPrevBtn.disabled = true
      rundownNextBtn.disabled = false
      renderSlot(document.getElementById("rundown-now-title"), document.getElementById("rundown-now-kind"), null)
      renderSlot(document.getElementById("rundown-next-title"), document.getElementById("rundown-next-kind"), loadedRundownScenes[0] || null)
      document.getElementById("rundown-now-index").textContent = "0 / " + loadedRundownScenes.length
      document.getElementById("rundown-progress-text").textContent = t("rundown.restoredReady", { total: loadedRundownScenes.length })
      document.getElementById("rundown-progress-bar").style.transform = "scaleX(0)"
      nowEl.classList.remove("live", "interrupted")
      loadedRundownScenes.forEach((scene, index) => {
        const row = buildSceneRow(scene, index)
        if (index === 0) row.classList.add("next")
        row.setAttribute("aria-label", sceneSummary(scene))
        makeInteractive(row, () => {
          sendJson({ id: crypto.randomUUID(), type: "scene:goto", timestamp: Date.now(), payload: { index } })
          log(t("log.sentSceneGoto", { index }), "sent")
        })
        rundownSceneListEl.appendChild(row)
      })
      return
    }
    rundownPrevBtn.disabled = false
    rundownNextBtn.disabled = false

    const knowsFullList = loadedRundownId === currentRundownState.rundownId && loadedRundownScenes.length > 0
    const scenes = knowsFullList ? loadedRundownScenes : [currentRundownState.scene]
    const activeIndex = knowsFullList ? currentRundownState.cursor : 0
    const interrupted = currentRundownState.interrupted

    renderSlot(document.getElementById("rundown-now-title"), document.getElementById("rundown-now-kind"), currentRundownState.scene)
    renderSlot(
      document.getElementById("rundown-next-title"),
      document.getElementById("rundown-next-kind"),
      knowsFullList ? scenes[activeIndex + 1] || null : null
    )
    nowEl.classList.toggle("live", !interrupted)
    nowEl.classList.toggle("interrupted", interrupted)
    nowEl.title = interrupted ? t("rundown.interruptedHint") : ""
    if (knowsFullList) {
      document.getElementById("rundown-now-index").textContent = activeIndex + 1 + " / " + scenes.length
      document.getElementById("rundown-progress-text").textContent = t("rundown.progress", {
        current: activeIndex + 1,
        total: scenes.length,
      })
      document.getElementById("rundown-progress-bar").style.transform = "scaleX(" + (activeIndex + 1) / scenes.length + ")"
    } else {
      // Loaded elsewhere (another dashboard, or before this one connected):
      // the position is known, the length is not, so say only that.
      document.getElementById("rundown-now-index").textContent = "#" + (currentRundownState.cursor + 1)
      document.getElementById("rundown-progress-text").textContent = t("rundown.progressUnknown", {
        current: currentRundownState.cursor + 1,
      })
      document.getElementById("rundown-progress-bar").style.transform = "scaleX(0)"
    }

    scenes.forEach((scene, index) => {
      const row = buildSceneRow(scene, knowsFullList ? index : currentRundownState.cursor)
      const isActive = index === activeIndex
      if (index < activeIndex) row.classList.add("done")
      if (isActive) row.classList.add(interrupted ? "interrupted" : "active")
      if (index === activeIndex + 1) row.classList.add("next")
      if (isActive && interrupted) row.title = t("rundown.interruptedHint")
      row.setAttribute("aria-label", sceneSummary(scene))
      if (isActive) row.setAttribute("aria-current", "step")
      makeInteractive(row, () => {
        const target = knowsFullList ? index : currentRundownState.cursor
        sendJson({ id: crypto.randomUUID(), type: "scene:goto", timestamp: Date.now(), payload: { index: target } })
        log(t("log.sentSceneGoto", { index: target }), "sent")
      })
      rundownSceneListEl.appendChild(row)
    })
    const activeRow = rundownSceneListEl.querySelector(".active, .interrupted")
    if (activeRow && viewEls.rundown.classList.contains("active")) activeRow.scrollIntoView({ block: "nearest" })
  }

  function moveDraftScene(from, to) {
    if (to < 0 || to >= draftScenes.length || from === to) return
    const [scene] = draftScenes.splice(from, 1)
    draftScenes.splice(to, 0, scene)
    renderDraftSceneList()
  }

  function draftActionButton(label, iconSvg, onClick, extraClass) {
    const btn = document.createElement("button")
    btn.type = "button"
    btn.className = "scene-action" + (extraClass ? " " + extraClass : "")
    btn.innerHTML = iconSvg
    btn.title = label
    btn.setAttribute("aria-label", label)
    btn.addEventListener("click", (event) => {
      event.stopPropagation()
      onClick()
    })
    return btn
  }

  // Draft rows reorder by drag and drop, with the arrow buttons kept for
  // keyboard users. The draft is dashboard-only until "Load rundown".
  let draggedDraftIndex = null
  function renderDraftSceneList() {
    rundownDraftListEl.innerHTML = ""
    const countEl = document.getElementById("rundown-draft-count")
    countEl.textContent = draftScenes.length ? String(draftScenes.length) : ""
    if (draftScenes.length === 0) {
      const empty = document.createElement("div")
      empty.className = "rundown-empty"
      empty.textContent = t("rundown.builder.draftEmpty")
      rundownDraftListEl.appendChild(empty)
      return
    }
    draftScenes.forEach((scene, index) => {
      const row = buildSceneRow(scene, index)
      row.classList.add("draft")
      row.draggable = true
      row.addEventListener("dragstart", (event) => {
        draggedDraftIndex = index
        row.classList.add("dragging")
        event.dataTransfer.effectAllowed = "move"
        event.dataTransfer.setData("text/plain", String(index))
      })
      row.addEventListener("dragend", () => {
        draggedDraftIndex = null
        row.classList.remove("dragging")
        rundownDraftListEl.querySelectorAll(".drop-before, .drop-after").forEach((el) => el.classList.remove("drop-before", "drop-after"))
      })
      row.addEventListener("dragover", (event) => {
        if (draggedDraftIndex === null) return
        event.preventDefault()
        const rect = row.getBoundingClientRect()
        const after = event.clientY > rect.top + rect.height / 2
        row.classList.toggle("drop-after", after)
        row.classList.toggle("drop-before", !after)
      })
      row.addEventListener("dragleave", () => row.classList.remove("drop-before", "drop-after"))
      row.addEventListener("drop", (event) => {
        event.preventDefault()
        if (draggedDraftIndex === null) return
        const after = row.classList.contains("drop-after")
        let to = index + (after ? 1 : 0)
        if (draggedDraftIndex < to) to -= 1
        moveDraftScene(draggedDraftIndex, to)
      })

      const actions = document.createElement("span")
      actions.className = "scene-actions"
      actions.append(
        draftActionButton(t("rundown.builder.moveUp"), ICONS.arrowUp, () => moveDraftScene(index, index - 1)),
        draftActionButton(t("rundown.builder.moveDown"), ICONS.arrowDown, () => moveDraftScene(index, index + 1)),
        draftActionButton(t("rundown.builder.duplicateScene"), ICONS.duplicate, () => {
          draftScenes.splice(index + 1, 0, JSON.parse(JSON.stringify(scene)))
          renderDraftSceneList()
        }),
        draftActionButton(t("rundown.builder.removeScene"), ICONS.close, () => {
          draftScenes.splice(index, 1)
          renderDraftSceneList()
        }, "scene-action-danger")
      )
      row.appendChild(actions)
      rundownDraftListEl.appendChild(row)
    })
  }

  // "From recent verses": the same session list the Live view recalls from.
  // Adding one only puts its reference into the draft; the verse is looked
  // up and validated by the server when the scene actually goes live.
  function renderRundownRecentChips() {
    const el = document.getElementById("rundown-recent-chips")
    el.innerHTML = ""
    if (recentVerses.length === 0) {
      const empty = document.createElement("span")
      empty.className = "recent-empty"
      empty.textContent = t("rundown.builder.noRecent")
      el.appendChild(empty)
      return
    }
    for (const entry of recentVerses) {
      const chip = document.createElement("button")
      chip.type = "button"
      chip.className = "recent-chip"
      const plus = document.createElement("span")
      plus.className = "recent-chip-key"
      plus.innerHTML = ICONS.plus
      const label = document.createElement("span")
      label.textContent = entry.label
      chip.append(plus, label)
      chip.addEventListener("click", () => {
        draftScenes.push({ kind: "verse", reference: { ...entry.reference } })
        renderDraftSceneList()
      })
      el.appendChild(chip)
    }
  }

  rundownBuilderToggleBtn.addEventListener("click", () => {
    const isHidden = rundownBuilderEl.style.display === "none"
    rundownBuilderEl.style.display = isHidden ? "block" : "none"
    if (isHidden) {
      renderRundownRecentChips()
      renderDraftSceneList()
      rundownBuilderEl.scrollIntoView({ behavior: "smooth", block: "start" })
    }
    setBuilderToggleLabel(isHidden ? "rundown.buildButtonClose" : "rundown.buildButton")
  })

  // The toggle carries an icon, so only its label span changes; the
  // data-i18n key moves with it so a language switch keeps the right text.
  function setBuilderToggleLabel(key) {
    const label = document.getElementById("rundown-builder-toggle-label")
    label.dataset.i18n = key
    label.textContent = t(key)
    rundownBuilderToggleBtn.classList.toggle("is-open", key === "rundown.buildButtonClose")
  }

  function updateRundownBuilderFieldsVisibility() {
    rundownFieldVerseEl.style.display = draftSelectedKind === "verse" ? "block" : "none"
    rundownFieldMediaEl.style.display = draftSelectedKind === "media" ? "block" : "none"
    rundownFieldAnnouncementEl.style.display = draftSelectedKind === "announcement" ? "block" : "none"
    rundownFieldCanvasEl.style.display = draftSelectedKind === "canvas" ? "block" : "none"
  }

  rundownVerseInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault()
      rundownAddSceneBtn.click()
    }
  })

  wireOptionGroup(rundownSceneKindEl, "kind", (kind) => {
    draftSelectedKind = kind
    updateRundownBuilderFieldsVisibility()
  })

  rundownAddSceneBtn.addEventListener("click", () => {
    let scene
    if (draftSelectedKind === "verse") {
      const reference = parseReference(rundownVerseInput.value)
      if (!reference) {
        log(t("log.parseError", { text: rundownVerseInput.value }), "error")
        return
      }
      scene = { kind: "verse", reference }
      rundownVerseInput.value = ""
    } else if (draftSelectedKind === "media") {
      const mediaCueId = rundownMediaSelectEl.value
      if (!mediaCueId) {
        log(t("rundown.builder.noMediaSelected"), "error")
        return
      }
      scene = { kind: "media", mediaCueId }
    } else if (draftSelectedKind === "announcement") {
      const title = rundownAnnouncementTitleInput.value.trim()
      const body = rundownAnnouncementBodyInput.value.trim()
      if (!title || !body) {
        log(t("rundown.builder.announcementIncomplete"), "error")
        return
      }
      scene = { kind: "announcement", title, body }
      rundownAnnouncementTitleInput.value = ""
      rundownAnnouncementBodyInput.value = ""
    } else if (draftSelectedKind === "canvas") {
      // ARCHITECTURE.md section 66, Phase 4: commits whatever layers were
      // built in the canvas editor field, then resets it so the next
      // canvas scene starts from a blank stage.
      const invalidImageLayer = draftCanvasLayers.find((l) => l.kind === "image" && !l.mediaCueId)
      if (invalidImageLayer) {
        log(t("rundown.canvasEditor.imageLayerMissingMedia"), "error")
        return
      }
      scene = { kind: "canvas", canvas: { layers: draftCanvasLayers.slice() } }
      draftCanvasLayers = []
      selectedCanvasLayerId = null
      renderCanvasStage()
      renderCanvasInspector()
    } else {
      scene = { kind: "blank" }
    }
    draftScenes.push(scene)
    renderDraftSceneList()
  })

  // ============================================================
  // ARCHITECTURE.md section 66, Phase 4: the WYSIWYG canvas editor.
  // Hand-written (no canvas/interact dependency, section 66.2's decisive
  // call) — pointer capture for drag/resize, percentage-based coordinates
  // throughout (matching CanvasLayer's own 0-100 stage-relative model),
  // snap-to-edge/center against the stage and other layers, and keyboard
  // nudge for accessibility/precision.
  //
  // Known simplification: image/background media layers render as a
  // labeled placeholder box in this editor stage, not the real pixels —
  // this dashboard is loaded via file:// (apps/desktop/main/index.ts's
  // loadFile()), not through the overlay's own StaticServer, so a
  // same-origin "/media/<id>" URL the overlay uses doesn't resolve here.
  // The real overlay (apps/overlay/public/overlay.js's showCanvas())
  // renders the actual image/video correctly; only this editor's own
  // preview is a placeholder. Position/size/z-order are still exactly
  // WYSIWYG for every layer kind.
  // ============================================================

  const CANVAS_FONT_FAMILIES = {
    serif: "'Instrument Serif', Georgia, serif",
    sans: "'Instrument Sans', -apple-system, 'Segoe UI', system-ui, sans-serif",
    mono: "'JetBrains Mono', 'SF Mono', Consolas, monospace",
  }
  const MIN_LAYER_SIZE_PCT = 3
  const SNAP_THRESHOLD_PCT = 1.5

  function clamp(value, min, max) {
    return Math.min(Math.max(value, min), max)
  }

  function findCanvasLayer(id) {
    return draftCanvasLayers.find((l) => l.id === id)
  }

  function nextCanvasZIndex() {
    return draftCanvasLayers.length === 0 ? 1 : Math.max(...draftCanvasLayers.map((l) => l.zIndex)) + 1
  }

  function buildLayerContentEl(layer) {
    const content = document.createElement("div")
    content.className = "layer-content"
    if (layer.kind === "text") {
      content.classList.add("layer-text")
      content.textContent = layer.text
      content.style.fontFamily = CANVAS_FONT_FAMILIES[layer.fontFamily] || CANVAS_FONT_FAMILIES.sans
      content.style.fontSize = layer.fontSizePx + "px"
      content.style.color = layer.color
      content.style.textAlign = layer.align
      content.style.justifyContent = layer.align === "left" ? "flex-start" : layer.align === "right" ? "flex-end" : "center"
    } else if (layer.kind === "image") {
      const cue = knownCues.find((c) => c.id === layer.mediaCueId)
      content.style.display = "flex"
      content.style.alignItems = "center"
      content.style.justifyContent = "center"
      content.style.background = "rgba(255,255,255,0.08)"
      content.style.color = "var(--text-secondary)"
      content.style.fontSize = "11px"
      content.style.textAlign = "center"
      content.style.padding = "4px"
      content.textContent = cue ? cue.title : t("rundown.canvasEditor.noMediaChosen")
    } else {
      // background
      const cue = layer.mediaCueId ? knownCues.find((c) => c.id === layer.mediaCueId) : null
      if (cue) {
        content.style.display = "flex"
        content.style.alignItems = "center"
        content.style.justifyContent = "center"
        content.style.background = "rgba(255,255,255,0.08)"
        content.style.color = "var(--text-secondary)"
        content.style.fontSize = "11px"
        content.textContent = cue.title
      } else if (layer.color) {
        content.style.background = layer.color
      }
    }
    return content
  }

  function renderCanvasStage() {
    canvasStageEl.innerHTML = ""
    const sorted = draftCanvasLayers.slice().sort((a, b) => a.zIndex - b.zIndex)
    for (const layer of sorted) {
      const el = document.createElement("div")
      el.className = "canvas-editor-layer" + (layer.id === selectedCanvasLayerId ? " selected" : "")
      el.style.left = layer.x + "%"
      el.style.top = layer.y + "%"
      el.style.width = layer.width + "%"
      el.style.height = layer.height + "%"
      el.style.zIndex = layer.zIndex
      el.appendChild(buildLayerContentEl(layer))
      el.addEventListener("pointerdown", (e) => startLayerDrag(e, layer, el))
      if (layer.id === selectedCanvasLayerId) {
        for (const dir of ["nw", "n", "ne", "e", "se", "s", "sw", "w"]) {
          const handle = document.createElement("div")
          handle.className = "canvas-resize-handle " + dir
          handle.addEventListener("pointerdown", (e) => startLayerResize(e, layer, el, dir))
          el.appendChild(handle)
        }
      }
      canvasStageEl.appendChild(el)
    }
  }

  function renderCanvasInspector() {
    const layer = findCanvasLayer(selectedCanvasLayerId)
    if (!layer) {
      canvasInspectorEmptyEl.style.display = "block"
      canvasInspectorFieldsEl.style.display = "none"
      return
    }
    canvasInspectorEmptyEl.style.display = "none"
    canvasInspectorFieldsEl.style.display = "block"

    canvasLayerXInput.value = Math.round(layer.x * 10) / 10
    canvasLayerYInput.value = Math.round(layer.y * 10) / 10
    canvasLayerWidthInput.value = Math.round(layer.width * 10) / 10
    canvasLayerHeightInput.value = Math.round(layer.height * 10) / 10

    canvasFieldTextEl.style.display = layer.kind === "text" ? "block" : "none"
    canvasFieldImageEl.style.display = layer.kind === "image" ? "block" : "none"
    canvasFieldBackgroundEl.style.display = layer.kind === "background" ? "block" : "none"

    if (layer.kind === "text") {
      canvasLayerTextInput.value = layer.text
      setActiveOption(canvasLayerFontEl, "font", layer.fontFamily)
      canvasLayerFontSizeInput.value = layer.fontSizePx
      canvasLayerColorInput.value = layer.color
      setActiveOption(canvasLayerAlignEl, "align", layer.align)
    } else if (layer.kind === "image") {
      canvasLayerMediaSelect.value = layer.mediaCueId || ""
    } else if (layer.kind === "background") {
      const fillMode = layer.mediaCueId ? "media" : "color"
      setActiveOption(canvasLayerFillModeEl, "fill", fillMode)
      canvasBackgroundColorFieldEl.style.display = fillMode === "color" ? "block" : "none"
      canvasBackgroundMediaFieldEl.style.display = fillMode === "media" ? "block" : "none"
      canvasLayerBgColorInput.value = layer.color || "#000000"
      canvasLayerBgMediaSelect.value = layer.mediaCueId || ""
    }
  }

  function updateSelectedLayer(mutate, options) {
    const layer = findCanvasLayer(selectedCanvasLayerId)
    if (!layer) return
    mutate(layer)
    renderCanvasStage()
    if (!options || !options.skipInspectorRefresh) renderCanvasInspector()
  }

  function selectCanvasLayer(id) {
    selectedCanvasLayerId = id
    renderCanvasStage()
    renderCanvasInspector()
  }

  canvasStageEl.addEventListener("pointerdown", (e) => {
    if (e.target === canvasStageEl) selectCanvasLayer(null)
  })

  // Arrow-key nudge (1x / shift for 10x, in the same 0-100 stage-percent
  // units as everything else) and Delete/Backspace, matching the
  // keyboard-first convention makeInteractive() already establishes
  // elsewhere in this file.
  canvasStageEl.addEventListener("keydown", (e) => {
    const layer = findCanvasLayer(selectedCanvasLayerId)
    if (!layer) return
    const step = e.shiftKey ? 2 : 0.5
    let handled = true
    if (e.key === "ArrowLeft") layer.x = clamp(layer.x - step, 0, 100 - layer.width)
    else if (e.key === "ArrowRight") layer.x = clamp(layer.x + step, 0, 100 - layer.width)
    else if (e.key === "ArrowUp") layer.y = clamp(layer.y - step, 0, 100 - layer.height)
    else if (e.key === "ArrowDown") layer.y = clamp(layer.y + step, 0, 100 - layer.height)
    else if (e.key === "Delete" || e.key === "Backspace") {
      draftCanvasLayers = draftCanvasLayers.filter((l) => l.id !== selectedCanvasLayerId)
      selectedCanvasLayerId = null
    } else {
      handled = false
    }
    if (handled) {
      e.preventDefault()
      renderCanvasStage()
      renderCanvasInspector()
    }
  })

  function collectSnapLinesX(excludeId) {
    const lines = [0, 50, 100]
    for (const l of draftCanvasLayers) {
      if (l.id === excludeId) continue
      lines.push(l.x, l.x + l.width / 2, l.x + l.width)
    }
    return lines
  }
  function collectSnapLinesY(excludeId) {
    const lines = [0, 50, 100]
    for (const l of draftCanvasLayers) {
      if (l.id === excludeId) continue
      lines.push(l.y, l.y + l.height / 2, l.y + l.height)
    }
    return lines
  }
  function snapValue(value, lines) {
    for (const line of lines) {
      if (Math.abs(value - line) <= SNAP_THRESHOLD_PCT) return line
    }
    return value
  }
  function snapPosition(layer, rawX, rawY) {
    const linesX = collectSnapLinesX(layer.id)
    const linesY = collectSnapLinesY(layer.id)
    let x = rawX
    const leftSnap = snapValue(rawX, linesX)
    const centerXSnap = snapValue(rawX + layer.width / 2, linesX) - layer.width / 2
    const rightSnap = snapValue(rawX + layer.width, linesX) - layer.width
    if (leftSnap !== rawX) x = leftSnap
    else if (centerXSnap !== rawX) x = centerXSnap
    else if (rightSnap !== rawX) x = rightSnap

    let y = rawY
    const topSnap = snapValue(rawY, linesY)
    const centerYSnap = snapValue(rawY + layer.height / 2, linesY) - layer.height / 2
    const bottomSnap = snapValue(rawY + layer.height, linesY) - layer.height
    if (topSnap !== rawY) y = topSnap
    else if (centerYSnap !== rawY) y = centerYSnap
    else if (bottomSnap !== rawY) y = bottomSnap

    return { x: clamp(x, 0, 100 - layer.width), y: clamp(y, 0, 100 - layer.height) }
  }

  function startLayerDrag(e, layer, el) {
    if (e.target !== el && !e.target.classList.contains("layer-content")) return // a resize handle owns this pointerdown instead
    e.stopPropagation()
    e.preventDefault()
    // Only select (which fully re-renders the stage, per renderCanvasStage()
    // clearing and rebuilding every layer element) when switching to a
    // DIFFERENT layer. Calling it unconditionally here — even when `layer`
    // is already selected — would replace `el` with a fresh DOM node right
    // before setPointerCapture()/addEventListener() below, leaving them
    // attached to a now-detached element that never receives the real
    // pointermove/pointerup events the browser sends to the NEW node.
    if (selectedCanvasLayerId !== layer.id) selectCanvasLayer(layer.id)
    const stageRect = canvasStageEl.getBoundingClientRect()
    const startClientX = e.clientX
    const startClientY = e.clientY
    const startX = layer.x
    const startY = layer.y
    // Pointer capture keeps pointermove/pointerup reaching this element
    // even once the pointer moves outside its (shrinking/moving) bounds
    // mid-drag — real hardware input always supports this; the try/catch
    // is only a defensive fallback (dragging still mostly works without
    // it, as long as the pointer stays over the element).
    try {
      el.setPointerCapture(e.pointerId)
    } catch {
      // ignore — see comment above
    }

    function onMove(moveEvent) {
      const dxPct = ((moveEvent.clientX - startClientX) / stageRect.width) * 100
      const dyPct = ((moveEvent.clientY - startClientY) / stageRect.height) * 100
      const rawX = clamp(startX + dxPct, 0, 100 - layer.width)
      const rawY = clamp(startY + dyPct, 0, 100 - layer.height)
      const snapped = snapPosition(layer, rawX, rawY)
      layer.x = snapped.x
      layer.y = snapped.y
      el.style.left = layer.x + "%"
      el.style.top = layer.y + "%"
      renderCanvasInspector()
    }
    function onUp() {
      try {
        el.releasePointerCapture(e.pointerId)
      } catch {
        // ignore
      }
      el.removeEventListener("pointermove", onMove)
      el.removeEventListener("pointerup", onUp)
    }
    el.addEventListener("pointermove", onMove)
    el.addEventListener("pointerup", onUp)
  }

  function startLayerResize(e, layer, el, direction) {
    e.stopPropagation()
    e.preventDefault()
    // No selectCanvasLayer() call needed here (unlike startLayerDrag): a
    // resize handle only ever exists in the DOM for the already-selected
    // layer (renderCanvasStage() only renders handles for
    // selectedCanvasLayerId), so re-selecting would only destructively
    // re-render the stage — and detach handleEl below — for no reason.
    const stageRect = canvasStageEl.getBoundingClientRect()
    const startClientX = e.clientX
    const startClientY = e.clientY
    const start = { x: layer.x, y: layer.y, width: layer.width, height: layer.height }
    const handleEl = e.currentTarget
    try {
      handleEl.setPointerCapture(e.pointerId)
    } catch {
      // ignore — see the comment in startLayerDrag() above
    }

    function onMove(moveEvent) {
      const dxPct = ((moveEvent.clientX - startClientX) / stageRect.width) * 100
      const dyPct = ((moveEvent.clientY - startClientY) / stageRect.height) * 100
      let x = start.x
      let y = start.y
      let width = start.width
      let height = start.height

      if (direction.includes("e")) width = clamp(start.width + dxPct, MIN_LAYER_SIZE_PCT, 100 - start.x)
      if (direction.includes("w")) {
        const newX = clamp(start.x + dxPct, 0, start.x + start.width - MIN_LAYER_SIZE_PCT)
        width = start.width + (start.x - newX)
        x = newX
      }
      if (direction.includes("s")) height = clamp(start.height + dyPct, MIN_LAYER_SIZE_PCT, 100 - start.y)
      if (direction.includes("n")) {
        const newY = clamp(start.y + dyPct, 0, start.y + start.height - MIN_LAYER_SIZE_PCT)
        height = start.height + (start.y - newY)
        y = newY
      }

      layer.x = x
      layer.y = y
      layer.width = width
      layer.height = height
      el.style.left = x + "%"
      el.style.top = y + "%"
      el.style.width = width + "%"
      el.style.height = height + "%"
      renderCanvasInspector()
    }
    function onUp() {
      try {
        handleEl.releasePointerCapture(e.pointerId)
      } catch {
        // ignore
      }
      handleEl.removeEventListener("pointermove", onMove)
      handleEl.removeEventListener("pointerup", onUp)
      renderCanvasStage() // rebuilds handle positions cleanly against the final size
    }
    handleEl.addEventListener("pointermove", onMove)
    handleEl.addEventListener("pointerup", onUp)
  }

  canvasAddTextBtn.addEventListener("click", () => {
    const layer = {
      id: crypto.randomUUID(),
      kind: "text",
      x: 20,
      y: 40,
      width: 60,
      height: 20,
      zIndex: nextCanvasZIndex(),
      text: t("rundown.canvasEditor.defaultText"),
      fontFamily: "serif",
      fontSizePx: 48,
      color: "#ffffff",
      align: "center",
    }
    draftCanvasLayers.push(layer)
    selectCanvasLayer(layer.id)
  })

  canvasAddImageBtn.addEventListener("click", () => {
    const firstCue = knownCues.find((c) => c.kind === "image" || c.kind === "video")
    const layer = {
      id: crypto.randomUUID(),
      kind: "image",
      x: 25,
      y: 25,
      width: 50,
      height: 50,
      zIndex: nextCanvasZIndex(),
      mediaCueId: firstCue ? firstCue.id : "",
      mediaKind: firstCue ? firstCue.kind : "image",
    }
    draftCanvasLayers.push(layer)
    selectCanvasLayer(layer.id)
  })

  canvasAddBackgroundBtn.addEventListener("click", () => {
    const layer = {
      id: crypto.randomUUID(),
      kind: "background",
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      zIndex: 0,
      color: "#0a0a12",
      mediaCueId: null,
      mediaKind: null,
    }
    draftCanvasLayers.push(layer)
    selectCanvasLayer(layer.id)
  })

  canvasLayerXInput.addEventListener("input", () =>
    updateSelectedLayer((l) => { l.x = clamp(Number(canvasLayerXInput.value) || 0, 0, 100 - l.width) }, { skipInspectorRefresh: true })
  )
  canvasLayerYInput.addEventListener("input", () =>
    updateSelectedLayer((l) => { l.y = clamp(Number(canvasLayerYInput.value) || 0, 0, 100 - l.height) }, { skipInspectorRefresh: true })
  )
  canvasLayerWidthInput.addEventListener("input", () =>
    updateSelectedLayer((l) => { l.width = clamp(Number(canvasLayerWidthInput.value) || 1, MIN_LAYER_SIZE_PCT, 100 - l.x) }, { skipInspectorRefresh: true })
  )
  canvasLayerHeightInput.addEventListener("input", () =>
    updateSelectedLayer((l) => { l.height = clamp(Number(canvasLayerHeightInput.value) || 1, MIN_LAYER_SIZE_PCT, 100 - l.y) }, { skipInspectorRefresh: true })
  )
  canvasLayerTextInput.addEventListener("input", () =>
    updateSelectedLayer((l) => { l.text = canvasLayerTextInput.value }, { skipInspectorRefresh: true })
  )
  wireOptionGroup(canvasLayerFontEl, "font", (font) => updateSelectedLayer((l) => { l.fontFamily = font }))
  canvasLayerFontSizeInput.addEventListener("input", () =>
    updateSelectedLayer((l) => { l.fontSizePx = Number(canvasLayerFontSizeInput.value) || 16 }, { skipInspectorRefresh: true })
  )
  canvasLayerColorInput.addEventListener("input", () =>
    updateSelectedLayer((l) => { l.color = canvasLayerColorInput.value }, { skipInspectorRefresh: true })
  )
  wireOptionGroup(canvasLayerAlignEl, "align", (align) => updateSelectedLayer((l) => { l.align = align }))

  canvasLayerMediaSelect.addEventListener("change", () =>
    updateSelectedLayer((l) => {
      const cue = knownCues.find((c) => c.id === canvasLayerMediaSelect.value)
      l.mediaCueId = cue ? cue.id : ""
      l.mediaKind = cue ? cue.kind : "image"
    })
  )

  wireOptionGroup(canvasLayerFillModeEl, "fill", (fill) =>
    updateSelectedLayer((l) => {
      if (fill === "color") {
        l.mediaCueId = null
        l.mediaKind = null
        if (!l.color) l.color = "#000000"
      } else {
        l.color = null
      }
    })
  )
  canvasLayerBgColorInput.addEventListener("input", () =>
    updateSelectedLayer((l) => { l.color = canvasLayerBgColorInput.value }, { skipInspectorRefresh: true })
  )
  canvasLayerBgMediaSelect.addEventListener("change", () =>
    updateSelectedLayer((l) => {
      const cue = knownCues.find((c) => c.id === canvasLayerBgMediaSelect.value)
      l.mediaCueId = cue ? cue.id : null
      l.mediaKind = cue ? cue.kind : null
    })
  )

  canvasLayerFrontBtn.addEventListener("click", () =>
    updateSelectedLayer((l) => {
      const maxZ = draftCanvasLayers.reduce((m, x) => Math.max(m, x.zIndex), 0)
      l.zIndex = maxZ + 1
    })
  )
  canvasLayerBackBtn.addEventListener("click", () =>
    updateSelectedLayer((l) => {
      const minZ = draftCanvasLayers.reduce((m, x) => Math.min(m, x.zIndex), 0)
      l.zIndex = minZ - 1
    })
  )
  canvasLayerDeleteBtn.addEventListener("click", () => {
    draftCanvasLayers = draftCanvasLayers.filter((l) => l.id !== selectedCanvasLayerId)
    selectedCanvasLayerId = null
    renderCanvasStage()
    renderCanvasInspector()
  })

  renderCanvasStage()
  renderCanvasInspector()

  const MAX_RUNDOWN_SCENES = 200
  const MAX_RUNDOWN_BYTES = 1024 * 1024

  rundownLoadBtn.addEventListener("click", () => {
    if (draftScenes.length === 0) {
      log(t("rundown.builder.emptyRundownError"), "error")
      return
    }
    if (draftScenes.length > MAX_RUNDOWN_SCENES) {
      log(t("rundown.builder.tooManyScenes", { max: MAX_RUNDOWN_SCENES }), "error")
      return
    }
    if (!window.confirm(t("rundown.builder.confirmLoad"))) return
    const rundown = { id: crypto.randomUUID(), title: t("rundown.defaultTitle"), scenes: draftScenes.slice() }
    if (new window.TextEncoder().encode(JSON.stringify(rundown)).length > MAX_RUNDOWN_BYTES) {
      log(t("rundown.builder.tooLarge"), "error")
      return
    }
    loadedRundownId = rundown.id
    loadedRundownScenes = draftScenes.slice()
    sendJson({ id: crypto.randomUUID(), type: "rundown:load", timestamp: Date.now(), payload: { rundown } })
    log(t("log.sentRundownLoad", { count: rundown.scenes.length }), "sent")

    // Collapse the builder after loading — attention should go back to the
    // now-active scene list, not stay on the builder form.
    rundownBuilderEl.style.display = "none"
    setBuilderToggleLabel("rundown.buildButton")
  })

  rundownPrevBtn.addEventListener("click", () => {
    sendJson({ id: crypto.randomUUID(), type: "scene:previous", timestamp: Date.now(), payload: null })
    log(t("log.sentScenePrevious"), "sent")
  })

  rundownNextBtn.addEventListener("click", () => {
    sendJson({ id: crypto.randomUUID(), type: "scene:next", timestamp: Date.now(), payload: null })
    log(t("log.sentSceneNext"), "sent")
  })

  // ARCHITECTURE.md section 74: the title is also the voice-trigger
  // phrase (section 60.3), so the SAME confirm/edit dialog serves two
  // moments — right after picking a file (mode "import", pre-filled with
  // the main process's filename-derived suggestion) and fixing an
  // existing cue's title later (mode "rename", pre-filled with its
  // current title) — rather than building a second dialog for what is,
  // to the operator, the same action: "here's the name, confirm or edit
  // it." mediaTitleModalMode/mediaTitleModalCueId are which one is active.
  let mediaTitleModalMode = "import"
  let mediaTitleModalCueId = null

  function showMediaTitleModal(mode, suggestedTitle, cueId) {
    mediaTitleModalMode = mode
    mediaTitleModalCueId = cueId ?? null
    mediaTitleInput.value = suggestedTitle
    mediaTitleModalHeadingEl.textContent = t(
      mode === "rename" ? "media.titleModal.renameHeading" : "media.titleModal.heading"
    )
    mediaTitleConfirmBtn.textContent = t(
      mode === "rename" ? "media.titleModal.saveButton" : "media.titleModal.confirmButton"
    )
    mediaTitleModalEl.style.display = "flex"
    mediaTitleInput.focus()
    mediaTitleInput.select()
  }

  function hideMediaTitleModal() {
    mediaTitleModalEl.style.display = "none"
    // A drop of several files is named one at a time: closing the dialog
    // (confirmed or cancelled) moves on to the next queued file.
    if (dropQueue.length > 0) setTimeout(processNextDroppedFile, 120)
    else dropQueueTotal = 0
  }

  // ---- Drag-and-drop import (ARCHITECTURE.md section 112) ------------------
  // The renderer never reads a dropped file's path or bytes: each File goes
  // to the preload, which resolves the path and hands it to the main
  // process. From there it is the same pending-import -> title -> copy flow
  // as the Import button. Bounded queue (AGENTS.md section 36).
  const MAX_DROPPED_FILES = 20
  const dropOverlayEl = document.getElementById("drop-overlay")
  let dropQueue = []
  let dropQueueTotal = 0
  let dragDepth = 0

  function dragHasFiles(event) {
    return Boolean(event.dataTransfer) && Array.from(event.dataTransfer.types || []).includes("Files")
  }

  function processNextDroppedFile() {
    const file = dropQueue.shift()
    if (!file) {
      dropQueueTotal = 0
      return
    }
    const position = dropQueueTotal - dropQueue.length
    window.churchOverlay
      .importDroppedMedia(file)
      .then((result) => {
        if (result.error) {
          log(t("log.importFailed", { error: file.name + " — " + result.error }), "error")
          processNextDroppedFile()
          return
        }
        showMediaTitleModal("import", result.suggestedTitle)
        if (dropQueueTotal > 1) {
          mediaTitleModalHeadingEl.textContent =
            t("media.titleModal.heading") + " " + t("media.drop.progress", { current: position, total: dropQueueTotal })
        }
      })
      .catch((err) => {
        log(t("log.importFailed", { error: err.message }), "error")
        processNextDroppedFile()
      })
  }

  function setDropOverlay(visible) {
    dropOverlayEl.classList.toggle("visible", visible)
  }

  // Always cancel the browser default for file drags: an unhandled drop
  // would navigate the whole dashboard to the file.
  document.addEventListener("dragenter", (event) => {
    if (!dragHasFiles(event) || appShellEl.style.display === "none") return
    event.preventDefault()
    dragDepth += 1
    setDropOverlay(true)
  })
  document.addEventListener("dragover", (event) => {
    if (!dragHasFiles(event)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = appShellEl.style.display === "none" ? "none" : "copy"
  })
  document.addEventListener("dragleave", (event) => {
    if (!dragHasFiles(event)) return
    dragDepth = Math.max(0, dragDepth - 1)
    if (dragDepth === 0) setDropOverlay(false)
  })
  document.addEventListener("drop", (event) => {
    if (!dragHasFiles(event)) return
    event.preventDefault()
    dragDepth = 0
    setDropOverlay(false)
    if (appShellEl.style.display === "none") return
    const files = Array.from(event.dataTransfer.files || [])
    if (files.length === 0) return
    if (mediaTitleModalEl.style.display !== "none" || dropQueue.length > 0) {
      log(t("media.drop.busy"), "error")
      return
    }
    if (files.length > MAX_DROPPED_FILES) {
      log(t("media.drop.tooMany", { max: MAX_DROPPED_FILES, count: files.length }), "error")
    }
    showView("media")
    dropQueue = files.slice(0, MAX_DROPPED_FILES)
    dropQueueTotal = dropQueue.length
    processNextDroppedFile()
  })

  function confirmMediaTitleModal() {
    const title = mediaTitleInput.value.trim()
    if (!title) return // empty title: let the operator keep editing, same as main's own rejection
    mediaTitleConfirmBtn.disabled = true

    const request =
      mediaTitleModalMode === "rename"
        ? window.churchOverlay.renameMediaCue(mediaTitleModalCueId, title)
        : window.churchOverlay.confirmMediaImport(title)

    request
      .then((result) => {
        if (result.error) {
          log(t("log.importFailed", { error: result.error }), "error")
          return
        }
        if (mediaTitleModalMode === "rename") {
          const index = knownCues.findIndex((c) => c.id === result.cue.id)
          if (index !== -1) knownCues[index] = result.cue
          log(t("log.renamedMedia", { title: result.cue.title }), "sent")
        } else {
          knownCues.push(result.cue)
          log(t("log.imported", { title: result.cue.title }), "received")
        }
        renderMediaGrid()
        hideMediaTitleModal()
      })
      .catch((err) => log(t("log.importFailed", { error: err.message }), "error"))
      .finally(() => {
        mediaTitleConfirmBtn.disabled = false
      })
  }

  mediaTitleConfirmBtn.addEventListener("click", confirmMediaTitleModal)
  mediaTitleInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") confirmMediaTitleModal()
  })
  mediaTitleCancelBtn.addEventListener("click", () => {
    if (mediaTitleModalMode === "import") window.churchOverlay.cancelMediaImport().catch(() => {})
    hideMediaTitleModal()
  })

  // ARCHITECTURE.md section 78: several real bugs this project found
  // came down to an operator not knowing the exact phrase a voice
  // command needed — a reference, not a settings screen, so it's just
  // shown/hidden, never anything here written back anywhere.
  let glossaryTermsCache = null

  function renderVoiceCommandsDynamicLists() {
    voiceCommandsMediaListEl.innerHTML = ""
    if (knownCues.length === 0) {
      const empty = document.createElement("div")
      empty.className = "voice-commands-empty"
      empty.textContent = t("voiceCommands.noMedia")
      voiceCommandsMediaListEl.appendChild(empty)
    } else {
      for (const cue of knownCues) {
        const row = document.createElement("div")
        row.className = "voice-commands-item"
        const label = document.createElement("span")
        label.textContent = cue.id === principalPosterCueId ? t("voiceCommands.posterLabel") : cue.kind
        const phrase = document.createElement("code")
        phrase.textContent = '"' + cue.title + '"'
        row.append(phrase, label)
        voiceCommandsMediaListEl.appendChild(row)
      }
    }

    voiceCommandsGlossaryListEl.innerHTML = ""
    if (glossaryTermsCache === null) {
      const loading = document.createElement("div")
      loading.className = "voice-commands-empty"
      loading.textContent = t("voiceCommands.loadingGlossary")
      voiceCommandsGlossaryListEl.appendChild(loading)
      window.churchOverlay
        .listGlossaryTerms()
        .then((terms) => {
          glossaryTermsCache = terms
          if (voiceCommandsModalEl.style.display !== "none") renderVoiceCommandsDynamicLists()
        })
        .catch(() => {
          glossaryTermsCache = []
        })
      return
    }
    if (glossaryTermsCache.length === 0) {
      const empty = document.createElement("div")
      empty.className = "voice-commands-empty"
      empty.textContent = t("voiceCommands.noGlossary")
      voiceCommandsGlossaryListEl.appendChild(empty)
    } else {
      for (const entry of glossaryTermsCache) {
        const row = document.createElement("div")
        row.className = "voice-commands-item"
        const label = document.createElement("span")
        label.textContent = entry.term
        const phrase = document.createElement("code")
        // The real trigger phrase, not a guessed template — English and
        // French entries use different verbs ("define" vs. "definis"/
        // "que veut dire"), section 78's own fix for the earlier mistake
        // of assuming one universal phrasing across both languages.
        phrase.textContent = '"' + entry.examplePhrase + '"'
        row.append(label, phrase)
        voiceCommandsGlossaryListEl.appendChild(row)
      }
    }
  }

  voiceCommandsBtn.addEventListener("click", () => {
    renderVoiceCommandsDynamicLists()
    voiceCommandsModalEl.style.display = "flex"
  })
  voiceCommandsCloseBtn.addEventListener("click", () => {
    voiceCommandsModalEl.style.display = "none"
  })

  // ARCHITECTURE.md section 74: an operator who imported the wrong file
  // has no fix short of removing it and re-importing — deleting a cue
  // that's currently the poster or on screen would otherwise leave a
  // dangling reference, so this proactively clears it via the same
  // WS commands the operator's own poster/media buttons already use,
  // before the file itself is gone.
  function deleteMediaCue(cue) {
    if (!window.confirm(t("media.deleteConfirm", { title: cue.title }))) return
    if (cue.id === principalPosterCueId) {
      sendJson({ id: crypto.randomUUID(), type: "poster:clear", timestamp: Date.now(), payload: null })
    }
    if (cue.id === activeCueId) {
      sendJson({ id: crypto.randomUUID(), type: "media:clear", timestamp: Date.now(), payload: null })
    }
    window.churchOverlay
      .deleteMediaCue(cue.id)
      .then((result) => {
        if (result.error) {
          log(t("log.deleteFailed", { error: result.error }), "error")
          return
        }
        knownCues = knownCues.filter((c) => c.id !== cue.id)
        renderMediaGrid()
        log(t("log.deletedMedia", { title: cue.title }), "sent")
      })
      .catch((err) => log(t("log.deleteFailed", { error: err.message }), "error"))
  }

  mediaImportBtn.addEventListener("click", () => {
    mediaImportBtn.disabled = true
    window.churchOverlay
      .importMediaFile()
      .then((result) => {
        if (result.canceled) return
        if (result.error) {
          log(t("log.importFailed", { error: result.error }), "error")
          return
        }
        showMediaTitleModal("import", result.suggestedTitle)
      })
      .catch((err) => log(t("log.importFailed", { error: err.message }), "error"))
      .finally(() => {
        mediaImportBtn.disabled = false
      })
  })

  // Transport controls for the active video/audio cue (ARCHITECTURE.md
  // section 60.4's confirmed "full transport" decision). Seek/scrub is a
  // known, deliberate gap, not an oversight: a seek UI needs the media's
  // total duration, which nothing in this codebase inspects or stores
  // today (MediaLibrary only ever looks at the file extension) — adding
  // it means solving "how do we know how long this file is" first, a
  // separate piece of work, not something to fake with a slider that has
  // no real range.
  function updateNowPlayingBar(cue, playback) {
    if (!cue || !playback) {
      mediaNowPlayingEl.style.display = "none"
      activePlaybackState = null
      return
    }
    activePlaybackState = playback.state
    mediaNowPlayingTitleEl.textContent = cue.title
    mediaPlayPauseBtn.textContent = playback.state === "playing" ? t("media.pause") : t("media.play")
    mediaNowPlayingEl.style.display = "flex"
  }

  mediaPlayPauseBtn.addEventListener("click", () => {
    if (activePlaybackState === "playing") {
      sendJson({ id: crypto.randomUUID(), type: "media:pause", timestamp: Date.now(), payload: null })
      log(t("log.sentMediaPause"), "sent")
    } else {
      sendJson({ id: crypto.randomUUID(), type: "media:play", timestamp: Date.now(), payload: null })
      log(t("log.sentMediaPlay"), "sent")
    }
  })

  mediaStopBtn.addEventListener("click", () => {
    sendJson({ id: crypto.randomUUID(), type: "media:clear", timestamp: Date.now(), payload: null })
    log(t("log.sentMediaClear"), "sent")
  })

  // Section 146 (frontend pass): the typed-reference parser lives in its
  // own module (parse-reference.js, loaded before this file) so it is
  // unit-testable there — it now also accepts a range tail ("Jean 3:16-18",
  // "jn 3 16 18"), which the server resolves through the same guarded path
  // as a detected range. The "deliberately not byte-for-byte in sync with
  // RegexDetector" reasoning moved with it.
  const parseReference = globalThis.ChurchOverlayParseReference.parseReference

  // Media tiles and rundown scene chips are non-<button> elements (a
  // <div> grid tile, a chip with several independently-clickable actions
  // inside it) so they need this explicitly — a plain click listener
  // alone is invisible to keyboard and screen-reader users. Found during
  // a full-codebase audit: none of the new Phase 2 interactive elements
  // had this, unlike every pre-existing v1 control (all real <button>s).
  function makeInteractive(el, onActivate) {
    el.setAttribute("role", "button")
    el.setAttribute("tabindex", "0")
    el.addEventListener("click", onActivate)
    el.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault()
        onActivate(event)
      }
    })
  }

  function sendJson(message, { reportDisconnected = true } = {}) {
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      if (reportDisconnected) log(t("log.notConnected"), "error")
      return false
    }
    try {
      ws.send(JSON.stringify(message))
      return true
    } catch (err) {
      log(t("log.connectionError"), "error", { toast: false })
      console.error("WebSocket send failed", err)
      return false
    }
  }

  // Bible Browser bridge (bible-browser.js, loaded after this file): the only door that view
  // has to the operator WebSocket. It can send commands and listen to what the server pushes;
  // it never sees the token or the socket itself.
  const bridgeListeners = new Set()
  function notifyBridge(message) {
    for (const listener of bridgeListeners) {
      try {
        listener(message)
      } catch (err) {
        console.error("Bible Browser listener failed", err)
      }
    }
  }
  window.ChurchOverlayBridge = {
    send: (message) => sendJson(message, { reportDisconnected: false }),
    isConnected: () => Boolean(ws && ws.readyState === WebSocket.OPEN),
    subscribe: (listener) => {
      bridgeListeners.add(listener)
      return () => bridgeListeners.delete(listener)
    },
  }

  referenceInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault()
      showBtn.click()
    }
  })

  showBtn.addEventListener("click", () => {
    const reference = parseReference(referenceInput.value)
    if (!reference) {
      document.getElementById("reference-field").classList.add("invalid")
      // Explain next to the box (the toast alone vanishes before a hurried operator reads it).
      showReferenceHint(t("reference.formatHint"))
      log(t("log.parseError", { text: referenceInput.value }), "error")
      return
    }
    // The server already answered this exact text with "not-found": say so
    // here rather than send a command it will silently reject.
    if (previewNotFoundSeq !== null && previewNotFoundSeq === previewSeq) {
      document.getElementById("reference-field").classList.add("invalid")
      log(t("preview.notFound"), "error")
      return
    }
    const payload = previewHighlight ? { ...reference, highlight: previewHighlight } : reference
    sendJson({ id: crypto.randomUUID(), type: "verse:override", timestamp: Date.now(), payload })
    log(t("log.sentVerseOverride", { reference: JSON.stringify(payload) }), "sent")
    setPreviewHighlight("")
  })

  clearBtn.addEventListener("click", () => {
    sendJson({ id: crypto.randomUUID(), type: "verse:clear", timestamp: Date.now(), payload: null })
    log(t("log.sentVerseClear"), "sent")
  })

  // ---- B2 / SF-02: honest microphone capture --------------------------------
  // "Listening" is shown ONLY while audio frames are really arriving. Device
  // loss, a suspended AudioContext, a muted or silent track and a stalled
  // worklet each get their own visible state; lost capture is re-acquired a
  // bounded number of times. The decisions live in mic-capture-guard.js
  // (unit-tested); this block owns the DOM, the timers and the media objects.
  const micGuard = globalThis.ChurchOverlayMicGuard
  const micWatchdog = micGuard.createMicWatchdog()
  const micRecovery = micGuard.createRecoveryPolicy()
  const micCaptureStatusEl = document.getElementById("mic-capture-status")
  const MIC_WANTED_KEY = "churchoverlay.micWanted"
  const MIC_WATCH_INTERVAL_MS = 1000
  const MIC_SUSPENDED_ESCALATE_MS = 8000
  let micWanted = false // the operator pressed Start and has not pressed Stop
  let micGeneration = 0 // bumped on every release: callbacks of an old capture become no-ops
  let micCaptureState = "idle"
  let micCaptureParams = {}
  let micWatchTimer = null
  let micRecoverTimer = null
  let micAcquiring = false
  let micGaveUp = false
  let micBadSince = null
  let micSequenceOffset = 0
  let micLastSequence = -1
  let micDeviceChangeTimer = null

  // Read once at load, then cleared: only a crash-reload (main says so) may turn it into a restart.
  let micWantedAtLoad = false
  try {
    micWantedAtLoad = localStorage.getItem(MIC_WANTED_KEY) === "1"
    localStorage.removeItem(MIC_WANTED_KEY)
  } catch {
    // Storage unavailable: the microphone simply is not auto-resumed after a reload.
  }

  function setMicWanted(wanted) {
    micWanted = wanted
    try {
      if (wanted) localStorage.setItem(MIC_WANTED_KEY, "1")
      else localStorage.removeItem(MIC_WANTED_KEY)
    } catch {
      // Best effort only (see micWantedAtLoad).
    }
  }

  function renderMicCaptureState(state, params) {
    micCaptureState = state
    micCaptureParams = params || {}
    micVisualEl.classList.toggle("active", state === "live")
    micVisualEl.classList.toggle("lost", state !== "idle" && state !== "live" && state !== "starting")
    if (!micCaptureStatusEl) return
    if (state === "idle") {
      micCaptureStatusEl.dataset.state = "idle"
      micCaptureStatusEl.textContent = ""
      return
    }
    micCaptureStatusEl.dataset.state = state === "live" ? "ok" : state === "starting" ? "idle" : "error"
    micCaptureStatusEl.textContent = t("mic.state." + state, micCaptureParams)
  }

  window.addEventListener("churchoverlay:languagechange", () => renderMicCaptureState(micCaptureState, micCaptureParams))

  function releaseMic() {
    micGeneration++
    if (mediaStream) {
      mediaStream.getTracks().forEach((track) => track.stop())
      mediaStream = null
    }
    if (audioContext) {
      audioContext.close().catch(() => {})
      audioContext = null
    }
  }

  function describeMicError(err) {
    const info = micGuard.classifyMicError(err)
    const detail = err && err.message ? err.message : info.name || "unknown"
    return { info, text: t("mic.error." + info.kind, { error: detail }) }
  }

  // Opens the device and the worklet. Resolves { ok: true } or { ok: false, error } /
  // { ok: false, cancelled: true } (the operator pressed Stop meanwhile). `beforeConnect`
  // runs just before audio starts to flow (startMic uses it to send mic:start first).
  async function acquireMic(beforeConnect) {
    const generation = ++micGeneration
    let stream
    try {
      // ARCHITECTURE.md section 8.3's recommended baseline.
      // Section 160: the chosen input device, and line mode for a desk feed
      // (browser echo cancelling / noise suppression / auto gain off). With
      // nothing chosen this is exactly section 8.3's baseline, as before.
      stream = await navigator.mediaDevices.getUserMedia(mediaAudio.buildCaptureConstraints(await resolvedAudioSettings()))
    } catch (err) {
      return { ok: false, error: err }
    }
    const abandon = () => stream.getTracks().forEach((track) => track.stop())
    if (generation !== micGeneration || !micWanted) {
      abandon()
      return { ok: false, cancelled: true }
    }

    let context
    let source
    let workletNode
    try {
      // Requesting the canonical sample rate directly lets the browser
      // handle resampling from the device's native rate (ARCHITECTURE.md
      // section 8.1) — this codebase does not implement its own resampler.
      context = new AudioContext({ sampleRate: CANONICAL_SAMPLE_RATE })
      await context.audioWorklet.addModule("./pcm-worklet-processor.js")
      source = context.createMediaStreamSource(stream)
      workletNode = new AudioWorkletNode(context, "pcm-capture-processor", {
        channelCount: 2,
        channelCountMode: "explicit",
        processorOptions: { channel: audioSettings.inputChannel },
      })
    } catch (err) {
      // Any failure after getUserMedia used to leave the microphone open and
      // the start button dead; release everything and let the caller decide.
      abandon()
      if (context) context.close().catch(() => {})
      return { ok: false, error: err }
    }
    if (generation !== micGeneration || !micWanted) {
      abandon()
      context.close().catch(() => {})
      return { ok: false, cancelled: true }
    }

    mediaStream = stream
    audioContext = context
    micWatchdog.start(Date.now())

    const track = stream.getAudioTracks()[0]
    if (track) {
      track.addEventListener("ended", () => {
        if (generation !== micGeneration) return
        micWatchdog.trackEnded()
        log(t("log.micTrackEnded"), "error", { toast: false })
        micWatchTick()
      })
      track.addEventListener("mute", () => {
        if (generation !== micGeneration) return
        micWatchdog.trackMuted(true)
        micWatchTick()
      })
      track.addEventListener("unmute", () => {
        if (generation !== micGeneration) return
        micWatchdog.trackMuted(false)
        micWatchTick()
      })
      if (track.muted) micWatchdog.trackMuted(true)
    }
    context.addEventListener("statechange", () => {
      if (generation !== micGeneration) return
      micWatchdog.contextState(context.state)
      // Wake from sleep / OS policy: a suspended context is resumable without reopening the device.
      if (context.state === "suspended") context.resume().catch(() => {})
      micWatchTick()
    })
    micWatchdog.contextState(context.state)

    workletNode.port.onmessage = (event) => {
      if (generation !== micGeneration) return
      const { samples, sequence } = event.data
      const pcm16 = float32ToInt16(samples)
      const now = Date.now()
      micWatchdog.frame(micGuard.peakInt16(pcm16), now)
      // Sequence numbers continue across a re-acquire so the server sees no false gap or reset.
      const outSequence = (micSequenceOffset + sequence) >>> 0
      micLastSequence = outSequence
      // A production audit found this feedback bar was purely decorative
      // (a canned CSS animation, unconditional on real signal) — an
      // operator had no way to tell "my voice isn't registering" from
      // "it's registering, nobody's spoken yet" until the silence gate's
      // own server-side decision showed up in the log. Driving the bars
      // from the SAME Int16 scale the server's SilenceGate thresholds
      // against makes that gap actually observable, not just fixed in
      // theory: what the operator sees IS what's being evaluated.
      updateMicLevel(computeRmsInt16(pcm16))
      audioFrameSender.send(ws, pcm16, outSequence, (frameSamples, frameSequence) =>
        encodeAudioFrame(frameSamples, frameSequence)
      )
      // The first frames flip "starting"/"lost" to "live" at once instead of waiting for the next tick.
      if (micCaptureState !== "live" && micWatchdog.status(now) === "live") micWatchTick()
      if (now - lastAudioTransportRenderAt >= 500) {
        lastAudioTransportRenderAt = now
        renderAudioTransportStatus()
      }
    }

    if (beforeConnect) beforeConnect()
    source.connect(workletNode)
    return { ok: true }
  }

  function startMicWatch() {
    if (micWatchTimer === null) micWatchTimer = setInterval(micWatchTick, MIC_WATCH_INTERVAL_MS)
  }

  function stopMicWatch() {
    if (micWatchTimer !== null) clearInterval(micWatchTimer)
    micWatchTimer = null
    if (micRecoverTimer !== null) clearTimeout(micRecoverTimer)
    micRecoverTimer = null
    if (micDeviceChangeTimer !== null) clearTimeout(micDeviceChangeTimer)
    micDeviceChangeTimer = null
    micBadSince = null
  }

  function micWatchTick() {
    if (!micWanted || micAcquiring) return
    const now = Date.now()
    const state = micWatchdog.status(now)
    if (micGaveUp) {
      // Recovery is over; keep the (honest) lost state on screen until the operator acts.
      renderMicCaptureState("gave-up", { attempts: micRecovery.attempts() })
      return
    }
    if (state === "live") micRecovery.noteLive(now)
    else micRecovery.noteNotLive()

    const bad = state !== "live" && state !== "starting"
    if (bad && micBadSince === null) micBadSince = now
    if (!bad) micBadSince = null

    const previous = micCaptureState
    const previousWasBad = previous !== "idle" && previous !== "live" && previous !== "starting"
    // While a reconnect is in progress the "recovering" line stays up until frames are really back.
    const holdRecovering = previous === "recovering" && state !== "live"
    if (!holdRecovering && state !== previous) {
      renderMicCaptureState(state)
      if (bad) log(t("mic.state." + state), "error")
      else if (state === "live" && previousWasBad) log(t("log.micRecovered"), "received")
    }

    if (micRecoverTimer !== null) return
    let action = micWatchdog.recoveryAction(now)
    // A context that stays suspended is treated like a lost device after a short wait.
    if (action === "resume-context") {
      if (audioContext) audioContext.resume().catch(() => {})
      if (micBadSince !== null && now - micBadSince >= MIC_SUSPENDED_ESCALATE_MS) action = "reacquire"
    }
    if (action === "reacquire") scheduleMicRecovery()
  }

  function giveUpMic(reasonText) {
    micGaveUp = true
    renderMicCaptureState("gave-up", { attempts: micRecovery.attempts() })
    log(reasonText || t("mic.state.gave-up", { attempts: micRecovery.attempts() }), "error")
  }

  function scheduleMicRecovery() {
    const decision = micRecovery.next()
    if (!decision.retry) {
      giveUpMic()
      return
    }
    renderMicCaptureState("recovering", { attempt: decision.attempt, max: micRecovery.maxAttempts() })
    log(t("mic.state.recovering", { attempt: decision.attempt, max: micRecovery.maxAttempts() }), "error", { toast: false })
    micRecoverTimer = setTimeout(async () => {
      micRecoverTimer = null
      if (!micWanted) return
      micAcquiring = true
      releaseMic()
      micSequenceOffset = (micLastSequence + 1) >>> 0
      const result = await acquireMic()
      micAcquiring = false
      if (!micWanted || result.cancelled) return
      if (result.ok) return // micWatchTick promotes "recovering" to "live" once frames flow
      const { info, text } = describeMicError(result.error)
      log(text, "error", { toast: false })
      if (!info.retryable) {
        giveUpMic(text)
        return
      }
      // Still no device: keep the lost state so the next tick schedules the next (bounded) attempt.
      micWatchdog.start(Date.now())
      micWatchdog.trackEnded()
      renderMicCaptureState("ended")
    }, decision.delayMs)
  }

  // A device was plugged in or out, or the default input changed: if ours is gone, treat the
  // capture as ended now instead of waiting for the frame watchdog.
  async function checkMicDevices() {
    if (!micWanted || !mediaStream) return
    try {
      const devices = (await navigator.mediaDevices.enumerateDevices()).filter((device) => device.kind === "audioinput")
      const track = mediaStream.getAudioTracks()[0]
      const settings = track && track.getSettings ? track.getSettings() : {}
      const stillThere = devices.length > 0 && (!settings.deviceId || devices.some((device) => device.deviceId === settings.deviceId))
      log(t("log.micDeviceChanged"), "received", { toast: false })
      if (!stillThere) {
        micWatchdog.trackEnded()
        micWatchTick()
      }
    } catch (err) {
      log(t("log.micDeviceCheckFailed", { error: err && err.message ? err.message : String(err) }), "error", { toast: false })
    }
  }

  if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) {
    navigator.mediaDevices.addEventListener("devicechange", () => {
      if (!micWanted) return
      if (micDeviceChangeTimer !== null) clearTimeout(micDeviceChangeTimer)
      micDeviceChangeTimer = setTimeout(() => {
        micDeviceChangeTimer = null
        checkMicDevices()
      }, 500)
    })
  }

  async function startMic() {
    // Disable at once: a double click used to open two streams.
    if (micStartBtn.disabled) return
    micStartBtn.disabled = true
    setMicWanted(true)
    micGaveUp = false
    micRecovery.reset()
    micSequenceOffset = 0
    micLastSequence = -1
    renderMicCaptureState("starting")
    const result = await acquireMic(() => {
      // Send mic:start before the first audio frame so the backend ASR and calibration initialize in time.
      micRunning = true
      audioFrameSender.reset()
      serverMicMayBeRunning = sendJson(
        { id: crypto.randomUUID(), type: "mic:start", timestamp: Date.now(), payload: null },
        { reportDisconnected: false }
      )
    })
    if (!result.ok) {
      setMicWanted(false)
      micWatchdog.stop()
      renderMicCaptureState("idle")
      micStartBtn.disabled = false
      if (!result.cancelled) log(describeMicError(result.error).text, "error")
      return
    }

    micStartBtn.disabled = true
    micStopBtn.disabled = false
    startMicWatch()
    renderAudioTransportStatus()
    log(t("log.micStarted"), "sent")
  }

  // SF-06: the server could not start transcription for our mic:start. It is not running, so stop
  // showing "listening": release the capture and say why, until the operator presses Start again.
  async function handleMicStartFailed(payload) {
    const reason = payload && typeof payload.reason === "string" ? payload.reason : ""
    if (!micRunning) return // already stopped here (e.g. the operator pressed Stop meanwhile)
    log(t("mic.state.startFailed", { reason }), "error")
    await stopMic()
    renderMicCaptureState("startFailed", { reason })
  }

  async function stopMic() {
    setMicWanted(false)
    micRunning = false
    micGaveUp = false
    stopMicWatch()
    micWatchdog.stop()
    micRecovery.reset()
    releaseMic()
    if (sendJson(
      { id: crypto.randomUUID(), type: "mic:stop", timestamp: Date.now(), payload: null },
      { reportDisconnected: false }
    )) {
      serverMicMayBeRunning = false
    }

    micStartBtn.disabled = false
    micStopBtn.disabled = true
    renderMicCaptureState("idle")
    micCalibratingStatusEl.style.display = "none"
    resetMicLevel()
    audioFrameSender.reset()
    renderAudioTransportStatus()
    renderMicHealth(null)
    log(t("log.micStopped"), "sent")
  }

  // After the dashboard window crashed and was reloaded by the main process, the microphone is
  // gone with the old renderer. If the operator had it on, bring it back once the server link is
  // up (so exactly one mic:start is sent: startMic's own) and say plainly what happened; if that
  // fails, make the server agree the microphone is off.
  async function resumeMicAfterReload() {
    if (!micWantedAtLoad) return
    micWantedAtLoad = false
    log(t("mic.state.resumeAfterReload"), "received")
    for (let i = 0; i < 40 && !(ws && ws.readyState === 1); i++) {
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
    if (ws && ws.readyState === 1) await startMic()
    if (!micRunning) {
      sendJson({ id: crypto.randomUUID(), type: "mic:stop", timestamp: Date.now(), payload: null }, { reportDisconnected: false })
      log(t("mic.state.resumeNotRestored"), "error")
    }
  }

  const seenMainNoticeIds = new Set()
  const MAIN_NOTICE_TOAST_MAX_AGE_MS = 120000
  // Non-blocking notices from the main process (uncaught errors, crash recovery, failed service start).
  function handleMainNotice(notice) {
    if (!notice || typeof notice.code !== "string" || seenMainNoticeIds.has(notice.id)) return
    seenMainNoticeIds.add(notice.id)
    const text = t("notice.main." + notice.code, { detail: typeof notice.detail === "string" ? notice.detail : "" })
    const fresh = typeof notice.at === "number" && Date.now() - notice.at < MAIN_NOTICE_TOAST_MAX_AGE_MS
    log(text, notice.level === "info" ? "received" : "error", { toast: fresh })
  }

  if (window.churchOverlay.onMainNotice) window.churchOverlay.onMainNotice(handleMainNotice)
  if (window.churchOverlay.getMainNotices) {
    window.churchOverlay
      .getMainNotices()
      .then((notices) => {
        const list = Array.isArray(notices) ? notices : []
        list.forEach(handleMainNotice)
        if (list.some((notice) => notice && notice.resumeMic)) return resumeMicAfterReload()
      })
      .catch((err) => log(t("log.mainNoticesFailed", { error: err && err.message ? err.message : String(err) }), "error", { toast: false }))
  }

  micStartBtn.addEventListener("click", () => startMic())
  micStopBtn.addEventListener("click", () => stopMic())

  const LOG_QUIET_TYPES = new Set(["mic:health", "transcript:partial", "status:update", "verse:preview-result", "rundown:state", "bible:chapter-result", "bible:search-result", "verse:lookup-failed"])

  // One short, operator-readable detail for the Activity log (textContent only).
  function describeReceived(message) {
    const p = message.payload
    if (!p) return ""
    try {
      if ((message.type === "transcript:final" || message.type === "detector:near-miss") && typeof p.text === "string") {
        return p.text.length > 140 ? p.text.slice(0, 140) + "…" : p.text
      }
      if ((message.type === "verse:show" || message.type === "verse:pending") && p.reference) return formatDisplayedReference(p)
    } catch {
      // A malformed payload only loses its detail line.
    }
    return ""
  }

  function connect(port, token) {
    setStatus(t("status.connecting"), "disconnected")
    ws = new WebSocket("ws://127.0.0.1:" + port, [token])

    ws.addEventListener("open", () => {
      reconnectAttempts = 0
      setStatus(t("status.connectedOperator"), "connected")
      log(t("log.connected"), "received")
      if (micRunning) {
        serverMicMayBeRunning = sendJson({ id: crypto.randomUUID(), type: "mic:start", timestamp: Date.now(), payload: null })
      } else if (serverMicMayBeRunning) {
        serverMicMayBeRunning = !sendJson({ id: crypto.randomUUID(), type: "mic:stop", timestamp: Date.now(), payload: null })
      }
      renderAudioTransportStatus()
      notifyBridge({ type: "bridge:open" })
    })
    ws.addEventListener("close", () => {
      renderAudioTransportStatus()
      const delay = nextReconnectDelay()
      const delaySeconds = Math.round(delay / 1000)
      setStatus(t("status.disconnectedRetrying", { seconds: delaySeconds }), "disconnected")
      log(t("log.disconnectedRetrying", { seconds: delaySeconds }), "error", { toast: false })
      setTimeout(() => {
        // S-04: the token may have been rotated while this socket was gone
        // (our own dashboard "rotate" button revokes this very session).
        // Re-read the live values instead of retrying with the captured
        // ones, or a rotated-away token would be retried forever.
        window.churchOverlay
          .getOperatorConnectionInfo()
          .then((info) => connect(info.port, info.token))
          .catch(() => connect(port, token))
      }, delay)
    })
    ws.addEventListener("error", () => log(t("log.connectionError"), "error", { toast: false }))
    ws.addEventListener("message", (event) => {
      let message
      try {
        message = JSON.parse(event.data)
      } catch {
        return
      }
      notifyBridge(message)
      // message.type is a wire-protocol identifier (e.g. "verse:show"),
      // not user-facing text — it stays in English regardless of UI
      // language, same as any other protocol/technical identifier.
      // High-frequency telemetry would bury real events in the log.
      // status:update and verse:preview-result fire constantly / per keystroke and only
      // pushed real events (verses, transcripts) out of the log window.
      if (!LOG_QUIET_TYPES.has(message.type)) {
        const detail = describeReceived(message)
        log(detail ? t("log.receivedDetail", { type: message.type, detail }) : t("log.received", { type: message.type }), "received")
      }

      if (message.type === "verse:show" || message.type === "verse:pending") setBibleSourceDegraded(false)
      if (message.type === "verse:lookup-failed") {
        handleVerseLookupFailed(message.payload)
      } else if (message.type === "transcript:partial" || message.type === "transcript:final") {
        // ARCHITECTURE.md section 70: the operator needs to see what was
        // actually heard, continuously, to judge transcription accuracy
        // and latency — this field always reflects the raw ASR output,
        // never something else (like verse text) overwriting it.
        const text = message.payload && message.payload.text
        if (text) {
          transcriptEl.textContent = text
          // A new final sentence invalidates the previous translation until its own arrives.
          if (message.type === "transcript:final") {
            lastFinalTranscriptId = message.payload.id
            transcriptTranslationEl.hidden = true
          }
          // Language badge (EN/FR) so the operator sees which voice was heard,
          // e.g. an English preacher and a French interpreter. Hidden when unsure.
          const lang = message.payload.language
          transcriptLangEl.hidden = lang !== "en" && lang !== "fr"
          if (!transcriptLangEl.hidden) transcriptLangEl.textContent = lang.toUpperCase()
        }
      } else if (message.type === "verse:show") {
        showLiveVerse()
        const ref = message.payload && message.payload.reference
        onScreen.verse = ref ? formatDisplayedReference(message.payload) : "…"
        if (ref) {
          rememberRecentVerse(message.payload)
          lastShownReference = rangeReference(ref, message.payload.verseEnd)
        }
        renderTally()
      } else if (message.type === "verse:clear") {
        onScreen.verse = null
        renderTally()
      } else if (message.type === "announcement:show" || message.type === "announcement:clear") {
        onScreen.announcement = message.type === "announcement:show"
        renderTally()
      } else if (message.type === "canvas:show" || message.type === "canvas:clear") {
        onScreen.canvas = message.type === "canvas:show"
        renderTally()
      } else if (message.type === "mic:start-failed") {
        handleMicStartFailed(message.payload)
      } else if (message.type === "mic:health") {
        renderMicHealth(message.payload)
      } else if (message.type === "media:show") {
        mediaSound.apply(message.payload)
        activeCueId = message.payload.cue.id
        updateMediaGridState()
        updateNowPlayingBar(message.payload.cue, message.payload.playback)
        onScreen.media = message.payload.cue.title
        renderTally()
      } else if (message.type === "media:clear") {
        mediaSound.apply(null)
        activeCueId = null
        updateMediaGridState()
        updateNowPlayingBar(null, null)
        onScreen.media = null
        renderTally()
      } else if (message.type === "poster:show") {
        principalPosterCueId = message.payload.cue.id
        updateMediaGridState()
      } else if (message.type === "poster:clear") {
        principalPosterCueId = null
        updateMediaGridState()
      } else if (message.type === "rundown:state") {
        currentRundownState = message.payload
        renderRundownSceneList()
      } else if (message.type === "status:update") {
        handleStatusUpdate(message.payload)
      } else if (message.type === "translation:final") {
        // Display-only FR<->EN translation (optional Anthropic helper); ignore stale ones.
        const p = message.payload
        if (p && p.id === lastFinalTranscriptId && typeof p.text === "string") {
          transcriptTranslationEl.textContent = p.to.toUpperCase() + " · " + p.text
          transcriptTranslationEl.hidden = false
        }
      } else if (message.type === "verse:pending") {
        showPendingVerse(message.payload)
      } else if (message.type === "copilot:suggestions") {
        renderCopilotSuggestions(message.payload)
      } else if (message.type === "sermonNotes:update") {
        appendSermonNote(message.payload.notes)
      } else if (message.type === "verse:preview-result") {
        showPreviewResult(message.payload)
      } else if (message.type === "detector:near-miss") {
        showNearMiss(message.payload && message.payload.text, message.payload && message.payload.suggestions)
      }
    })
  }

  // ---- Recent verses (session-only quick recall) --------------------------
  // In-memory, this dashboard session only; the persistent cross-restart
  // record is the History view. Recalling sends an ordinary verse:override,
  // so the server validates and looks it up like a typed reference — this
  // never re-displays cached text on its own (AGENTS.md sections 14, 50).
  const MAX_RECENT_VERSES = 9
  const recentVersesEl = document.getElementById("recent-verses")
  let recentVerses = [] // [{ key, label, reference: { book, chapter, verse, verseEnd? } }], newest first (section 146: a range keeps its verseEnd)
  let renderedRecentVersesKey = null

  function rememberRecentVerse(verse) {
    const ref = verse.reference
    const reference = rangeReference(ref, verse.verseEnd)
    const key = referenceKey(reference)
    // The recent list names the verse itself, not the span it was read in (section 152).
    recentVerses = [{ key, label: formatDisplayedReference(Object.assign({}, verse, { readingRange: undefined })), reference }]
      .concat(recentVerses.filter((entry) => entry.key !== key))
      .slice(0, MAX_RECENT_VERSES)
  }

  function recallRecentVerse(index) {
    const entry = recentVerses[index]
    if (!entry) return
    sendJson({ id: crypto.randomUUID(), type: "verse:override", timestamp: Date.now(), payload: entry.reference })
    log(t("log.sentVerseOverride", { reference: JSON.stringify(entry.reference) }), "sent")
  }

  function renderRecentVerses() {
    if (!recentVersesEl) return
    const renderKey = recentVerses.map((entry) => entry.key + ":" + entry.label).join("|")
    if (renderKey !== renderedRecentVersesKey) {
      renderedRecentVersesKey = renderKey
      recentVersesEl.replaceChildren()
      if (recentVerses.length === 0) {
        const empty = document.createElement("span")
        empty.className = "recent-empty"
        empty.textContent = t("recent.empty")
        recentVersesEl.appendChild(empty)
        return
      }
      recentVerses.forEach((entry, index) => {
        const chip = document.createElement("button")
        chip.type = "button"
        chip.className = "recent-chip"
        chip.dataset.referenceKey = entry.key
        chip.title = t("recent.recallHint", { reference: entry.label, key: String(index + 1) })
        const num = document.createElement("span")
        num.className = "recent-chip-key"
        num.textContent = String(index + 1)
        const label = document.createElement("span")
        label.textContent = entry.label
        chip.append(num, label)
        chip.addEventListener("click", () => recallRecentVerse(index))
        recentVersesEl.appendChild(chip)
      })
    }

    for (const chip of recentVersesEl.querySelectorAll(".recent-chip")) {
      const isLive = recentVerses.find((entry) => entry.key === chip.dataset.referenceKey)?.label === onScreen.verse
      chip.classList.toggle("live", isLive)
      if (isLive) chip.setAttribute("aria-current", "true")
      else chip.removeAttribute("aria-current")
    }
  }

  window.addEventListener("churchoverlay:languagechange", () => {
    renderedRecentVersesKey = null
    renderRecentVerses()
  })

  // ---- Header clock and on-air timer ---------------------------------------
  // Section 168: French services read a 24-hour clock ("19:53:15"), not the
  // system's 12-hour "07:53:15 PM". Follows the interface language.
  function clockTime(date) {
    const french = window.i18n && window.i18n.getLanguage && window.i18n.getLanguage() === "fr"
    return date.toLocaleTimeString(french ? "fr-FR" : [], { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: french ? false : undefined })
  }
  const headerClockEl = document.getElementById("header-clock")
  const onAirTimerEl = document.getElementById("on-air-timer")
  function formatElapsed(ms) {
    const total = Math.max(0, Math.floor(ms / 1000))
    const minutes = Math.floor(total / 60)
    const seconds = total % 60
    return String(minutes).padStart(2, "0") + ":" + String(seconds).padStart(2, "0")
  }
  function renderClocks() {
    const now = new Date()
    headerClockEl.textContent = clockTime(now)
    onAirTimerEl.textContent = onAirSince === null ? "" : formatElapsed(now.getTime() - onAirSince)
  }
  setInterval(renderClocks, 1000)

  // ---- Keyboard shortcuts ---------------------------------------------------
  // Every shortcut triggers the same button/handler a click would, so no
  // shortcut is a second command path. Ctrl+M is avoided on purpose: the
  // default Electron menu binds it to Minimize.
  const shortcutsModalEl = document.getElementById("shortcuts-modal")
  const shortcutsBtn = document.getElementById("shortcuts-btn")
  const shortcutsCloseBtn = document.getElementById("shortcuts-close-btn")
  // "bible" is last so every existing Ctrl+1..6 shortcut keeps its meaning (it is Ctrl+7).
  const VIEW_ORDER = ["live", "rundown", "media", "overlay", "history", "settings", "bible"]

  function openShortcuts() {
    shortcutsModalEl.style.display = "flex"
    shortcutsCloseBtn.focus()
  }
  function closeShortcuts() {
    shortcutsModalEl.style.display = "none"
  }
  shortcutsBtn.addEventListener("click", openShortcuts)
  shortcutsCloseBtn.addEventListener("click", closeShortcuts)
  shortcutsModalEl.addEventListener("click", (event) => {
    if (event.target === shortcutsModalEl) closeShortcuts()
  })

  function isTypingTarget(el) {
    if (!el) return false
    const tag = el.tagName
    return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable
  }

  function anyModalOpen() {
    return Array.from(document.querySelectorAll(".modal-overlay")).some((el) => el.style.display !== "none")
  }

  // Modal accessibility, shared by every .modal-overlay: focus moves into the
  // dialog when it opens and returns to the opener when it closes, Tab stays
  // inside it, and Escape triggers its own cancel/close button (so each
  // dialog's own cleanup still runs).
  const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
  const modalOpeners = new WeakMap()
  function openModalEl() {
    return Array.from(document.querySelectorAll(".modal-overlay")).find((el) => el.style.display !== "none") || null
  }
  const modalObserver = new MutationObserver((records) => {
    for (const record of records) {
      const el = record.target
      const open = el.style.display !== "none"
      if (open && !modalOpeners.has(el)) {
        modalOpeners.set(el, document.activeElement)
        const first = el.querySelector("[autofocus], input, " + FOCUSABLE)
        if (first && !el.contains(document.activeElement)) first.focus()
      } else if (!open && modalOpeners.has(el)) {
        const opener = modalOpeners.get(el)
        modalOpeners.delete(el)
        if (opener && typeof opener.focus === "function" && document.contains(opener)) opener.focus()
      }
    }
  })
  document.querySelectorAll(".modal-overlay").forEach((el) => modalObserver.observe(el, { attributes: true, attributeFilter: ["style"] }))
  document.addEventListener(
    "keydown",
    (event) => {
      const modal = openModalEl()
      if (!modal) return
      if (event.key === "Escape") {
        const cancel = modal.querySelector('[id$="cancel-btn"], [id$="close-btn"]')
        if (cancel) {
          event.preventDefault()
          event.stopPropagation()
          cancel.click()
        }
      } else if (event.key === "Tab") {
        const items = Array.from(modal.querySelectorAll(FOCUSABLE)).filter((el) => el.offsetParent !== null)
        if (items.length === 0) return
        const firstItem = items[0]
        const lastItem = items[items.length - 1]
        if (event.shiftKey && document.activeElement === firstItem) {
          event.preventDefault()
          lastItem.focus()
        } else if (!event.shiftKey && (document.activeElement === lastItem || !modal.contains(document.activeElement))) {
          event.preventDefault()
          firstItem.focus()
        }
      }
    },
    true,
  )

  // ---- Command palette (Ctrl+Shift+P) -------------------------------------
  // Every action here just activates the control the operator could click, so
  // the palette can never do something the UI would not (same validation, same
  // disabled states). Matching ignores case and accents ("francais" finds
  // "français").
  const paletteModalEl = document.getElementById("palette-modal")
  const paletteInputEl = document.getElementById("palette-input")
  const paletteListEl = document.getElementById("palette-list")
  let paletteItems = []
  let paletteIndex = 0

  function foldText(text) {
    return String(text).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
  }

  function clickIf(el) {
    if (el && !el.disabled) el.click()
  }

  function buildPaletteActions() {
    const actions = []
    for (const view of VIEW_ORDER) {
      const label = document.querySelector("#nav-" + view + " span")
      actions.push({
        label: t("palette.goto", { view: label ? label.textContent.trim() : view }),
        hint: "Ctrl+" + (VIEW_ORDER.indexOf(view) + 1),
        run: () => showView(view),
      })
    }
    actions.push(
      { label: t("palette.micStart"), hint: "Ctrl+Shift+M", run: () => clickIf(micStartBtn) },
      { label: t("palette.micStop"), hint: "Ctrl+Shift+M", run: () => clickIf(micStopBtn) },
      { label: t("palette.clear"), hint: "Shift+Esc", run: () => clickIf(clearBtn) },
      { label: t("palette.nextScene"), hint: "PgDn", run: () => clickIf(rundownNextBtn) },
      { label: t("palette.prevScene"), hint: "PgUp", run: () => clickIf(rundownPrevBtn) },
      { label: t("palette.modeEnglish"), run: () => clickIf(displayModeToggleEl.querySelector('[data-mode="english"]')) },
      { label: t("palette.modeFrench"), run: () => clickIf(displayModeToggleEl.querySelector('[data-mode="french"]')) },
      { label: t("palette.modeBilingual"), run: () => clickIf(displayModeToggleEl.querySelector('[data-mode="bilingual"]')) },
      { label: t("palette.confirmAuto"), run: () => clickIf(verseConfirmationToggleEl.querySelector('[data-confirmation-mode="auto"]')) },
      { label: t("palette.confirmReview"), run: () => clickIf(verseConfirmationToggleEl.querySelector('[data-confirmation-mode="review"]')) },
      { label: t("palette.shortcuts"), hint: "?", run: () => openShortcuts() },
      { label: t("palette.voiceCommands"), run: () => clickIf(voiceCommandsBtn) },
    )
    return actions
  }

  function renderPalette() {
    const query = foldText(paletteInputEl.value.trim())
    const all = buildPaletteActions()
    paletteItems = query ? all.filter((a) => foldText(a.label).includes(query)) : all
    paletteIndex = Math.min(paletteIndex, Math.max(0, paletteItems.length - 1))
    paletteListEl.textContent = ""
    if (paletteItems.length === 0) {
      const empty = document.createElement("li")
      empty.className = "palette-empty"
      empty.textContent = t("palette.empty")
      paletteListEl.appendChild(empty)
      paletteInputEl.removeAttribute("aria-activedescendant")
      return
    }
    paletteItems.forEach((item, i) => {
      const li = document.createElement("li")
      li.id = "palette-item-" + i
      li.setAttribute("role", "option")
      li.setAttribute("aria-selected", String(i === paletteIndex))
      li.className = "palette-item" + (i === paletteIndex ? " active" : "")
      const text = document.createElement("span")
      text.textContent = item.label
      li.appendChild(text)
      if (item.hint) {
        const kbd = document.createElement("kbd")
        kbd.textContent = item.hint
        li.appendChild(kbd)
      }
      li.addEventListener("mousemove", () => {
        if (paletteIndex !== i) {
          paletteIndex = i
          renderPalette()
        }
      })
      li.addEventListener("click", () => runPaletteItem(i))
      paletteListEl.appendChild(li)
    })
    paletteInputEl.setAttribute("aria-activedescendant", "palette-item-" + paletteIndex)
    const active = document.getElementById("palette-item-" + paletteIndex)
    if (active && active.scrollIntoView) active.scrollIntoView({ block: "nearest" })
  }

  function openPalette() {
    paletteInputEl.value = ""
    paletteIndex = 0
    paletteModalEl.style.display = "flex"
    renderPalette()
    paletteInputEl.focus()
  }

  function closePalette() {
    paletteModalEl.style.display = "none"
  }

  function runPaletteItem(index) {
    const item = paletteItems[index]
    if (!item) return
    closePalette()
    // After the modal closes so focus restoration cannot steal focus from the action.
    setTimeout(item.run, 0)
  }

  paletteInputEl.addEventListener("input", () => {
    paletteIndex = 0
    renderPalette()
  })
  paletteInputEl.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault()
      if (paletteItems.length === 0) return
      const step = event.key === "ArrowDown" ? 1 : -1
      paletteIndex = (paletteIndex + step + paletteItems.length) % paletteItems.length
      renderPalette()
    } else if (event.key === "Enter") {
      event.preventDefault()
      runPaletteItem(paletteIndex)
    } else if (event.key === "Escape") {
      event.preventDefault()
      closePalette()
    }
  })
  paletteModalEl.addEventListener("click", (event) => {
    if (event.target === paletteModalEl) closePalette()
  })
  document.getElementById("palette-btn").addEventListener("click", openPalette)
  window.addEventListener("churchoverlay:languagechange", () => {
    if (paletteModalEl.style.display !== "none") renderPalette()
  })

  function focusReferenceInput() {
    showView("live")
    referenceInput.focus()
    referenceInput.select()
  }

  document.addEventListener("keydown", (event) => {
    if (appShellEl.style.display === "none") return
    const typing = isTypingTarget(event.target)
    const ctrl = event.ctrlKey || event.metaKey
    const key = event.key

    if (key === "Escape" && shortcutsModalEl.style.display !== "none") {
      event.preventDefault()
      closeShortcuts()
      return
    }
    if (anyModalOpen()) return
    const inRundownView = viewEls.rundown.classList.contains("active")

    if (ctrl && event.shiftKey && key.toLowerCase() === "p") {
      event.preventDefault()
      openPalette()
    } else if (ctrl && !event.shiftKey && key.toLowerCase() === "k") {
      event.preventDefault()
      focusReferenceInput()
    } else if (!typing && !ctrl && key === "/") {
      event.preventDefault()
      focusReferenceInput()
    } else if (ctrl && key === "Enter" && !typing && !event.repeat && versePendingBannerEl.style.display !== "none") {
      // A held key must not confirm twice.
      event.preventDefault()
      versePendingConfirmBtn.click()
    } else if (key === "Escape" && !event.shiftKey && versePendingBannerEl.style.display !== "none") {
      event.preventDefault()
      dismissPendingVerse()
    } else if (event.shiftKey && key === "Escape") {
      event.preventDefault()
      clearBtn.click()
    } else if (ctrl && event.shiftKey && key.toLowerCase() === "m") {
      event.preventDefault()
      if (!micStartBtn.disabled) micStartBtn.click()
      else if (!micStopBtn.disabled) micStopBtn.click()
    } else if (event.altKey && !ctrl && /^Digit[1-9]$/.test(event.code)) {
      event.preventDefault()
      recallRecentVerse(Number(event.code.slice(5)) - 1)
    } else if (event.altKey && !ctrl && !event.shiftKey && (key === "ArrowLeft" || key === "ArrowRight")) {
      event.preventDefault()
      if (!event.repeat) stepVerse(key === "ArrowRight" ? 1 : -1)
    } else if (ctrl && !event.shiftKey && !event.altKey && /^(Digit|Numpad)[1-7]$/.test(event.code)) {
      // event.code, not key: on a French AZERTY keyboard the digit row types
      // "&", "\u00e9", ... unless Shift is held, so key never matched there.
      event.preventDefault()
      showView(VIEW_ORDER[Number(event.code.slice(-1)) - 1])
    } else if (inRundownView && !typing && !ctrl && !event.altKey && (key === "PageDown" || key === "PageUp")) {
      // Presentation clickers send PageDown/PageUp. Only while the Rundown
      // view is showing: scrolling Settings or History with PageDown must
      // never put the next scene on the congregation screen.
      const btn = key === "PageDown" ? rundownNextBtn : rundownPrevBtn
      if (!btn.disabled) {
        event.preventDefault()
        btn.click()
      }
    } else if (!typing && key === "?") {
      event.preventDefault()
      openShortcuts()
    } else if (typing && key === "Escape" && event.target === referenceInput) {
      referenceInput.blur()
    }
  })

  // Live validity hint on the reference field, using the same parser the
  // Show button uses — the server remains the authority on whether it exists.
  const referenceFieldEl = document.getElementById("reference-field")
  referenceInput.addEventListener("input", () => {
    const value = referenceInput.value.trim()
    referenceFieldEl.classList.toggle("valid", value !== "" && parseReference(value) !== null)
    referenceFieldEl.classList.remove("invalid")
    schedulePreview(value)
  })

  // ---- Typed-reference preview (ARCHITECTURE.md section 131) --------------
  // Operator-only look-ahead: shows what the typed reference would display,
  // under the box, labelled "not on screen". It never touches the overlay;
  // the server answers through the same validation as a real verse.
  const PREVIEW_DEBOUNCE_MS = 250
  const previewEl = document.getElementById("reference-preview")
  const previewRefEl = document.getElementById("reference-preview-ref")
  const previewTextEl = document.getElementById("reference-preview-text")
  const previewActionsEl = document.getElementById("reference-preview-actions")
  const previewPrevBtn = document.getElementById("preview-prev-btn")
  const previewNextBtn = document.getElementById("preview-next-btn")
  const previewHighlightBtn = document.getElementById("preview-highlight-btn")
  const previewHighlightClearBtn = document.getElementById("preview-highlight-clear-btn")
  const previewProjectBtn = document.getElementById("preview-project-btn")
  const previewHighlightBadgeEl = document.getElementById("preview-highlight-badge")
  const navBookSelectEl = document.getElementById("nav-book-select")
  const navChapterInputEl = document.getElementById("nav-chapter-input")
  const navVerseInputEl = document.getElementById("nav-verse-input")
  const navStageBtn = document.getElementById("nav-stage-btn")
  let previewTimer = null
  let previewSeq = 0
  let previewNotFoundSeq = null
  let previewedVerse = null
  let previewHighlight = ""

  function populateBookNavigator() {
    const prev = navBookSelectEl.value || "john"
    const isFr = window.i18n.getLanguage() === "fr"
    navBookSelectEl.textContent = ""
    Object.keys(FRENCH_BOOK_NAMES).forEach((bookId) => {
      const opt = document.createElement("option")
      opt.value = bookId
      opt.textContent = isFr ? FRENCH_BOOK_NAMES[bookId] : capitalize(bookId)
      navBookSelectEl.appendChild(opt)
    })
    navBookSelectEl.value = FRENCH_BOOK_NAMES[prev] ? prev : "john"
  }
  populateBookNavigator()
  window.addEventListener("churchoverlay:languagechange", populateBookNavigator)

  function stageFromNavigator() {
    const book = navBookSelectEl.value
    const chapter = Math.max(1, parseInt(navChapterInputEl.value, 10) || 1)
    const verse = Math.max(1, parseInt(navVerseInputEl.value, 10) || 1)
    const displayBook = window.i18n.getLanguage() === "fr" ? (FRENCH_BOOK_NAMES[book] || capitalize(book)) : capitalize(book)
    referenceInput.value = displayBook + " " + chapter + ":" + verse
    document.getElementById("reference-field").classList.remove("invalid")
    schedulePreview(referenceInput.value)
  }
  navStageBtn.addEventListener("click", stageFromNavigator)
  navBookSelectEl.addEventListener("change", stageFromNavigator)
  navChapterInputEl.addEventListener("change", stageFromNavigator)
  navVerseInputEl.addEventListener("change", stageFromNavigator)

  function setPreviewHighlight(text) {
    previewHighlight = typeof text === "string" ? text.trim().slice(0, 200) : ""
    previewHighlightClearBtn.hidden = !previewHighlight
    previewHighlightBadgeEl.hidden = !previewHighlight
    previewHighlightBadgeEl.textContent = previewHighlight
      ? t("preview.highlightActive", { text: previewHighlight })
      : ""
  }

  // Format help in the preview slot (shown when Show is pressed on text that is not
  // "Book Chapter:Verse"); the next keystroke or answer replaces it.
  function showReferenceHint(message) {
    previewNotFoundSeq = null
    previewEl.classList.add("is-hint")
    previewEl.hidden = false
    previewRefEl.textContent = ""
    previewTextEl.textContent = message
  }

  function hidePreview() {
    previewNotFoundSeq = null
    previewedVerse = null
    setPreviewHighlight("")
    previewEl.classList.remove("is-hint")
    previewEl.hidden = true
    previewActionsEl.hidden = true
    previewRefEl.textContent = ""
    previewTextEl.textContent = ""
  }

  function schedulePreview(value) {
    clearTimeout(previewTimer)
    // Any newer keystroke invalidates answers still in flight.
    previewSeq += 1
    const reference = value === "" ? null : parseReference(value)
    if (!reference) {
      hidePreview()
      return
    }
    const seq = previewSeq
    previewTimer = setTimeout(() => {
      if (!ws || ws.readyState !== WebSocket.OPEN) return
      ws.send(JSON.stringify({ id: crypto.randomUUID(), type: "verse:preview", timestamp: Date.now(), payload: { seq, reference } }))
    }, PREVIEW_DEBOUNCE_MS)
  }

  function showPreviewResult(payload) {
    // Only the newest answer is shown.
    if (!payload || payload.seq !== previewSeq) return
    previewNotFoundSeq = !payload.verse && payload.reason === "not-found" ? payload.seq : null
    previewEl.classList.remove("is-hint")
    previewEl.hidden = false
    setPreviewHighlight("")
    if (payload.verse) {
      previewedVerse = payload.verse
      previewRefEl.textContent = formatDisplayedReference(payload.verse)
      previewTextEl.textContent = payload.verse.text
      previewActionsEl.hidden = false
      if (payload.verse.reference) {
        if (FRENCH_BOOK_NAMES[payload.verse.reference.book]) navBookSelectEl.value = payload.verse.reference.book
        navChapterInputEl.value = String(payload.verse.reference.chapter)
        navVerseInputEl.value = String(payload.verse.reference.verse)
      }
    } else {
      previewedVerse = null
      previewActionsEl.hidden = true
      previewRefEl.textContent = ""
      // "unavailable": the reference is valid but the Bible source did not answer.
      previewTextEl.textContent = t(payload.reason === "unavailable" ? "preview.unavailable" : "preview.notFound")
      // Keyboard-friendly: Tab to a candidate, Enter fills the box; the preview then
      // shows that verse and Enter shows it, all through the normal validation path.
      const suggestionsEl = document.createElement("div")
      suggestionsEl.className = "preview-suggestions"
      appendSuggestionButtons(suggestionsEl, payload.suggestions, (reference) => {
        referenceInput.value = reference.book + " " + reference.chapter + ":" + reference.verse
        referenceInput.dispatchEvent(new Event("input"))
        referenceInput.focus()
      })
      if (suggestionsEl.childElementCount > 0) previewTextEl.appendChild(suggestionsEl)
    }
  }

  function stepPreviewVerse(delta) {
    if (!previewedVerse || !previewedVerse.reference) return
    const r = previewedVerse.reference
    const nextVerse = r.verse + delta
    if (nextVerse < 1) return
    const displayBook = window.i18n.getLanguage() === "fr" ? (FRENCH_BOOK_NAMES[r.book] || capitalize(r.book)) : capitalize(r.book)
    referenceInput.value = displayBook + " " + r.chapter + ":" + nextVerse
    schedulePreview(referenceInput.value)
  }
  previewPrevBtn.addEventListener("click", () => stepPreviewVerse(-1))
  previewNextBtn.addEventListener("click", () => stepPreviewVerse(1))
  previewHighlightBtn.addEventListener("click", () => {
    if (!previewedVerse) return
    const sel = window.getSelection ? String(window.getSelection()).trim() : ""
    if (!sel || !previewedVerse.text.toLowerCase().includes(sel.toLowerCase())) {
      log(t("preview.selectTextFirst"), "error")
      return
    }
    setPreviewHighlight(sel)
  })
  previewHighlightClearBtn.addEventListener("click", () => setPreviewHighlight(""))
  previewProjectBtn.addEventListener("click", () => {
    if (!previewedVerse || !previewedVerse.reference) return
    const r = previewedVerse.reference
    const payload = previewHighlight
      ? { book: r.book, chapter: r.chapter, verse: r.verse, highlight: previewHighlight }
      : { book: r.book, chapter: r.chapter, verse: r.verse }
    sendJson({ id: crypto.randomUUID(), type: "verse:override", timestamp: Date.now(), payload })
    log(t("log.sentVerseOverride", { reference: JSON.stringify(payload) }), "sent")
    setPreviewHighlight("")
  })

  // Alt+Left / Alt+Right: one verse back/forward from the last verse shown.
  // An ordinary verse:override, so the server validates it; past the end of a
  // chapter nothing is shown (no rollover to the next chapter).
  // Section 146: lastShownReference carries the range end of a shown range,
  // and stepping FORWARD continues at the range's END (Alt+Right after
  // "Jean 3:16-18" shows 19, not 17 — the middle of the range the operator
  // already has on screen); stepping back always starts from the range's
  // FIRST verse.
  let lastShownReference = null
  function stepVerse(delta) {
    if (!lastShownReference) return
    const base = delta > 0 ? (lastShownReference.verseEnd ?? lastShownReference.verse) : lastShownReference.verse
    const verse = base + delta
    if (verse < 1) return
    const reference = { book: lastShownReference.book, chapter: lastShownReference.chapter, verse }
    sendJson({ id: crypto.randomUUID(), type: "verse:override", timestamp: Date.now(), payload: reference })
    log(t("log.sentVerseOverride", { reference: JSON.stringify(reference) }), "sent")
  }

  // renderTally() also re-renders the recent-verse chips, and re-applies the
  // tally texts that applyTranslations() would otherwise reset to "off air".
  window.addEventListener("churchoverlay:languagechange", () => renderTally())

  function showAppShell() {
    setupScreenEl.style.display = "none"
    appShellEl.style.display = "flex"
    let lastView = "live"
    try {
      lastView = localStorage.getItem("churchOverlay.activeView") || "live"
    } catch {
      // Private-window/blocked-storage: default to the Live view.
    }
    showView(lastView)
    // A separate IPC channel from the WS connection below — the media
    // library should populate as soon as the shell is usable, not wait on
    // (or reload every time on) the WS connection's own open/reconnect
    // cycle.
    loadMediaCues()
  }

  // ARCHITECTURE.md section 66, Phase 1: the sidebar app shell's own
  // screen switch — the exact same binary style.display toggle pattern
  // showAppShell()/showSetupScreen() already use, generalized from 2
  // named panels to N. Persisted to localStorage as a per-viewer
  // convenience only (which tab was open last) — never anything the main
  // process needs to know or restore on its behalf.
  function showView(viewName) {
    const target = viewEls[viewName] ? viewName : "live"
    for (const [name, el] of Object.entries(viewEls)) {
      el.classList.toggle("active", name === target)
    }
    sidebarEl.querySelectorAll(".sidebar-nav-item").forEach((button) => {
      const on = button.dataset.view === target
      button.classList.toggle("active", on)
      if (on) button.setAttribute("aria-current", "page")
      else button.removeAttribute("aria-current")
    })
    // Lazy views (Overlay, History) initialise from this, whichever way the
    // operator got here: sidebar, Ctrl+digit, or the view restored at launch.
    window.dispatchEvent(new CustomEvent("churchoverlay:viewchange", { detail: { view: target } }))
    try {
      localStorage.setItem("churchOverlay.activeView", target)
    } catch {
      // Private-window/blocked-storage: the view still switches correctly
      // this session, it just won't be remembered next launch.
    }
  }

  sidebarEl.querySelectorAll(".sidebar-nav-item").forEach((button) => {
    button.addEventListener("click", () => showView(button.dataset.view))
  })

  // ARCHITECTURE.md section 153/170: the Settings side navigation (jump
  // buttons and the "you are here" mark) lives in settings-nav.js.

  // ARCHITECTURE.md section 79: a persistent, cross-restart record of
  // every verse shown — this view answers "what have I shown across
  // every service, ever," aggregated client-side from the raw entries
  // main.ts hands back (the same thin-passthrough division of
  // responsibility list-media-cues already uses). Re-fetched every time
  // the view is opened, not cached, so it reflects verses shown since
  // the operator last looked.
  // Section 146: the reference payload for remembering/re-showing a verse,
  // carrying the range end when the shown verse IS a range ("Book C:V-E")
  // — recalling "Jean 3:16-18" must re-show the whole range, not silently
  // truncate it to verse 16.
  function rangeReference(ref, verseEnd) {
    return typeof verseEnd === "number" && verseEnd > ref.verse
      ? { book: ref.book, chapter: ref.chapter, verse: ref.verse, verseEnd }
      : { book: ref.book, chapter: ref.chapter, verse: ref.verse }
  }

  let historyRenderToken = 0

  function historyUiIsFrench() {
    return window.i18n && window.i18n.getLanguage && window.i18n.getLanguage() === "fr"
  }

  function historyLabel(reference, translation) {
    return historyModel.referenceLabel(reference, historyUiIsFrench() || historyModel.isFrenchTranslation(translation))
  }

  function historyDayLabel(dayKey) {
    const [y, m, d] = dayKey.split("-").map((n) => Number.parseInt(n, 10))
    try {
      return new Intl.DateTimeFormat(historyUiIsFrench() ? "fr-FR" : "en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(new Date(y, m - 1, d))
    } catch {
      return dayKey
    }
  }

  function historyTimeLabel(timestamp) {
    try {
      return new Intl.DateTimeFormat(historyUiIsFrench() ? "fr-FR" : "en-GB", { hour: "2-digit", minute: "2-digit" }).format(new Date(timestamp))
    } catch {
      return ""
    }
  }

  function historyVerseCount(count) {
    return count + " " + (count === 1 ? t("history.verseSingular") : t("history.versePlural"))
  }

  // Section 170: "Prepare" never puts anything on air. It fills the Live
  // search box and opens the preview, so the operator still presses Show.
  function prepareFromHistory(label) {
    showView("live")
    referenceInput.value = label
    schedulePreview(label)
    referenceInput.focus()
  }

  function historyKpi(label, value, hint) {
    const tile = document.createElement("div")
    tile.className = "history-kpi"
    const v = document.createElement("span")
    v.className = "history-kpi-value"
    v.textContent = value
    const l = document.createElement("span")
    l.className = "history-kpi-label"
    l.textContent = label
    tile.append(v, l)
    if (hint) {
      const h = document.createElement("span")
      h.className = "history-kpi-hint"
      h.textContent = hint
      tile.appendChild(h)
    }
    return tile
  }

  function renderHistoryView() {
    // A fast double open used to append every row twice when both fetches resolved.
    const token = ++historyRenderToken
    historySummaryEl.innerHTML = ""
    historySummaryEl.setAttribute("aria-busy", "true")
    historyMostShownEl.innerHTML = ""
    historyRecentServicesEl.innerHTML = ""
    // Loading placeholders, replaced as soon as the history arrives.
    for (let i = 0; i < 4; i++) {
      const placeholder = document.createElement("div")
      placeholder.className = "skeleton history-kpi-skeleton"
      placeholder.setAttribute("aria-hidden", "true")
      historySummaryEl.appendChild(placeholder)
    }
    for (const list of [historyMostShownEl, historyRecentServicesEl]) {
      for (let i = 0; i < 4; i++) {
        const placeholder = document.createElement("div")
        placeholder.className = "skeleton skeleton-row"
        placeholder.setAttribute("aria-hidden", "true")
        list.appendChild(placeholder)
      }
    }

    window.churchOverlay
      .getSessionHistory()
      .then((entries) => {
        if (token !== historyRenderToken) return
        historySummaryEl.removeAttribute("aria-busy")
        historySummaryEl.innerHTML = ""
        historyMostShownEl.innerHTML = ""
        historyRecentServicesEl.innerHTML = ""
        const summary = historyModel.summarizeHistory(entries)
        if (summary.total === 0) {
          const empty = document.createElement("p")
          empty.className = "history-empty history-empty-wide"
          empty.textContent = t("history.empty")
          historySummaryEl.appendChild(empty)
          for (const list of [historyMostShownEl, historyRecentServicesEl]) {
            const column = document.createElement("p")
            column.className = "history-empty"
            column.textContent = t("history.emptyColumn")
            list.appendChild(column)
          }
          return
        }

        const french = historyUiIsFrench()
        historySummaryEl.append(
          historyKpi(t("history.kpiVerses"), String(summary.total)),
          historyKpi(t("history.kpiServices"), String(summary.dayCount)),
          historyKpi(t("history.kpiBooks"), String(summary.bookCount)),
          historyKpi(
            t("history.kpiTopBook"),
            summary.topBook ? historyModel.bookLabel(summary.topBook.book, french) : "—",
            summary.topBook ? historyVerseCount(summary.topBook.count) : ""
          )
        )

        const highest = summary.topVerses.length > 0 ? summary.topVerses[0].count : 1
        summary.topVerses.forEach((verse, index) => {
          const label = historyLabel(verse.reference, verse.translation)
          const row = document.createElement("div")
          row.className = "history-verse"
          const rank = document.createElement("span")
          rank.className = "history-rank"
          rank.textContent = String(index + 1)
          const body = document.createElement("div")
          body.className = "history-verse-body"
          const ref = document.createElement("span")
          ref.className = "history-verse-ref"
          ref.textContent = label
          body.appendChild(ref)
          const text = historyModel.excerpt(verse.text, 96)
          if (text) {
            const quote = document.createElement("span")
            quote.className = "history-verse-text"
            quote.textContent = text
            body.appendChild(quote)
          }
          const bar = document.createElement("span")
          bar.className = "history-bar"
          bar.setAttribute("aria-hidden", "true")
          const fill = document.createElement("span")
          fill.style.width = Math.max(6, Math.round((verse.count / highest) * 100)) + "%"
          bar.appendChild(fill)
          body.appendChild(bar)
          const count = document.createElement("span")
          count.className = "history-count"
          count.textContent = "×" + verse.count
          const prepare = document.createElement("button")
          prepare.type = "button"
          prepare.className = "btn-secondary btn-small history-prepare"
          prepare.textContent = t("history.prepare")
          prepare.title = t("history.prepareHint")
          prepare.setAttribute("aria-label", t("history.prepareAria", { reference: label }))
          prepare.addEventListener("click", () => prepareFromHistory(label))
          row.append(rank, body, count, prepare)
          historyMostShownEl.appendChild(row)
        })

        summary.days.forEach((day, index) => {
          const details = document.createElement("details")
          details.className = "history-day"
          if (index === 0) details.open = true
          const head = document.createElement("summary")
          const date = document.createElement("span")
          date.className = "history-day-date"
          date.textContent = historyDayLabel(day.day)
          const count = document.createElement("span")
          count.className = "history-day-count"
          count.textContent = historyVerseCount(day.count)
          head.append(date, count)
          const list = document.createElement("ol")
          list.className = "history-day-list"
          for (const entry of day.entries) {
            const item = document.createElement("li")
            const time = document.createElement("time")
            time.dateTime = new Date(entry.timestamp).toISOString()
            time.textContent = historyTimeLabel(entry.timestamp)
            const ref = document.createElement("span")
            ref.textContent = historyLabel(entry.reference, entry.translation)
            item.append(time, ref)
            list.appendChild(item)
          }
          details.append(head, list)
          historyRecentServicesEl.appendChild(details)
        })
      })
      .catch((err) => {
        if (token !== historyRenderToken) return
        historySummaryEl.removeAttribute("aria-busy")
        historySummaryEl.innerHTML = ""
        historyMostShownEl.innerHTML = ""
        historyRecentServicesEl.innerHTML = ""
        log(t("log.historyLoadFailed", { error: err.message }), "error")
      })
  }

  window.addEventListener("churchoverlay:languagechange", () => {
    if (viewEls.history && viewEls.history.classList.contains("active")) renderHistoryView()
  })

  window.addEventListener("churchoverlay:viewchange", (event) => {
    if (event.detail.view === "history") renderHistoryView()
  })

  /** Audit B6: tells the operator when the settings file was restored/set aside or one key could not be read. */
  function renderConfigRecovery(list) {
    const banner = document.getElementById("config-recovery-banner")
    const text = document.getElementById("config-recovery-text")
    if (!banner || !text || !Array.isArray(list) || list.length === 0) return
    const KEY_NAMES = { groq: "Groq", deepgram: "Deepgram", anthropic: "Anthropic" }
    const messages = []
    if (list.includes("quarantined")) messages.push(t("config.recovered.quarantined"))
    else if (list.includes("bak")) messages.push(t("config.recovered.bak"))
    for (const entry of list) {
      if (typeof entry !== "string" || !entry.startsWith("key-unreadable:")) continue
      const name = KEY_NAMES[entry.slice("key-unreadable:".length)]
      if (name) messages.push(t("config.recovered.keyUnreadable", { name }))
    }
    if (messages.length === 0) return
    text.textContent = messages.join(" ")
    banner.style.display = "flex"
    const dismiss = document.getElementById("config-recovery-dismiss")
    if (dismiss) dismiss.onclick = () => { banner.style.display = "none" }
  }

  function showSetupScreen() {
    appShellEl.style.display = "none"
    setupScreenEl.style.display = "flex"
  }

  // ARCHITECTURE.md section 65.6: the phone remote's own panel — one of
  // three states (disabled / enabled with a link / enabled but no LAN
  // address was found), never all three at once.
  function renderRemotePanel(remoteUrl, enabled) {
    allowPhoneRemoteEnabled = Boolean(enabled)
    if (remoteUrl) {
      remoteDisabledEl.style.display = "none"
      remoteNoLanEl.style.display = "none"
      remoteEnabledEl.style.display = "block"
      remoteUrlInput.value = remoteUrl
    } else if (allowPhoneRemoteEnabled) {
      remoteDisabledEl.style.display = "none"
      remoteEnabledEl.style.display = "none"
      remoteNoLanEl.style.display = "block"
    } else {
      remoteEnabledEl.style.display = "none"
      remoteNoLanEl.style.display = "none"
      remoteDisabledEl.style.display = "block"
    }
    remoteToggleBtn.disabled = false
    remoteToggleBtn.textContent = t(allowPhoneRemoteEnabled ? "remote.disable" : "remote.enable")
  }

  // ARCHITECTURE.md section 65.6's amendment: unlike NDI/sermon-notes,
  // flipping this requires tearing down and rebuilding AppCore (the WS
  // server's listen host is fixed at construction), a real interruption —
  // so unlike those toggles, this one confirms with the operator first,
  // and warns specifically about the network-exposure consequence when
  // turning it ON (nothing new when turning it off).
  //
  // S-04 amendment: the FIRST activation replaces the generic confirm
  // with the explicit trusted-network warning, and its acknowledgment is
  // persisted (allowPhoneRemoteWarningAck) so it is never repeated —
  // while set-allow-phone-remote itself records the acknowledgment too,
  // so both entry points (setup checkbox, this toggle) converge.
  remoteToggleBtn.addEventListener("click", () => {
    const enabling = !allowPhoneRemoteEnabled
    const needsTrustWarning = enabling && !remoteWarningAcked
    if (needsTrustWarning && !window.confirm(t("remote.trustWarning"))) return
    if (!needsTrustWarning && !window.confirm(t(enabling ? "remote.confirmEnable" : "remote.confirmDisable"))) return
    remoteToggleBtn.disabled = true
    const proceed = () =>
      window.churchOverlay
        .setAllowPhoneRemote(enabling)
        .then((info) => {
          if (enabling) remoteWarningAcked = true
          renderRemotePanel(info.remoteUrl, info.allowPhoneRemote)
        })
        .catch((err) => {
          log(err.message, "error")
          remoteToggleBtn.disabled = false
        })
    if (needsTrustWarning) {
      // The acknowledgment is persisted first; a persist failure must not
      // block the enable itself (the main-process toggle records it too).
      window.churchOverlay
        .acknowledgeRemoteNetworkWarning()
        .then(() => {
          remoteWarningAcked = true
        })
        .catch(() => {})
        .then(proceed)
    } else {
      proceed()
    }
  })

  remoteCopyBtn.addEventListener("click", () => {
    navigator.clipboard
      .writeText(remoteUrlInput.value)
      .then(() => log(t("log.remoteLinkCopied"), "sent", { toast: true }))
      .catch((err) => log(t("log.importFailed", { error: err.message }), "error"))
  })

  // A production audit found this URL was previously never surfaced
  // anywhere for the operator to paste into OBS's own Browser Source.
  function renderObsPanel(overlayUrl) {
    if (overlayUrl) obsUrlInput.value = overlayUrl
  }

  // S-04: age of each token, with a visual alert past 7 days. An absent
  // timestamp (config predating rotation support) renders nothing rather
  // than guessing an age from nothing.
  function renderTokenAge(el, generatedAt) {
    if (!el) return
    if (!generatedAt) {
      el.textContent = ""
      el.classList.remove("token-age-stale")
      return
    }
    const generated = new Date(generatedAt).getTime()
    const days = Math.floor((Date.now() - generated) / 86400000)
    if (!Number.isFinite(days) || days < 0) {
      el.textContent = ""
      el.classList.remove("token-age-stale")
      return
    }
    el.textContent = t(days > 7 ? "remote.tokenAgeStale" : "remote.tokenAge", { days })
    el.classList.toggle("token-age-stale", days > 7)
  }

  function renderTokenAges(info) {
    renderTokenAge(obsTokenAgeEl, info && info.viewerTokenGeneratedAt)
    renderTokenAge(remoteTokenAgeEl, info && info.operatorTokenGeneratedAt)
  }

  // S-04: rotate-and-revoke straight from the dashboard. The confirm
  // spells out the consequence — every link already handed out for that
  // token stops working immediately; the panel then shows the new ones.
  function rotateToken(kind, btn) {
    if (!window.confirm(t(kind === "operator" ? "remote.rotateConfirm" : "obs.rotateConfirm"))) return
    btn.disabled = true
    window.churchOverlay
      .rotateToken(kind)
      .then((info) => {
        renderObsPanel(info.overlayUrl)
        renderOverlayPreview(info.overlayUrl)
        renderRemotePanel(info.remoteUrl, info.allowPhoneRemote)
        renderTokenAges(info)
        log(t(kind === "operator" ? "log.remoteTokenRotated" : "log.viewerTokenRotated"), "sent", { toast: true })
      })
      .catch((err) => log(err.message, "error"))
      .finally(() => {
        btn.disabled = false
      })
  }

  obsRotateBtn.addEventListener("click", () => rotateToken("viewer", obsRotateBtn))
  remoteRotateBtn.addEventListener("click", () => rotateToken("operator", remoteRotateBtn))

  // Derives mediaOrigin from the same overlayUrl the OBS panel and the
  // embedded preview iframe already use — one real, known-good origin,
  // not a second guess at the static server's port.
  function setMediaOrigin(overlayUrl) {
    if (!overlayUrl) return
    mediaOrigin = new URL(overlayUrl).origin
    renderMediaGrid()
  }

  // ARCHITECTURE.md section 69: points the embedded Live-view preview at
  // the same overlay URL the OBS panel above shows — the app's own
  // former standalone preview window is gone, combined into this one
  // iframe instead. Setting src only once (skipping a redundant
  // reassignment on every status poll) avoids reloading — and briefly
  // blanking — the live preview's own independent WS connection.
  //
  // The preview is a SECOND copy of the overlay page running beside the real
  // one (OBS / the audience window). If it also played the cue's audio, every
  // video/song would sound twice a few ms apart: an echo, and worse when the
  // same laptop feeds the mixer and listens to it. `muted=1` keeps the
  // preview silent; only the real output plays sound.
  function renderOverlayPreview(overlayUrl) {
    if (!overlayUrl) return
    const previewUrl = new URL(overlayUrl)
    previewUrl.searchParams.set("muted", "1")
    if (overlayPreviewFrameEl.src !== previewUrl.href) {
      overlayPreviewFrameEl.src = previewUrl.href
    }
  }

  obsCopyBtn.addEventListener("click", () => {
    navigator.clipboard
      .writeText(obsUrlInput.value)
      .then(() => log(t("log.obsLinkCopied"), "sent", { toast: true }))
      .catch((err) => log(t("log.importFailed", { error: err.message }), "error"))
  })

  // ARCHITECTURE.md section 65.8: post-service content export — a
  // plain-text transcript plus one quote-card PNG per shown verse, saved
  // to an operator-chosen folder.
  exportSessionBtn.addEventListener("click", () => {
    exportSessionBtn.disabled = true
    exportSessionBtn.textContent = t("session.exporting")
    window.churchOverlay
      .exportSession()
      .then((result) => {
        if (result.canceled) return
        if (result.error) {
          log(result.error, "error")
        } else {
          log(t("log.sessionExported", { count: result.count, targetDir: result.targetDir }), "received", { toast: true })
        }
      })
      .catch((err) => log(t("log.importFailed", { error: err.message }), "error"))
      .finally(() => {
        exportSessionBtn.disabled = false
        exportSessionBtn.textContent = t("session.exportButton")
      })
  })

  exportRehearsalBtn.addEventListener("click", () => {
    exportRehearsalBtn.disabled = true
    exportRehearsalBtn.textContent = t("session.exporting")
    window.churchOverlay
      .exportRehearsal()
      .then((result) => {
        if (result.canceled) return
        if (result.error) {
          log(result.error, "error")
        } else {
          log(t("log.rehearsalExported", { count: result.count, targetDir: result.targetDir }), "received", { toast: true })
        }
      })
      .catch((err) => log(t("log.importFailed", { error: err.message }), "error"))
      .finally(() => {
        exportRehearsalBtn.disabled = false
        exportRehearsalBtn.textContent = t("session.exportRehearsalButton")
      })
  })

  exportDiagnosticsBtn.addEventListener("click", () => {
    exportDiagnosticsBtn.disabled = true
    window.churchOverlay
      .exportDiagnostics()
      .then((result) => {
        if (!result.canceled) log(t("log.diagnosticsExported", { path: result.path }), "received", { toast: true })
      })
      .catch((err) => log(err.message, "error"))
      .finally(() => {
        exportDiagnosticsBtn.disabled = false
      })
  })

  const openLogsBtn = document.getElementById("open-logs-btn")
  if (openLogsBtn) {
    openLogsBtn.addEventListener("click", () => {
      openLogsBtn.disabled = true
      window.churchOverlay
        .openLogsFolder()
        .then((result) => {
          if (result && !result.ok) log(t("log.logsOpenFailed", { path: result.path, error: result.error }), "error")
        })
        .catch((err) => log(t("log.logsOpenFailed", { path: "", error: err.message }), "error"))
        .finally(() => {
          openLogsBtn.disabled = false
        })
    })
  }

  if (exportTranscriptBtn) {
    exportTranscriptBtn.addEventListener("click", () => {
      exportTranscriptBtn.disabled = true
      exportTranscriptBtn.textContent = t("session.exporting")
      window.churchOverlay
        ?.exportSessionTranscript?.()
        .then((result) => {
          if (!result || result.canceled) return
          if (result.error) {
            log(result.error, "error")
          } else {
            log(t("log.transcriptExported", { path: result.path }), "received", { toast: true })
          }
        })
        .catch((err) => log(t("log.importFailed", { error: err.message }), "error"))
        .finally(() => {
          exportTranscriptBtn.disabled = false
          exportTranscriptBtn.textContent = t("session.exportTranscriptButton")
        })
    })
  }
  // ARCHITECTURE.md section 93: a strictly one-shot, operator-triggered
  // digest — reads the already-rendered sermon-notes feed text directly
  // (oldest first, since the feed itself prepends newest-first) rather
  // than keeping a second parallel buffer of the same content.
  function collectSermonNotesText() {
    return [...sermonNotesFeedEl.querySelectorAll(".sermon-notes-text")]
      .reverse()
      .map((el) => el.textContent)
      .join("\n")
  }

  const serviceSummaryPanelEl = document.getElementById("service-summary-panel")
  const serviceSummaryModeToggleEl = document.getElementById("service-summary-mode-toggle")
  const serviceSummaryEditorEl = document.getElementById("service-summary-editor")
  const exportServiceSummaryPdfBtn = document.getElementById("export-service-summary-pdf-btn")

  wireOptionGroup(serviceSummaryModeToggleEl, "summaryMode", (mode) => {
    const editing = mode === "edit"
    if (editing) {
      serviceSummaryEditorEl.value = serviceSummaryResultEl.textContent || ""
    } else {
      serviceSummaryResultEl.textContent = serviceSummaryEditorEl.value
    }
    serviceSummaryResultEl.style.display = editing ? "none" : "block"
    serviceSummaryEditorEl.style.display = editing ? "block" : "none"
  })

  serviceSummaryEditorEl.addEventListener("input", () => {
    serviceSummaryResultEl.textContent = serviceSummaryEditorEl.value
  })

  generateServiceSummaryBtn.addEventListener("click", () => {
    generateServiceSummaryBtn.disabled = true
    generateServiceSummaryBtn.textContent = t("serviceSummary.generating")
    serviceSummaryPanelEl.style.display = "none"
    window.churchOverlay
      .generateServiceSummary(collectSermonNotesText())
      .then((result) => {
        if (result.error) {
          log(t("serviceSummary.error", { error: result.error }), "error")
          return
        }
        serviceSummaryResultEl.textContent = result.summary
        serviceSummaryEditorEl.value = result.summary
        serviceSummaryResultEl.style.display = "block"
        serviceSummaryEditorEl.style.display = "none"
        setActiveOption(serviceSummaryModeToggleEl, "summaryMode", "preview")
        serviceSummaryPanelEl.style.display = "block"
        if (result.offline) log(t("serviceSummary.offlineReady"), "sent", { toast: true })
      })
      .catch((err) => log(t("serviceSummary.error", { error: err.message }), "error"))
      .finally(() => {
        generateServiceSummaryBtn.disabled = false
        generateServiceSummaryBtn.textContent = t("serviceSummary.button")
      })
  })

  // Section 169: the sheet goes to the clipboard as plain text, ready for WhatsApp.
  const copyServiceSummaryBtn = document.getElementById("copy-service-summary-btn")
  copyServiceSummaryBtn.addEventListener("click", () => {
    const text = (serviceSummaryEditorEl.style.display !== "none"
      ? serviceSummaryEditorEl.value
      : serviceSummaryResultEl.textContent || "").trim()
    if (!text) return
    navigator.clipboard
      .writeText(text)
      .then(() => log(t("serviceSummary.copied"), "sent", { toast: true }))
      .catch((err) => log(err.message, "error"))
  })

  exportServiceSummaryPdfBtn.addEventListener("click", () => {
    const text = (serviceSummaryEditorEl.style.display !== "none"
      ? serviceSummaryEditorEl.value
      : serviceSummaryResultEl.textContent || "").trim()
    if (!text) return
    exportServiceSummaryPdfBtn.disabled = true
    window.churchOverlay
      .exportServiceSummaryPdf(text)
      .then((result) => {
        if (!result || result.canceled) return
        if (result.error) {
          log(result.error, "error")
          return
        }
        log(t("serviceSummary.pdfExported", { path: result.path }), "sent", { toast: true })
      })
      .catch((err) => log(err.message, "error"))
      .finally(() => {
        exportServiceSummaryPdfBtn.disabled = false
      })
  })

  // ARCHITECTURE.md section 126: recap (FR + EN), AI-selected quote cards, notes export. All AI text
  // goes through textContent; the export itself is a main-process folder dialog.
  const generateServiceExtrasBtn = document.getElementById("generate-service-extras-btn")
  const serviceExtrasResultEl = document.getElementById("service-extras-result")
  const serviceExtrasFrEl = document.getElementById("service-extras-fr")
  const serviceExtrasEnEl = document.getElementById("service-extras-en")
  const serviceExtrasCardsEl = document.getElementById("service-extras-cards")
  const exportServiceExtrasBtn = document.getElementById("export-service-extras-btn")

  function renderServiceExtras(extras) {
    serviceExtrasFrEl.textContent = extras.recap.fr
    serviceExtrasEnEl.textContent = extras.recap.en
    serviceExtrasCardsEl.textContent = ""
    if (extras.cards.length === 0) {
      const li = document.createElement("li")
      li.textContent = t("serviceExtras.noCards")
      serviceExtrasCardsEl.appendChild(li)
    }
    extras.cards.forEach((card) => {
      const li = document.createElement("li")
      li.textContent = (card.kind === "note" ? t("serviceExtras.noteLabel") : card.label) + ": " + card.text
      serviceExtrasCardsEl.appendChild(li)
    })
    serviceExtrasResultEl.style.display = "block"
  }

  generateServiceExtrasBtn.addEventListener("click", () => {
    generateServiceExtrasBtn.disabled = true
    generateServiceExtrasBtn.textContent = t("serviceExtras.generating")
    serviceExtrasResultEl.style.display = "none"
    window.churchOverlay
      .generateServiceExtras(collectSermonNotesText())
      .then((result) => {
        if (result.error) {
          log(t("serviceExtras.error", { error: result.error }), "error")
          return
        }
        renderServiceExtras(result.extras)
      })
      .catch((err) => log(t("serviceExtras.error", { error: err.message }), "error"))
      .finally(() => {
        generateServiceExtrasBtn.disabled = false
        generateServiceExtrasBtn.textContent = t("serviceExtras.button")
      })
  })

  exportServiceExtrasBtn.addEventListener("click", () => {
    exportServiceExtrasBtn.disabled = true
    window.churchOverlay
      .exportServiceExtras()
      .then((result) => {
        if (result.canceled) return
        if (result.error) {
          log(t("serviceExtras.exportFailed", { error: result.error }), "error")
          return
        }
        log(t("serviceExtras.exported", { count: result.count, dir: result.targetDir }), "sent", { toast: true })
      })
      .catch((err) => log(t("serviceExtras.exportFailed", { error: err.message }), "error"))
      .finally(() => {
        exportServiceExtrasBtn.disabled = false
      })
  })

  function setSetupError(text) {
    setupErrorEl.textContent = text
    setupErrorEl.style.display = text ? "block" : "none"
  }

  // ARCHITECTURE.md section 63.2/63.5: option-list groups (setup screen)
  // and segmented toggles (header) share the same "one active choice
  // among siblings" behavior — a single small helper wires both.
  function wireOptionGroup(groupEl, datasetKey, onSelect) {
    groupEl.querySelectorAll("button").forEach((button) => {
      button.addEventListener("click", () => {
        groupEl.querySelectorAll("button").forEach((b) => {
          b.classList.remove("active")
          b.setAttribute("aria-pressed", "false")
        })
        button.classList.add("active")
        button.setAttribute("aria-pressed", "true")
        onSelect(button.dataset[datasetKey])
      })
    })
  }

  wireOptionGroup(setupDisplayModeEl, "mode", (mode) => {
    setupSelectedMode = mode
  })
  wireOptionGroup(setupUiLanguageEl, "lang", (lang) => {
    setupSelectedUiLanguage = lang
    window.i18n.setLanguage(lang) // live preview on the setup screen itself
  })

  wireOptionGroup(displayModeToggleEl, "mode", (mode) => {
    window.churchOverlay.setDisplayMode(mode).catch((err) => log(t("log.importFailed", { error: err.message }), "error"))
  })
  wireOptionGroup(uiLanguageToggleEl, "lang", (lang) => {
    window.i18n.setLanguage(lang)
    renderNdiStatus(currentNdiStatus)
    renderHallScreenStatus(currentHallScreenStatus)
    renderObsControlStatus(currentObsStatus)
    window.churchOverlay.setUiLanguage(lang).catch(() => {})
  })
  wireOptionGroup(verseConfirmationToggleEl, "confirmationMode", (mode) => {
    window.churchOverlay
      .setVerseConfirmationMode(mode)
      .catch((err) => log(t("log.importFailed", { error: err.message }), "error"))
  })
  wireOptionGroup(sermonNotesToggleEl, "notesEnabled", (value) => {
    window.churchOverlay
      .setEnableSermonNotes(value === "on")
      .catch((err) => log(t("log.importFailed", { error: err.message }), "error"))
  })
  aiFeatureToggleEls.forEach((groupEl) => {
    wireOptionGroup(groupEl, "aiEnabled", (value) => {
      if (groupEl.dataset.aiFeature === "sermonCopilot") setCopilotFeatureOn(value === "on")
      window.churchOverlay
        .setAiFeature(groupEl.dataset.aiFeature, value === "on")
        .then((result) => {
          if (result && result.persisted === false) log(t("ai.toggleNotSaved"), "error")
        })
        .catch((err) => log(t("ai.toggleFailed", { error: err.message }), "error"))
    })
  })
  // ARCHITECTURE.md section 82: a pure WS round trip like poster:set
  // above — this is a viewer-facing broadcast setting, not a
  // ConfigStore/IPC concern in itself (persistence happens on the main
  // process side via onVerseLayoutChanged, triggered by this same
  // layout:set command).
  wireOptionGroup(verseLayoutToggleEl, "layout", (layout) => {
    sendJson({ id: crypto.randomUUID(), type: "layout:set", timestamp: Date.now(), payload: { layout } })
    log(t("log.sentLayoutSet", { layout }), "sent")
  })
  wireOptionGroup(frenchTranslationToggleEl, "translation", (translation) => {
    window.churchOverlay
      .setFrenchTranslation(translation)
      .catch((err) => log(t("log.importFailed", { error: err.message }), "error"))
  })

  const customBibleApiInput = document.getElementById("custom-bible-api-url")
  const customBibleApiApplyBtn = document.getElementById("custom-bible-api-apply-btn")
  const customBibleApiStatus = document.getElementById("custom-bible-api-status")

  if (window.churchOverlay && window.churchOverlay.getCustomBibleApiUrl && customBibleApiInput) {
    window.churchOverlay
      .getCustomBibleApiUrl()
      .then((url) => {
        if (url) customBibleApiInput.value = url
      })
      .catch(() => {})
  }

  if (customBibleApiApplyBtn && customBibleApiInput) {
    customBibleApiApplyBtn.addEventListener("click", () => {
      const url = customBibleApiInput.value.trim()
      if (url !== "" && !url.startsWith("https://")) {
        if (customBibleApiStatus) {
          customBibleApiStatus.textContent = t("bibleApi.invalidUrl")
          customBibleApiStatus.style.color = "var(--color-danger, #ef4444)"
        }
        return
      }
      customBibleApiApplyBtn.disabled = true
      window.churchOverlay
        ?.setCustomBibleApiUrl?.(url)
        .then(() => {
          if (customBibleApiStatus) {
            customBibleApiStatus.textContent = t("bibleApi.saved")
            customBibleApiStatus.style.color = "var(--color-success, #22c55e)"
          }
        })
        .catch((err) => {
          if (customBibleApiStatus) {
            customBibleApiStatus.textContent = err.message
            customBibleApiStatus.style.color = "var(--color-danger, #ef4444)"
          }
        })
        .finally(() => {
          customBibleApiApplyBtn.disabled = false
        })
    })
  }
  posterDurationApplyBtn.addEventListener("click", () => {
    const raw = posterDurationInputEl.value.trim()
    const minutes = raw === "" ? null : Number(raw)
    const durationMs = minutes === null || !Number.isFinite(minutes) || minutes <= 0 ? null : minutes * 60000
    sendJson({
      id: crypto.randomUUID(),
      type: "poster:set-duration",
      timestamp: Date.now(),
      payload: { durationMs },
    })
    log(t("log.sentPosterDuration", { minutes: durationMs === null ? t("verseLayout.posterDurationManual") : String(minutes) }), "sent")
  })

  function setActiveOption(groupEl, datasetKey, value) {
    groupEl.querySelectorAll("button").forEach((button) => {
      const on = button.dataset[datasetKey] === value
      button.classList.toggle("active", on)
      button.setAttribute("aria-pressed", String(on))
    })
  }

  setupAccentColorResetBtn.addEventListener("click", () => {
    setupAccentColorEl.value = DEFAULT_ACCENT_COLOR
  })

  // Section 166: true when the startup status reports an installed offline engine.
  let setupOfflineEngineReady = false
  function renderSetupOfflineEngine(ready) {
    setupOfflineEngineReady = ready === true
    document.getElementById("setup-offline-ready").style.display = setupOfflineEngineReady ? "flex" : "none"
    document.getElementById("setup-keys-optional").style.display = setupOfflineEngineReady ? "block" : "none"
    const descriptionEl = document.getElementById("setup-description")
    descriptionEl.dataset.i18n = setupOfflineEngineReady ? "setup.descriptionOffline" : "setup.description"
    descriptionEl.textContent = t(descriptionEl.dataset.i18n)
    setupSaveBtn.dataset.i18n = setupOfflineEngineReady ? "setup.startButton" : "setup.saveButton"
    setupSaveBtn.textContent = t(setupSaveBtn.dataset.i18n)
  }

  setupSaveBtn.addEventListener("click", () => {
    const apiKey = setupKeyInput.value.trim()
    const deepgramApiKey = setupDeepgramKeyInput.value.trim()
    if (!apiKey && !deepgramApiKey && !setupOfflineEngineReady) {
      setSetupError(t("setup.enterKeyError"))
      return
    }
    setSetupError("")
    setupSaveBtn.disabled = true
    setupSaveBtn.textContent = t("setup.saving")

    window.churchOverlay
      .completeSetup(
        apiKey,
        deepgramApiKey,
        setupSelectedMode,
        setupSelectedUiLanguage,
        setupAllowPhoneRemoteEl.checked,
        setupAudioProfileEl.value,
        setupOrganizationNameEl.value.trim(),
        setupAccentColorEl.value,
        setupAnthropicKeyInput.value.trim()
      )
      .then((info) => {
        setActiveOption(displayModeToggleEl, "mode", setupSelectedMode)
        setActiveOption(uiLanguageToggleEl, "lang", setupSelectedUiLanguage)
        setActiveOption(verseConfirmationToggleEl, "confirmationMode", info.verseConfirmationMode || "auto")
        setActiveOption(sermonNotesToggleEl, "notesEnabled", info.enableSermonNotes ? "on" : "off")
        setActiveOption(verseLayoutToggleEl, "layout", info.verseLayout || "fullscreen")
        setActiveOption(frenchTranslationToggleEl, "translation", info.frenchTranslation || "ls1910")
        renderRemotePanel(info.remoteUrl, info.allowPhoneRemote)
        // complete-setup persists the acknowledgment whenever it enables
        // the exposure (S-04), so this session starts in the same state.
        remoteWarningAcked = Boolean(info.allowPhoneRemote)
        renderObsPanel(info.overlayUrl)
        renderOverlayPreview(info.overlayUrl)
        setMediaOrigin(info.overlayUrl)
        renderNdiStatus(info.ndi)
        applyBranding(info.organizationName, info.accentColor)
        renderTally()
        renderMicHealth(null)
        window.churchOverlay.getStartupStatus().then((status) => {
          renderAsrStatus(status.asr)
          renderAiFeatures(status.aiFeatures)
        }).catch(() => {})
        showAppShell()
        connect(info.port, info.token)
      })
      .catch((err) => {
        setSetupError(err.message)
        setupSaveBtn.disabled = false
        setupSaveBtn.textContent = t(setupSaveBtn.dataset.i18n || "setup.saveButton")
      })
  })

  // ─── Section 142: Production Hardening & Competitor-Inspired Controls ─────────
  const bibleKeywordInput = document.getElementById("bible-keyword-input")
  const bibleKeywordBtn = document.getElementById("bible-keyword-btn")
  const bibleKeywordResults = document.getElementById("bible-keyword-results")
  const remoteQrBtn = document.getElementById("remote-qr-btn")
  const remoteQrBox = document.getElementById("remote-qr-box")
  const readingModeToggle = document.getElementById("reading-mode-toggle")
  const readingModeAutoShowToggle = document.getElementById("reading-mode-autoshow-toggle")
  const offlineVectorToggle = document.getElementById("offline-vector-toggle")
  const churchGlossaryInput = document.getElementById("church-glossary-input")
  const churchGlossarySaveBtn = document.getElementById("church-glossary-save-btn")
  const churchGlossaryStatus = document.getElementById("church-glossary-status")
  const customBibleImportBtn = document.getElementById("custom-bible-import-btn")
  const customBibleList = document.getElementById("custom-bible-list")
  const customBibleStatus = document.getElementById("custom-bible-status")
  const extCtrlEnabledEl = document.getElementById("ext-ctrl-enabled")
  const extCtrlOscPortEl = document.getElementById("ext-ctrl-osc-port")
  const extCtrlHttpPortEl = document.getElementById("ext-ctrl-http-port")
  const extCtrlSaveBtn = document.getElementById("ext-ctrl-save-btn")
  const extCtrlStatusEl = document.getElementById("ext-ctrl-status")
  const healthCheckBtn = document.getElementById("health-check-btn")
  const healthCheckResults = document.getElementById("health-check-results")
  const exportLogsBtn = document.getElementById("export-logs-btn")
  const checkUpdatesBtn = document.getElementById("check-updates-btn")
  const updateStatusEl = document.getElementById("update-status")

  function renderExternalControlStatus(info) {
    if (!info) return
    if (extCtrlEnabledEl) extCtrlEnabledEl.checked = Boolean(info.enabled)
    if (extCtrlOscPortEl && info.oscPort) extCtrlOscPortEl.value = String(info.oscPort)
    if (extCtrlHttpPortEl && info.httpPort) extCtrlHttpPortEl.value = String(info.httpPort)
    if (extCtrlStatusEl) {
      extCtrlStatusEl.textContent = info.enabled && info.listening
        ? t("pro.extCtrlActive", { oscPort: info.oscPort, httpPort: info.httpPort })
        : t("pro.extCtrlDisabled")
    }
  }

  function syncProControlsFromStatus(status) {
    if (readingModeToggle) readingModeToggle.checked = Boolean(status.readingModeEnabled)
    if (readingModeAutoShowToggle) readingModeAutoShowToggle.checked = Boolean(status.readingModeAutoShow)
    if (offlineVectorToggle) offlineVectorToggle.checked = Boolean(status.offlineVectorEnabled)
    if (churchGlossaryInput && Array.isArray(status.churchGlossary)) {
      churchGlossaryInput.value = status.churchGlossary.join(", ")
    }
    if (status.externalControl) renderExternalControlStatus(status.externalControl)
  }

  async function runKeywordSearch() {
    if (!bibleKeywordInput || !bibleKeywordResults || !window.churchOverlay.searchBibleKeywords) return
    const query = bibleKeywordInput.value.trim()
    if (!query) {
      bibleKeywordResults.hidden = true
      bibleKeywordResults.replaceChildren()
      return
    }
    try {
      const res = await window.churchOverlay.searchBibleKeywords(query, 8)
      const hits = Array.isArray(res && res.hits) ? res.hits : []
      bibleKeywordResults.replaceChildren()
      bibleKeywordResults.hidden = false
      if (hits.length === 0) {
        const empty = document.createElement("div")
        empty.textContent = t("pro.keywordNoHits")
        bibleKeywordResults.appendChild(empty)
        return
      }
      for (const hit of hits) {
        const btn = document.createElement("button")
        btn.type = "button"
        btn.className = "btn-secondary btn-small"
        btn.style.textAlign = "left"
        const refLabel = `${hit.reference.book} ${hit.reference.chapter}:${hit.reference.verse}`
        const snippet = hit.text.length > 96 ? `${hit.text.slice(0, 96)}…` : hit.text
        btn.textContent = `${refLabel} — ${snippet}`
        btn.addEventListener("click", () => {
          referenceInput.value = refLabel
          referenceInput.dispatchEvent(new Event("input"))
          bibleKeywordResults.hidden = true
        })
        bibleKeywordResults.appendChild(btn)
      }
    } catch {
      bibleKeywordResults.hidden = true
    }
  }

  if (bibleKeywordBtn) bibleKeywordBtn.addEventListener("click", () => { void runKeywordSearch() })
  if (bibleKeywordInput) {
    bibleKeywordInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault()
        void runKeywordSearch()
      }
    })
  }

  if (remoteQrBtn && remoteQrBox) {
    remoteQrBtn.addEventListener("click", async () => {
      if (!remoteQrBox.hidden) {
        remoteQrBox.hidden = true
        return
      }
      const remoteInput = document.getElementById("remote-url")
      const url = remoteInput && remoteInput.value ? remoteInput.value.trim() : ""
      if (!url || !window.churchOverlay.generateQrSvg) return
      try {
        const res = await window.churchOverlay.generateQrSvg(url)
        if (res && typeof res.svg === "string") {
          const doc = new window.DOMParser().parseFromString(res.svg, "image/svg+xml")
          const svgEl = doc.documentElement
          if (svgEl && svgEl.tagName.toLowerCase() === "svg") {
            svgEl.setAttribute("width", "100%")
            svgEl.setAttribute("height", "100%")
            remoteQrBox.replaceChildren(document.importNode(svgEl, true))
            remoteQrBox.hidden = false
          }
        }
      } catch (_err) {
        // Invalid/oversized remote URL: keep QR box hidden rather than throwing into the UI.
        remoteQrBox.hidden = true
      }
    })
  }

  if (readingModeToggle) {
    const saveReadingMode = () => {
      if (!window.churchOverlay.setReadingMode) return
      void window.churchOverlay.setReadingMode(
        Boolean(readingModeToggle.checked),
        Boolean(readingModeAutoShowToggle && readingModeAutoShowToggle.checked)
      )
    }
    readingModeToggle.addEventListener("change", saveReadingMode)
    if (readingModeAutoShowToggle) readingModeAutoShowToggle.addEventListener("change", saveReadingMode)
  }

  if (offlineVectorToggle) {
    offlineVectorToggle.addEventListener("change", () => {
      if (window.churchOverlay.setOfflineVector) {
        void window.churchOverlay.setOfflineVector(Boolean(offlineVectorToggle.checked))
      }
    })
  }

  if (churchGlossarySaveBtn && churchGlossaryInput) {
    churchGlossarySaveBtn.addEventListener("click", async () => {
      if (!window.churchOverlay.setChurchGlossary) return
      const res = await window.churchOverlay.setChurchGlossary(churchGlossaryInput.value)
      const count = Array.isArray(res && res.terms) ? res.terms.length : 0
      if (churchGlossaryStatus) churchGlossaryStatus.textContent = t("pro.glossarySaved", { count })
    })
  }

  async function refreshCustomBibles() {
    if (!customBibleList || !window.churchOverlay.listCustomBibles) return
    try {
      const res = await window.churchOverlay.listCustomBibles()
      const bibles = Array.isArray(res && res.bibles) ? res.bibles : []
      customBibleList.replaceChildren()
      if (bibles.length === 0) {
        const empty = document.createElement("div")
        empty.className = "settings-hint"
        empty.textContent = t("pro.customBibleEmpty")
        customBibleList.appendChild(empty)
        return
      }
      for (const b of bibles) {
        const row = document.createElement("div")
        row.className = "btn-row"
        row.style.justifyContent = "space-between"
        const label = document.createElement("span")
        label.textContent = `${b.name} (${b.format}, ${b.verseCount})`
        const removeBtn = document.createElement("button")
        removeBtn.type = "button"
        removeBtn.className = "btn-secondary btn-small"
        removeBtn.textContent = t("pro.customBibleRemove")
        removeBtn.addEventListener("click", async () => {
          await window.churchOverlay.removeCustomBible(b.id)
          void refreshCustomBibles()
        })
        row.appendChild(label)
        row.appendChild(removeBtn)
        customBibleList.appendChild(row)
      }
    } catch (_err) {
      // Custom Bible list is optional; leave current view intact on transient IPC failure.
      return
    }
  }

  if (customBibleImportBtn) {
    customBibleImportBtn.addEventListener("click", async () => {
      if (!window.churchOverlay.importCustomBible) return
      const res = await window.churchOverlay.importCustomBible()
      if (!res || res.canceled) return
      if (res.error) {
        if (customBibleStatus) customBibleStatus.textContent = res.error
      } else if (res.bible) {
        if (customBibleStatus) {
          customBibleStatus.textContent = t("pro.customBibleImported", {
            name: res.bible.name,
            count: res.bible.verseCount,
          })
        }
        void refreshCustomBibles()
      }
    })
  }

  if (extCtrlSaveBtn) {
    extCtrlSaveBtn.addEventListener("click", async () => {
      if (!window.churchOverlay.setExternalControl) return
      const oscPort = Number.parseInt(extCtrlOscPortEl ? extCtrlOscPortEl.value : "8791", 10)
      const httpPort = Number.parseInt(extCtrlHttpPortEl ? extCtrlHttpPortEl.value : "8792", 10)
      const res = await window.churchOverlay.setExternalControl({
        enabled: Boolean(extCtrlEnabledEl && extCtrlEnabledEl.checked),
        oscPort,
        httpPort,
      })
      renderExternalControlStatus(res)
    })
  }

  if (healthCheckBtn && healthCheckResults) {
    healthCheckBtn.addEventListener("click", async () => {
      if (!window.churchOverlay.runPreServiceHealthCheck) return
      const report = await window.churchOverlay.runPreServiceHealthCheck()
      healthCheckResults.replaceChildren()
      const checks = Array.isArray(report && report.checks) ? report.checks : []
      for (const item of checks) {
        const line = document.createElement("div")
        const icon = item.status === "ok" ? "✔" : item.status === "warn" ? "⚠" : "✖"
        line.textContent = `${icon} [${item.id}] ${item.detail}`
        healthCheckResults.appendChild(line)
      }
    })
  }

  if (exportLogsBtn) {
    exportLogsBtn.addEventListener("click", async () => {
      if (!window.churchOverlay.exportSanitizedLogs) return
      const res = await window.churchOverlay.exportSanitizedLogs(60)
      if (res && !res.canceled) {
        log(t("pro.logsExported", { count: res.lineCount }), "sent", { toast: true })
      }
    })
  }

  if (checkUpdatesBtn && updateStatusEl) {
    checkUpdatesBtn.addEventListener("click", async () => {
      if (!window.churchOverlay.checkForUpdates) return
      updateStatusEl.textContent = t("pro.updateChecking")
      const res = await window.churchOverlay.checkForUpdates()
      updateStatusEl.replaceChildren()
      if (!res || res.status === "error") {
        updateStatusEl.textContent = t("pro.updateError", { error: (res && res.error) || "network" })
      } else if (res.status === "up-to-date") {
        updateStatusEl.textContent = t("pro.updateUpToDate", { version: res.currentVersion })
      } else if (res.status === "update-available") {
        const linkBtn = document.createElement("button")
        linkBtn.type = "button"
        linkBtn.className = "btn-secondary btn-small"
        linkBtn.textContent = t("pro.updateAvailable", { version: res.latestVersion })
        linkBtn.addEventListener("click", () => {
          void window.churchOverlay.openReleaseUrl(res.releaseUrl)
        })
        updateStatusEl.appendChild(linkBtn)
      }
    })
  }

  // On load, ask main whether services are already running (a Groq key
  // was saved on a previous run) or this is a genuine first run — the
  // setup screen only appears when there is nothing to connect to yet
  // (ARCHITECTURE.md section 2.1 item 21).
  window.churchOverlay
    .getStartupStatus()
    .then((status) => {
      window.i18n.setLanguage(status.uiLanguage || "en")
      renderConfigRecovery(status.configRecovered)
      // Keep the setup screen's saved choice in step with what it shows: the
      // language main picked (saved, or the system's on a first run) is the
      // one "Save and continue" sends unless the operator changes it.
      setupSelectedUiLanguage = status.uiLanguage === "fr" ? "fr" : "en"
      setActiveOption(setupUiLanguageEl, "lang", status.uiLanguage || "en")
      setActiveOption(uiLanguageToggleEl, "lang", status.uiLanguage || "en")

      if (status.ready) {
        setActiveOption(displayModeToggleEl, "mode", status.displayMode || "english")
        setActiveOption(verseConfirmationToggleEl, "confirmationMode", status.verseConfirmationMode || "auto")
        setActiveOption(sermonNotesToggleEl, "notesEnabled", status.enableSermonNotes ? "on" : "off")
        setActiveOption(verseLayoutToggleEl, "layout", status.verseLayout || "fullscreen")
        setActiveOption(frenchTranslationToggleEl, "translation", status.frenchTranslation || "ls1910")
        renderRemotePanel(status.remoteUrl, status.allowPhoneRemote)
        renderObsPanel(status.overlayUrl)
        // S-04: trust-warning state and token ages come from the persisted
        // config, not from module state.
        remoteWarningAcked = status.remoteWarningAcked === true
        renderTokenAges(status)
        renderOverlayPreview(status.overlayUrl)
        setMediaOrigin(status.overlayUrl)
        renderNdiStatus(status.ndi)
        renderHallScreenStatus(status.hallScreen)
        renderObsControlStatus(status.obs)
        syncProControlsFromStatus(status)
        refreshCustomBibles()
        applyBranding(status.organizationName, status.accentColor)
        renderAsrStatus(status.asr)
        renderAiFeatures(status.aiFeatures)
        if (status.savedRundown && Array.isArray(status.savedRundown.scenes) && status.savedRundown.scenes.length > 0 && !currentRundownState) {
          loadedRundownId = status.savedRundown.id
          loadedRundownScenes = status.savedRundown.scenes.slice()
          draftScenes = status.savedRundown.scenes.slice()
          renderDraftSceneList()
          renderRundownSceneList()
        }
        refreshLocalAsr()
        renderTally()
        renderMicHealth(null)
        showAppShell()
        connect(status.port, status.token)
      } else {
        renderSetupOfflineEngine(status.offlineEngineReady)
        if (status.organizationName) setupOrganizationNameEl.value = status.organizationName
        if (status.accentColor) setupAccentColorEl.value = status.accentColor
        if (["english", "french", "bilingual"].includes(status.suggestedDisplayMode)) {
          setupSelectedMode = status.suggestedDisplayMode
          setActiveOption(setupDisplayModeEl, "mode", setupSelectedMode)
        }
        showSetupScreen()
      }
    })
    .catch((err) => {
      showSetupScreen()
      setSetupError("Could not check startup status: " + err.message)
    })
})()
