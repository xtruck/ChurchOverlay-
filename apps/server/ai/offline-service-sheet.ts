import type { SessionEntry } from "../core/session-recorder"

/**
 * ARCHITECTURE.md section 169: the service sheet ("Fiche du culte") built on
 * this computer, with no API key and no internet. It reads only what the
 * session already recorded (the verses actually shown, with their times), so
 * it invents nothing: passages in order, the words that come back across
 * them, and a reading plan for the week to share with the congregation.
 * Used when no AI key is set; the AI summary stays the richer option.
 */

export type ServiceSheetLanguage = "fr" | "en"

export type ServiceSheetOptions = {
  readonly language: ServiceSheetLanguage
  readonly organizationName?: string
  readonly date: Date
}

// Same table as apps/desktop/renderer/reference-format.js (guarded equal by
// offline-service-sheet.test.ts). Change both in the same commit.
export const FRENCH_BOOK_NAMES: Readonly<Record<string, string>> = {
    genesis: "Genèse", exodus: "Exode", leviticus: "Lévitique", numbers: "Nombres",
    deuteronomy: "Deutéronome", joshua: "Josué", judges: "Juges", ruth: "Ruth",
    "1 samuel": "1 Samuel", "2 samuel": "2 Samuel", "1 kings": "1 Rois", "2 kings": "2 Rois",
    "1 chronicles": "1 Chroniques", "2 chronicles": "2 Chroniques", ezra: "Esdras",
    nehemiah: "Néhémie", esther: "Esther", job: "Job", psalm: "Psaumes",
    proverbs: "Proverbes", ecclesiastes: "Ecclésiaste", "song of solomon": "Cantique des Cantiques",
    isaiah: "Ésaïe", jeremiah: "Jérémie", lamentations: "Lamentations", ezekiel: "Ézéchiel",
    daniel: "Daniel", hosea: "Osée", joel: "Joël", amos: "Amos", obadiah: "Abdias",
    jonah: "Jonas", micah: "Michée", nahum: "Nahum", habakkuk: "Habacuc",
    zephaniah: "Sophonie", haggai: "Aggée", zechariah: "Zacharie", malachi: "Malachie",
    matthew: "Matthieu", mark: "Marc", luke: "Luc", john: "Jean", acts: "Actes",
    romans: "Romains", "1 corinthians": "1 Corinthiens", "2 corinthians": "2 Corinthiens",
    galatians: "Galates", ephesians: "Éphésiens", philippians: "Philippiens",
    colossians: "Colossiens", "1 thessalonians": "1 Thessaloniciens",
    "2 thessalonians": "2 Thessaloniciens", "1 timothy": "1 Timothée", "2 timothy": "2 Timothée",
    titus: "Tite", philemon: "Philémon", hebrews: "Hébreux", james: "Jacques",
    "1 peter": "1 Pierre", "2 peter": "2 Pierre", "1 john": "1 Jean", "2 john": "2 Jean",
    "3 john": "3 Jean", jude: "Jude", revelation: "Apocalypse",
}

export type ServicePassage = {
  readonly book: string
  readonly chapter: number
  readonly firstVerse: number
  readonly lastVerse: number
  readonly firstShownAt: number
  readonly text: string
  /** How many times the passage was put on screen (a repeat counts once more). */
  readonly showings: number
}

function capitalize(book: string): string {
  return book.replace(/(^|\s)(\p{L})/gu, (_m, space: string, letter: string) => space + letter.toUpperCase())
}

export function bookLabel(book: string, language: ServiceSheetLanguage): string {
  return language === "fr" ? FRENCH_BOOK_NAMES[book] ?? capitalize(book) : capitalize(book)
}

/**
 * Groups the shown verses into passages: a verse that follows the previous
 * passage's last verse in the same chapter extends it ("Jean 3:16" then
 * "Jean 3:17" is "Jean 3:16-17"); a verse already inside a passage counts as
 * one more showing. Order is the order of first appearance.
 */
export function groupPassages(entries: readonly SessionEntry[]): ServicePassage[] {
  const passages: Array<{ -readonly [K in keyof ServicePassage]: ServicePassage[K] }> = []
  const sorted = [...entries].sort((a, b) => a.timestamp - b.timestamp)
  for (const entry of sorted) {
    const { book, chapter, verse } = entry.reference
    const same = passages.find((p) => p.book === book && p.chapter === chapter && verse >= p.firstVerse && verse <= p.lastVerse)
    if (same) {
      same.showings += 1
      continue
    }
    const next = passages.find((p) => p.book === book && p.chapter === chapter && verse === p.lastVerse + 1)
    if (next) {
      next.lastVerse = verse
      continue
    }
    passages.push({ book, chapter, firstVerse: verse, lastVerse: verse, firstShownAt: entry.timestamp, text: entry.text, showings: 1 })
  }
  return passages
}

export function passageLabel(p: Pick<ServicePassage, "book" | "chapter" | "firstVerse" | "lastVerse">, language: ServiceSheetLanguage): string {
  const range = p.lastVerse > p.firstVerse ? `${p.firstVerse}-${p.lastVerse}` : `${p.firstVerse}`
  return `${bookLabel(p.book, language)} ${p.chapter}:${range}`
}

