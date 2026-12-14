import { nullProto } from "../../../packages/shared/type-guards"
import type { VerseDetector, VerseReference } from "../../../packages/contracts"
import { normalizeSpokenReferences } from "./spoken-reference-normalizer"
import { BOOK_CATALOG } from "../verse/book-catalog"
import { RANGE_TAIL } from "./range-tail"
import { VerseRangeDetector, type DetectedVerseRange } from "./verse-range-detector"

// Backward-compatible re-export: RANGE_TAIL moved to its own cycle-free
// module (range-tail.ts) when the range detector landed (section 145).
export { RANGE_TAIL }

/**
 * v1 VerseDetector implementation (ARCHITECTURE.md section 12, section 50).
 *
 * Recognizes the explicit "Book Chapter:Verse" pattern: a single
 * capitalized word (optionally prefixed by 1/2/3, e.g. "1 Corinthians"),
 * followed by "chapter:verse" digits.
 *
 * CORRECTIF (found via resolve-transcript-verses.test.ts, a sentence
 * starting with a capitalized word right before the reference — "Read
 * John 3:16..."): an earlier version of this pattern allowed the book
 * group to greedily consume *any* run of consecutive capitalized words
 * (`(?:\s+[A-Z][A-Za-z]+)*`), intended to support multi-word book names.
 * Regex greediness doesn't backtrack away from a longer match that still
 * lets the rest of the pattern succeed, so "Read John 3:16" parsed as
 * book="Read John" instead of book="John" — a real, silent misdetection,
 * not a hallucination-guard case (KnownValidVerseIndex correctly rejects
 * "read john", but the real, intended reference was lost along with it).
 * The book group is now exactly one optionally-numeral-prefixed word;
 * this only ever supported numeral-prefixed multi-word names like
 * "1 Corinthians" in the first place (a true multi-word, non-numeral name
 * like "Song of Solomon" was never correctly handled either way — see the
 * module-level limitation noted in earlier sessions), so this is a strict
 * correctness improvement with no coverage loss.
 *
 * This detector is purely syntactic. It does NOT know which book names are
 * real, and it does not check whether a chapter/verse combination actually
 * exists — that is the Known-Valid Verse Index's job (ARCHITECTURE.md
 * section 15), applied downstream. Per AGENTS.md section 12, this detector
 * never calls APIs, accesses the filesystem/cache, or sends WebSocket
 * messages, and it never fetches or renders anything.
 *
 * CORRECTIF (found while adding French voice-command support — the app's
 * primary deployment target is a French-speaking church): the book-name
 * group used `[A-Z][A-Za-z]+`, which only matches plain ASCII letters.
 * French book names routinely start with an accented capital ("Ésaïe",
 * "Éphésiens"), and JS's `\b` word-boundary is defined in terms of `\w`
 * (`[A-Za-z0-9_]` only) — it does NOT treat an accented letter as a "word"
 * character, so a leading `\b` before "É" simply fails to find a boundary
 * there at all, silently rejecting the ENTIRE reference before
 * normalizeBookName() ever runs. Fixed with `\p{L}`/`\p{Lu}` (Unicode
 * "letter"/"uppercase letter" properties, requiring the `u` flag) for the
 * book-name group, and manual Unicode-aware boundary assertions
 * (`(?<![\p{L}\d])` / `(?![\p{L}\d])`) in place of `\b`, verified against
 * both plain-ASCII and accented book names before shipping — not assumed
 * to "just work" from adding the `u` flag alone.
 *
 * CORRECTIF (ARCHITECTURE.md section 72 — confirmed with the user via a
 * real live-testing session): the book-name group originally required an
 * uppercase first letter (`\p{Lu}`), relying entirely on the ASR
 * provider capitalizing spoken book names correctly. In practice Whisper
 * capitalizes proper nouns it recognizes as such, but several real book
 * names double as ordinary English/French words ("Job", "Acts", "Mark",
 * "James", "Numbers", "Actes") and are routinely transcribed lowercase
 * mid-sentence — silently losing a genuine reference the same way the
 * "Read John 3:16" greedy-match bug above did, for a different reason.
 * Relaxed to `\p{L}` (any letter, either case) so a lowercase-transcribed
 * real book name is no longer syntactically excluded before it ever
 * reaches the book-name group.
 *
 * This does NOT reopen the "does not know which book names are real"
 * boundary this detector otherwise holds to (see the class doc comment
 * above) — STOPWORDS below is a small, fixed list of common short
 * function words (articles/prepositions/conjunctions), not book-catalog
 * knowledge, added purely to keep this same relaxation from resurrecting
 * the "the meeting starts at 3:16 today" false-candidate case the
 * capitalization requirement used to filter out as a side effect. Any
 * other lowercase word directly before "N:M" — real book name or not —
 * still produces a candidate; existence is, as always, KnownValidVerseIndex's
 * job downstream, not this detector's.
 */
