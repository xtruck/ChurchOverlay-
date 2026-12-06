import type { VerseReference } from "../../../packages/contracts"
import type { OfflineBibleData } from "../verse/offline-verse-source"
import { OFFLINE_BIBLE_BOOK_KEYS } from "../verse/offline-bible-book-keys"
import { KnownValidVerseIndex } from "../verse/known-valid-verse-index"
import { quoteTokens } from "./quote-matcher"

/**
 * ARCHITECTURE.md section 142.5 — Offline Local Vector-Cosine Semantic Proposer.
 *
 * Owner-approved bounded vector search:
 * - 100% offline, pure TypeScript, zero network or cloud LLM cost.
 * - Opt-in (default OFF) and ALWAYS SUGGESTION-ONLY (verse:pending, never
 *   verse:show). Only FINAL transcripts ever enter propose().
 * - Combines L2-normalized sparse TF-IDF vectors over:
 *   1) Stemmed content tokens (morphological variants like aimer/aimé/aiment)
 *   2) Character 4-grams (robust to ASR spelling drift)
 *   3) Curated French/English biblical concept dimensions (catches common
 *      paraphrases like "offert son enfant unique" -> John 3:16 or "mon guide
 *      ne me laisse manquer de rien" -> Psalm 23:1)
 * - Every returned reference is validated against KnownValidVerseIndex.
 * - Enforces a bounded per-reference cooldown so the operator queue never
 *   gets spammed during a sermon.
 */

export const DEFAULT_VECTOR_MIN_SCORE = 0.34
export const DEFAULT_VECTOR_MIN_MARGIN = 0.05
export const DEFAULT_VECTOR_COOLDOWN_MS = 60_000
const MAX_COOLDOWN_ENTRIES = 128

const CATALOG_ID_BY_OFFLINE_KEY: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(OFFLINE_BIBLE_BOOK_KEYS).map(([catalogId, offlineKey]) => [offlineKey, catalogId])
)

const STOPWORDS = new Set([
  "le", "la", "les", "un", "une", "des", "du", "de", "d", "et", "en", "a", "au", "aux",
  "que", "qui", "quoi", "dont", "ou", "il", "elle", "ils", "elles", "je", "tu", "nous",
  "vous", "on", "ce", "cet", "cette", "ces", "se", "sa", "son", "ses", "mon", "ma", "mes",
  "ton", "ta", "tes", "ne", "pas", "plus", "pour", "par", "sur", "avec", "dans", "est",
  "sont", "etait", "car", "mais", "si", "tout", "tous", "toute", "toutes", "comme", "point",
  "afin", "qu", "l", "n", "s", "c", "m", "t", "y", "the", "and", "for", "that", "with",
  "this", "from", "have", "are", "was", "but", "not", "you", "all", "his", "her", "they",
])

/**
 * Theological / biblical paraphrase concept buckets. Words in the same bucket
 * project onto a shared concept dimension (`@concept:<id>`) alongside their
 * literal stemmed tokens so paraphrased preaching still gets positive cosine
 * similarity against the target verse.
 */
const CONCEPT_GROUPS: Readonly<Record<string, readonly string[]>> = {
  love: ["aime", "aimer", "amour", "aiment", "aimant", "charite", "love", "loved", "loving"],
  world: ["monde", "humanite", "terre", "world", "earth"],
  son: ["fils", "enfant", "unique", "begotten", "son"],
  give: ["donne", "donner", "offert", "offrir", "envoye", "envoyer", "gave", "given", "sent"],
  eternal: ["eternel", "eternelle", "eternellement", "toujours", "everlasting", "eternal"],
  believe: ["croit", "croire", "croyant", "foi", "confiance", "believe", "believeth", "faith"],
  perish: ["perisse", "perir", "perdu", "mort", "mourir", "perish", "death", "die"],
  shepherd: ["berger", "pasteur", "brebis", "troupeau", "paturage", "shepherd", "flock", "pasture"],
  lack: ["manquerai", "manquer", "manque", "besoin", "want", "lack"],
  valley: ["vallee", "ombre", "tenebres", "obscurite", "valley", "shadow", "darkness"],
  fear: ["crains", "craindre", "crainte", "peur", "effroi", "redoute", "fear", "afraid"],
  grace: ["grace", "faveur", "misericorde", "bonte", "compassion", "pardon", "mercy"],
  peace: ["paix", "repos", "tranquillite", "calme", "peace", "rest"],
  strength: ["force", "fort", "fortifie", "puissance", "puis", "strength", "strengtheneth", "power"],
  good: ["bien", "concourent", "bonte", "favorable", "good", "together"],
  way: ["chemin", "voie", "verite", "vie", "way", "truth", "life"],
  light: ["lumiere", "lampe", "flambeau", "clarte", "light", "lamp"],
  pray: ["prier", "priere", "priez", "invoque", "supplication", "demander", "pray", "prayer"],
}

