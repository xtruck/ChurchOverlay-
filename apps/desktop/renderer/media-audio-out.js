// Pure, DOM-free helpers for section 152 (media sound to the mixing desk,
// desk feed in). Plain browser JS like mic-capture-guard.js (no build step),
// loaded before dashboard.js, unit-tested by running the source in a vm.
//
// The problem it solves: one PC takes the desk feed for the stream and for
// transcription, and must also send the sound of videos and songs back to the
// desk. If the overlays (OBS browser source, hall screen) play that sound, it
// can be heard twice and reach the stream twice; if the desk sends it back to
// the PC, transcription reads the song as the preacher, or the room squeals
// (larsen). The fix is a clear signal path:
//   PC output (jack / USB interface) -> one desk channel
//   desk AUX "mix-minus" (everything except that channel) -> PC input
// dashboard.js owns the DOM and the elements; this module holds the decisions.
;(function () {
  const STORAGE_KEY = "churchoverlay.audioRouting.v1"
  const CHANNEL_MODES = Object.freeze(["left", "right", "mix"])

  const DEFAULT_LOCAL_SETTINGS = Object.freeze({
    inputDeviceId: "",
    inputDeviceLabel: "",
    lineInput: false,
    inputChannel: "left",
    outputDeviceId: "",
    outputDeviceLabel: "",
  })

  /**
   * getUserMedia audio constraints. A microphone in the room keeps the browser's
   * echo cancelling, noise suppression and auto gain (section 8.3). A line feed
   * from the desk is already mixed and levelled: those three would pump and cut
   * words, so line mode turns them off and asks for both channels.
   */
  function buildCaptureConstraints(settings) {
    const s = settings || DEFAULT_LOCAL_SETTINGS
    const audio = s.lineInput
      ? { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: { ideal: 2 } }
      : { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
    if (typeof s.inputDeviceId === "string" && s.inputDeviceId !== "") audio.deviceId = { exact: s.inputDeviceId }
    return { audio }
  }

  /**
   * Finds the device to use among enumerateDevices() results of one kind.
   * Windows can renumber a USB device after a replug, so a missing id falls back
   * to the same label; nothing found means "" (the system default), never a throw.
   */
  function pickDeviceId(devices, kind, wantedId, wantedLabel) {
    const list = Array.isArray(devices) ? devices.filter((d) => d && d.kind === kind) : []
    if (wantedId && list.some((d) => d.deviceId === wantedId)) return wantedId
    if (wantedLabel) {
      const byLabel = list.find((d) => d.label === wantedLabel)
      if (byLabel) return byLabel.deviceId
    }
    return ""
  }

  function isChannelMode(value) {
    return CHANNEL_MODES.indexOf(value) !== -1
  }

  /**
   * One mono block from a worklet input (array of Float32Array channels).
   * left = channel 1, right = channel 2 (falls back to 1 on a mono device),
   * mix = the average of the first two. Pure, also used by the worklet copy.
   */
  function pickChannel(channels, mode) {
    if (!channels || channels.length === 0 || !channels[0]) return null
    const first = channels[0]
    const second = channels.length > 1 && channels[1] ? channels[1] : null
    if (mode === "right") return (second || first).slice()
    if (mode === "mix" && second) {
      const out = new Float32Array(first.length)
      for (let i = 0; i < first.length; i++) out[i] = (first[i] + second[i]) * 0.5
      return out
    }
    return first.slice()
  }

  /** Same formula as overlay.js and MediaPlaybackController (section 60.5). */
  function computePositionSeconds(playback, now) {
    if (!playback) return 0
    if (playback.state === "paused") return playback.positionMs / 1000
    return (playback.positionMs + ((typeof now === "number" ? now : Date.now()) - playback.asOfServerTime)) / 1000
  }

  /**
   * What the dashboard's own player must do for a media:show payload.
   * Only video and audio cues with audioByApp set make sound here.
   */
  function playerPlan(payload, now) {
    if (!payload || !payload.cue || payload.audioByApp !== true || payload.cue.kind === "image" || !payload.playback) {
      return { action: "stop" }
    }
    return {
      action: payload.playback.state === "playing" ? "play" : "pause",
      url: "/media/" + payload.cue.id,
      cueId: payload.cue.id,
      positionSeconds: computePositionSeconds(payload.playback, now),
    }
  }

  /** Settings kept on this PC only (device ids mean nothing on another machine). Bad input falls back to defaults. */
  function parseLocalSettings(raw) {
    let parsed = null
    try {
      parsed = typeof raw === "string" ? JSON.parse(raw) : null
    } catch (_err) {
      parsed = null
    }
    const out = Object.assign({}, DEFAULT_LOCAL_SETTINGS)
    if (!parsed || typeof parsed !== "object") return out
    for (const key of ["inputDeviceId", "inputDeviceLabel", "outputDeviceId", "outputDeviceLabel"]) {
      if (typeof parsed[key] === "string" && parsed[key].length <= 500) out[key] = parsed[key]
    }
    if (typeof parsed.lineInput === "boolean") out.lineInput = parsed.lineInput
    if (isChannelMode(parsed.inputChannel)) out.inputChannel = parsed.inputChannel
    return out
  }

  /**
   * Feedback (larsen) self-test: the app plays a short tone on the media output
   * and listens on the transcription input. Hearing it back means the desk sends
   * the PC's own channel back to the PC (no mix-minus). Levels are dBFS.
   */
  function judgeLoopback(baselineDbfs, duringToneDbfs) {
    if (typeof duringToneDbfs !== "number" || !isFinite(duringToneDbfs)) return "no-reading"
    // Below -60 dBFS nothing meaningful came back, whatever the baseline was.
    if (duringToneDbfs < -60) return "clean"
    const base = typeof baselineDbfs === "number" && isFinite(baselineDbfs) ? baselineDbfs : -90
    const rise = duringToneDbfs - base
    if (rise >= 12) return "loop"
    if (rise >= 6) return "weak-loop"
    return "clean"
  }

  globalThis.ChurchOverlayMediaAudio = Object.freeze({
    STORAGE_KEY,
    CHANNEL_MODES,
    DEFAULT_LOCAL_SETTINGS,
    buildCaptureConstraints,
    pickDeviceId,
    isChannelMode,
    pickChannel,
    computePositionSeconds,
    playerPlan,
    parseLocalSettings,
    judgeLoopback,
  })
})()
