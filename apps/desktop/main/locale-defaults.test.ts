import { test } from "node:test"
import assert from "node:assert/strict"
import { defaultDisplayModeForUiLanguage, defaultUiLanguageForLocale } from "./locale-defaults"

test("defaultUiLanguageForLocale: French system locales give French", () => {
  for (const locale of ["fr", "fr-FR", "fr-CI", "fr_CI", "FR-ca", " fr-BE "]) {
    assert.equal(defaultUiLanguageForLocale(locale), "fr", locale)
  }
})

test("defaultUiLanguageForLocale: anything else, or nothing, gives English", () => {
  for (const locale of ["en-US", "en", "de-DE", "fra", "frisian", "", "  "]) {
    assert.equal(defaultUiLanguageForLocale(locale), "en", locale)
  }
  assert.equal(defaultUiLanguageForLocale(undefined), "en")
  assert.equal(defaultUiLanguageForLocale(null), "en")
})

test("defaultDisplayModeForUiLanguage: French interface shows French verses", () => {
  assert.equal(defaultDisplayModeForUiLanguage("fr"), "french")
  assert.equal(defaultDisplayModeForUiLanguage("en"), "english")
})
