import test from "node:test"
import assert from "node:assert/strict"
import { LiveCueLedger, MAX_SEALED_CUES } from "./cue-ledger"

test("LiveCueLedger: separates stable partial prefix from live tail and seals finals immutably", () => {
  const ledger = new LiveCueLedger()

  const p1 = ledger.pushPartial("Car Dieu a tant")
  assert.equal(p1.stablePartial, "Car Dieu a")
  assert.equal(p1.unstableTail, "tant")

  const p2 = ledger.pushPartial("Car Dieu a tant aimé")
  assert.equal(p2.stablePartial, "Car Dieu a tant")
  assert.equal(p2.unstableTail, "aimé")

  const f1 = ledger.pushFinal("Car Dieu a tant aimé le monde.", 1000)
  assert.equal(f1.sealed.length, 1)
  assert.equal(f1.sealed[0]?.text, "Car Dieu a tant aimé le monde.")
  assert.equal(f1.stablePartial, "")
  assert.equal(f1.unstableTail, "")
})

test("LiveCueLedger: bounds sealed cue history to MAX_SEALED_CUES", () => {
  const ledger = new LiveCueLedger()
  for (let i = 0; i < MAX_SEALED_CUES + 25; i++) {
    ledger.pushFinal(`Line ${i}`, i)
  }
  const snap = ledger.getSnapshot()
  assert.equal(snap.sealed.length, MAX_SEALED_CUES)
  assert.equal(snap.sealed[0]?.text, "Line 25")
})
