import { test } from "node:test"
import assert from "node:assert/strict"
import { TITLE_BAR_HEIGHT, dashboardQueryFor, windowOptionsFor, windowsChromeFor } from "./windows-chrome"

test("windows chrome: only Windows gets the custom title bar, Mica only from Windows 11 22H2", () => {
  assert.deepEqual(windowsChromeFor("darwin", "24.1.0"), { titleBar: false, mica: false })
  assert.deepEqual(windowsChromeFor("linux", "6.8.0"), { titleBar: false, mica: false })
  assert.deepEqual(windowsChromeFor("win32", "10.0.19045"), { titleBar: true, mica: false }) // Windows 10
  assert.deepEqual(windowsChromeFor("win32", "10.0.22000"), { titleBar: true, mica: false }) // Windows 11 21H2
  assert.deepEqual(windowsChromeFor("win32", "10.0.22631"), { titleBar: true, mica: true })
  assert.deepEqual(windowsChromeFor("win32", "garbage"), { titleBar: true, mica: false })
})

test("windows chrome: other platforms keep Electron's defaults untouched", () => {
  assert.deepEqual(windowOptionsFor({ titleBar: false, mica: false }), {})
  assert.equal(dashboardQueryFor({ titleBar: false, mica: false }), undefined)
})

test("windows chrome: without Mica the window stays opaque, with Mica it is transparent", () => {
  const plain = windowOptionsFor({ titleBar: true, mica: false })
  assert.equal(plain.titleBarStyle, "hidden")
  assert.equal(plain.backgroundMaterial, undefined)
  assert.equal(plain.backgroundColor, "#0b0e13")
  assert.deepEqual(plain.titleBarOverlay, { color: "#0b0e13", symbolColor: "#ece7dc", height: TITLE_BAR_HEIGHT })
  assert.deepEqual(dashboardQueryFor({ titleBar: true, mica: false }), { chrome: "win" })

  const mica = windowOptionsFor({ titleBar: true, mica: true })
  assert.equal(mica.backgroundMaterial, "mica")
  assert.equal(mica.backgroundColor, "#00000000")
  assert.deepEqual(dashboardQueryFor({ titleBar: true, mica: true }), { chrome: "win-mica" })
})