const REFERENCE_PATTERN = new RegExp(
  String.raw`(?<![\p{L}\d])((?:[123]\s+)?\p{L}[\p{L}]+)\s+(\d{1,3}):(\d{1,3})(?!${RANGE_TAIL}\d)(?![\p{L}\d])`,
  "gu"
)
// CORRECTIF (observed live, 2026-09-23): a real service reading references
// aloud produced ASR output with a comma after every spoken pause — not
// just between the chapter number and "verset" (already tolerated below),
// but also right after the book name and right after the keyword itself,
// e.g. "abacuc, 4, verset, 2". The previous pattern required plain
// whitespace (`\s+`) at those two positions, so a comma there broke the
// match entirely — a real reference silently lost, not just a stylistic
// miss. All three separators are now `[\s,]+` (one or more of whitespace
// or comma, comma optional but never the *only* required character),
// which still refuses to match a run-together "abacuc4verset2" with no
// separator at all.
// CORRECTIF (found by dry-running the pipeline with natural spoken phrasing,
// 2026-11-15): a preacher saying the reference with the spoken conjunction —
// "Jean 3 et verset 16", "John 3 and verse 16" — was missed entirely: the
// pattern required the keyword to follow the chapter number directly. The
// conjunction is only accepted BETWEEN the number and a reference keyword,
// so ordinary enumeration ("3 et 16 personnes") can never half-match; the
// keyword is still what anchors the reference reading.
const SPOKEN_REFERENCE_PATTERN = new RegExp(
  String.raw`(?<![\p{L}\d])((?:[123]\s+)?\p{L}[\p{L}]+)[\s,]+(\d{1,3})(?:[\s,]+(?:et|and)[\s,]+|[\s,]+)(?:chapitre|chapter|versets?|verses?|le\s+versets?|the\s+verses?)[\s,]+(\d{1,3})(?!${RANGE_TAIL}\d)(?![\p{L}\d])`,
  "giu"
)

// CORRECTIF (found investigating a verse-range navigation question,
// 2026-09-23): the pattern above only covers "BOOK NUMBER KEYWORD NUMBER"
// ("Jean 3 chapitre 16"). It does NOT cover the equally natural full
// French/English prose form where BOTH keywords are spoken — "Proverbes
// chapitre 1, verset 5" or "Proverbs chapter 1 verse 5". There, the book
// group above would greedily match "chapitre" itself as the book name
// (it directly precedes a number), silently losing the real book. In
// practice NavigationCommandDetector's own BOOK_CHAPTER_VERSE_PATTERN
// already handles this exact phrasing independently and correctly, so no
// verse was ever actually lost end-to-end — but this detector's own
// output was still wrong on its own terms, and a future phrasing variant
// not covered by the navigation detector could have been silently lost.
// Mirrors NavigationCommandDetector's own pattern shape.
// CORRECTIF (ARCHITECTURE.md section 101, found by probing natural French):
// the second keyword gained the same optional "le/the" tolerance the first
// keyword's own alternation and NavigationCommandDetector's
// BOOK_CHAPTER_VERSE_PATTERN already had. "Jean chapitre 3, verset 16"
// matched but "Jean chapitre 3, le verset 16" — the exact same sentence
// with French's article — silently produced nothing here. No verse was lost
// end-to-end (the navigation detector resolved it), but this detector's own
// output was wrong on its own terms, the same reasoning as the CORRECTIF
// above.

// CORRECTIF (found by dry-running the pipeline, 2026-11-15, the same gap as
// SPOKEN_REFERENCE_PATTERN above): "First Samuel chapter sixteen and verse
// seven" normalized to "1 Samuel chapter 16 and verse 7" — and then matched
// nothing, because this pattern also required the verse keyword to follow the
// chapter number directly. The same optional conjunction slot fixes it; the
// "au/à/a/dans le/in/at" link in front of "chapter" is untouched (it sits
// BEFORE the keyword, not between the two numbers).
const SPOKEN_REFERENCE_DOUBLE_KEYWORD_PATTERN = new RegExp(
  String.raw`(?<![\p{L}\d])((?:[123]\s+)?\p{L}[\p{L}]+)(?:[\s,]+(?:au|à|a|dans\s+le|in|at))?[\s,]+(?:chapitre|chapter)[\s,]+(\d{1,3})(?:[\s,]+(?:et|and)[\s,]+|[\s,]+)(?:le\s+|the\s+)?(?:versets?|verses?)[\s,]+(\d{1,3})(?!${RANGE_TAIL}\d)(?![\p{L}\d])`,
  "giu"
)

