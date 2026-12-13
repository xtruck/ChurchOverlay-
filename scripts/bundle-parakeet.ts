/**
 * Section 165: puts the Parakeet engine (sherpa-onnx runtime + int8 model)
 * into build/parakeet so electron-builder ships it as resources/parakeet.
 * Reuses the app's own installer: same pinned URLs, same SHA-256 checks,
 * same engine.json marker that the app reads at start.
 *
 *   npm run build && node dist/scripts/bundle-parakeet.js [targetDir]
 */
import { resolve } from "node:path"
import { ParakeetInstaller } from "../apps/desktop/main/parakeet-installer"

async function main(): Promise<void> {
  const target = resolve(process.argv[2] ?? "build/parakeet")
  // The installer only targets Windows x64; the bundle is built for that target whatever runs the build.
  const installer = new ParakeetInstaller({ rootDir: target, platform: "win32", arch: "x64" })
  let lastShown = -1
  const state = await installer.install((s) => {
    if (s.state !== "downloading") return
    const pct = Math.floor(s.progress * 100)
    if (pct >= lastShown + 10) {
      lastShown = pct
      console.log(`${s.step}: ${pct}%`)
    }
  })
  if (state.state !== "ready") {
    console.error(`Parakeet bundle failed: ${JSON.stringify(state)}`)
    process.exit(1)
  }
  console.log(`Parakeet bundled in ${target}`)
}

void main()
