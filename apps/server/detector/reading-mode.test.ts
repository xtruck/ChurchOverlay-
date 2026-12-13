import test from "node:test"
import assert from "node:assert/strict"
import { ReadingModeTracker } from "./reading-mode"
import type { OfflineBibleData } from "../verse/offline-verse-source"

const SAMPLE_BIBLE: OfflineBibleData = {
  jean: {
    "3": {
      "16": "Car Dieu a tant aimé le monde qu'il a donné son Fils unique, afin que quiconque croit en lui ne périsse point, mais qu'il ait la vie éternelle.",
      "17": "Dieu, en effet, n'a pas envoyé son Fils dans le monde pour qu'il juge le monde, mais pour que le monde soit sauvé par lui.",
      "18": "Celui qui croit en lui n'est point jugé; mais celui qui ne croit pas est déjà jugé, parce qu'il n'a pas cru au nom du Fils unique de Dieu.",
    },
  },
}

test("ReadingModeTracker: advances to next verse when final transcript reaches >= 40% content overlap", () => {
  let now = 1_000_000
  const tracker = new ReadingModeTracker(SAMPLE_BIBLE, { now: () => now })
  tracker.lock({ book: "john", chapter: 3, verse: 16 })

  // Unrelated speech does not advance
  assert.equal(tracker.matchNext("Bonjour à toute l'assemblée ce matin"), null)

  // Reading verse 17 advances cleanly
  now += 5_000
  const match = tracker.matchNext("Dieu en effet n'a pas envoyé son Fils dans le monde pour qu'il juge le monde mais pour que le monde soit sauvé")
  assert.ok(match)
  assert.deepEqual(match.reference, { book: "john", chapter: 3, verse: 17 })
  assert.ok(match.overlap >= 0.4)

  // Now locked at 3:17; reading 3:18 advances again
  now += 5_000
  const match2 = tracker.matchNext("Celui qui croit en lui n'est point jugé parce qu'il n'a pas cru au nom du Fils unique")
  assert.ok(match2)
  assert.deepEqual(match2.reference, { book: "john", chapter: 3, verse: 18 })
})

test("ReadingModeTracker: disarms after idle timeout and on clear()", () => {
  let now = 1_000_000
  const tracker = new ReadingModeTracker(SAMPLE_BIBLE, { idleTimeoutMs: 60_000, now: () => now })
  tracker.lock({ book: "john", chapter: 3, verse: 16 })
  assert.equal(tracker.getSnapshot().active, true)

  now += 61_000
  assert.equal(tracker.getSnapshot().active, false)
  assert.equal(
    tracker.matchNext("Dieu en effet n'a pas envoyé son Fils dans le monde pour qu'il juge le monde"),
    null
  )

  tracker.lock({ book: "john", chapter: 3, verse: 16 })
  tracker.clear()
  assert.equal(tracker.getSnapshot().active, false)
})

test("ReadingModeTracker: supports lookahead of +2 verses if one verse is skipped", () => {
  const tracker = new ReadingModeTracker(SAMPLE_BIBLE, { now: () => 1_000_000 })
  tracker.lock({ book: "john", chapter: 3, verse: 16 })

  const skipped = tracker.matchNext("Celui qui croit en lui n'est point jugé mais celui qui ne croit pas est déjà jugé au nom du Fils unique")
  assert.ok(skipped)
  assert.deepEqual(skipped.reference, { book: "john", chapter: 3, verse: 18 })
})

test("ReadingModeTracker (section 152): a verse read over several finals still advances", () => {
  let now = 1_000_000
  const tracker = new ReadingModeTracker(SAMPLE_BIBLE, { now: () => now })
  tracker.lock({ book: "john", chapter: 3, verse: 16 })
  assert.equal(tracker.matchNext("Dieu en effet"), null)
  now += 4_000
  const match = tracker.matchNext("n'a pas envoyé son Fils dans le monde pour qu'il juge le monde")
  assert.ok(match)
  assert.deepEqual(match.reference, { book: "john", chapter: 3, verse: 17 })
})

test("ReadingModeTracker (section 152): pooled finals expire, and an advance starts a fresh pool", () => {
  let now = 1_000_000
  const tracker = new ReadingModeTracker(SAMPLE_BIBLE, { now: () => now, poolWindowMs: 10_000 })
  tracker.lock({ book: "john", chapter: 3, verse: 16 })
  assert.equal(tracker.matchNext("Dieu en effet envoyé"), null)
  now += 20_000
  assert.equal(tracker.matchNext("son Fils dans le monde"), null, "the first piece is too old to count")
})

test("ReadingModeTracker (section 152): maxVerse bounds the follow to an announced range", () => {
  const tracker = new ReadingModeTracker(SAMPLE_BIBLE, { now: () => 1_000_000 })
  tracker.lock({ book: "john", chapter: 3, verse: 16 })
  const reading18 = "Celui qui croit en lui n'est point jugé mais celui qui ne croit pas est déjà jugé au nom du Fils unique"
  assert.equal(tracker.matchNext(reading18, { maxVerse: 17 }), null)
  assert.deepEqual(tracker.getSnapshot().anchor, { book: "john", chapter: 3, verse: 16 }, "a refused match never moves the anchor")
})