const TOKEN_TO_CONCEPTS: ReadonlyMap<string, readonly string[]> = (() => {
  const map = new Map<string, string[]>()
  for (const [concept, words] of Object.entries(CONCEPT_GROUPS)) {
    for (const word of words) {
      let list = map.get(word)
      if (!list) {
        list = []
        map.set(word, list)
      }
      list.push(`@c:${concept}`)
    }
  }
  return map
})()

export type VectorProposal = {
  readonly reference: VerseReference
  readonly score: number
  readonly runnerUpScore: number
}

export type OfflineVectorProposerOptions = {
  readonly minScore?: number
  readonly minMargin?: number
  readonly cooldownMs?: number
  readonly now?: () => number
  readonly validIndex?: KnownValidVerseIndex
}

function lightStem(token: string): string {
  if (token.length <= 4) return token
  return token.replace(/(ements|ement|tions|tion|aient|erait|eront|isse|issent|ent|ant|ait|ais|era|ons|ez|es|s)$/, "")
}

function extractFeatures(text: string): Map<string, number> {
  const tokens = quoteTokens(text)
  const weights = new Map<string, number>()

  for (const token of tokens) {
    if (token.length < 3 || STOPWORDS.has(token)) continue
    const stem = lightStem(token)
    weights.set(`w:${stem}`, (weights.get(`w:${stem}`) ?? 0) + 1.5)

    // Character 4-grams capture morphological / ASR phonetic overlap
    if (token.length >= 4) {
      for (let i = 0; i <= token.length - 4; i++) {
        const gram = `g:${token.slice(i, i + 4)}`
        weights.set(gram, (weights.get(gram) ?? 0) + 0.35)
      }
    }

    // Biblical concept projection
    const concepts = TOKEN_TO_CONCEPTS.get(token) ?? TOKEN_TO_CONCEPTS.get(stem)
    if (concepts) {
      for (const c of concepts) {
        weights.set(c, (weights.get(c) ?? 0) + 1.8)
      }
    }
  }

  return weights
}

type SparseVector = readonly [string, number][]

export class OfflineVectorProposer {
  private readonly minScore: number
  private readonly minMargin: number
  private readonly cooldownMs: number
  private readonly now: () => number
  private readonly validIndex: KnownValidVerseIndex

  private readonly references: VerseReference[] = []
  private readonly rawFeatures: Map<string, number>[] = []
  private readonly df = new Map<string, number>()
  /** feature -> flattened [docId, normalizedWeight, ...] */
  private readonly inverted = new Map<string, { docId: number; weight: number }[]>()
  private readonly recentCooldown = new Map<string, number>()
  private finalized = false

