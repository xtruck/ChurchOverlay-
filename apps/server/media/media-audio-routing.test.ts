import { test } from "node:test"
import assert from "node:assert/strict"
import { DEFAULT_MEDIA_AUDIO_ROUTING, MediaAsrHold, isMediaAudioRouting } from "./media-audio-routing"

test("media audio routing: the default keeps the old behaviour (overlays play, no hold)", () => {
  assert.deepEqual(DEFAULT_MEDIA_AUDIO_ROUTING, { byApp: false, holdAsrDuringMedia: false })
})

test("media audio routing: the validator takes exactly two booleans", () => {
  assert.equal(isMediaAudioRouting({ byApp: true, holdAsrDuringMedia: false }), true)
  assert.equal(isMediaAudioRouting({ byApp: "yes", holdAsrDuringMedia: false }), false)
  assert.equal(isMediaAudioRouting({ byApp: true }), false)
  assert.equal(isMediaAudioRouting({ byApp: true, holdAsrDuringMedia: true, extra: 1 }), false)
  assert.equal(isMediaAudioRouting(null), false)
  assert.equal(isMediaAudioRouting([true, true]), false)
})

test("MediaAsrHold: reports one start and one end per clip, never per frame", () => {
  const hold = new MediaAsrHold()
  const on = { byApp: true, holdAsrDuringMedia: true }
  assert.equal(hold.update(on, false), null)
  assert.equal(hold.update(on, true), "start")
  assert.equal(hold.update(on, true), null)
  assert.equal(hold.isHeld(), true)
  assert.equal(hold.update(on, false), "end")
  assert.equal(hold.isHeld(), false)
})

test("MediaAsrHold: with the option off, media never holds transcription", () => {
  const hold = new MediaAsrHold()
  assert.equal(hold.update({ byApp: true, holdAsrDuringMedia: false }, true), null)
  assert.equal(hold.isHeld(), false)
})

test("MediaAsrHold: turning the option off mid-clip releases the hold at once", () => {
  const hold = new MediaAsrHold()
  hold.update({ byApp: false, holdAsrDuringMedia: true }, true)
  assert.equal(hold.update({ byApp: false, holdAsrDuringMedia: false }, true), "end")
})
