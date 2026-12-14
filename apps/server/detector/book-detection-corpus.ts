/**
 * Section 167: a fixed, spoken-style corpus for measuring how well book names
 * are recognised (French first, then English). Each case is a phrase as a
 * transcription engine would write it, with the reference a listener would
 * expect. `evaluateBookDetection` scores any detector against it, so the
 * before/after numbers in ARCHITECTURE.md come from this one file.
 */
import { BOOK_CATALOG } from "../verse/book-catalog"

export type BookDetectionCase = { readonly text: string; readonly expected: string; readonly group: string }

type Detector = { detect(text: string): readonly { book: string; chapter: number; verse: number }[] }

/** French (Louis Segond) names in catalog order. */
const FRENCH_NAMES: readonly string[] = [
  "Genèse", "Exode", "Lévitique", "Nombres", "Deutéronome", "Josué", "Juges", "Ruth", "1 Samuel", "2 Samuel",
  "1 Rois", "2 Rois", "1 Chroniques", "2 Chroniques", "Esdras", "Néhémie", "Esther", "Job", "Psaumes", "Proverbes",
  "Ecclésiaste", "Cantique des cantiques", "Ésaïe", "Jérémie", "Lamentations", "Ézéchiel", "Daniel", "Osée", "Joël", "Amos",
  "Abdias", "Jonas", "Michée", "Nahum", "Habacuc", "Sophonie", "Aggée", "Zacharie", "Malachie", "Matthieu",
  "Marc", "Luc", "Jean", "Actes", "Romains", "1 Corinthiens", "2 Corinthiens", "Galates", "Éphésiens", "Philippiens",
  "Colossiens", "1 Thessaloniciens", "2 Thessaloniciens", "1 Timothée", "2 Timothée", "Tite", "Philémon", "Hébreux", "Jacques", "1 Pierre",
  "2 Pierre", "1 Jean", "2 Jean", "3 Jean", "Jude", "Apocalypse",
]

const NUMBER_WORDS_FR = ["", "un", "deux", "trois", "quatre", "cinq", "six", "sept", "huit", "neuf", "dix", "onze", "douze", "treize", "quatorze", "quinze", "seize"]
const ORDINAL_FR: Record<string, readonly string[]> = {
  "1": ["premier", "première", "1er", "1re", "première épître aux"],
  "2": ["deuxième", "second", "2e", "deuxième épître aux"],
  "3": ["troisième", "3e"],
}
const ORDINAL_EN: Record<string, readonly string[]> = { "1": ["First", "1st"], "2": ["Second", "2nd"], "3": ["Third", "3rd"] }

function stripAccents(text: string): string {
  return text.normalize("NFD").replace(/[̀-ͯ]/g, "")
}

/** A chapter and verse that exist in every book: single-chapter books get 1:N. */
function sampleRef(chapters: readonly number[]): { chapter: number; verse: number } {
  return chapters.length === 1 ? { chapter: 1, verse: 3 } : { chapter: 2, verse: 3 }
}

function generatedCases(): BookDetectionCase[] {
  const cases: BookDetectionCase[] = []
  BOOK_CATALOG.forEach((book, i) => {
    const fr = FRENCH_NAMES[i] as string
    const { chapter, verse } = sampleRef(book.chapters)
    const expected = `${book.id} ${chapter}:${verse}`
    const numbered = /^(\d) (.+)$/.exec(fr)
    cases.push({ text: `${fr} chapitre ${chapter} verset ${verse}`, expected, group: "fr-formel" })
    cases.push({ text: `${fr} ${chapter} verset ${verse}`, expected, group: "fr-formel" })
    cases.push({ text: `${fr} ${chapter}:${verse}`, expected, group: "fr-formel" })
    cases.push({ text: `${stripAccents(fr).toLowerCase()} ${chapter} verset ${verse}`, expected, group: "fr-sans-accents" })
    cases.push({ text: `${fr} chapitre ${NUMBER_WORDS_FR[chapter]} verset ${NUMBER_WORDS_FR[verse]}`, expected, group: "fr-nombres-en-lettres" })
    if (numbered) {
      const [, n, base] = numbered as unknown as [string, string, string]
      for (const ordinal of ORDINAL_FR[n] ?? []) {
        cases.push({ text: `${ordinal} ${base} chapitre ${chapter} verset ${verse}`, expected, group: "fr-livres-numerotes" })
      }
    }
    cases.push({ text: `${book.name} chapter ${chapter} verse ${verse}`, expected, group: "en-formel" })
    const enNumbered = /^(\d) (.+)$/.exec(book.name)
    if (enNumbered) {
      const [, n, base] = enNumbered as unknown as [string, string, string]
      for (const ordinal of ORDINAL_EN[n] ?? []) cases.push({ text: `${ordinal} ${base} ${chapter}:${verse}`, expected, group: "en-livres-numerotes" })
    }
  })
  return cases
}

/**
 * How preachers and transcription engines really say it: singular/plural
 * slips, "la lettre aux…", split words, other names for the same book.
 */
