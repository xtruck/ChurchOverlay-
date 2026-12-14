import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { runInNewContext } from "node:vm"

// ARCHITECTURE.md section 170: the History view's aggregation and the
// Settings scrollspy moved out of dashboard.js into globalThis modules
// (history-view.js, settings-nav.js). These tests pin their behaviour
// directly, and the script order that makes them available to dashboard.js.

const REPO_ROOT = join(__dirname, "..", "..", "..", "..")
const RENDERER = join(REPO_ROOT, "apps", "desktop", "renderer")
const formatSource = readFileSync(join(RENDERER, "reference-format.js"), "utf8")
const historySource = readFileSync(join(RENDERER, "history-view.js"), "utf8")
const navSource = readFileSync(join(RENDERER, "settings-nav.js"), "utf8")
const html = readFileSync(join(RENDERER, "index.html"), "utf8")

type Reference = { book: string; chapter: number; verse: number; verseEnd?: number }
type Entry = { reference: Reference; text?: string; translation?: string; timestamp: number }
type Summary = {
  total: number
  dayCount: number
  bookCount: number
  topBook: { book: string; count: number } | null
  topVerses: { key: string; count: number; text: string; translation?: string; reference: Reference }[]
  days: { day: string; count: number; entries: Entry[] }[]
}
type HistoryModule = {
  referenceKey: (ref: Reference) => string
  isFrenchTranslation: (t: unknown) => boolean
  bookLabel: (book: string, french: boolean) => string
  referenceLabel: (ref: Reference, french: boolean) => string
  excerpt: (text: string, max?: number) => string
  summarizeHistory: (entries: unknown, options?: { dateKey?: (ts: number) => string; topLimit?: number; dayLimit?: number }) => Summary
}

function loadHistory(): HistoryModule {
  const context: { ChurchOverlayHistory?: HistoryModule } = {}
  runInNewContext(formatSource, context)
  runInNewContext(historySource, context)
  assert.ok(context.ChurchOverlayHistory)
  return context.ChurchOverlayHistory
}

function loadNav(): { activeGroupId: (groups: { id: string; top: number }[], offset: number, atBottom?: boolean) => string | null } {
  const context: { ChurchOverlaySettingsNav?: ReturnType<typeof loadNav> } = {}
  runInNewContext(navSource, context)
  assert.ok(context.ChurchOverlaySettingsNav)
  return context.ChurchOverlaySettingsNav
}

const DAY = (ts: number) => (ts < 1000 ? "2026-12-07" : "2026-12-14")

test("history labels: French names for French translations or a French interface, never raw ids", () => {
  const h = loadHistory()
  assert.equal(h.referenceLabel({ book: "john", chapter: 3, verse: 16 }, true), "Jean 3:16")
  assert.equal(h.referenceLabel({ book: "psalm", chapter: 23, verse: 1 }, true), "Psaumes 23:1")
  assert.equal(h.referenceLabel({ book: "1 john", chapter: 4, verse: 8, verseEnd: 10 }, false), "1 John 4:8-10")
  assert.equal(h.bookLabel("song of solomon", false), "Song Of Solomon")
  assert.equal(h.isFrenchTranslation("LSG"), true)
  assert.equal(h.isFrenchTranslation("kjv"), false)
  assert.equal(h.isFrenchTranslation(undefined), false)
})

test("history summary: counts, ranking, books and services", () => {
  const h = loadHistory()
  const john = { book: "john", chapter: 3, verse: 16 }
  const psalm = { book: "psalm", chapter: 23, verse: 1 }
  const entries: Entry[] = [
    { reference: john, text: "For God so loved", translation: "kjv", timestamp: 10 },
    { reference: psalm, text: "The Lord is my shepherd", translation: "kjv", timestamp: 20 },
    { reference: john, text: "Car Dieu a tant aimé", translation: "lsg", timestamp: 2000 },
    { reference: { book: "john", chapter: 1, verse: 1 }, text: "Au commencement", translation: "lsg", timestamp: 1500 },
  ]
  const s = h.summarizeHistory(entries, { dateKey: DAY })
  const top = s.topVerses[0]!
  const today = s.days[0]!
  const lastWeek = s.days[1]!
  assert.equal(s.total, 4)
  assert.equal(s.dayCount, 2)
  assert.equal(s.bookCount, 2)
  assert.deepEqual({ ...s.topBook }, { book: "john", count: 3 })
  assert.equal(top.key, "john 3:16")
  assert.equal(top.count, 2)
  // The latest showing gives the text and translation shown in the row.
  assert.equal(top.text, "Car Dieu a tant aimé")
  assert.equal(top.translation, "lsg")
  // Newest service first, its verses in the order they were shown.
  assert.equal(today.day, "2026-12-14")
  assert.deepEqual(Array.from(today.entries, (e) => e.timestamp), [1500, 2000])
  assert.equal(lastWeek.count, 2)
})

test("history summary: ranges count apart, ties keep the latest first, junk is ignored", () => {
  const h = loadHistory()
  const s = h.summarizeHistory(
    [
      { reference: { book: "john", chapter: 3, verse: 16 }, timestamp: 1 },
      { reference: { book: "john", chapter: 3, verse: 16, verseEnd: 18 }, timestamp: 2 },
      null,
      { reference: null, timestamp: 3 },
    ],
    { dateKey: DAY }
  )
  assert.equal(s.total, 2)
  assert.deepEqual(Array.from(s.topVerses, (v) => v.key), ["john 3:16-18", "john 3:16"])
  assert.equal(h.summarizeHistory(undefined).total, 0)
  assert.equal(h.summarizeHistory([]).topBook, null)
})

test("history excerpt: whole words, an ellipsis, short text untouched", () => {
  const h = loadHistory()
  assert.equal(h.excerpt("  Car   Dieu a tant aimé  "), "Car Dieu a tant aimé")
  const long = "Car Dieu a tant aimé le monde qu'il a donné son Fils unique, afin que quiconque croit en lui ne périsse point"
  const short = h.excerpt(long, 40)
  assert.ok(short.endsWith("…"))
  assert.ok(short.length <= 41)
  assert.ok(!/\s…$/.test(short))
})

test("settings nav: the group being read is the last one whose top passed the offset", () => {
  const { activeGroupId } = loadNav()
  const groups = [
    { id: "a", top: 0 },
    { id: "b", top: 400 },
    { id: "c", top: 900 },
  ]
  assert.equal(activeGroupId(groups, 120), "a")
  assert.equal(activeGroupId([{ id: "a", top: -300 }, { id: "b", top: 80 }, { id: "c", top: 600 }], 120), "b")
  assert.equal(activeGroupId(groups, 120, true), "c")
  assert.equal(activeGroupId([], 120), null)
})

test("renderer scripts: history-view.js and settings-nav.js load after reference-format.js and before dashboard.js", () => {
  const order = [...html.matchAll(/<script src="\.\/([a-z-]+\.js)"><\/script>/g)].map((m) => m[1])
  const at = (name: string) => order.indexOf(name)
  assert.ok(at("reference-format.js") >= 0 && at("history-view.js") > at("reference-format.js"))
  assert.ok(at("settings-nav.js") > 0 && at("settings-nav.js") < at("dashboard.js"))
  assert.ok(at("history-view.js") < at("dashboard.js"))
})
