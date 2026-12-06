import type { VerseReference } from "../../../packages/contracts"
import type { OfflineBibleData } from "./offline-verse-source"
import { OFFLINE_BIBLE_BOOK_KEYS } from "./offline-bible-book-keys"
import { KnownValidVerseIndex } from "./known-valid-verse-index"
import { quoteTokens } from "../detector/quote-matcher"

/**
 * ARCHITECTURE.md section 142.5 — Instant In-Memory BM25 Bible Keyword Search.
 *
 * Builds an inverted Okapi BM25 index over OfflineBibleData (e.g. bundled LSG
 * 1910 or any operator-imported translation). Pure TypeScript, zero external
 * dependencies, async time-sliced build so startup never stalls audio/WS.
 * Every indexed reference is validated against KnownValidVerseIndex.
 */

export type BibleSearchHit = {
  readonly reference: VerseReference
  readonly text: string
  readonly score: number
  readonly translation: string
}

type IndexedDoc = {
  readonly reference: VerseReference
  readonly text: string
  readonly normalizedText: string
  readonly length: number
}

const CATALOG_ID_BY_OFFLINE_KEY: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(OFFLINE_BIBLE_BOOK_KEYS).map(([catalogId, offlineKey]) => [offlineKey, catalogId])
)

const BM25_K1 = 1.5
const BM25_B = 0.75
const MAX_RESULTS = 25

function normalizeForPhrase(text: string): string {
  return quoteTokens(text).join(" ")
}

export class BibleSearchIndex {
  private readonly docs: IndexedDoc[] = []
  /** term -> flattened pairs [docId, termFreq, docId, termFreq, ...] */
  private readonly postings = new Map<string, number[]>()
  private totalLength = 0
  private avgDocLength = 1
  private readonly translation: string
  private readonly validIndex: KnownValidVerseIndex

  constructor(
    data: OfflineBibleData,
    translation = "ls1910",
    validIndex: KnownValidVerseIndex = new KnownValidVerseIndex(),
    populate = true
  ) {
    this.translation = translation
    this.validIndex = validIndex
    if (populate) {
      for (const [reference, text] of BibleSearchIndex.versesOf(data)) {
        this.addDoc(reference, text)
      }
      this.finalize()
    }
  }

  private static *versesOf(data: OfflineBibleData): Generator<[VerseReference, string]> {
    for (const [offlineKey, chapters] of Object.entries(data)) {
      const book = CATALOG_ID_BY_OFFLINE_KEY[offlineKey]
      if (!book) continue
      for (const [chapter, verses] of Object.entries(chapters)) {
        for (const [verse, text] of Object.entries(verses)) {
          yield [{ book, chapter: Number(chapter), verse: Number(verse) }, text]
        }
      }
    }
  }

  static async buildAsync(
    data: OfflineBibleData,
    translation = "ls1910",
    validIndex: KnownValidVerseIndex = new KnownValidVerseIndex(),
    sliceMs = 15
  ): Promise<BibleSearchIndex> {
    const idx = new BibleSearchIndex(data, translation, validIndex, false)
    let sliceStart = Date.now()
    for (const [reference, text] of BibleSearchIndex.versesOf(data)) {
      idx.addDoc(reference, text)
      if (Date.now() - sliceStart >= sliceMs) {
        await new Promise<void>((resolve) => setImmediate(resolve))
        sliceStart = Date.now()
      }
    }
    idx.finalize()
    return idx
  }

  private addDoc(reference: VerseReference, text: string): void {
    if (!this.validIndex.exists(reference)) return
    const tokens = quoteTokens(text)
    if (tokens.length === 0) return

    const docId = this.docs.length
    this.docs.push({
      reference,
      text,
      normalizedText: tokens.join(" "),
      length: tokens.length,
    })
    this.totalLength += tokens.length

    const tfMap = new Map<string, number>()
    for (const token of tokens) {
      tfMap.set(token, (tfMap.get(token) ?? 0) + 1)
    }
    for (const [term, tf] of tfMap) {
      let list = this.postings.get(term)
      if (!list) {
        list = []
        this.postings.set(term, list)
      }
      list.push(docId, tf)
    }
  }

  private finalize(): void {
    this.avgDocLength = this.docs.length > 0 ? this.totalLength / this.docs.length : 1
  }

  get size(): number {
    return this.docs.length
  }

  search(query: string, limit = 10): BibleSearchHit[] {
    const cappedLimit = Math.max(1, Math.min(MAX_RESULTS, Math.floor(limit)))
    const rawTokens = quoteTokens(query)
    if (rawTokens.length === 0 || this.docs.length === 0) return []

    const uniqueTerms = Array.from(new Set(rawTokens)).slice(0, 16)
    const normalizedQuery = normalizeForPhrase(query)
    const scores = new Map<number, number>()
    const N = this.docs.length

    for (const term of uniqueTerms) {
      const list = this.postings.get(term)
      if (!list) continue
      const df = list.length / 2
      const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5))
      for (let i = 0; i < list.length; i += 2) {
        const docId = list[i] as number
        const tf = list[i + 1] as number
        const docLen = (this.docs[docId] as IndexedDoc).length
        const numer = tf * (BM25_K1 + 1)
        const denom = tf + BM25_K1 * (1 - BM25_B + BM25_B * (docLen / this.avgDocLength))
        scores.set(docId, (scores.get(docId) ?? 0) + idf * (numer / denom))
      }
    }

    if (scores.size === 0) return []

    const hits: BibleSearchHit[] = []
    for (const [docId, baseScore] of scores) {
      const doc = this.docs[docId] as IndexedDoc
      let finalScore = baseScore
      if (uniqueTerms.length >= 2 && doc.normalizedText.includes(normalizedQuery)) {
        finalScore *= 1.5
      }
      hits.push({
        reference: doc.reference,
        text: doc.text,
        score: Number(finalScore.toFixed(4)),
        translation: this.translation,
      })
    }

    hits.sort((a, b) => b.score - a.score || a.reference.book.localeCompare(b.reference.book))
    return hits.slice(0, cappedLimit)
  }
}
