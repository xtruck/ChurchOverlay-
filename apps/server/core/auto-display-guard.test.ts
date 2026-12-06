import { test } from "node:test"
import assert from "node:assert/strict"
import { AutoDisplayGuard } from "./auto-display-guard"

const JOHN_3_16 = { book: "john", chapter: 3, verse: 16 }
const ROMANS_8_28 = { book: "romans", chapter: 8, verse: 28 }

test("AutoDisplayGuard: first detection shows; identical repeat within 90 s is suppressed; after 90 s it shows again", () => {
  let t = 1_000_000
  const guard = new AutoDisplayGuard({ now: () => t })

  assert.deepEqual(guard.evaluateAutoShow(JOHN_3_16), { action: "show" })

  t += 30_000
  const repeat = guard.evaluateAutoShow(JOHN_3_16)
  assert.equal(repeat.action, "suppress")
  if (repeat.action === "suppress") {
    assert.equal(repeat.reason, "duplicate-cooldown")
    assert.equal(repeat.ageMs, 30_000)
  }

  // A different verse still shows immediately.
  assert.deepEqual(guard.evaluateAutoShow(ROMANS_8_28), { action: "show" })

  // After 90 s, John 3:16 is eligible again.
  t += 60_000
  assert.deepEqual(guard.evaluateAutoShow(JOHN_3_16), { action: "show" })
})

test("AutoDisplayGuard: manual override holds auto-detections as pending for the pause window, then resumes", () => {
  let t = 1_000_000
  const guard = new AutoDisplayGuard({ manualOverridePauseMs: 15_000, now: () => t })

  guard.noteManualOverride()
  t += 5_000
  const held = guard.evaluateAutoShow(ROMANS_8_28)
  assert.equal(held.action, "hold-pending")
  if (held.action === "hold-pending") {
    assert.equal(held.reason, "manual-override-pause")
    assert.equal(held.remainingMs, 10_000)
  }

  t += 10_000
  assert.deepEqual(guard.evaluateAutoShow(ROMANS_8_28), { action: "show" })
})

test("AutoDisplayGuard: noteClear() releases both the manual-override pause and duplicate cooldown", () => {
  const t = 1_000_000
  const guard = new AutoDisplayGuard({ now: () => t })

  assert.deepEqual(guard.evaluateAutoShow(JOHN_3_16), { action: "show" })
  guard.noteManualOverride()
  assert.equal(guard.evaluateAutoShow(ROMANS_8_28).action, "hold-pending")

  guard.noteClear()
  assert.deepEqual(guard.evaluateAutoShow(JOHN_3_16), { action: "show" })
  assert.deepEqual(guard.evaluateAutoShow(ROMANS_8_28), { action: "show" })
})

test("AutoDisplayGuard: tracked reference map stays bounded", () => {
  let t = 1_000_000
  const guard = new AutoDisplayGuard({ duplicateCooldownMs: 90_000, now: () => t })
  for (let i = 1; i <= 150; i++) {
    t += 1
    assert.deepEqual(guard.evaluateAutoShow({ book: "psalm", chapter: 119, verse: i }), { action: "show" })
  }
  // Oldest entry (verse 1) was evicted once the 100-entry bound was crossed.
  assert.deepEqual(guard.evaluateAutoShow({ book: "psalm", chapter: 119, verse: 1 }), { action: "show" })
})
