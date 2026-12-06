import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises"
import { join } from "node:path"
import type { Verse, VerseReference, VerseSource } from "../../../packages/contracts"
import type { OfflineBibleData } from "./offline-verse-source"
import { OFFLINE_BIBLE_BOOK_KEYS } from "./offline-bible-book-keys"
import { parseImportedBible, type ImportedBibleFormat } from "./bible-importer"
import { isNotFoundError } from "../../../packages/shared/type-guards"

/**
 * ARCHITECTURE.md section 142.6 — Atomic Custom Bible Store & VerseSource.
 *
 * Persists operator-imported local Bible translations atomically in
 * `<rootDir>/manifest.json` + `<rootDir>/<id>.json` (bounded at 12 translations,
 * strict slug IDs preventing path traversal). Each imported translation is
 * exposed through the standard VerseSource interface.
 */

export const MAX_CUSTOM_BIBLES = 12

export type CustomBibleMeta = {
  readonly id: string
  readonly name: string
  readonly format: ImportedBibleFormat
  readonly verseCount: number
  readonly bookCount: number
  readonly importedAt: number
}

const SAFE_ID_RE = /^[a-z0-9][a-z0-9-]{0,47}$/

function slugifyId(name: string): string {
  const base = name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
  return base || "custom-bible"
}

async function atomicWriteJson(filePath: string, value: unknown): Promise<void> {
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`
  await writeFile(tmpPath, JSON.stringify(value), "utf8")
  await rename(tmpPath, filePath)
}

export class CustomBibleVerseSource implements VerseSource {
  constructor(
    private readonly translationId: string,
    private readonly data: OfflineBibleData
  ) {}

  async getVerse(reference: VerseReference): Promise<Verse | null> {
    const bookKey = OFFLINE_BIBLE_BOOK_KEYS[reference.book]
    if (!bookKey) return null
    const text = this.data[bookKey]?.[String(reference.chapter)]?.[String(reference.verse)]
    if (!text) return null
    return {
      reference,
      text,
      translation: this.translationId,
      source: `custom:${this.translationId}`,
    }
  }
}

export class CustomBibleStore {
  private readonly manifestPath: string

  constructor(private readonly rootDir: string) {
    this.manifestPath = join(rootDir, "manifest.json")
  }

  async list(): Promise<CustomBibleMeta[]> {
    try {
      const raw = await readFile(this.manifestPath, "utf8")
      const parsed = JSON.parse(raw) as unknown
      if (!Array.isArray(parsed)) return []
      return parsed.filter(
        (item): item is CustomBibleMeta =>
          typeof item === "object" &&
          item !== null &&
          typeof (item as CustomBibleMeta).id === "string" &&
          SAFE_ID_RE.test((item as CustomBibleMeta).id) &&
          typeof (item as CustomBibleMeta).name === "string"
      )
    } catch (err) {
      if (isNotFoundError(err)) return []
      return []
    }
  }

  async importFile(rawInput: string | Buffer, fallbackName: string): Promise<CustomBibleMeta> {
    const existing = await this.list()
    if (existing.length >= MAX_CUSTOM_BIBLES) {
      throw new Error(`Maximum of ${MAX_CUSTOM_BIBLES} custom Bibles reached. Remove one before importing another.`)
    }

    const parsed = parseImportedBible(rawInput, fallbackName)
    await mkdir(this.rootDir, { recursive: true })

    let id = slugifyId(parsed.name)
    let suffix = 2
    const existingIds = new Set(existing.map((m) => m.id))
    while (existingIds.has(id)) {
      id = `${slugifyId(parsed.name).slice(0, 42)}-${suffix++}`
    }

    const meta: CustomBibleMeta = {
      id,
      name: parsed.name,
      format: parsed.format,
      verseCount: parsed.verseCount,
      bookCount: parsed.bookCount,
      importedAt: Date.now(),
    }

    await atomicWriteJson(join(this.rootDir, `${id}.json`), parsed.data)
    await atomicWriteJson(this.manifestPath, [...existing, meta])
    return meta
  }

  async loadSource(id: string): Promise<CustomBibleVerseSource | null> {
    if (!SAFE_ID_RE.test(id)) return null
    try {
      const raw = await readFile(join(this.rootDir, `${id}.json`), "utf8")
      const data = JSON.parse(raw) as OfflineBibleData
      return new CustomBibleVerseSource(id, data)
    } catch (err) {
      if (isNotFoundError(err)) return null
      throw err
    }
  }

  async remove(id: string): Promise<boolean> {
    if (!SAFE_ID_RE.test(id)) return false
    const existing = await this.list()
    const next = existing.filter((m) => m.id !== id)
    if (next.length === existing.length) return false
    await atomicWriteJson(this.manifestPath, next)
    try {
      await unlink(join(this.rootDir, `${id}.json`))
    } catch (err) {
      if (!isNotFoundError(err)) throw err
    }
    return true
  }
}
