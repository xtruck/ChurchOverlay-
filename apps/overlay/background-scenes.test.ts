import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { OVERLAY_AUTO_BACKGROUNDS, OVERLAY_BACKGROUNDS, OVERLAY_FILM_BACKGROUNDS } from "../../packages/contracts/overlay-style"

/**
 * ARCHITECTURE.md section 147: the animated background list lives in
 * packages/contracts, but the overlay page, the dashboard and the gallery are
 * plain files that cannot import it. These source guards keep every copy in
 * step, so a background can never be selectable yet unplayable or unnamed.
 */
const REPO_ROOT = join(__dirname, "..", "..", "..")
const read = (...p: string[]) => readFileSync(join(REPO_ROOT, ...p), "utf8")
const overlayHtml = read("apps", "overlay", "public", "index.html")
const overlayJs = read("apps", "overlay", "public", "overlay.js")
const i18n = read("apps", "desktop", "renderer", "i18n.js")
const dashboardHtml = read("apps", "desktop", "renderer", "index.html")
const overlaySettings = read("apps", "desktop", "renderer", "overlay-settings.js")
const gallery = read("scripts", "card-gallery.mjs")

test("overlay.js's own background list matches the contract exactly", () => {
  const listed = overlayJs.match(/const BACKGROUNDS = \[([^\]]*)\]/)
  assert.ok(listed, "overlay.js BACKGROUNDS not found")
  const inJs = [...(listed[1] ?? "").matchAll(/"([a-z-]+)"/g)].map((m) => m[1])
  assert.deepEqual(inJs, [...OVERLAY_BACKGROUNDS])
})

test("every background and the picker labels have an English and a French name", () => {
  for (const key of ["overlay.backgroundTitle", "overlay.backgroundHint", "overlay.backgroundIntensity", "overlay.backgroundVeil"]) {
    assert.equal([...i18n.matchAll(new RegExp(`"${key.replace(".", "\\.")}":`, "g"))].length, 2, `${key} must exist in both languages`)
  }
  for (const bg of OVERLAY_BACKGROUNDS) {
    const keys = [...i18n.matchAll(new RegExp(`"overlay\\.background\\.${bg}":`, "g"))]
    assert.equal(keys.length, 2, `overlay.background.${bg} must exist once in English and once in French`)
  }
})

test("the dashboard builds the background picker from meta and never drops background on edit", () => {
  assert.ok(dashboardHtml.includes('id="ov-backgrounds"'), "the dashboard has no background picker row")
  assert.ok(overlaySettings.includes("meta.backgrounds || []"), "the picker is not built from meta.backgrounds")
  // The one silent-regression trap: settingsFrom omitting background would
  // reset the operator's choice to none on ANY unrelated overlay edit.
  assert.ok(overlaySettings.includes("background: s.background"), "settingsFrom must carry background through")
  // Same trap for section 147.4's two sliders.
  assert.ok(overlaySettings.includes("backgroundIntensity: s.backgroundIntensity"), "settingsFrom must carry backgroundIntensity through")
  assert.ok(overlaySettings.includes("backgroundVeil: s.backgroundVeil"), "settingsFrom must carry backgroundVeil through")
  assert.ok(dashboardHtml.includes('id="ov-bg-intensity"') && dashboardHtml.includes('id="ov-bg-veil"'), "the intensity and veil sliders are missing")
})

test("gallery previews every background through the validated hook", () => {
  assert.ok(overlayJs.includes("__setGalleryBackground"), "overlay.js does not expose the gallery hook")
  const select = gallery.match(/<select id="scene">([\s\S]*?)<\/select>/)
  assert.ok(select, "the gallery scene select is missing")
  const options = [...(select[1] ?? "").matchAll(/value="([a-z-]+)"/g)].map((m) => m[1])
  for (const bg of OVERLAY_BACKGROUNDS) {
    assert.ok(options.includes(bg), `the gallery cannot preview ${bg}`)
  }
  assert.ok(gallery.includes("background: \"none\""), "the gallery's overlay:style payload must carry background")
})

test("section 147.4: filmed backgrounds play ONLY local files named from the closed list, and freeze to a still under reduced motion", () => {
  for (const id of OVERLAY_FILM_BACKGROUNDS) assert.match(id, /^film-[a-z-]+$/)
  // The file name is built from the validated id, never from the payload.
  assert.ok(overlayJs.includes('"backgrounds/" + id + ".mp4"'), "films must load from backgrounds/<id>.mp4")
  assert.ok(overlayJs.includes("isLocal(url)"), "a film must refuse any non-local source")
  assert.ok(overlayJs.includes('"backgrounds/" + bg + ".jpg"'), "a film must freeze into its local still frame")
  assert.ok(/@media \(prefers-reduced-motion: reduce\) \{ html:not\(\.film-still\) #nature-background-video \{ display: none; \}/.test(overlayHtml), "reduced motion must hide every playing video")
  // Intensity and veil are opacity and colour only: nothing OBS must repaint per frame.
  assert.ok(overlayHtml.includes("opacity: var(--bg-intensity, 1)"), "the video opacity must follow --bg-intensity")
  assert.ok(overlayHtml.includes("var(--bg-veil, 0.3)"), "the veil must follow --bg-veil")
})

test("no card blurs over an animated or filmed background", () => {
  assert.ok(overlayHtml.includes("html.nature-background #verse #verse-card[class]") && overlayHtml.includes("backdrop-filter: none"), "the no-blur rule over backgrounds is missing")
})

test("the encoding script maps exactly the contract's film ids", () => {
  const script = read("scripts", "encode-film-backgrounds.mjs")
  const mapped = [...script.matchAll(/^\s+\d+: "(film-[a-z-]+)",$/gm)].map((m) => m[1])
  assert.deepEqual([...mapped].sort(), [...OVERLAY_FILM_BACKGROUNDS].sort())
})

// Section 147.5: the five drawn CSS scenes were removed on request; only the
// real filmed loops (and the nature video) remain. Nothing of them may linger
// in the contract, the page, the script, the translations or the gallery.
test("section 147.5: the drawn CSS scenes are gone everywhere", () => {
  const OLD = ["pentecost-fire", "winepress", "glory-rays", "living-water", "heavenly-clouds"]
  assert.deepEqual([...OVERLAY_BACKGROUNDS], ["none", "nature", ...OVERLAY_AUTO_BACKGROUNDS, ...OVERLAY_FILM_BACKGROUNDS])
  for (const id of OLD) {
    assert.ok(!(OVERLAY_BACKGROUNDS as readonly string[]).includes(id), `${id} is still in the contract`)
    for (const [name, source] of [["index.html", overlayHtml], ["overlay.js", overlayJs], ["i18n.js", i18n], ["card-gallery.mjs", gallery]] as const) {
      assert.ok(!source.includes(`"${id}"`) && !source.includes(`scene-${id}`), `${name} still mentions ${id}`)
    }
  }
  for (const leftover of ["scene-backdrop", "data-scene", "scene-fire-warp", "scene-liquid-warp", "@keyframes scene-"]) {
    assert.ok(!overlayHtml.includes(leftover), `index.html still contains ${leftover}`)
    assert.ok(!overlayJs.includes(leftover), `overlay.js still contains ${leftover}`)
  }
})
