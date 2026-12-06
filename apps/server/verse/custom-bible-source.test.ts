import test from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { CustomBibleStore } from "./custom-bible-source"

test("CustomBibleStore: imports, loads as VerseSource, lists, and removes cleanly", async () => {
  const dir = await mkdtemp(join(tmpdir(), "churchoverlay-bibles-"))
  try {
    const store = new CustomBibleStore(dir)
    const xml = `<bible name="Semeur Test"><b n="Jean"><c n="3"><v n="16">Oui, Dieu a tant aimé le monde.</v></c></b></bible>`

    const meta = await store.importFile(xml, "semeur.xml")
    assert.equal(meta.id, "semeur-test")
    assert.equal(meta.verseCount, 1)

    const list = await store.list()
    assert.equal(list.length, 1)
    assert.equal(list[0]?.name, "Semeur Test")

    const source = await store.loadSource(meta.id)
    assert.ok(source)
    const verse = await source.getVerse({ book: "john", chapter: 3, verse: 16 })
    assert.equal(verse?.text, "Oui, Dieu a tant aimé le monde.")
    assert.equal(verse?.translation, "semeur-test")

    // Path traversal id is refused
    assert.equal(await store.loadSource("../etc/passwd"), null)

    const removed = await store.remove(meta.id)
    assert.equal(removed, true)
    assert.equal((await store.list()).length, 0)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
