import { mkdir, open, readFile, rename, stat, unlink } from "node:fs/promises"
import { join } from "node:path"
import type { Rundown } from "../../../packages/contracts"
import { isNotFoundError } from "../../../packages/shared/type-guards"
import { isRundownPayload, MAX_RUNDOWN_BYTES, MAX_RUNDOWN_SCENES } from "../ws/action-registry"

export { MAX_RUNDOWN_BYTES, MAX_RUNDOWN_SCENES }

export type RundownLoadReport = {
  readonly loaded: boolean
  /** Where an unparseable, oversized, or invalid rundown file was moved, so the next save() cannot overwrite it. */
  readonly quarantinedPath: string | null
}

/**
 * ARCHITECTURE.md section 136: persists the service rundown's scene list
 * across restarts, reusing SessionHistoryStore's atomic-write and quarantine
 * pattern (AGENTS.md section 29).
 *
 * Only the scene list is stored — never the live cursor. After a restart
 * nothing is on screen until the operator steps into a scene.
 */
export class RundownStore {
  private readonly filePath: string
  private rundown: Rundown | null = null
  private writeChain: Promise<unknown> = Promise.resolve()
  private tempCounter = 0

  constructor(options: { readonly rundownDir: string }) {
    this.filePath = join(options.rundownDir, "rundown.json")
  }

  /**
   * Missing file = clean empty start. Oversized, unparseable, or schema-invalid
   * file = moved aside to `rundown.json.corrupt-<time>` and reported, never
   * overwritten by a later save (AGENTS.md section 29).
   */
  async load(): Promise<RundownLoadReport> {
    let size: number
    try {
      const info = await stat(this.filePath)
      size = info.size
    } catch (err) {
      if (isNotFoundError(err)) {
        this.rundown = null
        return { loaded: false, quarantinedPath: null }
      }
      throw err
    }

    if (size > MAX_RUNDOWN_BYTES) {
      return await this.quarantine()
    }

    let raw: string
    try {
      raw = await readFile(this.filePath, "utf8")
    } catch (err) {
      if (isNotFoundError(err)) {
        this.rundown = null
        return { loaded: false, quarantinedPath: null }
      }
      throw err
    }

    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      return await this.quarantine()
    }

    if (!isRundownPayload(parsed) || parsed.scenes.length === 0) {
      return await this.quarantine()
    }

    this.rundown = structuredClone(parsed)
    return { loaded: true, quarantinedPath: null }
  }

  /**
   * Validates bounds (at most MAX_RUNDOWN_SCENES scenes and MAX_RUNDOWN_BYTES
   * on disk), snapshots the rundown, and serializes an atomic temp/fsync/rename
   * write. Rejects oversized or invalid input without truncating or writing.
   */
  save(rundown: Rundown): Promise<void> {
    if (!isRundownPayload(rundown) || rundown.scenes.length === 0) {
      return Promise.reject(
        new Error(`RundownStore: invalid rundown or exceeds bounds (max ${MAX_RUNDOWN_SCENES} scenes, ${MAX_RUNDOWN_BYTES} bytes)`)
      )
    }
    const snapshot = structuredClone(rundown)
    const serialized = JSON.stringify(snapshot)
    if (Buffer.byteLength(serialized, "utf8") > MAX_RUNDOWN_BYTES) {
      return Promise.reject(new Error(`RundownStore: rundown exceeds ${MAX_RUNDOWN_BYTES} bytes`))
    }

    this.rundown = snapshot
    const run = this.writeChain.then(
      () => this.persist(serialized),
      () => this.persist(serialized)
    )
    this.writeChain = run.catch(() => undefined)
    return run
  }

  /** Returns a fresh deep copy so caller mutation cannot corrupt stored state. */
  get(): Rundown | null {
    return this.rundown ? structuredClone(this.rundown) : null
  }

  /** Waits for any in-flight serialized write to settle (used on clean shutdown). */
  async flush(): Promise<void> {
    await this.writeChain
  }

  private async quarantine(): Promise<RundownLoadReport> {
    this.rundown = null
    const quarantinedPath = `${this.filePath}.corrupt-${Date.now()}`
    await rename(this.filePath, quarantinedPath)
    return { loaded: false, quarantinedPath }
  }

  private async persist(serialized: string): Promise<void> {
    await mkdir(join(this.filePath, ".."), { recursive: true })
    this.tempCounter += 1
    const tempPath = `${this.filePath}.${process.pid}.${Date.now()}.${this.tempCounter}.tmp`
    try {
      const handle = await open(tempPath, "w")
      try {
        await handle.writeFile(serialized)
        await handle.sync()
      } finally {
        await handle.close()
      }
      await rename(tempPath, this.filePath)
    } catch (err) {
      await unlink(tempPath).catch(() => undefined)
      throw err
    }
  }
}