const STOPWORDS = new Set(
  (
    "alors au aucun aussi autre aux avec avait avoir bien car ce ceci cela celle celui ces cet cette ceux chez comme comment dans des donc dont elle elles en encore entre est et etre eux fait faire font hors ici il ils je jusqu la le les leur leurs lui mais me meme mes moi mon ne ni nos notre nous on ont ou par parce pas peu peut plus pour pourquoi quand que quel quelle qui quoi sa sans se ses si son sont sous sur ta te tes toi ton tous tout toute toutes tu un une vos votre vous etait sera seront point ainsi afin selon voici voila apres avant leur cela celui dit car "+
    "the and that for with this from have has had not but are was were will shall unto them they their there which what when who whom your you yours his her him she our ours its into upon then than also have been being all any every said saith let thee thou thy hath"
  ).split(" ")
)

function words(text: string): string[] {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .split(/[^\p{L}]+/u)
    .filter((w) => w.length >= 4 && !STOPWORDS.has(w))
}

/**
 * Words that come back in at least two different passages, most frequent
 * first. Shown in their accented form as first met. A word in one passage
 * only is not a theme, so a single long reading cannot fill the list.
 */
export function recurringWords(passages: readonly ServicePassage[], limit = 5): string[] {
  const seenIn = new Map<string, Set<number>>()
  const counts = new Map<string, number>()
  const display = new Map<string, string>()
  passages.forEach((p, index) => {
    for (const token of p.text.split(/[\s,.;:!?«»"()]+/u)) {
      const [key] = words(token)
      if (!key) continue
      // Shown as written: "Dieu" keeps its capital, but a common word met
      // first at the start of a sentence takes its lower-case form when it
      // appears that way elsewhere.
      const form = (token.match(/\p{L}{4,}/u)?.[0] ?? key)
      const known = display.get(key)
      if (!known || (/^\p{Lu}/u.test(known) && /^\p{Ll}/u.test(form))) display.set(key, form)
      counts.set(key, (counts.get(key) ?? 0) + 1)
      const set = seenIn.get(key) ?? new Set<number>()
      set.add(index)
      seenIn.set(key, set)
    }
  })
  return [...counts.entries()]
    .filter(([key]) => (seenIn.get(key)?.size ?? 0) >= 2)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([key]) => display.get(key) ?? key)
}

const DAYS: Readonly<Record<ServiceSheetLanguage, readonly string[]>> = {
  fr: ["Lundi", "Mardi", "Mercredi", "Jeudi", "Vendredi", "Samedi", "Dimanche"],
  en: ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"],
}

/**
 * One whole chapter a day for the week after the service, taken from the
 * chapters the sermon used, in the order they were first read. At most seven
 * days; fewer chapters make a shorter plan, never a padded one.
 */
export function weeklyReadingPlan(passages: readonly ServicePassage[], language: ServiceSheetLanguage): string[] {
  const chapters: string[] = []
  for (const p of passages) {
    const label = `${bookLabel(p.book, language)} ${p.chapter}`
    if (!chapters.includes(label)) chapters.push(label)
  }
  const separator = language === "fr" ? " : " : ": "
  return chapters.slice(0, 7).map((label, i) => `${DAYS[language][i]}${separator}${label}`)
}

function clock(timestamp: number, language: ServiceSheetLanguage): string {
  return new Date(timestamp).toLocaleTimeString(language === "fr" ? "fr-FR" : "en-GB", { hour: "2-digit", minute: "2-digit", hour12: false })
}

function excerpt(text: string, max = 110): string {
  const clean = text.replace(/\s+/g, " ").trim()
  if (clean.length <= max) return clean
  const cut = clean.slice(0, max)
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), 60)).trim()}…`
}

const COPY = {
  fr: {
    title: "Fiche du culte",
    origin: "Préparée sur cet ordinateur, sans internet, à partir des versets affichés.",
    passages: (n: number) => `Passages lus (${n}) :`,
    shownTwice: (n: number) => ` (affiché ${n} fois)`,
    themes: "Mots qui reviennent :",
    plan: "Lecture pour la semaine :",
    empty: "Aucun verset n'a été affiché pendant ce culte.",
    quote: (t: string) => `« ${t} »`,
  },
  en: {
    title: "Service sheet",
    origin: "Prepared on this computer, offline, from the verses shown.",
    passages: (n: number) => `Passages read (${n}):`,
    shownTwice: (n: number) => ` (shown ${n} times)`,
    themes: "Words that came back:",
    plan: "Reading for the week:",
    empty: "No verse was shown during this service.",
    quote: (t: string) => `"${t}"`,
  },
} as const

/** Plain text, ready to paste in WhatsApp or print. */
export function buildOfflineServiceSheet(entries: readonly SessionEntry[], options: ServiceSheetOptions): string {
  const { language } = options
  const copy = COPY[language]
  const date = options.date.toLocaleDateString(language === "fr" ? "fr-FR" : "en-GB", { day: "numeric", month: "long", year: "numeric" })
  const header = [copy.title, options.organizationName?.trim(), date].filter(Boolean).join(" · ")
  const lines: string[] = [header, copy.origin, ""]
  const passages = groupPassages(entries)
  if (passages.length === 0) {
    lines.push(copy.empty)
    return lines.join("\n")
  }
  lines.push(copy.passages(passages.length))
  for (const p of passages) {
    const repeat = p.showings > 1 ? copy.shownTwice(p.showings) : ""
    lines.push(`• ${clock(p.firstShownAt, language)}  ${passageLabel(p, language)}${repeat}`)
    lines.push(`  ${copy.quote(excerpt(p.text))}`)
  }
  const themes = recurringWords(passages)
  if (themes.length > 0) lines.push("", `${copy.themes} ${themes.join(", ")}`)
  const plan = weeklyReadingPlan(passages, language)
  if (plan.length > 1) {
    lines.push("", copy.plan)
    for (const day of plan) lines.push(`• ${day}`)
  }
  return lines.join("\n")
}