// The written/dictated compact forms ASR actually produces for a pause
// between chapter and verse: "Jean 3.16", "Romains 8, 28", and the bare
// spoken "Ésaïe 53 5". Two numbers straight after a word, nothing else.
// The trailing guard refuses a third number glued on ("3.16.2", "8, 28:3")
// so a decimal or a time never half-matches. Book existence is, as always,
// KnownValidVerseIndex's job.
const COMPACT_REFERENCE_PATTERN = new RegExp(
  String.raw`(?<![\p{L}\d])((?:[123]\s+)?\p{L}[\p{L}]+)[\s,]+(\d{1,3})(?:\s*[.,]\s*|\s+)(\d{1,3})(?!${RANGE_TAIL}\d)(?![\p{L}\d]|\s*[.,:]\s*\d)`,
  "gu"
)

// The two pattern sets collect() iterates, hoisted to module level so a
// detect() call no longer re-allocates its array (the detector instance is
// shared and long-lived; every transcript, partials included, paid for a
// fresh array). Same membership as the inline list it replaces.
const EXPLICIT_PATTERNS: readonly RegExp[] = [
  REFERENCE_PATTERN,
  SPOKEN_REFERENCE_PATTERN,
  SPOKEN_REFERENCE_DOUBLE_KEYWORD_PATTERN,
]
const DETECT_PATTERNS: readonly RegExp[] = [...EXPLICIT_PATTERNS, COMPACT_REFERENCE_PATTERN]

// Deliberately small and conservative: only the short function words most
// likely to coincidentally precede a "N:M"-shaped pattern in ordinary
// transcribed speech (English and French). Not an attempt at a general
// stopword list, and not book-catalog knowledge — see the CORRECTIF above.
// CORRECTIF (2026-09-23, alongside SPOKEN_REFERENCE_DOUBLE_KEYWORD_PATTERN
// above): "chapitre"/"chapter"/"verset"/"verse" added. The double-keyword
// prose form ("Proverbes chapitre 1, verset 5") makes SPOKEN_REFERENCE_
// PATTERN's own book group greedily match "chapitre" itself as the book
// name (it directly precedes a number too) — a spurious extra candidate,
// harmless once filtered here (no real book is named "chapitre"/"verset"),
// alongside the correct one the new pattern above produces.
export const STOPWORDS = new Set([
  "at", "is", "in", "on", "to", "the", "a", "an", "and", "or", "but", "of",
  "it", "was", "were", "be", "by", "with", "for", "as", "that", "this",
  "le", "la", "les", "un", "une", "des", "de", "du", "et", "ou", "mais",
  "est", "sont", "etait", "dans", "sur", "pour", "par", "avec", "que",
  "qui", "ce", "cette",
  "chapitre", "chapter", "verset", "verse", "versets", "verses",
])

/**
 * Typographic forms an ASR (or its smart-formatting) can emit around a
 * reference, folded to the plain "Jean 3:16" the patterns expect: zero-width
 * characters and a BOM are dropped, the full-width colon becomes ":", and the
 * French typographic space around a colon between digits ("Jean 3 : 16",
 * with a normal, no-break or narrow no-break space) is closed up. Pure text
 * folding; it adds no book knowledge and no reference the speaker did not say.
 */
export function normalizeAsrTypography(text: string): string {
  return text
    .replace(/[​-‍⁠﻿]/g, "")
    .replace(/：/g, ":")
    .replace(/(\d)\s*:\s*(\d)/g, "$1:$2")
}

// A bare "word N M" (no colon, no "verset"/"chapitre") followed by a unit, a month or a time word is
// ordinary speech about quantities and dates ("Marc 12 14 personnes", "Jean 3 16 septembre",
// "Job 1 5 times"), not a reference. Only applied to the compact form: an explicit colon or keyword
// is a deliberate reference whatever follows it.
const COMPACT_FORM_TRAILING_NON_REFERENCE_WORDS = new Set([
  "personne", "personnes", "people", "persons", "person", "ans", "an", "annees", "annee", "years", "year",
  "fois", "times", "minutes", "minute", "min", "heures", "heure", "hours", "hour", "h", "jours", "jour", "days", "day",
  "mois", "months", "month", "semaines", "semaine", "weeks", "week", "secondes", "seconds",
  "euros", "euro", "dollars", "dollar", "francs", "pourcent", "percent", "fcfa", "xof",
  "janvier", "fevrier", "mars", "avril", "mai", "juin", "juillet", "aout", "septembre", "octobre", "novembre", "decembre",
  "january", "february", "march", "april", "june", "july", "august", "september", "october", "november", "december",
  "membres", "members", "freres", "soeurs", "enfants", "children", "kilos", "km", "metres", "meters",
  // Prose that follows a bare "Jean 3 16" in ordinary speech ("Jean 3 16 dit ..."): not a reference.
  // The explicit "Jean 3:16" / "Jean 3 verset 16" forms are never affected.
  "dit", "disait", "dis", "disent", "says", "said", "say", "nous", "vous", "ils", "elles", "they",
])

