import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"

// Compiled to dist/apps/desktop/renderer/ — four levels up is the repo root.
const REPO_ROOT = join(__dirname, "..", "..", "..", "..")
const html = readFileSync(join(REPO_ROOT, "apps", "desktop", "renderer", "index.html"), "utf8")

/** The Settings view's own markup, from its opening tag to the next view. */
function settingsView(): string {
  const start = html.indexOf('<div id="view-settings"')
  assert.ok(start >= 0, "index.html has no Settings view")
  const end = html.indexOf("</main>", start)
  return html.slice(start, end)
}

const EXPECTED_GROUPS: ReadonlyArray<[string, ReadonlyArray<string>]> = [
  ["listen", ["asrSettings.title", "localAsr.title", "pro.smartDetectionTitle"]],
  ["bible", ["frenchTranslation.title", "pro.customBibleTitle", "bibleApi.title"]],
  ["display", ["verseLayout.title"]],
  ["ai", ["ai.title"]],
  ["connections", ["obs.title", "obsControl.title", "remote.title", "pro.extCtrlTitle"]],
  ["maintenance", ["pro.opsTitle"]],
]

test("(section 153) every Settings card sits in exactly one themed group, in order", () => {
  const view = settingsView()
  const sections = [...view.matchAll(/<section id="settings-group-([a-z]+)"[\s\S]*?<\/section>/g)]
  assert.deepEqual(
    sections.map((m) => m[1]),
    EXPECTED_GROUPS.map(([name]) => name),
  )
  for (const [index, [name, cards]] of EXPECTED_GROUPS.entries()) {
    const body = sections[index]![0]
    const titles = [...body.matchAll(/class="card-title" data-i18n="([^"]+)"/g)].map((m) => m[1])
    assert.deepEqual(titles, cards, `cards of group ${name}`)
  }
  const allTitles = [...view.matchAll(/class="card-title" data-i18n="([^"]+)"/g)].map((m) => m[1])
  assert.equal(allTitles.length, EXPECTED_GROUPS.flatMap(([, cards]) => cards).length, "no card left outside a group")
})

test("(section 153) each jump-bar button targets an existing group and shares its title", () => {
  const view = settingsView()
  const buttons = [...view.matchAll(/data-settings-jump="([^"]+)" data-i18n="([^"]+)"/g)]
  assert.equal(buttons.length, EXPECTED_GROUPS.length)
  for (const [, target, key] of buttons) {
    assert.ok(view.includes(`<section id="${target}"`), `${target} exists`)
    assert.ok(view.includes(`id="${target}-title" class="settings-group-title" data-i18n="${key}"`), `${target} title is ${key}`)
  }
})

test("(section 153) the jump bar uses buttons, never in-page hash links", () => {
  const view = settingsView()
  const nav = view.slice(view.indexOf('<nav class="settings-jump"'), view.indexOf("</nav>"))
  assert.ok(nav.length > 0)
  assert.doesNotMatch(nav, /href=/)
})
