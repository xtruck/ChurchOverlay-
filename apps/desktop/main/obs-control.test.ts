import { test } from "node:test"
import assert from "node:assert/strict"
import { WebSocketServer, type WebSocket } from "ws"
import { Logger } from "../../../packages/shared/logger"
import {
  canTransitionObsState,
  deriveObsAuth,
  MAX_OBS_FRAME_BYTES,
  ObsControl,
  type ObsConnectionState,
} from "./obs-control"

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error("waitFor() timed out")
}

/** Named per AGENTS.md section 45 — a local obs-websocket v5 test double, never real OBS. */
class FakeObsServer {
  readonly server: WebSocketServer
  port = 0
  readonly receivedRequests: Array<{ requestType: string; requestId: string; requestData: Record<string, unknown> }> = []
  readonly clients = new Set<WebSocket>()
  scenes: string[]
  currentScene: string
  password: string | null
  readonly salt = "lM1GncleQOaCu9lT1yeUZhFYnqhsNYP1"
  readonly challenge = "+IxH4CnCiqpX1rM9scsNynZzbOe4KhDeagEndxz7amY="
  failNextSetScene = false
  hangNextSetScene = false

  constructor(options: { scenes?: string[]; currentScene?: string; password?: string | null } = {}) {
    this.scenes = options.scenes ?? ["Camera", "Camera + verse", "Announcements"]
    this.currentScene = options.currentScene ?? "Camera"
    this.password = options.password ?? null
    this.server = new WebSocketServer({ host: "127.0.0.1", port: 0 })
    this.server.on("connection", (ws) => this.handleConnection(ws))
  }

  async start(): Promise<number> {
    await new Promise<void>((resolve) => this.server.once("listening", resolve))
    const addr = this.server.address()
    if (!addr || typeof addr === "string") throw new Error("Expected TCP address")
    this.port = addr.port
    return this.port
  }

  async close(): Promise<void> {
    for (const ws of this.clients) {
      try {
        ws.terminate()
      } catch {
        // ignore
      }
    }
    this.clients.clear()
    await new Promise<void>((resolve) => this.server.close(() => resolve()))
  }

  broadcastRaw(text: string): void {
    for (const ws of this.clients) {
      if (ws.readyState === ws.OPEN) ws.send(text)
    }
  }

  broadcastProgramSceneChanged(sceneName: string): void {
    this.currentScene = sceneName
    this.broadcastRaw(
      JSON.stringify({
        op: 5,
        d: {
          eventType: "CurrentProgramSceneChanged",
          eventIntent: 4,
          eventData: { sceneName },
        },
      })
    )
  }

  private handleConnection(ws: WebSocket): void {
    this.clients.add(ws)
    ws.on("close", () => this.clients.delete(ws))

    const helloData: Record<string, unknown> = {
      obsWebSocketVersion: "5.5.0",
      rpcVersion: 1,
    }
    if (this.password !== null) {
      helloData.authentication = { challenge: this.challenge, salt: this.salt }
    }
    ws.send(JSON.stringify({ op: 0, d: helloData }))

    ws.on("message", (raw) => {
      const msg = JSON.parse(raw.toString()) as { op: number; d: Record<string, unknown> }
      if (msg.op === 1) {
        if (this.password !== null) {
          const expected = deriveObsAuth(this.password, this.salt, this.challenge)
          if (msg.d.authentication !== expected) {
            ws.close(4009, "Authentication failed.")
            return
          }
        }
        ws.send(JSON.stringify({ op: 2, d: { negotiatedRpcVersion: 1 } }))
        return
      }
      if (msg.op === 6) {
        const requestType = msg.d.requestType as string
        const requestId = msg.d.requestId as string
        const requestData = (msg.d.requestData ?? {}) as Record<string, unknown>
        this.receivedRequests.push({ requestType, requestId, requestData })

        if (requestType === "GetSceneList") {
          ws.send(
            JSON.stringify({
              op: 7,
              d: {
                requestType,
                requestId,
                requestStatus: { result: true, code: 100 },
                responseData: {
                  currentProgramSceneName: this.currentScene,
                  scenes: this.scenes.map((sceneName, sceneIndex) => ({ sceneName, sceneIndex })),
                },
              },
            })
          )
          return
        }

        if (requestType === "SetCurrentProgramScene") {
          if (this.hangNextSetScene) {
            this.hangNextSetScene = false
            return
          }
          if (this.failNextSetScene) {
            this.failNextSetScene = false
            ws.send(
              JSON.stringify({
                op: 7,
                d: {
                  requestType,
                  requestId,
                  requestStatus: { result: false, code: 600, comment: "Scene switch failed" },
                },
              })
            )
            return
          }
          const sceneName = requestData.sceneName as string
          this.currentScene = sceneName
          ws.send(
            JSON.stringify({
              op: 7,
              d: {
                requestType,
                requestId,
                requestStatus: { result: true, code: 100 },
                responseData: {},
              },
            })
          )
          this.broadcastProgramSceneChanged(sceneName)
        }
      }
    })
  }
}

