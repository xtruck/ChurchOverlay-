import { BOOK_CATALOG } from "./book-catalog"
import { KnownValidVerseIndex } from "./known-valid-verse-index"
import { OFFLINE_BIBLE_BOOK_KEYS } from "./offline-bible-book-keys"
import type { OfflineBibleData } from "./offline-verse-source"
import { FRENCH_BOOK_ALIASES } from "../detector/regex-detector"
import { isPlainObject } from "../../../packages/shared/type-guards"

/**
 * ARCHITECTURE.md section 142.6 — Multi-Format Local Bible Importer.
 *
 * Auto-detects and parses 4 standard open Bible formats with zero external
 * dependencies:
 * - Zefania XML (`<XMLBIBLE>` / `<BIBLEBOOK bnumber="...">` / `<CHAPTER>` / `<VERS>`)
 * - OSIS XML (`<osis>` / `<verse osisID="John.3.16">`)
 * - OpenSong XML (`<bible>` / `<b n="...">` / `<c n="...">` / `<v n="...">`)
 * - FreeShow / ChurchOverlay JSON (`{ books: [...] }` or `{ jean: { "3": { "16": "..." } } }`)
 *
 * Security & correctness guarantees (SECURITY.md item 24, AGENTS.md §13-15):
 * - Caps raw file size at 15 MiB.
 * - Refuses XML containing `<!DOCTYPE` or `<!ENTITY` (no XXE / billion-laughs).
 * - Validates every parsed `(book, chapter, verse)` against KnownValidVerseIndex;
 *   out-of-range or unknown entries are skipped and reported in `skippedCount`.
 */

export const MAX_BIBLE_IMPORT_BYTES = 15 * 1024 * 1024

export type ImportedBibleFormat = "zefania" | "osis" | "opensong" | "freeshow-json" | "churchoverlay-json"

export type ParsedImportedBible = {
  readonly format: ImportedBibleFormat
  readonly name: string
  readonly data: OfflineBibleData
  readonly verseCount: number
  readonly bookCount: number
  readonly skippedCount: number
}

const OSIS_BOOK_IDS: Readonly<Record<string, string>> = {
  gen: "genesis", exod: "exodus", lev: "leviticus", num: "numbers", deut: "deuteronomy",
  josh: "joshua", judg: "judges", ruth: "ruth", "1sam": "1 samuel", "2sam": "2 samuel",
  "1kgs": "1 kings", "2kgs": "2 kings", "1chr": "1 chronicles", "2chr": "2 chronicles",
  ezra: "ezra", neh: "nehemiah", esth: "esther", job: "job", ps: "psalm", prov: "proverbs",
  eccl: "ecclesiastes", song: "song of solomon", isa: "isaiah", jer: "jeremiah",
  lam: "lamentations", ezek: "ezekiel", dan: "daniel", hos: "hosea", joel: "joel",
  amos: "amos", obad: "obadiah", jonah: "jonah", mic: "micah", nah: "nahum",
  hab: "habakkuk", zeph: "zephaniah", hag: "haggai", zech: "zechariah", mal: "malachi",
  matt: "matthew", mark: "mark", luke: "luke", john: "john", acts: "acts", rom: "romans",
  "1cor": "1 corinthians", "2cor": "2 corinthians", gal: "galatians", eph: "ephesians",
  phil: "philippians", col: "colossians", "1thess": "1 thessalonians", "2thess": "2 thessalonians",
  "1tim": "1 timothy", "2tim": "2 timothy", titus: "titus", phlm: "philemon", heb: "hebrews",
  jas: "james", "1pet": "1 peter", "2pet": "2 peter", "1john": "1 john", "2john": "2 john",
  "3john": "3 john", jude: "jude", rev: "revelation",
}

const BOOK_ID_BY_NUMBER: readonly string[] = BOOK_CATALOG.map((b) => b.id)

