import type { VerseReference } from "../../../packages/contracts"
import type { OfflineBibleData } from "../verse/offline-verse-source"
import { OFFLINE_BIBLE_BOOK_KEYS } from "../verse/offline-bible-book-keys"
import { quoteTokens } from "./quote-matcher"

/**
 * ARCHITECTURE.md section 142.1 — Reading Mode Auto-Follow.
 *
 * When a verse is on screen and the preacher continues reading through the
 * same chapter without re-announcing every verse number, ReadingModeTracker
 * compares incoming FINAL transcripts (never partials) against the next
 * 1..lookaheadVerses verses of the active chapter in the local Bible corpus.
 *
 * Deterministic & hallucination-safe:
 * - Only inspects existing verses of the active chapter.
 * - Requires both >= MIN_WORD_OVERLAP (default 0.40) of the target verse's
 *   distinct content tokens AND >= MIN_MATCHED_WORDS (default 3) so short
 *   filler words cannot advance the screen.
 * - Automatically disarms after IDLE_TIMEOUT_MS (default 3 minutes) or on
 *   clear().
 * - AppCore still validates every candidate through KnownValidVerseIndex and
 *   VerseSource before emitting verse:pending (default) or verse:show (opt-in).
 */

export const DEFAULT_READING_IDLE_TIMEOUT_MS = 180_000
export const DEFAULT_READING_MIN_OVERLAP = 0.4
export const DEFAULT_READING_MIN_MATCHED_WORDS = 3
export const DEFAULT_READING_LOOKAHEAD = 2
/**
 * Section 152: a long verse is often split over two or three ASR finals, and
 * no single chunk then reaches the overlap threshold. The finals heard since
 * the last lock/advance are pooled for this long (and at most
 * MAX_PENDING_FINALS of them), so a verse read in pieces still advances.
 */
export const DEFAULT_READING_POOL_WINDOW_MS = 25_000
const MAX_PENDING_FINALS = 3

const STOPWORDS = new Set([
  // French
  "le", "la", "les", "un", "une", "des", "du", "de", "d", "et", "en", "a", "au", "aux",
  "que", "qui", "quoi", "dont", "ou", "il", "elle", "ils", "elles", "je", "tu", "nous",
  "vous", "on", "ce", "cet", "cette", "ces", "se", "sa", "son", "ses", "mon", "ma", "mes",
  "ton", "ta", "tes", "ne", "pas", "plus", "pour", "par", "sur", "avec", "dans", "est",
  "sont", "etait", "car", "mais", "si", "tout", "tous", "toute", "toutes", "comme",
  // English
  "the", "and", "for", "that", "with", "this", "from", "have", "were", "are", "was",
  "but", "not", "you", "all", "can", "had", "her", "his", "him", "she", "they", "them",
  "into", "unto", "shall", "will", "then", "when", "what", "who", "which", "your",
])

export type ReadingModeOptions = {
  readonly idleTimeoutMs?: number
  readonly minOverlap?: number
  readonly minMatchedWords?: number
  readonly lookaheadVerses?: number
  readonly poolWindowMs?: number
  readonly now?: () => number
}

export type ReadingModeMatch = {
  readonly reference: VerseReference
  readonly overlap: number
  readonly matchedWords: number
}

export type ReadingModeSnapshot = {
  readonly active: boolean
  readonly anchor: VerseReference | null
  readonly expiresAt: number | null
}

function contentTokens(text: string): Set<string> {
  const tokens = quoteTokens(text)
  const result = new Set<string>()
  for (const token of tokens) {
    if (token.length < 3 || STOPWORDS.has(token)) continue
    result.add(token)
  }
  return result
}

export class ReadingModeTracker {
  private readonly idleTimeoutMs: number
  private readonly minOverlap: number
  private readonly minMatchedWords: number
  private readonly lookaheadVerses: number
  private readonly now: () => number
  private readonly poolWindowMs: number

  private anchor: VerseReference | null = null
  private lastActivityAt = 0
  private pendingFinals: { readonly at: number; readonly tokens: Set<string> }[] = []

