import { createHash } from "node:crypto"
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises"
import { dirname, join, resolve, sep } from "node:path"
import { gunzipSync } from "node:zlib"
import { PARAKEET_MODEL, PARAKEET_RUNTIME, type PinnedFile } from "./parakeet-manifest"
import { atomicWrite, downloadWithProgress, exists } from "./local-asr-installer"

/**
 * Section 161: downloads the Parakeet engine on demand (never in the
 * installer, never at service start). Same rules as the faster-whisper
 * installer (section 113): every artifact pinned by URL and SHA-256 and
 * verified before a byte is written, the runtime built in a staging folder
 * and swapped in, a marker written last, archive entries checked to stay
 * inside their folder.
 *
 * Layout under rootDir (outside the asar archive):
 *   runtime/node_modules/sherpa-onnx-node/     JS wrapper
 *   runtime/node_modules/sherpa-onnx-win-x64/  native addon + onnxruntime DLLs
 *   models/parakeet-tdt-0.6b-v3-int8/          encoder, decoder, joiner, tokens
 *   engine.json                                its presence means the runtime is complete
 */

export type ParakeetInstallState =
  | { readonly state: "unsupported"; readonly reason: string }
  | { readonly state: "not-installed" }
  | { readonly state: "downloading"; readonly step: "engine" | "model"; readonly progress: number }
  | { readonly state: "ready"; readonly modulesDir: string; readonly modelDir: string }
  | { readonly state: "error"; readonly error: string }

type Manifest = {
  readonly runtime: readonly (PinnedFile & { readonly name: string })[]
  readonly model: { readonly id: string; readonly files: readonly (PinnedFile & { readonly path: string })[] }
}

export type ParakeetInstallerOptions = {
  readonly rootDir: string
  readonly platform?: NodeJS.Platform
  readonly arch?: string
  readonly fetchImpl?: typeof fetch
  /** Overridable for tests (a local HTTP server serving fixtures). */
  readonly manifest?: Manifest
}

const PACKAGE_NAME = /^[a-z0-9][a-z0-9._-]*$/
const MODEL_FILE_PATH = /^[A-Za-z0-9._-]+$/

export class ParakeetInstaller {
  private readonly rootDir: string
  private readonly platform: NodeJS.Platform
  private readonly arch: string
  private readonly fetchImpl: typeof fetch
  private readonly manifest: Manifest
  private installing: Promise<ParakeetInstallState> | null = null

  constructor(options: ParakeetInstallerOptions) {
    this.rootDir = options.rootDir
    this.platform = options.platform ?? process.platform
    this.arch = options.arch ?? process.arch
    this.fetchImpl = options.fetchImpl ?? fetch
    this.manifest = options.manifest ?? { runtime: PARAKEET_RUNTIME, model: PARAKEET_MODEL }
  }

  get modulesDir(): string {
    return join(this.rootDir, "runtime", "node_modules")
  }
  get modelDir(): string {
    return join(this.rootDir, "models", this.manifest.model.id)
  }
  private get markerPath(): string {
    return join(this.rootDir, "engine.json")
  }

  private unsupportedReason(): string | null {
    if (this.platform !== "win32" || this.arch !== "x64") return "The Parakeet engine is currently available on Windows x64 only."
    return null
  }

  private fingerprint(): string {
    return createHash("sha256").update(JSON.stringify(this.manifest.runtime.map((r) => r.sha256))).digest("hex")
  }

  private async runtimeInstalled(): Promise<boolean> {
    try {
      const marker = JSON.parse(await readFile(this.markerPath, "utf8")) as { fingerprint?: unknown }
      return marker.fingerprint === this.fingerprint() && (await exists(join(this.modulesDir, "sherpa-onnx-node")))
    } catch {
      return false
    }
  }

  private async modelInstalled(): Promise<boolean> {
    for (const file of this.manifest.model.files) {
      if (!(await exists(join(this.modelDir, file.path)))) return false
    }
    return true
  }

  /** Cheap check — existence only; integrity was verified when the files were written. */
  async status(): Promise<ParakeetInstallState> {
    const reason = this.unsupportedReason()
    if (reason) return { state: "unsupported", reason }
    if ((await this.runtimeInstalled()) && (await this.modelInstalled())) return this.ready()
    return { state: "not-installed" }
  }

  private ready(): ParakeetInstallState {
    return { state: "ready", modulesDir: this.modulesDir, modelDir: this.modelDir }
  }

  /** Idempotent: concurrent calls share one download. */
  install(onProgress?: (state: ParakeetInstallState) => void): Promise<ParakeetInstallState> {
    if (!this.installing) {
      this.installing = this.doInstall(onProgress).finally(() => {
        this.installing = null
      })
    }
    return this.installing
  }