export function compactFormFollowedByNonReferenceWord(text: string, matchEnd: number): boolean {
  const next = /^[\s,.]*(%|\p{L}+)/u.exec(text.slice(matchEnd))
  if (!next) return false
  const word = next[1] as string
  return word === "%" || COMPACT_FORM_TRAILING_NON_REFERENCE_WORDS.has(stripAccents(word).toLowerCase())
}

// Book aliases that are also everyday words with numbers after them ("un grand
// nombre 12 14 personnes"): accepted only with "verset"/"chapitre" or a colon.
export const COMPACT_FORM_EXCLUDED_WORDS = new Set(["nombre", "romain", "juge", "acte", "hebreu"])

/** Words an operator approved as mis-hearings of a book name (see learned-aliases.ts). Read at detect time, so approvals apply live. */
export interface LearnedAliasLookup {
  get(word: string): string | undefined
}

export type RegexDetectorOptions = { readonly learnedAliases?: LearnedAliasLookup }

export class RegexDetector implements VerseDetector {
  private readonly learnedAliases: LearnedAliasLookup | undefined
  // Innovation pass (section 145): the range capability rides on the SAME
  // instance (asVerseRangeDetector looks it up structurally), sharing this
  // detector's learned aliases and normalization.
  private readonly rangeDetector: VerseRangeDetector

  constructor(options: RegexDetectorOptions = {}) {
    this.learnedAliases = options.learnedAliases
    this.rangeDetector = new VerseRangeDetector(options)
  }

  detect(rawText: string): VerseReference[] {
    return this.collect(rawText, true)
  }

  /** Only the explicit forms (colon, "verset"/"chapitre" keyword): never the bare compact "Name N M" form. */
  detectExplicit(rawText: string): VerseReference[] {
    return this.collect(rawText, false)
  }

  /**
   * Innovation pass (ARCHITECTURE.md section 145): spoken/written verse RANGES
   * ("verset 5 à 7", "verses 16 to 18", "3:16-18"). A range tail suppresses the
   * single-reference match (see RANGE_TAIL), so a range utterance resolves
   * exactly once — here, not as a truncated single. Results are candidates:
   * detectValidatedRanges applies the hallucination guard downstream.
   */
  detectRanges(rawText: string): readonly DetectedVerseRange[] {
    if (!/\d/.test(normalizeAsrTypography(rawText))) return []
    return this.rangeDetector.detectRanges(rawText)
  }

  private collect(rawText: string, includeCompact: boolean): VerseReference[] {
    const references: VerseReference[] = []
    const text = normalizeSpokenReferences(normalizeAsrTypography(rawText), isCatalogBookWord)

    // Every pattern below requires two digit groups, and the spoken-form
    // normalizer has already rewritten number words into digits — so a
    // normalized text with no digit anywhere cannot match, and the three or
    // four full-text scans (plus their per-match filtering) are skipped for
    // the digit-free partials that make up most of a live transcript stream.
    // The check must stay AFTER normalizeSpokenReferences: number words
    // ("Psaume cent dix-neuf") only become digits there, so a
    // pre-normalization check would drop real references. Measured
    // (detection-path.bench.ts): ~23 -> ~18 us on digit-free partials — the
    // spoken-form normalization above this line dominates the remaining cost;
    // what this saves is the pattern scans and per-match filtering.
    if (!/\d/.test(text)) return []

    for (const pattern of includeCompact ? DETECT_PATTERNS : EXPLICIT_PATTERNS) {
      for (const match of text.matchAll(pattern)) {
        const rawBook = match[1]
        const rawChapter = match[2]
        const rawVerse = match[3]
        if (!rawBook || !rawChapter || !rawVerse) continue

        let book = normalizeBookName(rawBook)
        if (STOPWORDS.has(book)) continue
        // An operator-approved mishearing, in EXPLICIT forms only (a colon, or "verset"/"chapitre"): a learned
        // word may also be an everyday word, so it never matches the bare "word N M" form.
        if (!CATALOG_IDS.has(book) && this.learnedAliases && pattern !== COMPACT_REFERENCE_PATTERN) {
          const learned = this.learnedAliases.get(stripAccents(rawBook).toLowerCase())
          if (learned !== undefined) book = learned
        }
        // Bare "word N M" with an ordinary-word book ("un grand nombre 12 14 personnes")
        // is not a reference; those words need an explicit keyword or colon.
        if (pattern === COMPACT_REFERENCE_PATTERN && COMPACT_FORM_EXCLUDED_WORDS.has(stripAccents(rawBook).toLowerCase())) continue
        if (pattern === COMPACT_REFERENCE_PATTERN && compactFormFollowedByNonReferenceWord(text, (match.index ?? 0) + match[0].length)) continue

        references.push({
          book,
          chapter: Number.parseInt(rawChapter, 10),
          verse: Number.parseInt(rawVerse, 10),
        })
      }
    }

    const seen = new Set<string>()
    const unique: VerseReference[] = []
    for (const ref of references) {
      const key = `${ref.book}:${ref.chapter}:${ref.verse}`
      if (!seen.has(key)) {
        seen.add(key)
        unique.push(ref)
      }
    }
    return unique
  }
}