function capturingLogger(): { logger: Logger; lines: string[]; entries: Array<Record<string, unknown>> } {
  const lines: string[] = []
  const entries: Array<Record<string, unknown>> = []
  const logger = new Logger({
    minLevel: "debug",
    write: (line) => {
      lines.push(line)
      entries.push(JSON.parse(line) as Record<string, unknown>)
    },
  })
  return { logger, lines, entries }
}

test("ObsControl: deriveObsAuth matches the official obs-websocket v5 SHA-256 known vector", () => {
  const actual = deriveObsAuth(
    "supersecretpassword",
    "lM1GncleQOaCu9lT1yeUZhFYnqhsNYP1",
    "+IxH4CnCiqpX1rM9scsNynZzbOe4KhDeagEndxz7amY="
  )
  assert.equal(actual, "XXp8M0KUxEHOstvwOCW8ztENDhxmVsmXdXSvZDO8Ue8=")
})

test("ObsControl: explicit connection state machine allows valid transitions and ignores invalid ones", () => {
  const obs = new ObsControl()
  assert.equal(obs.getStatus().state, "DISCONNECTED")

  // Invalid jump directly from DISCONNECTED -> CONNECTED or AUTHENTICATING is ignored.
  assert.equal(canTransitionObsState("DISCONNECTED", "CONNECTED"), false)
  assert.equal(obs.transition("CONNECTED"), false)
  assert.equal(obs.transition("AUTHENTICATING"), false)
  assert.equal(obs.getStatus().state, "DISCONNECTED")

  // Valid chain: DISCONNECTED -> CONNECTING -> AUTHENTICATING -> CONNECTED -> RECONNECTING -> CONNECTING -> DISCONNECTED.
  const chain: ObsConnectionState[] = [
    "CONNECTING",
    "AUTHENTICATING",
    "CONNECTED",
    "RECONNECTING",
    "CONNECTING",
    "DISCONNECTED",
  ]
  for (const next of chain) {
    assert.equal(obs.transition(next), true, `expected transition to ${next}`)
    assert.equal(obs.getStatus().state, next)
  }
})

test("ObsControl: authenticates via challenge/response, loads scenes, switches valid scenes, rejects unknown scenes, and never logs the password", async () => {
  const secret = "s3cr3t-obs-passphrase-never-log"
  const server = new FakeObsServer({ password: secret })
  const port = await server.start()
  const { logger, lines } = capturingLogger()
  const obs = new ObsControl({ logger })

  try {
    obs.configure({
      enabled: true,
      port,
      password: secret,
      sceneFollowEnabled: false,
      verseScene: "",
      normalScene: "",
    })
    await waitFor(() => obs.getStatus().state === "CONNECTED" && obs.getStatus().scenes.length === 3)
    assert.equal(obs.getStatus().currentScene, "Camera")
    assert.equal(obs.getStatus().hasPassword, true)
    assert.equal("password" in obs.getStatus(), false)

    // Unknown free-text scene name is rejected without ever sending a request to OBS.
    const rejected = await obs.setScene("Arbitrary Free Text Scene", "CORR-1")
    assert.equal(rejected.ok, false)
    assert.equal(server.receivedRequests.filter((r) => r.requestType === "SetCurrentProgramScene").length, 0)

    // Valid scene in the last validated list succeeds.
    const switched = await obs.setScene("Announcements", "CORR-2")
    assert.equal(switched.ok, true)
    await waitFor(() => obs.getStatus().currentScene === "Announcements")
    assert.equal(server.currentScene, "Announcements")

    // Password must never appear in any log line.
    assert.equal(lines.some((line) => line.includes(secret)), false, "OBS password leaked into logs")
  } finally {
    obs.stop()
    await server.close()
  }
})

