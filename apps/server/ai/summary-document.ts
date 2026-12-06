import { inflateRawSync } from "node:zlib"
import type { SessionEntry } from "../core/session-recorder"

/**
 * ARCHITECTURE.md section 141.4:
 * 1. Builds a strictly HTML-escaped, print-ready HTML document for exporting
 *    the sermon summary to PDF via Electron's built-in `webContents.printToPDF()`
 *    (zero new dependencies, AGENTS.md section 40).
 * 2. Extracts plain text from `.docx` files (`word/document.xml` inside a ZIP
 *    container) using Node's built-in `zlib.inflateRawSync` with strict size
 *    bounds against zip bombs (zero new dependencies).
 */

export const MAX_SUMMARY_PRINT_CHARS = 50_000
export const MAX_PRINT_VERSES = 200
export const MAX_DOCX_COMPRESSED_BYTES = 5 * 1024 * 1024
export const MAX_DOCX_UNCOMPRESSED_BYTES = 2 * 1024 * 1024

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
}

export type SummaryDocumentInput = {
  readonly title: string
  readonly organizationName?: string
  readonly dateLabel: string
  readonly summaryText: string
  readonly verses: readonly SessionEntry[]
  readonly language?: "en" | "fr"
}

export function buildSummaryPrintHtml(input: SummaryDocumentInput): string {
  const isFr = input.language === "fr"
  const title = escapeHtml(input.title.trim() || (isFr ? "Résumé de la prédication" : "Service Summary"))
  const org = input.organizationName?.trim() ? escapeHtml(input.organizationName.trim()) : "ChurchOverlay"
  const dateLabel = escapeHtml(input.dateLabel)
  const boundedText = input.summaryText.slice(0, MAX_SUMMARY_PRINT_CHARS)

  const lines = boundedText.split(/\r?\n/)
  const bodyBlocks: string[] = []
  let inList = false

  const closeList = (): void => {
    if (inList) {
      bodyBlocks.push("</ul>")
      inList = false
    }
  }

  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line) {
      closeList()
      continue
    }
    const headingMatch = /^#{1,3}\s+(.+)$/.exec(line)
    if (headingMatch) {
      closeList()
      bodyBlocks.push(`<h2>${escapeHtml(headingMatch[1] as string)}</h2>`)
      continue
    }
    const bulletMatch = /^(?:[-*•]|\d+[.)])\s+(.+)$/.exec(line)
    if (bulletMatch) {
      if (!inList) {
        bodyBlocks.push("<ul>")
        inList = true
      }
      bodyBlocks.push(`<li>${escapeHtml(bulletMatch[1] as string)}</li>`)
      continue
    }
    closeList()
    bodyBlocks.push(`<p>${escapeHtml(line)}</p>`)
  }
  closeList()

  const versesSection =
    input.verses.length > 0
      ? `<section class="verses"><h2>${escapeHtml(isFr ? "Versets affichés" : "Verses shown")}</h2>${input.verses
          .slice(0, MAX_PRINT_VERSES)
          .map((entry) => {
            const ref = `${entry.reference.book} ${entry.reference.chapter}:${entry.reference.verse}`
            return `<div class="verse"><strong>${escapeHtml(ref)}</strong> — ${escapeHtml(entry.text)}</div>`
          })
          .join("")}</section>`
      : ""

  return `<!DOCTYPE html>
<html lang="${isFr ? "fr" : "en"}">
<head>
<meta charset="UTF-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline';" />
<title>${title}</title>
<style>
  @page { size: A4; margin: 20mm 18mm; }
  body { font-family: Georgia, "Times New Roman", serif; color: #16181d; line-height: 1.55; font-size: 11.5pt; margin: 0; }
  header { border-bottom: 2px solid #2a3142; padding-bottom: 10px; margin-bottom: 18px; }
  .org { font-family: system-ui, -apple-system, sans-serif; font-size: 9pt; letter-spacing: 0.08em; text-transform: uppercase; color: #5b6476; }
  h1 { font-size: 20pt; margin: 4px 0 4px; color: #111521; }
  .date { font-family: system-ui, -apple-system, sans-serif; font-size: 9.5pt; color: #5b6476; }
  h2 { font-family: system-ui, -apple-system, sans-serif; font-size: 12.5pt; color: #1f2a44; margin: 16px 0 6px; }
  p { margin: 0 0 8px; }
  ul { margin: 4px 0 10px; padding-left: 20px; }
  li { margin-bottom: 4px; }
  .verses { margin-top: 22px; padding-top: 12px; border-top: 1px solid #d5dbe6; }
  .verse { margin-bottom: 8px; font-size: 10.5pt; }
</style>
</head>
<body>
  <header>
    <div class="org">${org}</div>
    <h1>${title}</h1>
    <div class="date">${dateLabel}</div>
  </header>
  <main>${bodyBlocks.join("\n")}</main>
  ${versesSection}
</body>
</html>`
}

const ZIP_EOCD_SIG = 0x06054b50
const ZIP_CEN_SIG = 0x02014b50
const ZIP_LOC_SIG = 0x04034b50

