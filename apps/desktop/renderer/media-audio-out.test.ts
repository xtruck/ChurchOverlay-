import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { runInNewContext } from "node:vm"

// Compiled to dist/apps/desktop/renderer/ — four levels up is the repo root.
const REPO_ROOT = join(__dirname, "..", "..", "..", "..")
const source = readFileSync(join(REPO_ROOT, "apps", "desktop", "renderer", "media-audio-out.js"), "utf8")

type Settings = {
  inputDeviceId: string
  inputDeviceLabel: string
  lineInput: boolean
  inputChannel: "left" | "right" | "mix"
  outputDeviceId: string
  outputDeviceLabel: string
}
type Api = {
  DEFAULT_LOCAL_SETTINGS: Settings
  buildCaptureConstraints(s: Partial<Settings>): { audio: Record<string, unknown> }
  pickDeviceId(devices: unknown[], kind: string, id: string, label: string): string
  pickChannel(channels: Float32Array[], mode: string): Float32Array | null
  computePositionSeconds(playback: unknown, now: number): number
  playerPlan(payload: unknown, now: number): { action: string; url?: string; positionSeconds?: number }
  parseLocalSettings(raw: unknown): Settings
  judgeLoopback(base: number | null, during: number | null): string
}

function load(): Api {
  const context: { globalThis?: unknown; ChurchOverlayMediaAudio?: Api; Float32Array: typeof Float32Array; JSON: JSON; Date: DateConstructor } = { Float32Array, JSON, Date }
  context.globalThis = context
  runInNewContext(source, context)
  return context.ChurchOverlayMediaAudio as Api
}

const api = load()

test("capture constraints: a room microphone keeps the browser's echo cancelling, noise suppression and auto gain", () => {
  const { audio } = api.buildCaptureConstraints({ ...api.DEFAULT_LOCAL_SETTINGS })
  assert.equal(audio.echoCancellation, true)
  assert.equal(audio.noiseSuppression, true)
  assert.equal(audio.autoGainControl, true)
  assert.equal(audio.deviceId, undefined, "no device chosen means the Windows default, as before")
})

test("capture constraints: a desk line feed turns the three off, asks for stereo and pins the chosen device", () => {
  const { audio } = api.buildCaptureConstraints({ ...api.DEFAULT_LOCAL_SETTINGS, lineInput: true, inputDeviceId: "usb-1" })
  assert.equal(audio.echoCancellation, false)
  assert.equal(audio.noiseSuppression, false)
  assert.equal(audio.autoGainControl, false)
  assert.equal(JSON.stringify(audio.channelCount), JSON.stringify({ ideal: 2 }))
  assert.equal(JSON.stringify(audio.deviceId), JSON.stringify({ exact: "usb-1" }))
})

test("device pick: same id first, then same label after a USB replug, then the system default", () => {
  const devices = [
    { kind: "audiooutput", deviceId: "a", label: "Haut-parleurs" },
    { kind: "audiooutput", deviceId: "b2", label: "Behringer UMC204HD" },
    { kind: "audioinput", deviceId: "b2-in", label: "Behringer UMC204HD" },
  ]
  assert.equal(api.pickDeviceId(devices, "audiooutput", "a", "Haut-parleurs"), "a")
  assert.equal(api.pickDeviceId(devices, "audiooutput", "b1", "Behringer UMC204HD"), "b2")
  assert.equal(api.pickDeviceId(devices, "audiooutput", "gone", "Unplugged"), "")
  assert.equal(api.pickDeviceId(devices, "audioinput", "a", ""), "", "an output id never matches an input")
})

test("channel pick: left is channel 1, right is channel 2, mix averages, a mono device always gives channel 1", () => {
  const left = new Float32Array([1, 1])
  const right = new Float32Array([0, -1])
  assert.deepEqual(Array.from(api.pickChannel([left, right], "left") as Float32Array), [1, 1])
  assert.deepEqual(Array.from(api.pickChannel([left, right], "right") as Float32Array), [0, -1])
  assert.deepEqual(Array.from(api.pickChannel([left, right], "mix") as Float32Array), [0.5, 0])
  assert.deepEqual(Array.from(api.pickChannel([left], "right") as Float32Array), [1, 1])
  assert.equal(api.pickChannel([], "left"), null)
})

test("channel pick returns a copy, never the audio thread's reused buffer", () => {
  const left = new Float32Array([0.25])
  const out = api.pickChannel([left], "left") as Float32Array
  left[0] = 0
  assert.equal(out[0], 0.25)
})

test("player plan: plays only video/audio cues the server marked audioByApp, at the server's position", () => {
  const playing = { state: "playing", positionMs: 2000, asOfServerTime: 10_000 }
  const plan = api.playerPlan({ cue: { kind: "video", id: "v1", title: "Clip" }, playback: playing, audioByApp: true }, 11_500)
  assert.equal(plan.action, "play")
  assert.equal(plan.url, "/media/v1")
  assert.equal(plan.positionSeconds, 3.5)
  assert.equal(api.playerPlan({ cue: { kind: "video", id: "v1", title: "Clip" }, playback: playing }, 11_500).action, "stop", "overlays play it: the dashboard stays silent")
  assert.equal(api.playerPlan({ cue: { kind: "image", id: "i1", title: "Img" }, audioByApp: true }, 0).action, "stop")
  assert.equal(api.playerPlan({ cue: { kind: "audio", id: "a1", title: "Chant" }, playback: { ...playing, state: "paused" }, audioByApp: true }, 99_999).positionSeconds, 2)
  assert.equal(api.playerPlan(null, 0).action, "stop")
})

test("local settings: bad or old values fall back to the defaults field by field", () => {
  assert.deepEqual({ ...api.parseLocalSettings("{not json") }, { ...api.DEFAULT_LOCAL_SETTINGS })
  const parsed = api.parseLocalSettings(JSON.stringify({ lineInput: true, inputChannel: "middle", outputDeviceId: "x", outputDeviceLabel: 4 }))
  assert.equal(parsed.lineInput, true)
  assert.equal(parsed.inputChannel, "left")
  assert.equal(parsed.outputDeviceId, "x")
  assert.equal(parsed.outputDeviceLabel, "")
})

test("feedback self-test: a tone heard back on the input means the desk returns the PC's own channel", () => {
  assert.equal(api.judgeLoopback(-60, -30), "loop")
  assert.equal(api.judgeLoopback(-60, -52), "weak-loop")
  assert.equal(api.judgeLoopback(-60, -58), "clean")
  assert.equal(api.judgeLoopback(null, -80), "clean")
  assert.equal(api.judgeLoopback(-60, null), "no-reading")
})