  private async doInstall(onProgress?: (state: ParakeetInstallState) => void): Promise<ParakeetInstallState> {
    const reason = this.unsupportedReason()
    if (reason) return { state: "unsupported", reason }
    try {
      if (!(await this.runtimeInstalled())) await this.installRuntime((p) => onProgress?.({ state: "downloading", step: "engine", progress: p }))
      if (!(await this.modelInstalled())) await this.installModel((p) => onProgress?.({ state: "downloading", step: "model", progress: p }))
      const ready = this.ready()
      onProgress?.(ready)
      return ready
    } catch (error) {
      const failed: ParakeetInstallState = { state: "error", error: error instanceof Error ? error.message : String(error) }
      onProgress?.(failed)
      return failed
    }
  }

  private async installRuntime(report: (fraction: number) => void): Promise<void> {
    const total = this.manifest.runtime.reduce((sum, r) => sum + r.size, 0) || 1
    let done = 0
    const staging = join(this.rootDir, "runtime.staging")
    await rm(staging, { recursive: true, force: true })
    for (const pkg of this.manifest.runtime) {
      if (!PACKAGE_NAME.test(pkg.name)) throw new Error(`Refusing package name ${pkg.name}`)
      const data = await downloadWithProgress(this.fetchImpl, pkg.url, (f) => report((done + f * pkg.size) / total))
      verifySha256(data, pkg.sha256, pkg.url)
      const target = join(staging, "node_modules", pkg.name)
      for (const [name, content] of readNpmTarball(data)) await writeInside(target, name, content)
      done += pkg.size
      report(done / total)
    }
    const finalDir = join(this.rootDir, "runtime")
    await rm(finalDir, { recursive: true, force: true })
    await rename(staging, finalDir)
    await atomicWrite(this.markerPath, Buffer.from(JSON.stringify({ fingerprint: this.fingerprint() })))
  }

  private async installModel(report: (fraction: number) => void): Promise<void> {
    const files = this.manifest.model.files
    const total = files.reduce((sum, f) => sum + f.size, 0) || 1
    let done = 0
    await mkdir(this.modelDir, { recursive: true })
    for (const file of files) {
      if (!MODEL_FILE_PATH.test(file.path)) throw new Error(`Refusing model file name ${file.path}`)
      if (await exists(join(this.modelDir, file.path))) {
        done += file.size
        continue // a resumed install keeps the files already verified
      }
      const data = await downloadWithProgress(this.fetchImpl, file.url, (f) => report((done + f * file.size) / total))
      verifySha256(data, file.sha256, file.url)
      await atomicWrite(join(this.modelDir, file.path), data)
      done += file.size
      report(done / total)
    }
  }
}

/**
 * Regular files of an npm tarball (gzip + ustar), with npm's "package/" prefix
 * removed. Directories, links and anything outside "package/" are ignored.
 */
export function readNpmTarball(tgz: Buffer): Map<string, Buffer> {
  const tar = gunzipSync(tgz)
  const files = new Map<string, Buffer>()
  let offset = 0
  let longName: string | null = null
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512)
    if (header.every((byte) => byte === 0)) break
    const field = (start: number, length: number) => header.subarray(start, start + length).toString("utf8").replace(/\0.*$/s, "")
    const size = parseInt(field(124, 12).trim() || "0", 8)
    const type = field(156, 1) || "0"
    const prefix = field(345, 155)
    let name = longName ?? (prefix ? `${prefix}/${field(0, 100)}` : field(0, 100))
    longName = null
    const body = tar.subarray(offset + 512, offset + 512 + size)
    offset += 512 + Math.ceil(size / 512) * 512
    if (type === "L") {
      longName = body.toString("utf8").replace(/\0.*$/s, "")
      continue
    }
    if (type !== "0") continue
    if (!name.startsWith("package/")) continue
    name = name.slice("package/".length)
    if (name) files.set(name, Buffer.from(body))
  }
  return files
}

function verifySha256(data: Buffer, expected: string, label: string): void {
  const actual = createHash("sha256").update(data).digest("hex")
  if (actual !== expected) throw new Error(`Download failed verification (sha256 ${actual.slice(0, 12)}…) for ${label}`)
}

/** Writes an archive entry under `root`, refusing any name that would escape it. */
async function writeInside(root: string, entryName: string, content: Buffer): Promise<void> {
  const base = resolve(root)
  const target = resolve(base, entryName)
  if (target !== base && !target.startsWith(base + sep)) throw new Error(`Archive entry escapes its folder: ${entryName}`)
  await mkdir(dirname(target), { recursive: true })
  await writeFile(target, content)
}
