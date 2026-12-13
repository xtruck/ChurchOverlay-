import test from "node:test"
import assert from "node:assert/strict"
import { defaultOverlayStyleSettings, isOverlayStylePayload, normalizeOverlayStyleSettings, resolveOverlayStyle, BRAND_TEXT_MAX } from "./overlay-style"
import { PALETTES } from "./palettes"

test("defaults are stable under normalization and resolve to the gilt-night legacy look", () => {
  const d = defaultOverlayStyleSettings()
  assert.deepEqual(normalizeOverlayStyleSettings(d), d)
  const style = resolveOverlayStyle(d, 1)
  assert.equal(style.colors.accent, "#e6c27a") // legacy --accent
  assert.equal(style.colors.backdrop, "#0c1320") // legacy fullscreen backdrop
  assert.equal(style.card, "classic")
  assert.equal(d.brand.name.visible, false)
  assert.equal(d.brand.logo.visible, false)
})

test("garbage input never throws and yields defaults", () => {
  for (const bad of [null, undefined, 5, "x", [], { brand: 7 }, { brand: { name: [] } }]) {
    assert.deepEqual(normalizeOverlayStyleSettings(bad), defaultOverlayStyleSettings())
  }
})

test("enums, clamps, text and colours are sanitized", () => {
  const out = normalizeOverlayStyleSettings({
    paletteId: "nope",
    card: "<script>",
    evil: true,
    brand: {
      name: { visible: true, text: "  Grace\u0000 \n Church  " + "x".repeat(200), font: "comic", size: 9999, weight: 555, x: -50, y: 500, scale: 99, rotation: 1e9, opacity: NaN, color: "red; background:url(x)", plate: "yes" },
      logo: { visible: true, version: -3, x: 33.3, scale: 0.01 },
    },
  })
  assert.equal(out.paletteId, "gilt-night")
  assert.equal(out.card, "classic")
  assert.ok(!("evil" in out))
  const n = out.brand.name
  assert.equal(n.text.length, BRAND_TEXT_MAX)
  assert.ok(n.text.startsWith("Grace Church"))
  assert.equal(n.font, "sans")
  assert.equal(n.size, 160)
  assert.equal(n.weight, 600)
  assert.equal(n.x, 0)
  assert.equal(n.y, 100)
  assert.equal(n.scale, 4)
  assert.equal(n.rotation, 180)
  assert.equal(n.opacity, 0.85)
  assert.equal(n.color, undefined)
  assert.equal(n.plate, true)
  assert.equal(out.brand.logo.version, 0)
  assert.equal(out.brand.logo.x, 33.3)
  assert.equal(out.brand.logo.scale, 0.25)
})

test("custom palette keeps only #rrggbb colours and falls back per role", () => {
  const out = normalizeOverlayStyleSettings({
    paletteId: "custom",
    customColors: { backdrop: "#112233", card: "rgb(0,0,0)", cardOpacity: 7, text: "#ABCDEF", textSecondary: "javascript:1", accent: "#fff", border: "#000000" },
  })
  const c = resolveOverlayStyle(out, 2).colors
  assert.equal(c.backdrop, "#112233")
  assert.equal(c.card, "#06070a")
  assert.equal(c.cardOpacity, 1)
  assert.equal(c.text, "#abcdef")
  assert.equal(c.textSecondary, "#f2f4f7")
  assert.equal(c.accent, "#e6c27a")
})

test("catalog palettes resolve to their own colours and non-custom drops customColors", () => {
  for (const pal of PALETTES) {
    const s = normalizeOverlayStyleSettings({ paletteId: pal.id, customColors: { text: "#000000" } })
    assert.equal("customColors" in s, false)
    assert.deepEqual(resolveOverlayStyle(s, 1).colors, pal.colors)
  }
})

test("isOverlayStylePayload accepts resolved styles and rejects anything that needed repair", () => {
  const good = resolveOverlayStyle(defaultOverlayStyleSettings(), 3)
  assert.equal(isOverlayStylePayload(good), true)
  assert.equal(isOverlayStylePayload({ ...good, revision: -1 }), false)
  assert.equal(isOverlayStylePayload({ ...good, card: "x" }), false)
  assert.equal(isOverlayStylePayload({ ...good, colors: { ...good.colors, accent: "red" } }), false)
  assert.equal(isOverlayStylePayload({ ...good, extra: 1 }), false)
  assert.equal(isOverlayStylePayload(null), false)
})

// ARCHITECTURE.md section 133: six new designs and the transition style.
test("section 133: the new card designs are accepted and survive normalization and the payload check", () => {
  for (const card of ["cinema", "manuscript", "stained", "poster", "split", "bold"]) {
    const s = normalizeOverlayStyleSettings({ card })
    assert.equal(s.card, card)
    assert.equal(isOverlayStylePayload(resolveOverlayStyle(s, 1)), true)
  }
})

