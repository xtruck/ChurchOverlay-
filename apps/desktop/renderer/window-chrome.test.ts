import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { runInNewContext } from "node:vm"

const REPO_ROOT = join(__dirname, "..", "..", "..", "..")
const source = readFileSync(join(REPO_ROOT, "apps", "desktop", "renderer", "window-chrome.js"), "utf8")

test("window chrome: only the two values main sends switch the CSS on", () => {
  const helper = { exports: {} as Record<string, unknown> }
  runInNewContext(source, { module: helper, URLSearchParams })
  const { chromeClasses } = helper.exports as { chromeClasses: (search: string) => string[] }
  assert.deepEqual([...chromeClasses("?chrome=win")], ["win-titlebar"])
  assert.deepEqual([...chromeClasses("?chrome=win-mica")], ["win-titlebar", "win-mica"])
  assert.deepEqual([...chromeClasses("?chrome=other")], [])
  assert.deepEqual([...chromeClasses("")], [])
})

test("window chrome: classes land on <html> in the page", () => {
  const added: string[] = []
  const window = { document: { documentElement: { classList: { add: (name: string) => added.push(name) } } }, location: { search: "?chrome=win-mica" } }
  runInNewContext(source, { window, URLSearchParams })
  assert.deepEqual(added, ["win-titlebar", "win-mica"])
})