/**
 * AUDIT TS-08: keys ("book chapter:verse", the suggestionKey() shape) of references that appear in the text ONLY as the bare compact
 * "Name N M" form ("il y avait Jean 5 6 qui", "Daniel 3 4"). That form collides with ordinary speech
 * (first-name books followed by two numbers), so the pipeline never auto-shows it: the operator confirms.
 */
export function compactOnlyReferenceKeys(text: string): ReadonlySet<string> {
  const detector = new RegexDetector()
  const key = (r: VerseReference): string => `${r.book} ${r.chapter}:${r.verse}`
  const explicit = new Set(detector.detectExplicit(text).map(key))
  return new Set(detector.detect(text).map(key).filter((k) => !explicit.has(k)))
}

/**
 * Strips combining diacritical marks (accents) via Unicode NFD
 * decomposition — "Ésaïe" -> "esaie". Used so ASR output that may or may
 * not preserve accents correctly still normalizes to the same lookup key
 * either way. Exported for reuse by NavigationCommandDetector's own
 * French phrase matching (ARCHITECTURE.md section 65 French support).
 */
export function stripAccents(text: string): string {
  let hasNonAscii = false
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) >= 128) {
      hasNonAscii = true
      break
    }
  }
  if (!hasNonAscii) return text
  return text.normalize("NFD").replace(/[̀-ͯ]/g, "")
}

/**
 * French book-name aliases, mapping an accent-stripped, lowercased French
 * name to BOOK_CATALOG's existing English-based canonical id — no new
 * dataset (BOOK_CATALOG's ids/chapter-verse-counts are unchanged), just a
 * second way to name the same 66 entries. Added because the app's primary
 * deployment target is a French-speaking church (confirmed explicitly):
 * without this, a French sermon's spoken references ("Jean 3:16",
 * "Romains 8:28") would never resolve at all, since normalizeBookName()
 * previously only trimmed/lowercased without translating.
 */
export const FRENCH_BOOK_ALIASES: Readonly<Record<string, string>> = nullProto({
  genese: "genesis",
  exode: "exodus",
  levitique: "leviticus",
  nombres: "numbers",
  deuteronome: "deuteronomy",
  josue: "joshua",
  juges: "judges",
  ruth: "ruth",
  "1 samuel": "1 samuel",
  "2 samuel": "2 samuel",
  "1 rois": "1 kings",
  "2 rois": "2 kings",
  "1 chroniques": "1 chronicles",
  "2 chroniques": "2 chronicles",
  esdras: "ezra",
  nehemie: "nehemiah",
  esther: "esther",
  job: "job",
  psaumes: "psalm",
  psaume: "psalm",
  proverbes: "proverbs",
  ecclesiaste: "ecclesiastes",
  "cantique des cantiques": "song of solomon",
  cantique: "song of solomon",
  cantiques: "song of solomon",
  esaie: "isaiah",
  // ARCHITECTURE.md section 102 (found by probing the real detector with
  // French book names): French uses TWO names for this book, and only one
  // was known. "Ésaïe" is the Louis Segond title, but "Isaïe" is the form
  // most French speakers actually say (and how several French translations
  // print it) — "Isaïe 53 verset 5" and "isaie 53 5" detected nothing at
  // all before this entry. Unambiguous: no other book name or French word
  // collides with it.
  isaie: "isaiah",
  jeremie: "jeremiah",
  lamentations: "lamentations",
  ezechiel: "ezekiel",
  daniel: "daniel",
  osee: "hosea",
  joel: "joel",
  amos: "amos",
  abdias: "obadiah",
  jonas: "jonah",
  michee: "micah",
  nahum: "nahum",
  habacuc: "habakkuk",
  // Observed live (2026-09): Whisper repeatedly transcribed this book
  // name with the initial "H" dropped entirely ("abacuc", not
  // "habacuc") across a real multi-minute test reading through it
  // chapter by chapter — not a one-off, the same drop recurred
  // consistently for this specific word.
  abacuc: "habakkuk",
  // Observed live (2026-09-23), same test-reading session: also heard as
  // "Abaku" (trailing "c" dropped as well as the leading "H").
  abaku: "habakkuk",
  // Observed live (2026-09-29): two further Whisper misses on the same
  // book, neither an "H"-drop of the above — "Bakouk" (also missing the
  // leading vowel) and "Babouct" (the middle consonant swapped, trailing
  // "c" heard as "ct"). Both attempts failed to detect at all in that
  // session's log (near-miss "À Babouct un le verset" never resolved).
  bakouk: "habakkuk",
  babouct: "habakkuk",
  // Observed live (2026-09-30, same production run as the "Bakouk"/
  // "Babouct" session above, on the very next read-through of the same
  // book): "Abououct" (extra vowel run, trailing "ct") and "Bakouct" (a
  // blend of "Bakouk" and "Babouct" — leading vowel dropped like "Bakouk",
  // trailing "ct" like "Babouct"). Both near-missed in that run's log
  // ("Abououct un le verset", "À Bakouct un le verset") and never resolved.
  abououct: "habakkuk",
  bakouct: "habakkuk",
  sophonie: "zephaniah",
  aggee: "haggai",
  zacharie: "zechariah",
  malachie: "malachi",
  matthieu: "matthew",
  marc: "mark",
  luc: "luke",
  jean: "john",
  actes: "acts",
  romains: "romans",
  "1 corinthiens": "1 corinthians",
  "2 corinthiens": "2 corinthians",
  galates: "galatians",
  ephesiens: "ephesians",
  philippiens: "philippians",
  colossiens: "colossians",
  "1 thessaloniciens": "1 thessalonians",
  "2 thessaloniciens": "2 thessalonians",
  "1 timothee": "1 timothy",
  "2 timothee": "2 timothy",
  tite: "titus",
  philemon: "philemon",
  hebreux: "hebrews",
  jacques: "james",
  "1 pierre": "1 peter",
  "2 pierre": "2 peter",
  "1 jean": "1 john",
  "2 jean": "2 john",
  "3 jean": "3 john",
  jude: "jude",
  apocalypse: "revelation",
})

