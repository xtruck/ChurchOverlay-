import test from "node:test"
import assert from "node:assert/strict"
import {
  formatGlossaryForWhisperPrompt,
  MAX_CHURCH_GLOSSARY_TERMS,
  normalizeChurchGlossary,
} from "./church-glossary"

test("normalizeChurchGlossary: deduplicates, strips control chars, and enforces count/length bounds", () => {
  const result = normalizeChurchGlossary("Pasteur Martin, pasteur martin\nÉzéchiel\u0000\n  Esdras ; Néhémie")
  assert.deepEqual(result, ["Pasteur Martin", "Ézéchiel", "Esdras", "Néhémie"])

  const tooLong = "x".repeat(60)
  assert.deepEqual(normalizeChurchGlossary([tooLong, "Abdias"]), ["Abdias"])

  const many = Array.from({ length: 100 }, (_, i) => `Terme ${i}`)
  assert.equal(normalizeChurchGlossary(many).length, MAX_CHURCH_GLOSSARY_TERMS)
})

test("formatGlossaryForWhisperPrompt: respects character ceiling without cutting a term mid-word", () => {
  const formatted = formatGlossaryForWhisperPrompt(["Pasteur Jean", "Éphésiens", "Sanctification", "Rédemption"], 28)
  assert.equal(formatted, "Pasteur Jean, Éphésiens")
})