  constructor(
    private readonly data: OfflineBibleData,
    options: ReadingModeOptions = {}
  ) {
    this.idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_READING_IDLE_TIMEOUT_MS
    this.minOverlap = options.minOverlap ?? DEFAULT_READING_MIN_OVERLAP
    this.minMatchedWords = options.minMatchedWords ?? DEFAULT_READING_MIN_MATCHED_WORDS
    this.lookaheadVerses = Math.max(1, Math.min(5, options.lookaheadVerses ?? DEFAULT_READING_LOOKAHEAD))
    this.poolWindowMs = Math.max(0, options.poolWindowMs ?? DEFAULT_READING_POOL_WINDOW_MS)
    this.now = options.now ?? (() => Date.now())
  }

  /** Lock reading follow onto a newly shown verse. */
  lock(reference: VerseReference): void {
    this.anchor = { book: reference.book, chapter: reference.chapter, verse: reference.verse }
    this.lastActivityAt = this.now()
    this.pendingFinals = []
  }

  /** Disarm reading follow (e.g., on verse:clear). */
  clear(): void {
    this.anchor = null
    this.lastActivityAt = 0
    this.pendingFinals = []
  }

  getSnapshot(): ReadingModeSnapshot {
    if (!this.anchor) return { active: false, anchor: null, expiresAt: null }
    const expiresAt = this.lastActivityAt + this.idleTimeoutMs
    if (this.now() > expiresAt) {
      this.clear()
      return { active: false, anchor: null, expiresAt: null }
    }
    return { active: true, anchor: { ...this.anchor }, expiresAt }
  }

  /**
   * Evaluate a FINAL transcript against the next verses of the locked chapter.
   * Never call with partial transcripts (AGENTS.md section 8).
   */
  matchNext(finalTranscript: string, limits: { readonly maxVerse?: number } = {}): ReadingModeMatch | null {
    const snap = this.getSnapshot()
    if (!snap.active || !snap.anchor) return null

    // Pool this final with the recent ones heard since the last lock/advance
    // (section 152), so a verse read across several finals still matches.
    const at = this.now()
    this.pendingFinals = this.pendingFinals.filter((entry) => at - entry.at <= this.poolWindowMs)
    this.pendingFinals.push({ at, tokens: contentTokens(finalTranscript) })
    if (this.pendingFinals.length > MAX_PENDING_FINALS) this.pendingFinals.shift()
    const spoken = new Set<string>()
    for (const entry of this.pendingFinals) for (const token of entry.tokens) spoken.add(token)
    if (spoken.size < this.minMatchedWords) return null

    const bookKey = OFFLINE_BIBLE_BOOK_KEYS[snap.anchor.book]
    if (!bookKey) return null
    const chapterMap = this.data[bookKey]?.[String(snap.anchor.chapter)]
    if (!chapterMap) return null

    let best: ReadingModeMatch | null = null
    for (let delta = 1; delta <= this.lookaheadVerses; delta++) {
      const nextVerseNum = snap.anchor.verse + delta
      // Section 152: an announced range bounds the follow — reading on past
      // its last verse never advances the screen out of the range.
      if (limits.maxVerse !== undefined && nextVerseNum > limits.maxVerse) break
      const verseText = chapterMap[String(nextVerseNum)]
      if (!verseText) continue

      const verseTokens = contentTokens(verseText)
      if (verseTokens.size === 0) continue

      let matched = 0
      for (const token of verseTokens) {
        if (spoken.has(token)) matched++
      }
      const overlap = matched / verseTokens.size
      const minRequired = Math.min(this.minMatchedWords, verseTokens.size)
      if (matched < minRequired || overlap < this.minOverlap) continue

      if (!best || overlap > best.overlap || (overlap === best.overlap && delta < best.reference.verse - snap.anchor.verse)) {
        best = {
          reference: { book: snap.anchor.book, chapter: snap.anchor.chapter, verse: nextVerseNum },
          overlap,
          matchedWords: matched,
        }
      }
    }

    if (best) {
      this.anchor = { ...best.reference }
      this.lastActivityAt = this.now()
      this.pendingFinals = []
    }
    return best
  }
}
