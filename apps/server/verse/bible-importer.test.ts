import test from "node:test"
import assert from "node:assert/strict"
import { parseImportedBible } from "./bible-importer"

test("parseImportedBible: parses Zefania XML and skips out-of-range references", () => {
  const zefania = `<?xml version="1.0" encoding="utf-8"?>
  <XMLBIBLE biblename="Segond 21">
    <BIBLEBOOK bnumber="43" bname="Jean">
      <CHAPTER cnumber="3">
        <VERS vnumber="16">En effet, Dieu a tant aimé le monde &amp; donné son Fils.</VERS>
        <VERS vnumber="999">Invalid verse number should be skipped.</VERS>
      </CHAPTER>
    </BIBLEBOOK>
  </XMLBIBLE>`

  const parsed = parseImportedBible(zefania)
  assert.equal(parsed.format, "zefania")
  assert.equal(parsed.name, "Segond 21")
  assert.equal(parsed.verseCount, 1)
  assert.equal(parsed.skippedCount, 1)
  assert.equal(parsed.data.jean?.["3"]?.["16"], "En effet, Dieu a tant aimé le monde & donné son Fils.")
})

test("parseImportedBible: parses OSIS XML", () => {
  const osis = `<?xml version="1.0" encoding="UTF-8"?>
  <osis><osisText><header><work><title>WEB Custom</title></work></header>
    <verse osisID="John.3.16">For God so loved the world.</verse>
    <verse osisID="Ps.23.1">Yahweh is my shepherd.</verse>
  </osisText></osis>`

  const parsed = parseImportedBible(osis)
  assert.equal(parsed.format, "osis")
  assert.equal(parsed.name, "WEB Custom")
  assert.equal(parsed.verseCount, 2)
  assert.equal(parsed.data.psaumes?.["23"]?.["1"], "Yahweh is my shepherd.")
})

test("parseImportedBible: parses OpenSong XML and FreeShow JSON", () => {
  const opensong = `<bible name="Ostervald"><b n="Romains"><c n="8"><v n="28">Toutes choses concourent au bien.</v></c></b></bible>`
  const parsedXml = parseImportedBible(opensong)
  assert.equal(parsedXml.format, "opensong")
  assert.equal(parsedXml.name, "Ostervald")
  assert.equal(parsedXml.data.romains?.["8"]?.["28"], "Toutes choses concourent au bien.")

  const freeshow = JSON.stringify({
    name: "FreeShow French",
    books: [
      {
        number: 43,
        chapters: [{ number: 3, verses: [{ number: 16, text: "Car Dieu a tant aimé." }] }],
      },
    ],
  })
  const parsedJson = parseImportedBible(freeshow)
  assert.equal(parsedJson.format, "freeshow-json")
  assert.equal(parsedJson.data.jean?.["3"]?.["16"], "Car Dieu a tant aimé.")
})

test("parseImportedBible: rejects XXE DOCTYPE/ENTITY declarations and empty files", () => {
  const xxe = `<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><XMLBIBLE><BIBLEBOOK bnumber="43"><CHAPTER cnumber="3"><VERS vnumber="16">&xxe;</VERS></CHAPTER></BIBLEBOOK></XMLBIBLE>`
  assert.throws(() => parseImportedBible(xxe), /DOCTYPE or ENTITY/)
  assert.throws(() => parseImportedBible(""), /empty/)
})
