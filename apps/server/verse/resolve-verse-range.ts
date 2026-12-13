import type { Verse } from "../../../packages/contracts"
import type { Logger } from "../../../packages/shared/logger"
import type { DetectedVerseRange } from "../detector/verse-range-detector"
import { CircuitBreaker } from "./circuit-breaker"
import { VerseCache } from "./verse-cache"
import { resolveVerseDetailed, translationIdFor, type VerseLookupFailure } from "./resolve-verse"

/**
 * The bracketed verse number a verse of a range opens with ("[2] ..."), so
 * the congregation can see which verse of the reading is on screen
 * (owner request, ARCHITECTURE.md section 152). Idempotent: a text that
 * already opens with that number is returned unchanged.
 */
export function numberedVerseText(verseNumber: number, text: string): string {
  const trimmed = text.trim()
  const prefix = `[${verseNumber}]`
  return trimmed.startsWith(prefix) ? trimmed : `${prefix} ${trimmed}`
}

/**
 * Attach an announced range to ONE verse of it: the verse keeps its own
 * reference and text (now opening with its number) and gains `readingRange`,
 * which every surface renders as "Book C:start-end". A verse outside the
 * span, or a span of a single verse, is returned untouched.
 */
export function withReadingRange(verse: Verse, start: number, end: number): Verse {
  const current = verse.reference.verse
  if (end <= start || current < start || current > end) return verse
  const decorated: Verse = {
    reference: verse.reference,
    text: numberedVerseText(current, verse.text),
    translation: verse.translation,
    source: verse.source,
    readingRange: { start, end },
  }
  if (verse.secondary) {
    decorated.secondary = { ...verse.secondary, text: numberedVerseText(current, verse.secondary.text) }
  }
  return decorated
}

/**
 * Innovation pass (ARCHITECTURE.md section 145), reshaped by the owner's
 * request in section 152: a validated verse RANGE is shown verse by verse.
 * This resolves the range's START verse through the same guarded path as a
 * single reference (resolveVerseDetailed: cache -> circuit breaker ->
 * source, response validation, negative caching) and returns it alone,
 * numbered ("[1] ...") and carrying `readingRange`, so the screen reads
 * "Psaume 23:1-6" over verse 1. AppCore then advances through the span as
 * the preacher reads (Reading Mode follow, bounded to the range) or on
 * "next verse"; each later verse is resolved by that same guarded path when
 * it is reached.
 *
 * Display honesty (AGENTS.md sections 13-15): if the start verse fails,
 * nothing is shown (null) and the operator's lookup report says why. The
 * span's end is the validated end (clamped to known-valid verses and capped
 * by detectValidatedRanges / operatorTypedRange), never a guess.
 */
export async function resolveVerseRange(
  range: DetectedVerseRange,
  source: Parameters<typeof resolveVerseDetailed>[1],
  cache: VerseCache,
  circuitBreaker: CircuitBreaker,
  translation: string = translationIdFor(source) ?? "kjv",
  logger?: Logger,
  /** Called once per looked-up verse, with the failure reason or null on success. */
  onLookup?: (reference: { readonly book: string; readonly chapter: number; readonly verse: number }, failure: VerseLookupFailure | null) => void
): Promise<Verse | null> {
  const reference = { book: range.book, chapter: range.chapter, verse: range.startVerse }
  const { verse, failure } = await resolveVerseDetailed(reference, source, cache, circuitBreaker, translation, logger)
  onLookup?.(reference, failure)
  if (!verse) {
    logger?.warn({
      component: "verse-range-resolver",
      event: "range-start-unresolved",
      metadata: { book: range.book, chapter: range.chapter, startVerse: range.startVerse, endVerse: range.endVerse },
    })
    return null
  }
  return withReadingRange(verse, range.startVerse, range.endVerse)
}
