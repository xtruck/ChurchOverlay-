import { test } from "node:test"
import assert from "node:assert/strict"
import { deflateRawSync } from "node:zlib"
import { buildSummaryPrintHtml, escapeHtml, extractSermonPrepTextFromDocx } from "./summary-document"

/** Builds a real minimal ZIP archive containing one entry (for deterministic .docx testing). */
function makeMinimalZip(entryName: string, content: Buffer, compress = true): Buffer {
  const nameBuf = Buffer.from(entryName, "utf8")
  const method = compress ? 8 : 0
  const payload = compress ? deflateRawSync(content) : content

  // Local file header (30 bytes + name)
  const local = Buffer.alloc(30 + nameBuf.length)
  local.writeUInt32LE(0x04034b50, 0)
  local.writeUInt16LE(20, 4)
  local.writeUInt16LE(0, 6)
  local.writeUInt16LE(method, 8)
  local.writeUInt32LE(payload.length, 18)
  local.writeUInt32LE(content.length, 22)
  local.writeUInt16LE(nameBuf.length, 26)
  nameBuf.copy(local, 30)

  const centralOffset = local.length + payload.length
  const central = Buffer.alloc(46 + nameBuf.length)
  central.writeUInt32LE(0x02014b50, 0)
  central.writeUInt16LE(20, 4)
  central.writeUInt16LE(20, 6)
  central.writeUInt16LE(method, 10)
  central.writeUInt32LE(payload.length, 20)
  central.writeUInt32LE(content.length, 24)
  central.writeUInt16LE(nameBuf.length, 28)
  central.writeUInt32LE(0, 42) // local header offset
  nameBuf.copy(central, 46)

  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(1, 8)
  eocd.writeUInt16LE(1, 10)
  eocd.writeUInt32LE(central.length, 12)
  eocd.writeUInt32LE(centralOffset, 16)

  return Buffer.concat([local, payload, central, eocd])
}

test("buildSummaryPrintHtml: escapes HTML in every field and formats headings, bullets, and verses", () => {
  const html = buildSummaryPrintHtml({
    title: "Culte <script>alert(1)</script>",
    organizationName: "Église & Vie",
    dateLabel: "2026-12-06",
    summaryText: "## Thème\n- Point <b>un</b>\n- Point deux\n\nConclusion finale.",
    verses: [
      {
        reference: { book: "john", chapter: 3, verse: 16 },
        text: "Car Dieu a tant aimé le monde <test>",
        translation: "ls1910",
        timestamp: 1000,
      },
    ],
    language: "fr",
  })

  assert.equal(html.includes("<script>"), false, "no raw script tag allowed")
  assert.equal(html.includes("<b>un</b>"), false, "no raw HTML from summary text")
  assert.ok(html.includes(escapeHtml("Culte <script>alert(1)</script>")))
  assert.ok(html.includes("Église &amp; Vie"))
  assert.ok(html.includes("<h2>Thème</h2>"))
  assert.ok(html.includes("<li>Point &lt;b&gt;un&lt;/b&gt;</li>"))
  assert.ok(html.includes("Versets affichés"))
  assert.ok(html.includes("john 3:16"))
})

test("extractSermonPrepTextFromDocx: extracts paragraphs and XML entities from compressed and stored DOCX archives", () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:r><w:t>Sermon : L&apos;amour de Dieu</w:t></w:r></w:p>
    <w:p><w:r><w:t>Lisons Jean 3:16 &amp; Romains 8:28</w:t></w:r></w:p>
  </w:body>
</w:document>`

  for (const compress of [true, false]) {
    const docx = makeMinimalZip("word/document.xml", Buffer.from(xml, "utf8"), compress)
    const text = extractSermonPrepTextFromDocx(docx)
    assert.equal(text, "Sermon : L'amour de Dieu\nLisons Jean 3:16 & Romains 8:28")
  }
})

test("extractSermonPrepTextFromDocx: rejects corrupt archives, missing document.xml, and zip bombs", () => {
  assert.throws(() => extractSermonPrepTextFromDocx(Buffer.from("not a zip")), /Invalid DOCX/)
  const wrongEntry = makeMinimalZip("other.txt", Buffer.from("hi"))
  assert.throws(() => extractSermonPrepTextFromDocx(wrongEntry), /does not contain word\/document\.xml/)
  // Zip bomb: 3 MiB of zeros compresses to ~3 KiB but exceeds the 2 MiB uncompressed ceiling.
  const bomb = makeMinimalZip("word/document.xml", Buffer.alloc(3 * 1024 * 1024, 65), true)
  assert.throws(() => extractSermonPrepTextFromDocx(bomb), /safety limit/)
})
