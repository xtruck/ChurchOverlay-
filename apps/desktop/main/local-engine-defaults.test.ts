import assert from "node:assert/strict"
import { test } from "node:test"
import { BUNDLED_ENGINE_MIN_RAM_BYTES, resolveLocalEngine } from "./local-engine-defaults"

const GB = 1024 ** 3

test("165: a fresh install with the bundled engine on an 8 GB PC turns Parakeet on", () => {
  const r = resolveLocalEngine({}, { bundledReady: true, totalMemBytes: 7.8 * GB })
  assert.deepEqual(r, { enabled: true, engine: "parakeet", model: "base", enabledByDefault: true })
})

test("165: on a 4 GB PC the bundled engine is offered but not switched on by itself", () => {
  const r = resolveLocalEngine({}, { bundledReady: true, totalMemBytes: 3.9 * GB })
  assert.equal(r.enabled, false)
  assert.equal(r.engine, "parakeet")
})

test("165: the threshold sits between 4 and 8 GB", () => {
  assert.ok(BUNDLED_ENGINE_MIN_RAM_BYTES > 4 * GB && BUNDLED_ENGINE_MIN_RAM_BYTES < 7.5 * GB)
})

test("165: the operator's explicit choice always wins", () => {
  assert.equal(resolveLocalEngine({ localAsrEnabled: false }, { bundledReady: true, totalMemBytes: 16 * GB }).enabled, false)
  const chosen = resolveLocalEngine({ localAsrEnabled: true, localAsrEngine: "whisper.cpp", localAsrModel: "small" }, { bundledReady: true, totalMemBytes: 16 * GB })
  assert.deepEqual(chosen, { enabled: true, engine: "whisper.cpp", model: "small", enabledByDefault: false })
})

test("165: without the bundled engine nothing changes from before", () => {
  const r = resolveLocalEngine({}, { bundledReady: false, totalMemBytes: 16 * GB })
  assert.deepEqual(r, { enabled: false, engine: "whisper.cpp", model: "base", enabledByDefault: false })
})
