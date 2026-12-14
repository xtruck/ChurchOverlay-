import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { runInNewContext } from "node:vm"
import type { SessionEntry } from "../core/session-recorder"
import {
  FRENCH_BOOK_NAMES,
  buildOfflineServiceSheet,
  groupPassages,
  passageLabel,
  recurringWords,
  weeklyReadingPlan,
} from "./offline-service-sheet"

const base = new Date(2026, 11, 14, 10, 0, 0).getTime()
const entry = (book: string, chapter: number, verse: number, minute: number, text: string): SessionEntry => ({
  reference: { book, chapter, verse },
  text,
  translation: "lsg",
  timestamp: base + minute * 60_000,
})

const SERVICE: SessionEntry[] = [
  entry("john", 3, 16, 5, "Car Dieu a tant aimé le monde qu'il a donné son Fils unique, afin que quiconque croit en lui ne périsse point, mais qu'il ait la vie éternelle."),
  entry("john", 3, 17, 6, "Dieu, en effet, n'a pas envoyé son Fils dans le monde pour qu'il juge le monde, mais pour que le monde soit sauvé par lui."),
  entry("romans", 8, 28, 20, "Nous savons, du reste, que toutes choses concourent au bien de ceux qui aiment Dieu, de ceux qui sont appelés selon son dessein."),
  entry("john", 3, 16, 31, "Car Dieu a tant aimé le monde qu'il a donné son Fils unique, afin que quiconque croit en lui ne périsse point, mais qu'il ait la vie éternelle."),
  entry("1 john", 4, 8, 40, "Celui qui n'aime pas n'a pas connu Dieu, car Dieu est amour. Le monde passe."),
]

test("groupPassages: consecutive verses join, a repeat counts as one more showing", () => {
  const passages = groupPassages(SERVICE)
  assert.deepEqual(
    passages.map((p) => [passageLabel(p, "fr"), p.showings]),
    [["Jean 3:16-17", 2], ["Romains 8:28", 1], ["1 Jean 4:8", 1]]
  )
})

test("recurringWords: only words found in two passages or more", () => {
  const words = recurringWords(groupPassages(SERVICE))
  assert.ok(words.includes("monde"), words.join(","))
  // "dessein" appears in one passage only.
  assert.ok(!words.includes("dessein"))
})

test("weeklyReadingPlan: one chapter a day, never padded", () => {
  assert.deepEqual(weeklyReadingPlan(groupPassages(SERVICE), "fr"), ["Lundi : Jean 3", "Mardi : Romains 8", "Mercredi : 1 Jean 4"])
  assert.deepEqual(weeklyReadingPlan(groupPassages(SERVICE), "en"), ["Monday: John 3", "Tuesday: Romans 8", "Wednesday: 1 John 4"])
})

test("buildOfflineServiceSheet: French sheet with 24-hour times, passages, themes and plan", () => {
  const sheet = buildOfflineServiceSheet(SERVICE, { language: "fr", organizationName: "Église Vie Nouvelle", date: new Date(base) })
  assert.match(sheet, /^Fiche du culte · Église Vie Nouvelle · 14 décembre 2026/)
  assert.match(sheet, /• 10:05 {2}Jean 3:16-17 \(affiché 2 fois\)/)
  assert.match(sheet, /« Car Dieu a tant aimé/)
  assert.match(sheet, /Mots qui reviennent : .*monde/)
  assert.match(sheet, /Lecture pour la semaine :\n• Lundi : Jean 3/)
  assert.ok(!/undefined|NaN/.test(sheet))
})

test("buildOfflineServiceSheet: no verse shown gives an honest one-liner", () => {
  const sheet = buildOfflineServiceSheet([], { language: "fr", date: new Date(base) })
  assert.match(sheet, /Aucun verset n'a été affiché pendant ce culte\./)
})

test("FRENCH_BOOK_NAMES matches the dashboard table in reference-format.js", () => {
  const source = readFileSync(join(__dirname, "..", "..", "..", "..", "apps", "desktop", "renderer", "reference-format.js"), "utf8")
  const context: { ChurchOverlayReferenceFormat?: { FRENCH_BOOK_NAMES: Record<string, string> } } = {}
  runInNewContext(source, context)
  assert.deepEqual({ ...FRENCH_BOOK_NAMES }, { ...context.ChurchOverlayReferenceFormat?.FRENCH_BOOK_NAMES })
})