const BOOK_ID_BY_NORMALIZED_NAME: ReadonlyMap<string, string> = (() => {
  const map = new Map<string, string>()
  for (const book of BOOK_CATALOG) {
    map.set(normalizeBookKey(book.id), book.id)
    map.set(normalizeBookKey(book.name), book.id)
  }
  for (const [catalogId, offlineKey] of Object.entries(OFFLINE_BIBLE_BOOK_KEYS)) {
    map.set(normalizeBookKey(offlineKey), catalogId)
  }
  for (const [alias, catalogId] of Object.entries(FRENCH_BOOK_ALIASES)) {
    map.set(normalizeBookKey(alias), catalogId)
  }
  for (const [osis, catalogId] of Object.entries(OSIS_BOOK_IDS)) {
    map.set(normalizeBookKey(osis), catalogId)
  }
  return map
})()

function normalizeBookKey(raw: string): string {
  return raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
}

function resolveBookCatalogId(nameOrNumber: string | number | undefined): string | null {
  if (typeof nameOrNumber === "number" && Number.isInteger(nameOrNumber)) {
    return BOOK_ID_BY_NUMBER[nameOrNumber - 1] ?? null
  }
  if (typeof nameOrNumber !== "string") return null
  const trimmed = nameOrNumber.trim()
  if (/^\d+$/.test(trimmed)) {
    const idx = Number.parseInt(trimmed, 10)
    return BOOK_ID_BY_NUMBER[idx - 1] ?? null
  }
  return (
    BOOK_ID_BY_NORMALIZED_NAME.get(normalizeBookKey(trimmed)) ??
    BOOK_ID_BY_NORMALIZED_NAME.get(normalizeBookKey(trimmed).replace(/\s+/g, "")) ??
    null
  )
}

const CONTROL_CHARS_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g

function decodeXmlEntities(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_m, entity: string) => {
    if (entity === "amp") return "&"
    if (entity === "lt") return "<"
    if (entity === "gt") return ">"
    if (entity === "quot") return '"'
    if (entity === "apos") return "'"
    if (entity.startsWith("#x") || entity.startsWith("#X")) {
      const cp = Number.parseInt(entity.slice(2), 16)
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : ""
    }
    const cp = Number.parseInt(entity.slice(1), 10)
    return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : ""
  })
}

function cleanVerseText(raw: string): string {
  return decodeXmlEntities(raw.replace(/<[^>]+>/g, " "))
    .replace(CONTROL_CHARS_RE, "")
    .replace(/\s+/g, " ")
    .trim()
}

function assertSafeXml(raw: string): void {
  if (/<!(?:DOCTYPE|ENTITY)\b/i.test(raw)) {
    throw new Error("XML files with DOCTYPE or ENTITY declarations are not permitted.")
  }
}

function getAttr(attrs: string, name: string): string | undefined {
  const re = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i")
  const match = attrs.match(re)
  return match ? (match[1] ?? match[2] ?? "") : undefined
}

type MutableBible = Record<string, Record<string, Record<string, string>>>

function addValidatedVerse(
  target: MutableBible,
  validIndex: KnownValidVerseIndex,
  catalogBookId: string | null,
  chapter: number,
  verse: number,
  rawText: string,
  counters: { verseCount: number; skippedCount: number }
): void {
  const text = cleanVerseText(rawText)
  if (!catalogBookId || !Number.isInteger(chapter) || !Number.isInteger(verse) || !text) {
    counters.skippedCount++
    return
  }
  if (!validIndex.exists({ book: catalogBookId, chapter, verse })) {
    counters.skippedCount++
    return
  }
  const offlineKey = OFFLINE_BIBLE_BOOK_KEYS[catalogBookId]
  if (!offlineKey) {
    counters.skippedCount++
    return
  }
  let bookObj = target[offlineKey]
  if (!bookObj) {
    bookObj = {}
    target[offlineKey] = bookObj
  }
  const chKey = String(chapter)
  let chObj = bookObj[chKey]
  if (!chObj) {
    chObj = {}
    bookObj[chKey] = chObj
  }
  const vKey = String(verse)
  if (!(vKey in chObj)) counters.verseCount++
  chObj[vKey] = text
}