/**
 * ARCHITECTURE.md section 105: a second, deliberately separate tier from
 * FRENCH_BOOK_ALIASES above. That table holds each book's ONE correct
 * French name; this one holds known-common MISHEARINGS and grammatical-
 * number mismatches (singular spoken where the id is plural, or vice
 * versa) in either language — kept apart so the "this is the correct
 * French name" table stays exactly that, and so each entry here can be
 * reasoned about and reviewed on its own terms.
 *
 * Two evidence sources, both cited per entry:
 *   - "Observed live" — an exact mishearing seen in a real session's log
 *     (the same standard section 102/section 149's habakkuk aliases used).
 *   - "Grammatical" — the canonical id is singular/plural in a way a
 *     natural spoken sentence routinely isn't (e.g. English "Psalms" is
 *     the near-universal spoken plural, but BOOK_CATALOG's id is the
 *     singular "psalm"; "1 Chronicle" is a plausible singular mishearing
 *     of the always-plural "1 Chronicles"). Not a guess about mishearing
 *     patterns — a fact about the two ordinary word forms in question.
 *
 * Short, high-collision-risk books (Job, Ruth, Acts, Judges, Kings, Numbers,
 * Hebrew) are deliberately left alone: FRENCH_BOOK_ALIASES already accepts
 * real-word collisions gated only by the surrounding "BOOK N:M" pattern
 * (jean/marc/luc/actes/romains/jacques/pierre/hebreux), and adding a SECOND
 * common-word alias for the same book only compounds that risk for no
 * proven gap. "Song of Solomon" is out of scope here: the detector's own
 * book-name group only ever captures one (optionally numeral-prefixed)
 * word (see the class doc comment above), so no alias — one word or
 * several — can make a three-word title match; that needs a regex change,
 * not an alias.
 */
