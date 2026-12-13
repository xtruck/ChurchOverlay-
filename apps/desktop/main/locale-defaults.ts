import type { DisplayMode } from "../../../packages/contracts"
import type { UiLanguage } from "./config-store"

/**
 * First-run defaults taken from the operating system's language.
 *
 * A church whose Windows is in French should see the setup screen in French,
 * with French verses selected, instead of having to find two English toggles
 * first. Only used before any settings are saved: once a config exists, its
 * own uiLanguage and displayMode always win.
 */

/** "fr", "fr-FR", "fr_CI", "FR-ca"… map to French; everything else, or nothing, to English. */
export function defaultUiLanguageForLocale(locale: string | null | undefined): UiLanguage {
  if (typeof locale !== "string") return "en"
  return /^fr(?:[-_]|$)/i.test(locale.trim()) ? "fr" : "en"
}

/** The verse language that goes with a first-run interface language. */
export function defaultDisplayModeForUiLanguage(uiLanguage: UiLanguage): DisplayMode {
  return uiLanguage === "fr" ? "french" : "english"
}