export function parseImportedBible(
  rawInput: string | Buffer,
  fallbackName = "Imported Bible",
  validIndex: KnownValidVerseIndex = new KnownValidVerseIndex()
): ParsedImportedBible {
  const byteLength = typeof rawInput === "string" ? Buffer.byteLength(rawInput, "utf8") : rawInput.byteLength
  if (byteLength === 0) throw new Error("Bible file is empty.")
  if (byteLength > MAX_BIBLE_IMPORT_BYTES) {
    throw new Error("Bible file exceeds the 15 MiB size limit.")
  }

  const text = (typeof rawInput === "string" ? rawInput : rawInput.toString("utf8")).replace(/^\uFEFF/, "").trim()
  if (!text) throw new Error("Bible file is empty.")

  const data: MutableBible = {}
  const counters = { verseCount: 0, skippedCount: 0 }
  let name = fallbackName.trim() || "Imported Bible"
  let format: ImportedBibleFormat

  if (text.startsWith("{")) {
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      throw new Error("Invalid JSON Bible file.")
    }
    if (!isPlainObject(parsed)) throw new Error("JSON Bible root must be an object.")

    if (Array.isArray(parsed.books)) {
      format = "freeshow-json"
      if (typeof parsed.name === "string" && parsed.name.trim()) name = parsed.name.trim()
      for (const bookNode of parsed.books) {
        if (!isPlainObject(bookNode) || !Array.isArray(bookNode.chapters)) continue
        const bookId =
          resolveBookCatalogId(typeof bookNode.number === "number" ? bookNode.number : undefined) ??
          resolveBookCatalogId(typeof bookNode.name === "string" ? bookNode.name : undefined)
        for (const chNode of bookNode.chapters) {
          if (!isPlainObject(chNode) || !Array.isArray(chNode.verses)) continue
          const chNum = Number(chNode.number)
          for (const vNode of chNode.verses) {
            if (!isPlainObject(vNode)) continue
            const vNum = Number(vNode.number)
            const vText = typeof vNode.text === "string" ? vNode.text : typeof vNode.value === "string" ? vNode.value : ""
            addValidatedVerse(data, validIndex, bookId, chNum, vNum, vText, counters)
          }
        }
      }
    } else {
      format = "churchoverlay-json"
      for (const [bookKey, chapters] of Object.entries(parsed)) {
        if (!isPlainObject(chapters)) continue
        const bookId = resolveBookCatalogId(bookKey)
        for (const [chKey, verses] of Object.entries(chapters)) {
          if (!isPlainObject(verses)) continue
          const chNum = Number(chKey)
          for (const [vKey, vText] of Object.entries(verses)) {
            if (typeof vText !== "string") continue
            addValidatedVerse(data, validIndex, bookId, chNum, Number(vKey), vText, counters)
          }
        }
      }
    }
  } else if (text.startsWith("<")) {
    assertSafeXml(text)
    if (/<XMLBIBLE\b/i.test(text) || /<BIBLEBOOK\b/i.test(text)) {
      format = "zefania"
      const titleMatch = text.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)
      const rootMatch = text.match(/<XMLBIBLE\b([^>]*)>/i)
      const bibleName = (titleMatch ? cleanVerseText(titleMatch[1] ?? "") : "") || (rootMatch ? getAttr(rootMatch[1] ?? "", "biblename") : "")
      if (bibleName) name = bibleName

      const bookRe = /<BIBLEBOOK\b([^>]*)>([\s\S]*?)<\/BIBLEBOOK>/gi
      let bookMatch: RegExpExecArray | null
      while ((bookMatch = bookRe.exec(text)) !== null) {
        const attrs = bookMatch[1] ?? ""
        const bookBody = bookMatch[2] ?? ""
        const bookId =
          resolveBookCatalogId(getAttr(attrs, "bnumber")) ??
          resolveBookCatalogId(getAttr(attrs, "bname")) ??
          resolveBookCatalogId(getAttr(attrs, "bsname"))
        const chRe = /<CHAPTER\b([^>]*)>([\s\S]*?)<\/CHAPTER>/gi
        let chMatch: RegExpExecArray | null
        while ((chMatch = chRe.exec(bookBody)) !== null) {
          const chNum = Number(getAttr(chMatch[1] ?? "", "cnumber"))
          const chBody = chMatch[2] ?? ""
          const vRe = /<VERS\b([^>]*)>([\s\S]*?)<\/VERS>/gi
          let vMatch: RegExpExecArray | null
          while ((vMatch = vRe.exec(chBody)) !== null) {
            const vNum = Number(getAttr(vMatch[1] ?? "", "vnumber"))
            addValidatedVerse(data, validIndex, bookId, chNum, vNum, vMatch[2] ?? "", counters)
          }
        }
      }
    } else if (/<osis\b/i.test(text) || /\bosisID\s*=/i.test(text)) {
      format = "osis"
      const titleMatch = text.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)
      if (titleMatch) {
        const t = cleanVerseText(titleMatch[1] ?? "")
        if (t) name = t
      }
      const verseRe = /<verse\b([^>]*\bosisID\s*=\s*(?:"[^"]*"|'[^']*')[^>]*)>([\s\S]*?)<\/verse>/gi
      let vMatch: RegExpExecArray | null
      while ((vMatch = verseRe.exec(text)) !== null) {
        const osisId = getAttr(vMatch[1] ?? "", "osisID") ?? ""
        const parts = osisId.split(".")
        if (parts.length < 3) {
          counters.skippedCount++
          continue
        }
        const bookId = resolveBookCatalogId(parts[0])
        const chNum = Number(parts[1])
        const vNum = Number(parts[2])
        addValidatedVerse(data, validIndex, bookId, chNum, vNum, vMatch[2] ?? "", counters)
      }
    } else if (/<bible\b/i.test(text) && /<b\b/i.test(text)) {
      format = "opensong"
      const rootMatch = text.match(/<bible\b([^>]*)>/i)
      const bibleName = rootMatch ? getAttr(rootMatch[1] ?? "", "name") ?? getAttr(rootMatch[1] ?? "", "translation") : undefined
      if (bibleName?.trim()) name = bibleName.trim()

      const bookRe = /<b\b([^>]*)>([\s\S]*?)<\/b>/gi
      let bookMatch: RegExpExecArray | null
      while ((bookMatch = bookRe.exec(text)) !== null) {
        const bookId = resolveBookCatalogId(getAttr(bookMatch[1] ?? "", "n"))
        const bookBody = bookMatch[2] ?? ""
        const chRe = /<c\b([^>]*)>([\s\S]*?)<\/c>/gi
        let chMatch: RegExpExecArray | null
        while ((chMatch = chRe.exec(bookBody)) !== null) {
          const chNum = Number(getAttr(chMatch[1] ?? "", "n"))
          const chBody = chMatch[2] ?? ""
          const vRe = /<v\b([^>]*)>([\s\S]*?)<\/v>/gi
          let vMatch: RegExpExecArray | null
          while ((vMatch = vRe.exec(chBody)) !== null) {
            const vNum = Number(getAttr(vMatch[1] ?? "", "n"))
            addValidatedVerse(data, validIndex, bookId, chNum, vNum, vMatch[2] ?? "", counters)
          }
        }
      }
    } else {
      throw new Error("Unrecognized XML Bible format. Expected Zefania, OSIS, or OpenSong XML.")
    }
  } else {
    throw new Error("Unsupported Bible file format. Expected JSON or XML (Zefania, OSIS, OpenSong).")
  }

  if (counters.verseCount === 0) {
    throw new Error("No valid Bible verses found in the imported file.")
  }

  return {
    format,
    name: name.slice(0, 80),
    data,
    verseCount: counters.verseCount,
    bookCount: Object.keys(data).length,
    skippedCount: counters.skippedCount,
  }
}
