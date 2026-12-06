export type VerseReference = {
  book: string
  chapter: number
  verse: number
}

export type Verse = {
  reference: VerseReference
  text: string
  translation: string
  source: string
  /**
   * Phase 2 (ARCHITECTURE.md section 63.3): present only in bilingual
   * display mode. Additive and backward-compatible — every existing
   * reader of text/translation/reference is unaffected. In bilingual
   * mode the top-level fields carry French (primary/prioritized) and
   * this carries English (secondary), per section 63.4's overlay layout.
   */
  secondary?: {
    text: string
    translation: string
    source: string
  }
}

/** Phase 2 (ARCHITECTURE.md section 63.2). */
export type DisplayMode = "english" | "french" | "bilingual"

/**
 * Phase 2 (ARCHITECTURE.md section 65.2) — "how did this verse get shown,"
 * a dashboard-only operator-context field, never sent to the overlay/
 * audience. The adapted equivalent of the researched "confidence badge"
 * idea: this app's detection is deterministic (regex + hallucination
 * guard), not fuzzy/semantic, so there is no graduated confidence to show
 * — every accepted detection is equally "exact" by construction. What
 * genuinely varies, and is useful operator context, is the trigger.
 */
export type VerseTrigger = "detected" | "override" | "navigation" | "rundown"

/** verse:override's wire payload — a reference plus an optional operator-chosen excerpt to emphasize visually. */
export type VerseOverridePayload = VerseReference & {
  readonly highlight?: string
}

/** verse:show's actual wire payload — Verse's pure content plus the trigger and optional highlight excerpt. */
export type VerseShowPayload = Verse & {
  readonly trigger: VerseTrigger
  readonly highlight?: string
}

/**
 * Phase 2 (ARCHITECTURE.md section 65.3) — confirmed explicitly: "auto"
 * stays the default, unchanged from pre-existing behavior. Only affects
 * DETECTED references — manual override, voice navigation, and rundown
 * scene activation are all already explicit operator-driven actions and
 * are never held for confirmation.
 */
export type VerseConfirmationMode = "auto" | "review"

/**
 * ARCHITECTURE.md section 82 — purely a presentation choice for the
 * overlay; carries no effect on detection, lookup, or caching. "fullscreen"
 * is the default (confirmed with the user: verse-only display should read
 * from across a room), "lower-third" is for when video/media is on screen
 * at the same time and a full-bleed verse would cover it.
 */
export type VerseLayout = "fullscreen" | "lower-third"

/** layout:set's payload (operator -> server) and layout:update's (server -> viewers) — same shape, different direction. */
export type VerseLayoutPayload = {
  readonly layout: VerseLayout
}

/** Extension seam — v1 ships one implementation (RegexDetector). See ARCHITECTURE.md §50. */
export interface VerseDetector {
  detect(text: string): VerseReference[]
}

/** Hallucination guard: answers "does this reference exist?", never holds verse text. */
export interface VerseIndex {
  exists(reference: VerseReference): boolean
}

/** Extension seam — v1 ships one implementation (FreeApiSource). See ARCHITECTURE.md §50. */
export interface VerseSource {
  getVerse(reference: VerseReference): Promise<Verse | null>
}

/**
 * Phase 2 (ARCHITECTURE.md section 61.2). Deliberately NOT part of
 * VerseDetector: resolving "next verse" requires the current position
 * (state), while VerseDetector.detect() is a pure function of text alone.
 */
export type NavigationCommand =
  | { readonly kind: "next-verse" }
  | { readonly kind: "previous-verse" }
  | { readonly kind: "next-chapter" }
  | { readonly kind: "previous-chapter" }
  | { readonly kind: "goto-chapter"; readonly book: string; readonly chapter: number }
  | { readonly kind: "cancel" }
  /**
   * Phase 2 (ARCHITECTURE.md section 65.1): "verse 16" said after "Romans
   * chapter 8" — reuses currentPosition's book AND chapter.
   */
  | { readonly kind: "goto-bare-verse"; readonly verse: number }
/**
 * Phase 2 (ARCHITECTURE.md section 65.1): "chapter 9, verse 3" — reuses
 * currentPosition's book only.
 */
  | { readonly kind: "goto-bare-chapter-verse"; readonly chapter: number; readonly verse: number }
  /**
   * TASK 1: explicit "<book> chapitre|chapter N[,] verset|verse M" — a full
   * reference spoken in prose form. Unlike goto-chapter (no verse) and the
   * bare patterns (depend on currentPosition), this carries all three
   * components and resolves independently. French and English word orders
   * both supported. Must run BEFORE bare patterns to avoid duplicate
   * commands (the bare patterns' lookbehinds will suppress their own
   * redundant matches when this one fires first).
   */
  | { readonly kind: "goto-book-chapter-verse"; readonly book: string; readonly chapter: number; readonly verse: number }
  /** Phase 2 (ARCHITECTURE.md section 65.4): a spoken display-mode switch. */
  | { readonly kind: "goto-display-mode"; readonly mode: DisplayMode }

export interface NavigationCommandDetector {
  detect(text: string): NavigationCommand[]
}