test("ObsControl: wrong password fails authentication cleanly without reconnecting or logging the password", async () => {
  const wrongSecret = "wrong-password-do-not-log"
  const server = new FakeObsServer({ password: "real-password" })
  const port = await server.start()
  const { logger, lines } = capturingLogger()
  const obs = new ObsControl({ logger, reconnectBackoffMs: [10, 10] })

  try {
    obs.configure({
      enabled: true,
      port,
      password: wrongSecret,
      sceneFollowEnabled: false,
      verseScene: "",
      normalScene: "",
    })
    await waitFor(() => obs.getStatus().state === "DISCONNECTED" && obs.getStatus().lastError !== null)
    assert.match(obs.getStatus().lastError ?? "", /authentication failed/i)
    assert.equal(obs.getStatus().reconnectAttempts, 0)
    assert.equal(lines.some((line) => line.includes(wrongSecret)), false)
  } finally {
    obs.stop()
    await server.close()
  }
})

test("ObsControl: malformed, oversized, and unknown frames are dropped and logged without crashing", async () => {
  const server = new FakeObsServer()
  const port = await server.start()
  const { logger, entries } = capturingLogger()
  const obs = new ObsControl({ logger })

  try {
    obs.configure({
      enabled: true,
      port,
      sceneFollowEnabled: false,
      verseScene: "",
      normalScene: "",
    })
    await waitFor(() => obs.getStatus().state === "CONNECTED" && obs.getStatus().scenes.length === 3)

    // Malformed JSON, unknown op, invalid scene list (> 200 scenes).
    server.broadcastRaw("{ not valid json")
    server.broadcastRaw(JSON.stringify({ op: 99, d: {} }))
    server.broadcastRaw(
      JSON.stringify({
        op: 5,
        d: {
          eventType: "SceneListChanged",
          eventData: { scenes: Array.from({ length: 201 }, (_, i) => ({ sceneName: `S${i}` })) },
        },
      })
    )
    await waitFor(() => entries.filter((e) => e.event === "obs.frame-dropped").length >= 3)

    // Existing validated scene list stays intact after bad SceneListChanged.
    assert.deepEqual(obs.getStatus().scenes, ["Camera", "Camera + verse", "Announcements"])

    // Oversized frame (> MAX_OBS_FRAME_BYTES): ws closes or drops cleanly without crashing.
    const huge = JSON.stringify({ op: 5, d: { eventType: "Custom", eventData: { pad: "x".repeat(MAX_OBS_FRAME_BYTES + 1024) } } })
    server.broadcastRaw(huge)
    await new Promise((resolve) => setTimeout(resolve, 60))
  } finally {
    obs.stop()
    await server.close()
  }
})

test("ObsControl: reconnect is bounded and stops at DISCONNECTED after max attempts", async () => {
  const server = new FakeObsServer()
  const port = await server.start()
  await server.close() // Port is now closed -> every connect fails immediately.

  const { logger, entries } = capturingLogger()
  const obs = new ObsControl({ logger, reconnectBackoffMs: [15, 15, 15] })

  try {
    obs.configure({
      enabled: true,
      port,
      sceneFollowEnabled: false,
      verseScene: "",
      normalScene: "",
    })
    await waitFor(() => entries.some((e) => e.event === "obs.reconnect-exhausted"), 3000)
    assert.equal(obs.getStatus().state, "DISCONNECTED")
    assert.equal(obs.getStatus().reconnectAttempts, 3)
  } finally {
    obs.stop()
  }
})

