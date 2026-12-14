import { test } from "node:test"
import assert from "node:assert/strict"
import { RegexDetector } from "./regex-detector"
import { evaluateBookDetection } from "./book-detection-corpus"
import { normalizeSpokenReferences } from "./spoken-reference-normalizer"
import { KnownValidVerseIndex } from "../verse/known-valid-verse-index"

// ARCHITECTURE.md section 167: the spoken book-name corpus. Before the fixes
// the score was 563/586 (oral 40/62); the floor below keeps every group at
// its measured level so a future change cannot quietly lose a book name.
const report = evaluateBookDetection(new RegexDetector())

test("book-name corpus: every case detected, no false positive", () => {
  assert.deepEqual(report.failures, [])
  assert.equal(report.correct, report.total)
  assert.ok(report.total >= 586, `corpus shrank to ${report.total}`)
  assert.deepEqual(report.falsePositives, [])
  assert.ok(report.negativeTotal >= 18)
})

test("book-name corpus: the spoken and control groups keep their size", () => {
  assert.ok((report.byGroup.oral?.total ?? 0) >= 62)
  assert.ok((report.byGroup.controle?.total ?? 0) >= 20)
})

const detector = new RegexDetector()
const index = new KnownValidVerseIndex()
const detect = (text: string) =>
  detector.detect(text).filter((r) => index.exists(r)).map((r) => `${r.book} ${r.chapter}:${r.verse}`)

test("single-chapter books quoted by verse alone get chapter 1, an explicit chapter is kept", () => {
  assert.equal(normalizeSpokenReferences("Jude verset 24"), "Jude 1 verset 24")
  assert.equal(normalizeSpokenReferences("Jude 1 verset 24"), "Jude 1 verset 24")
  assert.equal(normalizeSpokenReferences("Philémon chapitre 1 verset 6"), "Philémon chapitre 1 verset 6")
  assert.deepEqual(detect("Abdias verset 15"), ["obadiah 1:15"])
  // "Jude" is also a first name: no verse keyword, no reference.
  assert.deepEqual(detect("Jude est venu avec 2 amis"), [])
})

test("ordinals before a singular numbered book become a volume number", () => {
  assert.deepEqual(detect("première Corinthien 13 verset 4"), ["1 corinthians 13:4"])
  assert.deepEqual(detect("deuxième Chronique 7 verset 14"), ["2 chronicles 7:14"])
})

test("everyday words that are also singular book slips only count in an explicit form", () => {
  assert.deepEqual(detect("Romain 8 verset 28"), ["romans 8:28"])
  assert.deepEqual(detect("le juge 3 et le témoin 4"), [])
  assert.deepEqual(detect("un acte de foi 2 fois par jour"), [])
})

test("book names the speech engine cut in two are joined back", () => {
  assert.deepEqual(detect("Philippe yen 4 verset 13"), ["philippians 4:13"])
  assert.deepEqual(detect("Éphé siens 2 verset 8"), ["ephesians 2:8"])
  assert.deepEqual(detect("Philippe a 4 enfants"), [])
})
