import { test } from "node:test"
import assert from "node:assert/strict"
import { StaleReferenceGuard } from "./stale-reference-guard"

const ref = (verse: number, chapter = 1, book = "psalm") => ({ book, chapter, verse })

function clock() {
  let t = 1_000
  return { now: () => t, advance: (ms: number) => (t += ms) }
}

test("section 164.1: a reference heard before the verse on screen is held, not shown", () => {
  const c = clock()
  const guard = new StaleReferenceGuard(40_000, c.now)
  guard.noteHeard(ref(1))
  guard.noteShown(ref(1))
  c.advance(2_000)
  assert.equal(guard.evaluate(ref(10)).action, "show")
  guard.noteHeard(ref(10))
  guard.noteShown(ref(10))
  c.advance(15_000)
  const decision = guard.evaluate(ref(1))
  assert.equal(decision.action, "hold-pending")
})

test("section 164.1: a reference merged away and never shown still counts as heard", () => {
  const c = clock()
  const guard = new StaleReferenceGuard(40_000, c.now)
  guard.noteHeard(ref(1)) // "verset 1" completed to "verset 10" by the settle window
  c.advance(500)
  guard.noteHeard(ref(10))
  guard.noteShown(ref(10))
  c.advance(15_000)
  assert.equal(guard.evaluate(ref(1)).action, "hold-pending")
})

test("section 164.1: a reference never heard before is new and shows", () => {
  const c = clock()
  const guard = new StaleReferenceGuard(40_000, c.now)
  guard.noteHeard(ref(10))
  guard.noteShown(ref(10))
  c.advance(5_000)
  assert.equal(guard.evaluate(ref(3, 8, "romans")).action, "show")
})

test("section 164.1: the protection ends after the window, after a clear, and for the verse already on screen", () => {
  const c = clock()
  const guard = new StaleReferenceGuard(40_000, c.now)
  guard.noteHeard(ref(1))
  c.advance(100)
  guard.noteHeard(ref(10))
  guard.noteShown(ref(10))
  assert.equal(guard.evaluate(ref(10)).action, "show")
  c.advance(41_000)
  assert.equal(guard.evaluate(ref(1)).action, "show")

  guard.noteHeard(ref(2))
  c.advance(100)
  guard.noteShown(ref(4))
  guard.noteClear()
  assert.equal(guard.evaluate(ref(2)).action, "show")
})

test("section 164.1: hearing a reference again does not make it new, and 0 turns the guard off", () => {
  const c = clock()
  const guard = new StaleReferenceGuard(40_000, c.now)
  guard.noteHeard(ref(1))
  c.advance(100)
  guard.noteShown(ref(10))
  c.advance(5_000)
  guard.noteHeard(ref(1))
  c.advance(5_000)
  assert.equal(guard.evaluate(ref(1)).action, "hold-pending")
  const off = new StaleReferenceGuard(0, c.now)
  off.noteHeard(ref(1))
  off.noteShown(ref(10))
  assert.equal(off.evaluate(ref(1)).action, "show")
})