const SPOKEN_CASES: readonly BookDetectionCase[] = [
  // Singular forms of plural names (very common in speech and in transcripts).
  ["Romain 8 verset 28", "romans 8:28"],
  ["Hébreu 11 verset 1", "hebrews 11:1"],
  ["Galate 5 verset 22", "galatians 5:22"],
  ["Juge 6 verset 12", "judges 6:12"],
  ["Éphésien 2 verset 8", "ephesians 2:8"],
  ["Philippien 4 verset 13", "philippians 4:13"],
  ["Colossien 3 verset 23", "colossians 3:23"],
  ["Lamentation 3 verset 22", "lamentations 3:22"],
  ["Proverbe 3 verset 5", "proverbs 3:5"],
  ["Psaume 23 verset 1", "psalm 23:1"],
  ["Acte 2 verset 38", "acts 2:38"],
  ["première Corinthien 13 verset 4", "1 corinthians 13:4"],
  ["deuxième Chronique 7 verset 14", "2 chronicles 7:14"],
  ["première Thessalonicien 5 verset 17", "1 thessalonians 5:17"],
  // "La lettre / l'épître aux…", "le livre de…".
  ["lisons dans la lettre aux Romains chapitre 12 verset 2", "romans 12:2"],
  ["l'épître aux Hébreux chapitre 11 verset 6", "hebrews 11:6"],
  ["l'épître de Jacques chapitre 1 verset 5", "james 1:5"],
  ["le livre de Josué chapitre 1 verset 9", "joshua 1:9"],
  ["le livre des Nombres chapitre 6 verset 24", "numbers 6:24"],
  ["le livre des Actes chapitre 1 verset 8", "acts 1:8"],
  ["Actes des apôtres chapitre 2 verset 38", "acts 2:38"],
  ["l'évangile selon Jean chapitre 3 verset 16", "john 3:16"],
  ["l'évangile de Luc chapitre 15 verset 11", "luke 15:11"],
  // Numbered books said with "épître" and the full form.
  ["première épître de Pierre chapitre 5 verset 7", "1 peter 5:7"],
  ["deuxième épître à Timothée chapitre 3 verset 16", "2 timothy 3:16"],
  ["première épître aux Thessaloniciens chapitre 5 verset 17", "1 thessalonians 5:17"],
  ["première épître de Jean chapitre 1 verset 9", "1 john 1:9"],
  ["premier livre des Rois chapitre 18 verset 37", "1 kings 18:37"],
  ["deuxième livre des Chroniques chapitre 7 verset 14", "2 chronicles 7:14"],
  ["premier livre de Samuel chapitre 17 verset 45", "1 samuel 17:45"],
  // Other names for the same book.
  ["Isaïe 53 verset 5", "isaiah 53:5"],
  ["Qohélet 3 verset 1", "ecclesiastes 3:1"],
  ["Cantique 2 verset 4", "song of solomon 2:4"],
  ["le Cantique des Cantiques chapitre 2 verset 4", "song of solomon 2:4"],
  ["Révélation 3 verset 20", "revelation 3:20"],
  ["Abacuc 2 verset 4", "habakkuk 2:4"],
  ["Aggé 1 verset 5", "haggai 1:5"],
  ["Mathieu 6 verset 33", "matthew 6:33"],
  ["Ezekiel 37 verset 4", "ezekiel 37:4"],
  ["Esaïe 40 verset 31", "isaiah 40:31"],
  ["Jérémi 29 verset 11", "jeremiah 29:11"],
  ["Michée 6 verset 8", "micah 6:8"],
  ["Ozée 6 verset 6", "hosea 6:6"],
  ["Sophonie 3 verset 17", "zephaniah 3:17"],
  ["Néhémie 8 verset 10", "nehemiah 8:10"],
  ["Philémon verset 6", "philemon 1:6"],
  ["Jude verset 24", "jude 1:24"],
  ["Abdias verset 15", "obadiah 1:15"],
  // Splits and slips the transcription engines make on rare names.
  ["Philippe yen 4 verset 13", "philippians 4:13"],
  ["Éphé siens 2 verset 8", "ephesians 2:8"],
  ["première Thessalo niciens 5 verset 17", "1 thessalonians 5:17"],
  ["Deutéronomes 31 verset 6", "deuteronomy 31:6"],
  ["Genèses 1 verset 1", "genesis 1:1"],
  ["Lévitiques 19 verset 18", "leviticus 19:18"],
  ["Exodes 14 verset 14", "exodus 14:14"],
  ["Malachi 3 verset 10", "malachi 3:10"],
  ["Zacharia 4 verset 6", "zechariah 4:6"],
  // English as preachers say it.
  ["Psalms 23 verse 1", "psalm 23:1"],
  ["Song of Songs 2 verse 4", "song of solomon 2:4"],
  ["the book of Romans chapter 8 verse 28", "romans 8:28"],
  ["First John 1 verse 9", "1 john 1:9"],
  ["Revelations 21 verse 4", "revelation 21:4"],
].map(([text, expected]) => ({ text: text as string, expected: expected as string, group: "oral" }))

