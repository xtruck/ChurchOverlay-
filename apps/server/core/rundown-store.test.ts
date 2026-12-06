import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { MAX_RUNDOWN_BYTES, MAX_RUNDOWN_SCENES, RundownStore } from "./rundown-store"
import type { Rundown } from "../../../packages/contracts"

const SAMPLE_RUNDOWN: Rundown = {
  id: "01RUNDOWN",
  title: "Sunday Service",
  scenes: [
    { kind: "announcement", title: "Welcome", body: "Glad you're here." },
    { kind: "verse", reference: { book: "john", chapter: 3, verse: 16 } },
    { kind: "media", mediaCueId: "01MEDIA" },
    { kind: "blank" },
  ],
}

async function withTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "churchoverlay-rundown-store-test-"))
  try {
    await fn(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test("RundownStore: save() then load() in a fresh instance round-trips exactly", async () => {
  await withTempDir(async (rundownDir) => {
    const store = new RundownStore({ rundownDir })
    await store.save(SAMPLE_RUNDOWN)

    const reloaded = new RundownStore({ rundownDir })
    const report = await reloaded.load()
    assert.deepEqual(report, { loaded: true, quarantinedPath: null })
    assert.deepEqual(reloaded.get(), SAMPLE_RUNDOWN)
    const files = await readdir(rundownDir)
    assert.deepEqual(files, ["rundown.json"])
  })
})

test("RundownStore: missing file on load() is an empty start, not an error", async () => {
  await withTempDir(async (rundownDir) => {
    const store = new RundownStore({ rundownDir })
    const report = await store.load()
    assert.deepEqual(report, { loaded: false, quarantinedPath: null })
    assert.equal(store.get(), null)
  })
})

test("RundownStore: corrupt JSON file is quarantined and never overwritten by the next save()", async () => {
  await withTempDir(async (rundownDir) => {
    await writeFile(join(rundownDir, "rundown.json"), "{ broken json", "utf8")

    const store = new RundownStore({ rundownDir })
    const report = await store.load()
    assert.equal(report.loaded, false)
    assert.ok(report.quarantinedPath)
    assert.equal(store.get(), null)

    await store.save(SAMPLE_RUNDOWN)
    assert.equal(await readFile(report.quarantinedPath as string, "utf8"), "{ broken json")
    assert.deepEqual(store.get(), SAMPLE_RUNDOWN)
  })
})

test("RundownStore: stored rundown with an invalid scene is quarantined on load()", async () => {
  await withTempDir(async (rundownDir) => {
    const invalid = {
      id: "01BAD",
      title: "Bad",
      scenes: [{ kind: "unknown-future-scene", payload: 123 }],
    }
    await writeFile(join(rundownDir, "rundown.json"), JSON.stringify(invalid), "utf8")

    const store = new RundownStore({ rundownDir })
    const report = await store.load()
    assert.equal(report.loaded, false)
    assert.ok(report.quarantinedPath)
    assert.equal(store.get(), null)
  })
})

test("RundownStore: scene-count (> 200) and byte-size (> 1 MiB) bounds are rejected without truncation", async () => {
  await withTempDir(async (rundownDir) => {
    const store = new RundownStore({ rundownDir })

    const tooMany: Rundown = {
      id: "01MANY",
      title: "Too many",
      scenes: Array.from({ length: MAX_RUNDOWN_SCENES + 1 }, () => ({ kind: "blank" as const })),
    }
    await assert.rejects(() => store.save(tooMany), /exceeds bounds/)
    assert.equal(store.get(), null)

    const tooLarge: Rundown = {
      id: "01BIG",
      title: "Too big",
      scenes: [{ kind: "announcement", title: "Huge", body: "x".repeat(MAX_RUNDOWN_BYTES) }],
    }
    await assert.rejects(() => store.save(tooLarge), /exceeds/)
    assert.equal(store.get(), null)

    // Oversized file already on disk is quarantined on load() rather than read blindly.
    await writeFile(join(rundownDir, "rundown.json"), "x".repeat(MAX_RUNDOWN_BYTES + 16), "utf8")
    const report = await store.load()
    assert.equal(report.loaded, false)
    assert.ok(report.quarantinedPath)
  })
})

test("RundownStore: concurrent save() calls serialize cleanly with no temp-file debris", async () => {
  await withTempDir(async (rundownDir) => {
    const store = new RundownStore({ rundownDir })
    const saves = []
    for (let i = 1; i <= 20; i++) {
      saves.push(
        store.save({
          id: `01R-${i}`,
          title: `Service ${i}`,
          scenes: [{ kind: "announcement", title: `Title ${i}`, body: `Body ${i}` }],
        })
      )
    }
    await Promise.all(saves)

    const reloaded = new RundownStore({ rundownDir })
    await reloaded.load()
    assert.equal(reloaded.get()?.id, "01R-20")
    const debris = (await readdir(rundownDir)).filter((f) => f.endsWith(".tmp"))
    assert.deepEqual(debris, [])
  })
})

test("RundownStore: snapshots input and output so caller mutation never alters stored state", async () => {
  await withTempDir(async (rundownDir) => {
    const store = new RundownStore({ rundownDir })
    const mutable: Rundown = {
      id: "01MUT",
      title: "Original",
      scenes: [{ kind: "announcement", title: "Hi", body: "There" }],
    }
    const saving = store.save(mutable)
    ;(mutable.scenes as unknown[]).push({ kind: "blank" })
    await saving

    const copy = store.get()
    assert.equal(copy?.scenes.length, 1)
    ;(copy!.scenes as unknown[]).push({ kind: "blank" })
    assert.equal(store.get()?.scenes.length, 1)
  })
})

test("RundownStore: a failed write rejects without breaking later saves", async () => {
  await withTempDir(async (rundownDir) => {
    const store = new RundownStore({ rundownDir })
    await mkdir(join(rundownDir, "rundown.json"))
    await writeFile(join(rundownDir, "rundown.json", "blocker"), "x")
    await assert.rejects(() => store.save(SAMPLE_RUNDOWN))

    await rm(join(rundownDir, "rundown.json"), { recursive: true })
    await store.save(SAMPLE_RUNDOWN)
    const reloaded = new RundownStore({ rundownDir })
    await reloaded.load()
    assert.deepEqual(reloaded.get(), SAMPLE_RUNDOWN)
  })
})