export const PHONETIC_BOOK_ALIASES: Readonly<Record<string, string>> = nullProto({
  // Genesis — English vowel-shift mishearing.
  genisis: "genesis",
  // Exodus — English vowel-shift mishearing.
  exidus: "exodus",
  // Leviticus — English ending mishearing.
  leviticous: "leviticus",
  // Deuteronomy — Observed live (2026-09-29): "Théorème" and "Théonome"
  // (a real French word and a near-word respectively) for "Deutéronome".
  theoreme: "deuteronomy",
  theonome: "deuteronomy",
  // Deuteronomy — English dropped-vowel mishearing.
  duteronomy: "deuteronomy",
  // Joshua — English mishearing.
  joshuah: "joshua",
  // 1/2 Chronicles — Grammatical: the id is always plural; "chronique"
  // (French) / "chronicle" (English) is the equally natural singular a
  // preacher might actually say.
  "1 chronique": "1 chronicles",
  "2 chronique": "2 chronicles",
  "1 chronicle": "1 chronicles",
  "2 chronicle": "2 chronicles",
  // Ezra — French trailing-consonant-drop mishearing ("Esdras" -> "Esdra").
  esdra: "ezra",
  // Samuel — common vowel-order spelling error; numbered to keep the two
  // catalog entries distinct.
  "1 samual": "1 samuel",
  "2 samual": "2 samuel",
  // Nehemiah — French "H"-drop mishearing (same pattern as Habakkuk's
  // "abacuc"/"abaku"), plus a dropped-final-vowel and an English
  // dropped-"H" mishearing.
  neemie: "nehemiah",
  nehemi: "nehemiah",
  nehemia: "nehemiah",
  // Habakkuk — alternate spellings; English sometimes writes one k, while
  // French ASR may use "ou" for the final /u/ sound.
  habakuk: "habakkuk",
  habacuk: "habakkuk",
  abakuk: "habakkuk",
  habacouc: "habakkuk",
  abacouc: "habakkuk",
  // Numbers — Observed live (2026-10-12): "dans nombre un, le verset 2" heard
  // twice for "Nombres 1:2" (the ASR dropped the plural -s). "nombre" is also
  // an ordinary French word, so this is the same accepted-risk shape as
  // "Jean"/"Marc": it only matches inside the "BOOK N:M" pattern, and the
  // known-valid index still decides whether the reference exists.
  nombre: "numbers",
  // Esther — French "H"-drop mishearing. No English alias added: "Easter"
  // is a real, unrelated English word one "H"-drop away from "Esther",
  // and the collision is worth avoiding even at this pattern's low risk.
  ester: "esther",
  // Psalm — Grammatical: "Psalms" is the near-universal spoken English
  // plural; BOOK_CATALOG's id, matching its own singular chapter-heading
  // convention, is "psalm".
  psalms: "psalm",
  // Proverbs — Grammatical: the singular a preacher might say in either language.
  proverbe: "proverbs",
  proverb: "proverbs",
  // Ecclesiastes — Observed live (2026-09-29): "Écrisage" for "Ecclésiaste".
  ecrisage: "ecclesiastes",
  // Ecclesiastes — French single-c and dropped-final-e mishearings.
  eclesiaste: "ecclesiastes",
  eclesiastes: "ecclesiastes",
  // Ecclesiastes — common phonetic spellings of the unstressed middle syllable.
  ecclesiasties: "ecclesiastes",
  ecclesiastis: "ecclesiastes",
  // Isaiah — English dropped-"H" mishearing (mirrors "Ésaïe"/"Isaïe"
  // already being two full French names for this book).
  isaia: "isaiah",
  // Jeremiah — English dropped-"H" mishearing, and the common English
  // first name "Jeremy" (same accepted-risk shape as "Jonas"/"Joel"/
  // "Amos"/"Jean"/"Marc" above — gated by the surrounding "N:M" pattern).
  jeremia: "jeremiah",
  jeremy: "jeremiah",
  jeremias: "jeremiah",
  // Ezekiel — common English spelling variant.
  ezekial: "ezekiel",
  // Lamentations — Grammatical singular (same spelling in both languages).
  lamentation: "lamentations",
  // Zephaniah — French "ph"/"f" are pronounced identically ("Sophonie" -> "Sofonie").
  sofonie: "zephaniah",
  // Common alternate spellings and ASR omission of a silent final h.
  zephania: "zephaniah",
  // Zechariah — established English spelling variants.
  zachariah: "zechariah",
  zacharia: "zechariah",
  zecharia: "zechariah",
  // Obadiah/Malachi — final-h and vowel spellings frequently vary in transcription.
  obadia: "obadiah",
  obediah: "obadiah",
  // Hosea/Nahum — established transliteration variants.
  hoshea: "hosea",
  nahoum: "nahum",
  malachai: "malachi",
  malachias: "malachi",
  // Zechariah — established English spelling variant.
  zacharias: "zechariah",
  // Haggai — French single-g mishearing ("Aggée" -> "Agée").
  agee: "haggai",
  // Matthew — "Mathieu" (one "t") is the standard spelling of the common
  // French GIVEN NAME, and the far more common written form than the
  // Gospel's own "Matthieu" — same accepted-risk shape as "Jean"/"Marc"
  // above. Also the common English misspelling "Mathew".
  mathieu: "matthew",
  matieu: "matthew",
  mathew: "matthew",
  // 1/2 Corinthians, Ephesians, Philippians, Colossians — Grammatical
  // singular, both languages, the same reasoning as Proverbs/Chronicles
  // above: a preacher saying "in Corinthians" as often says "in
  // Corinthian" without the natural plural cue a bare book name lacks.
  "1 corinthien": "1 corinthians",
  "2 corinthien": "2 corinthians",
  "1 corinthian": "1 corinthians",
  "2 corinthian": "2 corinthians",
  "1 corintian": "1 corinthians",
  "2 corintian": "2 corinthians",
  // Observed live (2026-10-05, French Deepgram): "Corentin", "Corretien",
  // "Corretine" for "Corinthiens". Numbered only, like every volume above: a
  // bare "Corentin 5" is ambiguous between the two epistles and stays unresolved.
  "1 corentin": "1 corinthians",
  "2 corentin": "2 corinthians",
  "1 corentien": "1 corinthians",
  "2 corentien": "2 corinthians",
  "1 corretien": "1 corinthians",
  "2 corretien": "2 corinthians",
  "1 corretine": "1 corinthians",
  "2 corretine": "2 corinthians",
  "1 corintien": "1 corinthians",
  "2 corintien": "2 corinthians",
  "1 corinthienne": "1 corinthians",
  "2 corinthienne": "2 corinthians",
  ephesien: "ephesians",
  ephesian: "ephesians",
  philippien: "philippians",
  philippian: "philippians",
  colossien: "colossians",
  colossian: "colossians",
  // Galatians — singular forms occur in both English and French speech.
  galatian: "galatians",
  galatien: "galatians",
  // 1/2 Thessalonians — Observed live (2026-09-29): "saloniciens" for
  // "Thessaloniciens" (the leading "Thes" dropped entirely), plus the
  // same singular-mishearing reasoning as the group above.
  "1 saloniciens": "1 thessalonians",
  "2 saloniciens": "2 thessalonians",
  "1 thessalonicien": "1 thessalonians",
  "2 thessalonicien": "2 thessalonians",
  "1 thessalonian": "1 thessalonians",
  "2 thessalonian": "2 thessalonians",
  "1 thessalonien": "1 thessalonians",
  "2 thessalonien": "2 thessalonians",
  // 1/2 Timothy — French dropped-final-vowel mishearing ("Timothée" -> "Timothe").
  "1 timothe": "1 timothy",
  "2 timothe": "2 timothy",
  "1 timotee": "1 timothy",
  "2 timotee": "2 timothy",
  "1 timoty": "1 timothy",
  "2 timoty": "2 timothy",
  // Philemon — Observed live (2026-09-29): "Phélemone" for "Philémon".
  phelemone: "philemon",
  // Observed in a final live transcript: "Phelemon" and the partial variant
  // "Philimon" for the same book name.
  phelemon: "philemon",
  philimon: "philemon",
  // Filemon is a common phonetic spelling of the French pronunciation.
  filemon: "philemon",
  // Revelation — Grammatical: "Revelations" (with a final "s") is a very
  // common everyday English mis-pluralization of this book's actual,
  // singular title.
  revelations: "revelation",
  // Spoken-name corpus (ARCHITECTURE.md section 167): singular slips a preacher
  // or the ASR makes on books whose French title is plural ("Romain 8 verset
  // 28", "Acte 2 verset 38"), the reverse plural slip on singular titles
  // ("Genèses", "Exodes"), and other French names for the same book (Qohélet
  // for Ecclésiaste, the Darby spellings Aggé / Osée heard as "Ozée", and the
  // truncated "Jérémi"). Everyday words among them (romain, juge, acte,
  // hebreu) are also in COMPACT_FORM_EXCLUDED_WORDS, so they only count with
  // an explicit chapter/verse form, never as "le juge 3 fois".
  romain: "romans",
  hebreu: "hebrews",
  galate: "galatians",
  juge: "judges",
  acte: "acts",
  qohelet: "ecclesiastes",
  agge: "haggai",
  jeremi: "jeremiah",
  ozee: "hosea",
  geneses: "genesis",
  exodes: "exodus",
  levitiques: "leviticus",
  deuteronomes: "deuteronomy",
})