/**
 * Extracts plain text from a `.docx` ZIP buffer (`word/document.xml`) with
 * strict bounds on compressed and uncompressed sizes to prevent zip bombs.
 */
export function extractSermonPrepTextFromDocx(buffer: Buffer): string {
  if (buffer.byteLength === 0 || buffer.byteLength > MAX_DOCX_COMPRESSED_BYTES) {
    throw new Error("DOCX file is empty or exceeds the 5 MiB limit.")
  }

  // Locate End of Central Directory (EOCD) record (last 65 KiB + 22 bytes).
  const minOffset = Math.max(0, buffer.byteLength - 65_557)
  let eocdOffset = -1
  for (let i = buffer.byteLength - 22; i >= minOffset; i--) {
    if (buffer.readUInt32LE(i) === ZIP_EOCD_SIG) {
      eocdOffset = i
      break
    }
  }
  if (eocdOffset < 0) {
    throw new Error("Invalid DOCX archive (missing ZIP directory).")
  }

  const entryCount = buffer.readUInt16LE(eocdOffset + 10)
  const centralDirSize = buffer.readUInt32LE(eocdOffset + 12)
  const centralDirOffset = buffer.readUInt32LE(eocdOffset + 16)
  if (centralDirOffset + centralDirSize > buffer.byteLength) {
    throw new Error("Corrupt DOCX ZIP central directory.")
  }

  let offset = centralDirOffset
  let documentXml: string | null = null
  for (let i = 0; i < entryCount && offset + 46 <= centralDirOffset + centralDirSize; i++) {
    if (buffer.readUInt32LE(offset) !== ZIP_CEN_SIG) break
    const method = buffer.readUInt16LE(offset + 10)
    const compressedSize = buffer.readUInt32LE(offset + 20)
    const uncompressedSize = buffer.readUInt32LE(offset + 24)
    const nameLen = buffer.readUInt16LE(offset + 28)
    const extraLen = buffer.readUInt16LE(offset + 30)
    const commentLen = buffer.readUInt16LE(offset + 32)
    const localHeaderOffset = buffer.readUInt32LE(offset + 42)
    const name = buffer.toString("utf8", offset + 46, offset + 46 + nameLen)
    offset += 46 + nameLen + extraLen + commentLen

    if (name !== "word/document.xml") continue

    if (uncompressedSize > MAX_DOCX_UNCOMPRESSED_BYTES || compressedSize > MAX_DOCX_COMPRESSED_BYTES) {
      throw new Error("DOCX document.xml exceeds the 2 MiB safety limit.")
    }
    if (localHeaderOffset + 30 > buffer.byteLength || buffer.readUInt32LE(localHeaderOffset) !== ZIP_LOC_SIG) {
      throw new Error("Corrupt DOCX local file header.")
    }
    const localNameLen = buffer.readUInt16LE(localHeaderOffset + 26)
    const localExtraLen = buffer.readUInt16LE(localHeaderOffset + 28)
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen
    const dataEnd = dataStart + compressedSize
    if (dataEnd > buffer.byteLength) {
      throw new Error("Truncated DOCX entry payload.")
    }
    const rawSlice = buffer.subarray(dataStart, dataEnd)
    let xmlBuf: Buffer
    if (method === 0) {
      xmlBuf = rawSlice
    } else if (method === 8) {
      xmlBuf = inflateRawSync(rawSlice, { maxOutputLength: MAX_DOCX_UNCOMPRESSED_BYTES })
    } else {
      throw new Error(`Unsupported DOCX compression method (${method}).`)
    }
    if (xmlBuf.byteLength > MAX_DOCX_UNCOMPRESSED_BYTES) {
      throw new Error("DOCX document.xml exceeds the 2 MiB safety limit.")
    }
    documentXml = xmlBuf.toString("utf8")
    break
  }

  if (documentXml === null) {
    throw new Error("DOCX file does not contain word/document.xml.")
  }

  return xmlToPlainText(documentXml)
}

function decodeXmlEntities(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_match, entity: string) => {
    if (entity === "amp") return "&"
    if (entity === "lt") return "<"
    if (entity === "gt") return ">"
    if (entity === "quot") return '"'
    if (entity === "apos") return "'"
    if (entity.startsWith("#x") || entity.startsWith("#X")) {
      const cp = Number.parseInt(entity.slice(2), 16)
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : ""
    }
    if (entity.startsWith("#")) {
      const cp = Number.parseInt(entity.slice(1), 10)
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : ""
    }
    return ""
  })
}

function xmlToPlainText(xml: string): string {
  const parts: string[] = []
  const tokenPattern =
    /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\b[^>]*\/>|<w:(?:br|cr)\b[^>]*\/>|<\/w:p>/g
  let match: RegExpExecArray | null
  while ((match = tokenPattern.exec(xml)) !== null) {
    const token = match[0]
    if (match[1] !== undefined) {
      parts.push(decodeXmlEntities(match[1]))
    } else if (token.startsWith("<w:tab")) {
      parts.push(" ")
    } else {
      parts.push("\n")
    }
  }
  return parts
    .join("")
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
}