test("ObsControl: a failed or timed-out scene switch is reported and never retried automatically", async () => {
  const server = new FakeObsServer()
  const port = await server.start()
  const { logger, entries } = capturingLogger()
  const obs = new ObsControl({ logger, requestTimeoutMs: 50 })

  try {
    obs.configure({
      enabled: true,
      port,
      sceneFollowEnabled: false,
      verseScene: "",
      normalScene: "",
    })
    await waitFor(() => obs.getStatus().state === "CONNECTED" && obs.getStatus().scenes.length === 3)

    server.failNextSetScene = true
    const failed = await obs.setScene("Camera + verse", "CORR-FAIL")
    assert.equal(failed.ok, false)
    assert.equal(server.receivedRequests.filter((r) => r.requestType === "SetCurrentProgramScene").length, 1)
    assert.ok(entries.some((e) => e.event === "obs.scene-switch-failed" && e.correlationId === "CORR-FAIL"))

    server.hangNextSetScene = true
    const timedOut = await obs.setScene("Announcements", "CORR-TIMEOUT")
    assert.equal(timedOut.ok, false)
    assert.match(timedOut.error, /timed out/i)
    await new Promise((resolve) => setTimeout(resolve, 80))
    assert.equal(server.receivedRequests.filter((r) => r.requestType === "SetCurrentProgramScene").length, 2, "no automatic retry")
  } finally {
    obs.stop()
    await server.close()
  }
})

test("ObsControl (Tier 2): scene follow is disabled by default", async () => {
  const server = new FakeObsServer()
  const port = await server.start()
  const obs = new ObsControl()

  try {
    obs.configure({
      enabled: true,
      port,
      sceneFollowEnabled: false,
      verseScene: "Camera + verse",
      normalScene: "Camera",
    })
    await waitFor(() => obs.getStatus().state === "CONNECTED" && obs.getStatus().scenes.length === 3)

    await obs.onVerseVisibilityChanged(true, "C1")
    await obs.onVerseVisibilityChanged(false, "C2")
    assert.equal(server.receivedRequests.filter((r) => r.requestType === "SetCurrentProgramScene").length, 0)
    assert.equal(server.currentScene, "Camera")
  } finally {
    obs.stop()
    await server.close()
  }
})

test("ObsControl (Tier 2): shown verse causes one switch; clear reverts only if OBS is still on the app's scene; manual change in OBS is never reverted", async () => {
  const server = new FakeObsServer()
  const port = await server.start()
  const obs = new ObsControl()

  try {
    obs.configure({
      enabled: true,
      port,
      sceneFollowEnabled: true,
      verseScene: "Camera + verse",
      normalScene: "Camera",
    })
    await waitFor(() => obs.getStatus().state === "CONNECTED" && obs.getStatus().scenes.length === 3)

    // 1. Verse shown -> exactly one switch to "Camera + verse".
    await obs.onVerseVisibilityChanged(true, "C1")
    await obs.onVerseVisibilityChanged(true, "C2") // already on verse scene -> no extra switch
    assert.equal(server.currentScene, "Camera + verse")
    assert.equal(server.receivedRequests.filter((r) => r.requestType === "SetCurrentProgramScene").length, 1)

    // 2. Verse cleared while still on "Camera + verse" -> reverts to "Camera".
    await obs.onVerseVisibilityChanged(false, "C3")
    await waitFor(() => obs.getStatus().currentScene === "Camera")
    assert.equal(server.currentScene, "Camera")
    assert.equal(server.receivedRequests.filter((r) => r.requestType === "SetCurrentProgramScene").length, 2)

    // 3. Verse shown again -> switches to "Camera + verse", then operator switches manually in OBS to "Announcements".
    await obs.onVerseVisibilityChanged(true, "C4")
    await waitFor(() => obs.getStatus().currentScene === "Camera + verse")
    server.broadcastProgramSceneChanged("Announcements")
    await waitFor(() => obs.getStatus().currentScene === "Announcements")

    // 4. Verse cleared -> MUST NOT revert the operator's manual choice ("Announcements").
    const countBeforeClear = server.receivedRequests.filter((r) => r.requestType === "SetCurrentProgramScene").length
    await obs.onVerseVisibilityChanged(false, "C5")
    assert.equal(server.currentScene, "Announcements")
    assert.equal(server.receivedRequests.filter((r) => r.requestType === "SetCurrentProgramScene").length, countBeforeClear)
  } finally {
    obs.stop()
    await server.close()
  }
})