/**
 * Normalizes captured book text to a stable lookup key: trimmed, internal
 * whitespace collapsed to a single space, lowercased, accents stripped,
 * then translated through FRENCH_BOOK_ALIASES (the correct French name)
 * or PHONETIC_BOOK_ALIASES (a known mishearing/grammatical variant) if it
 * names a book that way — otherwise returned as-is (already the correct
 * id for an English name, e.g. "john" needs no translation). This is the
 * same key shape the Known-Valid Verse Index expects (see book-catalog.ts).
 */
export function normalizeBookName(rawBook: string): string {
  const normalized = stripAccents(rawBook.trim().replace(/\s+/g, " ").toLowerCase())
  return FRENCH_BOOK_ALIASES[normalized] ?? PHONETIC_BOOK_ALIASES[normalized] ?? normalized
}

export const CATALOG_IDS = new Set(BOOK_CATALOG.map((book: { readonly id: string }) => book.id))

/**
 * True when a single spoken word names a Bible book (French or English, any case/accents).
 * A numbered book's bare name counts too ("Corinthiens", "Timothy"): the catalog
 * only holds "1 corinthians", so without this a spelled-out chapter and verse
 * after "première Corinthiens" were never converted to digits.
 */
export function isCatalogBookWord(word: string): boolean {
  if (CATALOG_IDS.has(normalizeBookName(word))) return true
  return [1, 2, 3].some((n) => CATALOG_IDS.has(normalizeBookName(`${n} ${word}`)))
}
