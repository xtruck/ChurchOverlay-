import { test } from "node:test"
import assert from "node:assert/strict"
import type { Verse, VerseReference, VerseSource } from "../../../packages/contracts"
import { VerseCache } from "./verse-cache"
import { CircuitBreaker } from "./circuit-breaker"
import { numberedVerseText, resolveVerseRange, withReadingRange } from "./resolve-verse-range"

/** Named per AGENTS.md section 45 — a test double, not a real provider. */

function makeVerse(reference: VerseReference, text: string, secondary?: { text: string; translation: string; source: string }): Verse {
  return { reference, text, translation: "kjv", source: "bible-api.com", ...(secondary ? { secondary } : {}) }
}

function versesForChapter(book: string, chapter: number, count: number, secondary = false): Verse[] {
  return Array.from({ length: count }, (_, i) =>
    makeVerse(
      { book, chapter, verse: i + 1 },
      `text of ${book} ${chapter}:${i + 1}`,
      secondary ? { text: `texte de ${i + 1}`, translation: "ls1910", source: "offline" } : undefined
    )
  )
}

class ChapterStubSource implements VerseSource {
  chapterCallCount = 0
  constructor(private readonly chapters: Record<string, readonly Verse[] | null>, private readonly failChapter = false) {}
  async getVerse(_reference: VerseReference): Promise<Verse | null> {
    throw new Error("getVerse must not be called by the range resolver when getChapter exists")
  }
  async getChapter(book: string, chapter: number): Promise<readonly Verse[] | null> {
    this.chapterCallCount += 1
    if (this.failChapter) throw new Error("chapter read failed")
    return this.chapters[`${book}:${chapter}`] ?? null
  }
}

test("resolveVerseRange: shows the range's FIRST verse alone, numbered, labelled with the whole span (section 152)", async () => {
  const cache = new VerseCache()
  const source = new ChapterStubSource({ "john:3": versesForChapter("john", 3, 21) })

  const result = await resolveVerseRange(
    { book: "john", chapter: 3, startVerse: 16, endVerse: 18 },
    source,
    cache,
    new CircuitBreaker()
  )
  assert.ok(result)
  assert.deepEqual(result.reference, { book: "john", chapter: 3, verse: 16 })
  assert.deepEqual(result.readingRange, { start: 16, end: 18 })
  assert.equal(result.verseEnd, undefined)
  assert.equal(result.text, "[16] text of john 3:16")
  assert.equal(result.translation, "kjv")
  assert.equal(result.source, "bible-api.com")
})

test("resolveVerseRange: one chapter read warms the cache for the verses read next", async () => {
  const source = new ChapterStubSource({ "psalm:23": versesForChapter("psalm", 23, 6) })
  const cache = new VerseCache()

  const result = await resolveVerseRange(
    { book: "psalm", chapter: 23, startVerse: 1, endVerse: 6 },
    source,
    cache,
    new CircuitBreaker()
  )
  assert.ok(result)
  assert.equal(result.text, "[1] text of psalm 23:1")
  assert.deepEqual(result.readingRange, { start: 1, end: 6 })
  assert.equal(source.chapterCallCount, 1)
  assert.ok(cache.getVerse({ book: "psalm", chapter: 23, verse: 2 }, "kjv"))
})

test("resolveVerseRange: reports the start verse's lookup and logs a start that fails", async () => {
  const lookups: unknown[] = []
  const warnings: unknown[] = []
  const logger = { info() {}, warn: (e: unknown) => warnings.push(e), error() {}, debug() {} }
  const result = await resolveVerseRange(
    { book: "john", chapter: 3, startVerse: 16, endVerse: 18 },
    new ChapterStubSource({ "john:3": null }),
    new VerseCache(),
    new CircuitBreaker(),
    "kjv",
    logger as never,
    (reference, failure) => lookups.push({ reference, failure })
  )
  assert.equal(result, null)
  assert.equal(lookups.length, 1)
  assert.equal(warnings.length, 1)
})

test("resolveVerseRange: a start verse that fails to resolve shows nothing (null)", async () => {
  const source = new ChapterStubSource({ "john:3": null }) // confirmed-absent chapter
  const result = await resolveVerseRange(
    { book: "john", chapter: 3, startVerse: 16, endVerse: 18 },
    source,
    new VerseCache(),
    new CircuitBreaker()
  )
  assert.equal(result, null)
})

test("resolveVerseRange: a thrown chapter read is a breaker failure, never a display", async () => {
  const breaker = new CircuitBreaker({ failureThreshold: 1 })
  const source = new ChapterStubSource({}, true)
  const result = await resolveVerseRange(
    { book: "john", chapter: 3, startVerse: 16, endVerse: 18 },
    source,
    new VerseCache(),
    breaker
  )
  assert.equal(result, null)
  assert.equal(breaker.canProceed(), false)
})

test("resolveVerseRange: a bilingual secondary is numbered too", async () => {
  const complete = new ChapterStubSource({ "john:3": versesForChapter("john", 3, 21, true) })
  const result = await resolveVerseRange(
    { book: "john", chapter: 3, startVerse: 16, endVerse: 17 },
    complete,
    new VerseCache(),
    new CircuitBreaker()
  )
  assert.ok(result?.secondary)
  assert.equal(result.secondary.text, "[16] texte de 16")
  assert.equal(result.secondary.translation, "ls1910")
})

test("withReadingRange: numbers a verse of the span once, and leaves anything else untouched", () => {
  const verse = makeVerse({ book: "psalm", chapter: 23, verse: 2 }, "  He maketh me to lie down ")
  const decorated = withReadingRange(verse, 1, 6)
  assert.equal(decorated.text, "[2] He maketh me to lie down")
  assert.deepEqual(decorated.readingRange, { start: 1, end: 6 })
  assert.equal(withReadingRange(decorated, 1, 6).text, "[2] He maketh me to lie down")
  assert.equal(withReadingRange(verse, 3, 6), verse)
  assert.equal(withReadingRange(verse, 2, 2), verse)
  assert.equal(numberedVerseText(4, "[4] already"), "[4] already")
})