  constructor(
    data: OfflineBibleData,
    options: OfflineVectorProposerOptions = {},
    populate = true
  ) {
    this.minScore = options.minScore ?? DEFAULT_VECTOR_MIN_SCORE
    this.minMargin = options.minMargin ?? DEFAULT_VECTOR_MIN_MARGIN
    this.cooldownMs = options.cooldownMs ?? DEFAULT_VECTOR_COOLDOWN_MS
    this.now = options.now ?? (() => Date.now())
    this.validIndex = options.validIndex ?? new KnownValidVerseIndex()

    if (populate) {
      for (const [ref, text] of OfflineVectorProposer.versesOf(data)) {
        this.addVerse(ref, text)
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
    options: OfflineVectorProposerOptions = {},
    sliceMs = 15
  ): Promise<OfflineVectorProposer> {
    const proposer = new OfflineVectorProposer(data, options, false)
    let sliceStart = Date.now()
    for (const [ref, text] of OfflineVectorProposer.versesOf(data)) {
      proposer.addVerse(ref, text)
      if (Date.now() - sliceStart >= sliceMs) {
        await new Promise<void>((resolve) => setImmediate(resolve))
        sliceStart = Date.now()
      }
    }
    proposer.finalize()
    return proposer
  }

  private addVerse(reference: VerseReference, text: string): void {
    if (!this.validIndex.exists(reference)) return
    const features = extractFeatures(text)
    if (features.size === 0) return
    this.references.push(reference)
    this.rawFeatures.push(features)
    for (const key of features.keys()) {
      this.df.set(key, (this.df.get(key) ?? 0) + 1)
    }
  }

  private finalize(): void {
    const N = this.references.length
    if (N === 0) {
      this.finalized = true
      return
    }
    for (let docId = 0; docId < N; docId++) {
      const raw = this.rawFeatures[docId] as Map<string, number>
      const weighted: [string, number][] = []
      let normSq = 0
      for (const [feat, tf] of raw) {
        const idf = Math.log(1 + N / (1 + (this.df.get(feat) ?? 1))) + 1
        const w = tf * idf
        weighted.push([feat, w])
        normSq += w * w
      }
      const norm = Math.sqrt(normSq) || 1
      for (const [feat, w] of weighted) {
        const unit = w / norm
        let list = this.inverted.get(feat)
        if (!list) {
          list = []
          this.inverted.set(feat, list)
        }
        list.push({ docId, weight: unit })
      }
    }
    // Release raw feature maps after inverted index construction to keep memory compact
    this.rawFeatures.length = 0
    this.finalized = true
  }

  private vectorizeQuery(text: string): SparseVector {
    const raw = extractFeatures(text)
    const N = Math.max(1, this.references.length)
    const weighted: [string, number][] = []
    let normSq = 0
    for (const [feat, tf] of raw) {
      if (!this.inverted.has(feat)) continue
      const idf = Math.log(1 + N / (1 + (this.df.get(feat) ?? 1))) + 1
      const w = tf * idf
      weighted.push([feat, w])
      normSq += w * w
    }
    const norm = Math.sqrt(normSq) || 1
    return weighted.map(([feat, w]) => [feat, w / norm])
  }

  resetCooldowns(): void {
    this.recentCooldown.clear()
  }

  /**
   * Propose at most one high-confidence semantic verse match for a FINAL
   * transcript. Caller MUST route any match to `verse:pending` only.
   */
  propose(finalTranscript: string): VectorProposal | null {
    if (!this.finalized || this.references.length === 0) return null
    const contentCount = quoteTokens(finalTranscript).filter((t) => t.length >= 3 && !STOPWORDS.has(t)).length
    if (contentCount < 4) return null

    const queryVec = this.vectorizeQuery(finalTranscript)
    if (queryVec.length === 0) return null

    const dotProducts = new Map<number, number>()
    for (const [feat, qWeight] of queryVec) {
      const postings = this.inverted.get(feat)
      if (!postings) continue
      for (const entry of postings) {
        dotProducts.set(entry.docId, (dotProducts.get(entry.docId) ?? 0) + qWeight * entry.weight)
      }
    }

    let bestDoc = -1
    let bestScore = 0
    let runnerUpScore = 0
    for (const [docId, score] of dotProducts) {
      if (score > bestScore) {
        runnerUpScore = bestScore
        bestScore = score
        bestDoc = docId
      } else if (score > runnerUpScore) {
        runnerUpScore = score
      }
    }

    if (bestDoc < 0 || bestScore < this.minScore) return null
    if (bestScore - runnerUpScore < this.minMargin) return null

    const reference = this.references[bestDoc] as VerseReference
    const key = `${reference.book}:${reference.chapter}:${reference.verse}`
    const now = this.now()
    const lastSuggested = this.recentCooldown.get(key)
    if (lastSuggested !== undefined && now - lastSuggested < this.cooldownMs) {
      return null
    }
    this.recentCooldown.set(key, now)
    if (this.recentCooldown.size > MAX_COOLDOWN_ENTRIES) {
      const oldest = this.recentCooldown.keys().next().value
      if (oldest !== undefined) this.recentCooldown.delete(oldest)
    }

    return {
      reference,
      score: Number(bestScore.toFixed(4)),
      runnerUpScore: Number(runnerUpScore.toFixed(4)),
    }
  }
}