/** Ordinary speech that must NOT produce a reference. */
export const NEGATIVE_PHRASES: readonly string[] = [
  "un grand nombre 12 14 personnes sont venues",
  "le juge a parlé 2 fois en 10 minutes",
  "il était romain et il avait 3 enfants",
  "nous sommes 3 cents personnes 2 dimanches de suite",
  "page 12 ligne 4 du programme",
  "ouvrez à 10 heures 30 s'il vous plaît",
  "Marc est arrivé à 8 heures avec 5 amis",
  "il y a 2 ans et 3 mois",
  "the meeting starts at 10 30",
  "we had 12 people and 4 visitors",
]

/**
 * Control set, written AFTER the fixes of ARCHITECTURE.md section 167 and
 * never tuned against: it shows how the detector does on phrasings it was not
 * adjusted for. Keep it untouched when changing the detector; add new misses
 * to SPOKEN_CASES instead and write fresh control cases.
 */
const CONTROL_CASES: readonly BookDetectionCase[] = [
  ["Ouvrons nos Bibles dans Romains chapitre 12 verset 2", "romans 12:2"],
  ["lisons ensemble Ésaïe 53 verset 5", "isaiah 53:5"],
  ["la lettre aux Hébreux chapitre 12 verset 1", "hebrews 12:1"],
  ["dans le livre de Josué 1 verset 9", "joshua 1:9"],
  ["deuxième Timothée 3 verset 16", "2 timothy 3:16"],
  ["premier Pierre chapitre 5 verset 7", "1 peter 5:7"],
  ["Proverbe 3 verset 5", "proverbs 3:5"],
  ["le Psaume 91 verset 1", "psalm 91:1"],
  ["Matthieu six trente-trois", "matthew 6:33"],
  ["Jean trois verset seize", "john 3:16"],
  ["Lamentation 3 verset 22", "lamentations 3:22"],
  ["Michée 6 verset 8", "micah 6:8"],
  ["Habacuc 2 verset 4", "habakkuk 2:4"],
  ["Malachie 3 verset 10", "malachi 3:10"],
  ["Colossien 3 verset 23", "colossians 3:23"],
  ["troisième Jean verset 2", "3 john 1:2"],
  ["Esther 4 verset 14", "esther 4:14"],
  ["Néhémie 8 verset 10", "nehemiah 8:10"],
  ["Jacques 1 verset 5", "james 1:5"],
  ["Apocalypse 3 verset 20", "revelation 3:20"],
].map(([text, expected]) => ({ text: text as string, expected: expected as string, group: "controle" }))

/** Ordinary sentences written with the control set, never tuned against either. */
export const CONTROL_NEGATIVE_PHRASES: readonly string[] = [
  "les actes de cette semaine 2 réunions et 3 visites",
  "un acte de foi 2 fois par jour",
  "le juge 3 et le témoin 4",
  "Jude est venu avec 2 amis",
  "Philippe a 4 enfants et 13 petits enfants",
  "nous avons lu 3 versets 2 fois",
  "le premier roi 5 ans plus tard",
  "à la page 7 verset 3 du livret",
]

export const BOOK_DETECTION_CASES: readonly BookDetectionCase[] = [...generatedCases(), ...SPOKEN_CASES, ...CONTROL_CASES]

export type BookDetectionReport = {
  readonly total: number
  readonly correct: number
  readonly byGroup: Readonly<Record<string, { total: number; correct: number }>>
  readonly failures: readonly { text: string; expected: string; got: string }[]
  readonly falsePositives: readonly { text: string; got: string }[]
  readonly negativeTotal: number
}

const CATALOG_IDS = new Set(BOOK_CATALOG.map((b) => b.id))

/** Only references to real catalog books count, as downstream validation would keep. */
function firstCatalogReference(detector: Detector, text: string): string {
  const ref = detector.detect(text).find((r) => CATALOG_IDS.has(r.book))
  return ref ? `${ref.book} ${ref.chapter}:${ref.verse}` : "(rien)"
}

export function evaluateBookDetection(detector: Detector): BookDetectionReport {
  const byGroup: Record<string, { total: number; correct: number }> = {}
  const failures: { text: string; expected: string; got: string }[] = []
  let correct = 0
  for (const c of BOOK_DETECTION_CASES) {
    const got = firstCatalogReference(detector, c.text)
    const g = (byGroup[c.group] ??= { total: 0, correct: 0 })
    g.total++
    if (got === c.expected) {
      correct++
      g.correct++
    } else failures.push({ text: c.text, expected: c.expected, got })
  }
  const falsePositives = [...NEGATIVE_PHRASES, ...CONTROL_NEGATIVE_PHRASES].map((text) => ({ text, got: firstCatalogReference(detector, text) })).filter((r) => r.got !== "(rien)")
  const negativeTotal = NEGATIVE_PHRASES.length + CONTROL_NEGATIVE_PHRASES.length
  return { total: BOOK_DETECTION_CASES.length, correct, byGroup, failures, falsePositives, negativeTotal }
}
