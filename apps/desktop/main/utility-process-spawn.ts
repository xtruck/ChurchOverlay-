import { EventEmitter } from "node:events"
import type { ChildProcess, SpawnOptions } from "node:child_process"
import { utilityProcess } from "electron"

/**
 * Section 153: lets WhisperServerProcess (which expects child_process.spawn)
 * run a JavaScript engine in an Electron utility process. A utility process
 * is a real Node.js child that can load native addons; using it keeps the
 * RunAsNode fuse off (section 149) instead of re-running the app binary as Node.
 *
 * `command` is the module to fork; `args` are passed as its argv.
 * Only what WhisperServerProcess uses is provided: pid, exitCode, stderr,
 * kill(), and the "exit" / "error" events.
 */
export function spawnUtilityProcess(command: string, args: readonly string[], _options?: SpawnOptions): ChildProcess {
  const child = utilityProcess.fork(command, [...args], { stdio: ["ignore", "ignore", "pipe"], serviceName: "ChurchOverlay local transcription" })
  const facade = new EventEmitter() as EventEmitter & { pid: number | undefined; exitCode: number | null; stderr: unknown; kill: () => boolean }
  facade.pid = child.pid
  facade.exitCode = null
  facade.stderr = child.stderr
  facade.kill = () => child.kill()
  child.on("spawn", () => {
    facade.pid = child.pid
  })
  child.on("exit", (code) => {
    facade.exitCode = code
    facade.emit("exit", code, null)
  })
  child.on("error", (type: string, location: string) => {
    facade.emit("error", new Error(`utility process ${type} at ${location}`))
  })
  return facade as unknown as ChildProcess
}
