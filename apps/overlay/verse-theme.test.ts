import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { OVERLAY_FILM_BACKGROUNDS } from "../../packages/contracts/overlay-style"

/**
 * ARCHITECTURE.md section 163: the automatic background modes. verse-theme.js
 * is a plain browser script that also exports for Node, like verse-motion.js.
 */
const REPO_ROOT = join(__dirname, "..", "..", "..")
type Verse = { text: string; reference?: { book: string; chapter: number; verse: number }; secondary?: { text: string } }
type ThemeApi = {
  classifyVerse(verse: Verse): { theme: string; film: string; score: number } | null
  pickFilm(mode: string, verse: Verse): string
  THEMES: { id: string; film: string }[]
  ALL_FILMS: string[]
}
// eslint-disable-next-line @typescript-eslint/no-require-imports
const T = require(join(REPO_ROOT, "apps", "overlay", "public", "verse-theme.js")) as ThemeApi
const v = (text: string, book = "john", chapter = 1, verse = 1): Verse => ({ text, reference: { book, chapter, verse } })

test("section 163: every film the helper can pick is a real filmed background", () => {
  assert.deepEqual([...T.ALL_FILMS].sort(), [...OVERLAY_FILM_BACKGROUNDS].sort())
  for (const theme of T.THEMES) assert.ok((OVERLAY_FILM_BACKGROUNDS as readonly string[]).includes(theme.film), theme.id)
})

test("section 163: a verse about fire plays the flames", () => {
  assert.equal(T.pickFilm("auto-theme", v("Car notre Dieu est aussi un feu dévorant.", "hebrews", 12, 29)), "film-pentecost-flames")
  assert.equal(T.pickFilm("auto-theme", v("Our God is a consuming fire.", "hebrews", 12, 29)), "film-pentecost-flames")
})

test("section 163: repentance, shepherd, light and communion find their film", () => {
  assert.equal(T.pickFilm("auto-theme", v("Lave-moi, et je serai plus blanc que la neige.", "psalm", 51, 7)), "film-dawn-mist")
  assert.equal(T.pickFilm("auto-theme", v("L'Éternel est mon berger: je ne manquerai de rien.", "psalm", 23, 1)), "film-shepherd")
  assert.equal(T.pickFilm("auto-theme", v("Je suis la lumière du monde", "john", 8, 12)), "film-light-rays")
  assert.equal(T.pickFilm("auto-theme", v("Ceci est mon corps, qui est donné pour vous", "luke", 22, 19)), "film-bread-wine")
})

test("section 163: the reference alone is enough for well-known chapters", () => {
  assert.equal(T.classifyVerse(v("Puis il dit:", "exodus", 3, 4))?.theme, "burning-bush")
  assert.equal(T.classifyVerse(v("Et il dit:", "psalm", 23, 2))?.theme, "shepherd")
})

test("section 163: short stems only match whole words", () => {
  // "sin" must not fire inside "raisin" or "signe", "vin" not inside "divin".
  assert.equal(T.classifyVerse(v("un signe divin"))?.theme ?? null, null)
  assert.equal(T.classifyVerse(v("the sin of the world"))?.theme, "repentance")
})

test("section 163: accents and apostrophes do not hide a word", () => {
  assert.equal(T.classifyVerse(v("L'ÉTERNEL est ma lumière"))?.theme, "light")
  assert.equal(T.classifyVerse(v("des fleuves d'eau vive"))?.theme, "water")
})

test("section 163: with no clear theme, a calm neutral film plays", () => {
  const film = T.pickFilm("auto-theme", v("Car Dieu a tant aimé le monde", "john", 3, 16))
  assert.ok(["film-light-rays", "film-dawn-mist", "film-bokeh-lights", "film-misty-mountain", "film-starry-sky"].includes(film), film)
})

test("section 163: the choice is the same on every screen, for the same verse", () => {
  const verse = v("Car Dieu a tant aimé le monde", "john", 3, 16)
  assert.equal(T.pickFilm("auto-random", verse), T.pickFilm("auto-random", { ...verse }))
  assert.equal(T.pickFilm("auto-theme", verse), T.pickFilm("auto-theme", { ...verse }))
  const seen = new Set<string>()
  for (let n = 1; n <= 40; n++) seen.add(T.pickFilm("auto-random", v("verset", "psalm", 119, n)))
  assert.ok(seen.size >= 8, `random mode should vary, saw ${seen.size}`)
})

test("section 163: the overlay resolves the automatic modes and loads the helper first", () => {
  const html = readFileSync(join(REPO_ROOT, "apps", "overlay", "public", "index.html"), "utf8")
  const theme = html.indexOf('<script src="verse-theme.js"></script>')
  assert.ok(theme > 0 && theme < html.indexOf('<script src="overlay.js"></script>'))
  const js = readFileSync(join(REPO_ROOT, "apps", "overlay", "public", "overlay.js"), "utf8")
  assert.match(js, /noteVerseForBackground\(message\.payload\)/)
  assert.match(js, /function resolveAuto\(id\)/)
})