test("section 133: transition defaults to cinematic, accepts the closed list only, and old stored settings load", () => {
  assert.equal(defaultOverlayStyleSettings().transition, "cinematic")
  for (const transition of ["cinematic", "gentle", "cut"]) {
    assert.equal(normalizeOverlayStyleSettings({ transition }).transition, transition)
  }
  for (const bad of ["fast", "<b>", 3, null, ""]) {
    assert.equal(normalizeOverlayStyleSettings({ transition: bad }).transition, "cinematic")
  }
  // A settings object stored before section 133 has no transition field at all.
  const { transition: _t, ...legacy } = defaultOverlayStyleSettings()
  void _t
  const loaded = normalizeOverlayStyleSettings({ ...legacy, card: "glass" })
  assert.equal(loaded.transition, "cinematic")
  assert.equal(loaded.card, "glass")
  const good = resolveOverlayStyle(defaultOverlayStyleSettings(), 4)
  assert.equal(isOverlayStylePayload({ ...good, transition: "gentle" }), true)
  assert.equal(isOverlayStylePayload({ ...good, transition: "warp" }), false)
  // A viewer payload must always carry the field (it is part of the normalized settings).
  const { transition: _t2, ...missing } = good
  void _t2
  assert.equal(isOverlayStylePayload(missing), false)
})

// ARCHITECTURE.md section 147: the animated background style.
test("section 147: background defaults to none, accepts the closed list only, and old stored settings load", () => {
  assert.equal(defaultOverlayStyleSettings().background, "none")
  for (const background of ["none", "nature", "film-burning-bush", "film-grapes", "film-cross-sunset"]) {
    assert.equal(normalizeOverlayStyleSettings({ background }).background, background)
  }
  // Section 147.5: the removed drawn scenes fall back to "none" when an old
  // saved setting still holds one.
  for (const bad of ["flames", "<script>", 3, null, "", "NATURE", "film-", "film-../../secret", "film-lava", "pentecost-fire", "winepress", "glory-rays", "living-water", "heavenly-clouds"]) {
    assert.equal(normalizeOverlayStyleSettings({ background: bad }).background, "none")
  }
  // A settings object stored before section 147 has no background field at all.
  const { background: _b, ...legacy } = defaultOverlayStyleSettings()
  void _b
  const loaded = normalizeOverlayStyleSettings({ ...legacy, card: "glass" })
  assert.equal(loaded.background, "none")
  assert.equal(loaded.card, "glass")
  const good = resolveOverlayStyle(defaultOverlayStyleSettings(), 5)
  assert.equal(isOverlayStylePayload({ ...good, background: "film-grapes" }), true)
  assert.equal(isOverlayStylePayload({ ...good, background: "pentecost-fire" }), false)
  assert.equal(isOverlayStylePayload({ ...good, background: "lava" }), false)
  // A viewer payload must always carry the field (it is part of the normalized settings).
  const { background: _b2, ...missing } = good
  void _b2
  assert.equal(isOverlayStylePayload(missing), false)
})

// Section 147.4: intensity and veil of the background.
test("section 147.4: background intensity and veil default, clamp, round and survive old settings", () => {
  const d = defaultOverlayStyleSettings()
  assert.equal(d.backgroundIntensity, 0.85)
  assert.equal(d.backgroundVeil, 0.3)
  assert.equal(normalizeOverlayStyleSettings({ backgroundIntensity: 0.6, backgroundVeil: 0.5 }).backgroundIntensity, 0.6)
  assert.equal(normalizeOverlayStyleSettings({ backgroundIntensity: 0, backgroundVeil: -1 }).backgroundIntensity, 0.2)
  assert.equal(normalizeOverlayStyleSettings({ backgroundVeil: -1 }).backgroundVeil, 0)
  assert.equal(normalizeOverlayStyleSettings({ backgroundIntensity: 9, backgroundVeil: 9 }).backgroundIntensity, 1)
  assert.equal(normalizeOverlayStyleSettings({ backgroundVeil: 9 }).backgroundVeil, 0.8)
  assert.equal(normalizeOverlayStyleSettings({ backgroundIntensity: 0.33333 }).backgroundIntensity, 0.33)
  for (const bad of [NaN, Infinity, "0.5", null, "calc(1)"]) {
    assert.equal(normalizeOverlayStyleSettings({ backgroundIntensity: bad, backgroundVeil: bad }).backgroundIntensity, 0.85)
    assert.equal(normalizeOverlayStyleSettings({ backgroundIntensity: bad, backgroundVeil: bad }).backgroundVeil, 0.3)
  }
  // Settings stored before 147.4 have neither field.
  const { backgroundIntensity: _i, backgroundVeil: _v, ...legacy } = d
  void _i
  void _v
  const loaded = normalizeOverlayStyleSettings({ ...legacy, background: "film-doves" })
  assert.equal(loaded.background, "film-doves")
  assert.equal(loaded.backgroundIntensity, 0.85)
  assert.equal(loaded.backgroundVeil, 0.3)
  const good = resolveOverlayStyle(d, 3)
  assert.equal(isOverlayStylePayload({ ...good, backgroundVeil: 0.5 }), true)
  assert.equal(isOverlayStylePayload({ ...good, backgroundVeil: 5 }), false)
})
