// ARCHITECTURE.md section 147.4: turns the downloaded Pexels clips into the
// small local loops the overlay plays behind the verse.
//
//   node scripts/encode-film-backgrounds.mjs <folder-with-the-downloads>
//
// Each download is recognised by its Pexels video id anywhere in its file
// name (the helper PowerShell script names them "<name>-<id>.mp4"). Needs
// ffmpeg on the PATH. Writes, for every film id of the contract:
//   apps/overlay/public/backgrounds/<film-id>.mp4  1280x720, 25 fps, H.264, no audio, <= 16 s
//   apps/overlay/public/backgrounds/<film-id>.jpg  the still shown under reduced motion
// Low bitrate on purpose: a background should be calm, and OBS decodes it on
// every frame next to the stream encoder.
import { readdirSync, mkdirSync } from "node:fs"
import { join, resolve, dirname } from "node:path"
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const OUT = process.env.FILM_OUT || join(ROOT, "apps", "overlay", "public", "backgrounds")

/** Pexels video id -> contract film id (packages/contracts/overlay-style.ts). */
export const FILM_SOURCES = {
  9667144: "film-burning-bush",
  18499673: "film-light-rays",
  4763084: "film-misty-mountain",
  25621510: "film-starry-sky",
  29269150: "film-bokeh-lights",
  29004648: "film-dawn-mist",
  34413592: "film-calm-sea",
  10293721: "film-bread-wine",
  14090582: "film-pentecost-flames",
  3601124: "film-grapes",
  39095745: "film-shepherd",
  4401518: "film-wheat-harvest",
  32540543: "film-oil-lamp",
  32502785: "film-doves",
  19413748: "film-cross-sunset",
}

const FRAME = "scale=1280:720:force_original_aspect_ratio=increase,crop=1280:720"

function run(args) {
  const r = spawnSync("ffmpeg", ["-y", "-loglevel", "error", ...args], { stdio: "inherit" })
  if (r.error) throw new Error("ffmpeg could not start (is it installed and on the PATH?): " + r.error.message)
  if (r.status !== 0) throw new Error("ffmpeg failed: " + args.join(" "))
}

function main() {
  const input = process.argv[2]
  if (!input) {
    console.error("usage: node scripts/encode-film-backgrounds.mjs <folder-with-the-downloads>")
    process.exit(2)
  }
  const files = readdirSync(input).filter((f) => /\.mp4$/i.test(f))
  mkdirSync(OUT, { recursive: true })
  const missing = []
  for (const [pexelsId, filmId] of Object.entries(FILM_SOURCES)) {
    const file = files.find((f) => new RegExp("(^|\\D)" + pexelsId + "(\\D|$)").test(f))
    if (!file) { missing.push(filmId + " (Pexels " + pexelsId + ")"); continue }
    const src = join(input, file)
    run(["-i", src, "-t", "16", "-an", "-vf", FRAME + ",fps=25,format=yuv420p",
      "-c:v", "libx264", "-preset", "slow", "-crf", "30", "-maxrate", "900k", "-bufsize", "1800k",
      "-g", "50", "-movflags", "+faststart", join(OUT, filmId + ".mp4")])
    run(["-ss", "1", "-i", src, "-frames:v", "1", "-vf", FRAME, "-q:v", "4", join(OUT, filmId + ".jpg")])
    console.log("ok  " + filmId + "  <-  " + file)
  }
  if (missing.length) {
    console.error("missing downloads: " + missing.join(", "))
    process.exit(1)
  }
}

main()
