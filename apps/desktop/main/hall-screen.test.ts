import { test } from "node:test"
import assert from "node:assert/strict"
import { buildHallScreenUrl, pickHallDisplay, type HallDisplayInfo } from "./hall-screen"

const PRIMARY: HallDisplayInfo = { id: 1, label: "Display 1", width: 1920, height: 1080, x: 0, y: 0, primary: true }
const PROJECTOR: HallDisplayInfo = { id: 2, label: "Projector", width: 1920, height: 1080, x: 1920, y: 0, primary: false }

test("pickHallDisplay: defaults to the first non-primary external display when available", () => {
  assert.deepEqual(pickHallDisplay([PRIMARY, PROJECTOR]), PROJECTOR)
  assert.deepEqual(pickHallDisplay([PRIMARY]), PRIMARY)
  assert.equal(pickHallDisplay([]), null)
})

test("pickHallDisplay: honors an explicit preferredId and falls back cleanly if unplugged", () => {
  assert.deepEqual(pickHallDisplay([PRIMARY, PROJECTOR], 1), PRIMARY)
  assert.deepEqual(pickHallDisplay([PRIMARY, PROJECTOR], 999), PROJECTOR)
})

test("buildHallScreenUrl: adds bg=black while preserving wsPort and the #token fragment", () => {
  const url = buildHallScreenUrl("http://127.0.0.1:8788/index.html?wsPort=8787#token=viewer-secret")
  const parsed = new URL(url)
  assert.equal(parsed.searchParams.get("bg"), "black")
  assert.equal(parsed.searchParams.get("wsPort"), "8787")
  assert.equal(parsed.searchParams.get("token"), null, "token must stay in fragment, never query")
  assert.equal(parsed.hash, "#token=viewer-secret")
})
