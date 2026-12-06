import { createHash } from "node:crypto"
import { WebSocket } from "ws"
import { generateUlid } from "../../../packages/shared/ulid"
import type { Logger } from "../../../packages/shared/logger"
import { isPlainObject } from "../../../packages/shared/type-guards"

/**
 * ARCHITECTURE.md section 137: OBS Studio control over obs-websocket v5.
 *
 * Lives in the Electron main process (same owner boundary as NDI output,
 * section 62). Uses the existing `ws` package and `node:crypto` — no new
 * dependencies (AGENTS.md section 40).
 *
 * Scope bounds (approved by the owner):
 * - Loopback only (127.0.0.1, configurable port, default 4455).
 * - Tier 1: connection status, validated scene list, operator-clicked
 *   SetCurrentProgramScene.
 * - Tier 2 (opt-in, default OFF): scene follow on verse visibility change,
 *   reverting on clear ONLY if OBS is still on the scene this app set.
 * - Excluded in every tier: start/stop stream or recording, source/filter/
 *   audio edits, studio-mode transitions, or any write other than
 *   SetCurrentProgramScene.
 */

export const DEFAULT_OBS_PORT = 4455
export const OBS_LOOPBACK_HOST = "127.0.0.1"
export const MAX_OBS_SCENES = 200
export const MAX_OBS_SCENE_NAME_LENGTH = 256
export const MAX_OBS_FRAME_BYTES = 256 * 1024
export const DEFAULT_OBS_REQUEST_TIMEOUT_MS = 5000
export const DEFAULT_OBS_RECONNECT_BACKOFF_MS: readonly number[] = [1000, 2000, 4000, 8000, 16000]
const MAX_PENDING_REQUESTS = 16

/** obs-websocket v5 OpCodes (verified against obs-websocket protocol.md). */
const OP_HELLO = 0
const OP_IDENTIFY = 1
const OP_IDENTIFIED = 2
const OP_EVENT = 5
const OP_REQUEST = 6
const OP_REQUEST_RESPONSE = 7

/** EventSubscription::Scenes = 1 << 2 (CurrentProgramSceneChanged, SceneListChanged). */
const EVENT_SUBSCRIPTION_SCENES = 1 << 2

/** WebSocketCloseCode::AuthenticationFailed in obs-websocket v5. */
const CLOSE_CODE_AUTH_FAILED = 4009

export type ObsConnectionState =
  | "DISCONNECTED"
  | "CONNECTING"
  | "AUTHENTICATING"
  | "CONNECTED"
  | "RECONNECTING"

const VALID_TRANSITIONS: Readonly<Record<ObsConnectionState, readonly ObsConnectionState[]>> = {
  DISCONNECTED: ["CONNECTING"],
  CONNECTING: ["AUTHENTICATING", "RECONNECTING", "DISCONNECTED"],
  AUTHENTICATING: ["CONNECTED", "RECONNECTING", "DISCONNECTED"],
  CONNECTED: ["RECONNECTING", "DISCONNECTED"],
  RECONNECTING: ["CONNECTING", "DISCONNECTED"],
}

/** Explicit transition guard (AGENTS.md section 48). */
export function canTransitionObsState(from: ObsConnectionState, to: ObsConnectionState): boolean {
  return VALID_TRANSITIONS[from].includes(to)
}

/**
 * obs-websocket v5 challenge/response authentication derivation:
 *   secret = Base64(SHA256(password + salt))
 *   auth   = Base64(SHA256(secret + challenge))
 * The plaintext password is never sent on the wire.
 */
export function deriveObsAuth(password: string, salt: string, challenge: string): string {
  const secret = createHash("sha256").update(password + salt, "utf8").digest("base64")
  return createHash("sha256").update(secret + challenge, "utf8").digest("base64")
}

export function isValidObsPort(port: unknown): port is number {
  return typeof port === "number" && Number.isInteger(port) && port >= 1 && port <= 65535
}

export type ObsControlConfig = {
  readonly enabled: boolean
  readonly port: number
  /** Plaintext in memory in the main process only; never returned in status or logged. */
  readonly password?: string
  /** Tier 2 (default false): automatically switch between normalScene and verseScene when a verse shows/clears. */
  readonly sceneFollowEnabled: boolean
  readonly verseScene: string
  readonly normalScene: string
}

/** Sanitized status safe to send across Electron IPC to the dashboard renderer (never carries the password). */
export type ObsControlStatus = {
  readonly enabled: boolean
  readonly state: ObsConnectionState
  readonly port: number
  readonly hasPassword: boolean
  readonly scenes: readonly string[]
  readonly currentScene: string | null
  readonly lastError: string | null
  readonly reconnectAttempts: number
  readonly sceneFollowEnabled: boolean
  readonly verseScene: string
  readonly normalScene: string
}

export type ObsSwitchResult =
  | { readonly ok: true; readonly status: ObsControlStatus }
  | { readonly ok: false; readonly error: string; readonly status: ObsControlStatus }

export type ObsControlOptions = {
  readonly logger?: Logger
  readonly reconnectBackoffMs?: readonly number[]
  readonly requestTimeoutMs?: number
  readonly onStatusChanged?: (status: ObsControlStatus) => void
}

type PendingRequest = {
  readonly requestType: "GetSceneList" | "SetCurrentProgramScene"
  readonly correlationId?: string
  readonly timer: ReturnType<typeof setTimeout>
  readonly resolve: (data: Record<string, unknown> | undefined) => void
  readonly reject: (error: Error) => void
}

function isValidSceneName(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_OBS_SCENE_NAME_LENGTH
}

/**
 * Validates an obs-websocket scene array (`[{ sceneName: string, ... }]`).
 * Returns null if the array is malformed or exceeds MAX_OBS_SCENES so the
 * entire frame is rejected rather than silently truncated (AGENTS.md §15).
 */
function parseSceneList(raw: unknown): string[] | null {
  if (!Array.isArray(raw) || raw.length > MAX_OBS_SCENES) return null
  const names: string[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (!isPlainObject(item) || !isValidSceneName(item.sceneName)) return null
    if (!seen.has(item.sceneName)) {
      seen.add(item.sceneName)
      names.push(item.sceneName)
    }
  }
  return names
}

export class ObsControl {
  private readonly logger?: Logger
  private readonly reconnectBackoffMs: readonly number[]
  private readonly requestTimeoutMs: number
  private readonly onStatusChanged?: (status: ObsControlStatus) => void

  private config: ObsControlConfig = {
    enabled: false,
    port: DEFAULT_OBS_PORT,
    password: "",
    sceneFollowEnabled: false,
    verseScene: "",
    normalScene: "",
  }

  private state: ObsConnectionState = "DISCONNECTED"
  private socket: WebSocket | null = null
  private generation = 0
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private reconnectAttempts = 0
  private scenes: string[] = []
  private currentScene: string | null = null
  private lastError: string | null = null
  private readonly pending = new Map<string, PendingRequest>()

  // Tier 2 state: true ONLY while OBS is on `verseScene` because this app
  // switched it there for a shown verse, and the operator has not switched
  // scene manually since.
  private appAppliedVerseScene = false
  private pendingAutoVerseSwitch = false

  constructor(options: ObsControlOptions = {}) {
    this.logger = options.logger
    this.reconnectBackoffMs = options.reconnectBackoffMs ?? DEFAULT_OBS_RECONNECT_BACKOFF_MS
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_OBS_REQUEST_TIMEOUT_MS
    this.onStatusChanged = options.onStatusChanged
  }

  getStatus(): ObsControlStatus {
    return {
      enabled: this.config.enabled,
      state: this.state,
      port: this.config.port,
      hasPassword: Boolean(this.config.password && this.config.password.length > 0),
      scenes: [...this.scenes],
      currentScene: this.currentScene,
      lastError: this.lastError,
      reconnectAttempts: this.reconnectAttempts,
      sceneFollowEnabled: this.config.sceneFollowEnabled,
      verseScene: this.config.verseScene,
      normalScene: this.config.normalScene,
    }
  }

  /**
   * Exposed for deterministic state-machine testing (AGENTS.md section 48).
   * Invalid transitions are ignored safely and logged.
   */
  transition(next: ObsConnectionState): boolean {
    if (this.state === next) return false
    if (!canTransitionObsState(this.state, next)) {
      this.logger?.debug({
        component: "obs",
        event: "obs.invalid-transition-ignored",
        metadata: { from: this.state, to: next },
      })
      return false
    }
    const prev = this.state
    this.state = next
    this.logger?.info({
      component: "obs",
      event: "obs.state-changed",
      metadata: { from: prev, to: next },
    })
    this.emitStatus()
    return true
  }

  /**
   * Applies updated OBS configuration. Reconnects when enabled/port/password
   * changes (or `forceReconnect` is true); updates Tier 2 settings live without
   * dropping an existing connection.
   */
  configure(next: ObsControlConfig, forceReconnect = false): ObsControlStatus {
    if (!isValidObsPort(next.port)) {
      throw new Error("Invalid OBS WebSocket port (expected integer 1-65535).")
    }
    const connectionChanged =
      forceReconnect ||
      next.enabled !== this.config.enabled ||
      next.port !== this.config.port ||
      (next.password ?? "") !== (this.config.password ?? "")

    const prevFollow = this.config.sceneFollowEnabled
    const prevVerseScene = this.config.verseScene
    this.config = {
      enabled: next.enabled,
      port: next.port,
      password: next.password ?? "",
      sceneFollowEnabled: next.sceneFollowEnabled,
      verseScene: next.verseScene,
      normalScene: next.normalScene,
    }
    if (!this.config.sceneFollowEnabled || this.config.verseScene !== prevVerseScene || !prevFollow) {
      this.appAppliedVerseScene = false
    }

    if (!this.config.enabled) {
      this.disconnectInternal(null)
      return this.getStatus()
    }

    if (connectionChanged || this.state === "DISCONNECTED") {
      this.reconnectAttempts = 0
      this.lastError = null
      this.connectInternal()
    } else {
      this.emitStatus()
    }
    return this.getStatus()
  }

  /** Clean shutdown: closes socket, cancels reconnect & pending requests. */
  stop(): void {
    this.disconnectInternal(null)
  }

  /**
   * Tier 1: operator-clicked program scene switch.
   * Rejects any scene name not in the last validated scene list; never retries
   * on failure or timeout (a late retry could disrupt a live program).
   */
  async setScene(sceneName: string, correlationId?: string): Promise<ObsSwitchResult> {
    if (this.state !== "CONNECTED" || !this.socket || this.socket.readyState !== WebSocket.OPEN) {
      const error = "OBS is not connected."
      this.lastError = error
      this.emitStatus()
      return { ok: false, error, status: this.getStatus() }
    }
    if (!isValidSceneName(sceneName) || !this.scenes.includes(sceneName)) {
      const error = "Scene is not in the validated OBS scene list."
      this.logger?.warn({
        component: "obs",
        event: "obs.scene-switch-rejected",
        correlationId,
        metadata: { reason: "unknown-scene" },
      })
      return { ok: false, error, status: this.getStatus() }
    }

    // Operator took explicit control — never treat this as an app-applied verse scene.
    this.appAppliedVerseScene = false
    this.pendingAutoVerseSwitch = false
    return await this.sendSetProgramScene(sceneName, correlationId, false)
  }

  /**
   * Tier 2 hook wired from AppCore.onVerseVisibilityChanged (section 137).
   * Opt-in (default OFF): switches to `verseScene` when a validated verse is
   * shown, and switches back to `normalScene` when cleared ONLY if OBS is still
   * on the scene this app set (manual scene changes in OBS are never reverted).
   */
  async onVerseVisibilityChanged(visible: boolean, correlationId?: string): Promise<void> {
    if (!this.config.enabled || !this.config.sceneFollowEnabled) return
    if (this.state !== "CONNECTED" || !this.socket || this.socket.readyState !== WebSocket.OPEN) return

    if (visible) {
      const target = this.config.verseScene
      if (!target || !this.scenes.includes(target)) return
      // Already on verse scene (operator placed it there, or another verse was already visible).
      if (this.currentScene === target) return
      this.pendingAutoVerseSwitch = true
      const result = await this.sendSetProgramScene(target, correlationId, true)
      if (result.ok && this.pendingAutoVerseSwitch) {
        this.appAppliedVerseScene = true
        this.currentScene = target
        this.emitStatus()
      }
      this.pendingAutoVerseSwitch = false
      return
    }

    // Verse cleared: revert ONLY if the app applied the verse scene AND OBS is still on it.
    const shouldRevert =
      this.appAppliedVerseScene &&
      this.currentScene === this.config.verseScene &&
      Boolean(this.config.normalScene) &&
      this.scenes.includes(this.config.normalScene)
    this.appAppliedVerseScene = false
    this.pendingAutoVerseSwitch = false
    if (!shouldRevert) return
    await this.sendSetProgramScene(this.config.normalScene, correlationId, false)
  }

  private async sendSetProgramScene(
    sceneName: string,
    correlationId: string | undefined,
    isAutoVerseShow: boolean
  ): Promise<ObsSwitchResult> {
    try {
      await this.sendRequest("SetCurrentProgramScene", { sceneName }, correlationId)
      this.lastError = null
      this.logger?.info({
        component: "obs",
        event: "obs.scene-switched",
        correlationId,
        metadata: { sceneName, automatic: isAutoVerseShow },
      })
      this.emitStatus()
      return { ok: true, status: this.getStatus() }
    } catch (err) {
      const message = err instanceof Error ? err.message : "OBS scene switch failed."
      this.lastError = message
      if (isAutoVerseShow) this.appAppliedVerseScene = false
      this.logger?.error({
        component: "obs",
        event: "obs.scene-switch-failed",
        correlationId,
        error: message,
        metadata: { sceneName, automatic: isAutoVerseShow },
      })
      this.emitStatus()
      return { ok: false, error: message, status: this.getStatus() }
    }
  }

  private connectInternal(): void {
    this.clearReconnectTimer()
    this.teardownSocket()
    this.rejectAllPending("OBS connection restarted.")
    this.scenes = []
    this.currentScene = null
    this.appAppliedVerseScene = false
    this.pendingAutoVerseSwitch = false

    const gen = ++this.generation
    if (this.state !== "DISCONNECTED" && this.state !== "RECONNECTING") {
      this.transition("DISCONNECTED")
    }
    this.transition("CONNECTING")

    const url = `ws://${OBS_LOOPBACK_HOST}:${this.config.port}`
    let ws: WebSocket
    try {
      ws = new WebSocket(url, { maxPayload: MAX_OBS_FRAME_BYTES })
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to open OBS WebSocket."
      this.handleDisconnect(gen, message, false)
      return
    }
    this.socket = ws

    ws.on("open", () => {
      if (gen !== this.generation) {
        ws.close()
        return
      }
      this.transition("AUTHENTICATING")
    })

    ws.on("message", (data) => {
      if (gen !== this.generation) return
      this.handleRawMessage(gen, data)
    })

    ws.on("error", (err) => {
      if (gen !== this.generation) return
      // Never log password; err.message is a socket-level error (e.g. ECONNREFUSED).
      this.logger?.warn({
        component: "obs",
        event: "obs.socket-error",
        error: err.message,
        metadata: { port: this.config.port },
      })
    })

    ws.on("close", (code) => {
      if (gen !== this.generation) return
      const authFailed = code === CLOSE_CODE_AUTH_FAILED
      const reason = authFailed ? "OBS authentication failed." : `OBS connection closed (code ${code}).`
      this.handleDisconnect(gen, reason, authFailed)
    })
  }

  private handleDisconnect(gen: number, reason: string, stopRetrying: boolean): void {
    if (gen !== this.generation) return
    this.socket = null
    this.scenes = []
    this.currentScene = null
    this.appAppliedVerseScene = false
    this.pendingAutoVerseSwitch = false
    this.rejectAllPending(reason)
    this.lastError = reason

    if (!this.config.enabled || stopRetrying) {
      this.clearReconnectTimer()
      this.transition("DISCONNECTED")
      return
    }

    if (this.reconnectAttempts >= this.reconnectBackoffMs.length) {
      this.logger?.warn({
        component: "obs",
        event: "obs.reconnect-exhausted",
        metadata: { attempts: this.reconnectAttempts, port: this.config.port },
      })
      this.clearReconnectTimer()
      this.transition("DISCONNECTED")
      return
    }

    const delayMs = this.reconnectBackoffMs[this.reconnectAttempts] as number
    this.reconnectAttempts += 1
    this.transition("RECONNECTING")
    this.logger?.info({
      component: "obs",
      event: "obs.reconnect-scheduled",
      metadata: { attempt: this.reconnectAttempts, maxAttempts: this.reconnectBackoffMs.length, delayMs },
    })
    this.clearReconnectTimer()
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      if (gen !== this.generation || !this.config.enabled) return
      this.connectInternal()
    }, delayMs)
  }

  private disconnectInternal(error: string | null): void {
    this.generation += 1
    this.clearReconnectTimer()
    this.teardownSocket()
    this.rejectAllPending("OBS control disconnected.")
    this.scenes = []
    this.currentScene = null
    this.appAppliedVerseScene = false
    this.pendingAutoVerseSwitch = false
    this.reconnectAttempts = 0
    this.lastError = error
    if (this.state !== "DISCONNECTED") {
      this.transition("DISCONNECTED")
    } else {
      this.emitStatus()
    }
  }

  private teardownSocket(): void {
    const ws = this.socket
    this.socket = null
    if (!ws) return
    ws.removeAllListeners()
    try {
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        ws.close()
      }
    } catch {
      // Ignore close errors during teardown.
    }
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
  }

  private rejectAllPending(reason: string): void {
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer)
      entry.reject(new Error(reason))
    }
    this.pending.clear()
  }

  private handleRawMessage(gen: number, raw: unknown): void {
    let text: string
    if (typeof raw === "string") {
      if (Buffer.byteLength(raw, "utf8") > MAX_OBS_FRAME_BYTES) {
        this.dropFrame("oversized")
        return
      }
      text = raw
    } else if (Buffer.isBuffer(raw)) {
      if (raw.byteLength > MAX_OBS_FRAME_BYTES) {
        this.dropFrame("oversized")
        return
      }
      text = raw.toString("utf8")
    } else if (Array.isArray(raw)) {
      const buf = Buffer.concat(raw.filter((chunk): chunk is Buffer => Buffer.isBuffer(chunk)))
      if (buf.byteLength > MAX_OBS_FRAME_BYTES) {
        this.dropFrame("oversized")
        return
      }
      text = buf.toString("utf8")
    } else {
      this.dropFrame("unsupported-frame-type")
      return
    }

    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      this.dropFrame("invalid-json")
      return
    }

    if (!isPlainObject(parsed) || typeof parsed.op !== "number" || !Number.isInteger(parsed.op) || !isPlainObject(parsed.d)) {
      this.dropFrame("invalid-envelope")
      return
    }

    switch (parsed.op) {
      case OP_HELLO:
        this.handleHello(gen, parsed.d)
        return
      case OP_IDENTIFIED:
        this.handleIdentified(gen, parsed.d)
        return
      case OP_EVENT:
        this.handleEvent(parsed.d)
        return
      case OP_REQUEST_RESPONSE:
        this.handleRequestResponse(parsed.d)
        return
      default:
        this.dropFrame(`unknown-op-${parsed.op}`)
        return
    }
  }

  private handleHello(gen: number, data: Record<string, unknown>): void {
    if (this.state !== "AUTHENTICATING") {
      this.dropFrame("unexpected-hello")
      return
    }
    if (typeof data.rpcVersion !== "number" || !Number.isInteger(data.rpcVersion) || data.rpcVersion < 1) {
      this.dropFrame("invalid-hello")
      return
    }

    let authHeader: string | undefined
    if (data.authentication !== undefined) {
      if (
        !isPlainObject(data.authentication) ||
        typeof data.authentication.challenge !== "string" ||
        typeof data.authentication.salt !== "string" ||
        data.authentication.challenge.length === 0 ||
        data.authentication.salt.length === 0
      ) {
        this.dropFrame("invalid-hello-auth")
        return
      }
      if (!this.config.password) {
        this.teardownSocket()
        this.handleDisconnect(gen, "OBS requires a password.", true)
        return
      }
      authHeader = deriveObsAuth(this.config.password, data.authentication.salt, data.authentication.challenge)
    }

    const identify: Record<string, unknown> = {
      rpcVersion: 1,
      eventSubscriptions: EVENT_SUBSCRIPTION_SCENES,
    }
    if (authHeader !== undefined) {
      identify.authentication = authHeader
    }
    this.sendJson({ op: OP_IDENTIFY, d: identify })
  }

  private handleIdentified(gen: number, data: Record<string, unknown>): void {
    if (this.state !== "AUTHENTICATING") {
      this.dropFrame("unexpected-identified")
      return
    }
    if (typeof data.negotiatedRpcVersion !== "number" || !Number.isInteger(data.negotiatedRpcVersion)) {
      this.dropFrame("invalid-identified")
      return
    }
    this.reconnectAttempts = 0
    this.lastError = null
    this.transition("CONNECTED")
    void this.refreshSceneList(gen)
  }

  private async refreshSceneList(gen: number): Promise<void> {
    try {
      const responseData = await this.sendRequest("GetSceneList", {})
      if (gen !== this.generation) return
      if (!responseData) {
        this.dropFrame("missing-scene-list-data")
        return
      }
      const parsedScenes = parseSceneList(responseData.scenes)
      if (!parsedScenes) {
        this.dropFrame("invalid-scene-list")
        return
      }
      const current = responseData.currentProgramSceneName
      if (current !== undefined && current !== null && !isValidSceneName(current)) {
        this.dropFrame("invalid-current-scene-name")
        return
      }
      this.scenes = parsedScenes
      this.currentScene = typeof current === "string" ? current : null
      this.emitStatus()
    } catch (err) {
      if (gen !== this.generation) return
      const message = err instanceof Error ? err.message : "Failed to load OBS scene list."
      this.lastError = message
      this.logger?.warn({ component: "obs", event: "obs.scene-list-failed", error: message })
      this.emitStatus()
    }
  }

  private handleEvent(data: Record<string, unknown>): void {
    if (this.state !== "CONNECTED") {
      this.dropFrame("event-before-connected")
      return
    }
    if (typeof data.eventType !== "string" || !isPlainObject(data.eventData)) {
      this.dropFrame("invalid-event")
      return
    }

    if (data.eventType === "CurrentProgramSceneChanged") {
      const sceneName = data.eventData.sceneName
      if (!isValidSceneName(sceneName)) {
        this.dropFrame("invalid-scene-changed-event")
        return
      }
      this.currentScene = sceneName
      // If OBS switched away from the app's verse scene (e.g. operator changed
      // scene manually in OBS), drop ownership so clearing the verse never
      // overrides the operator's choice.
      if (sceneName !== this.config.verseScene) {
        this.appAppliedVerseScene = false
        this.pendingAutoVerseSwitch = false
      }
      this.emitStatus()
      return
    }

    if (data.eventType === "SceneListChanged") {
      const parsedScenes = parseSceneList(data.eventData.scenes)
      if (!parsedScenes) {
        this.dropFrame("invalid-scene-list-event")
        return
      }
      this.scenes = parsedScenes
      if (this.currentScene !== null && !parsedScenes.includes(this.currentScene)) {
        this.currentScene = null
      }
      this.emitStatus()
      return
    }

    this.dropFrame(`ignored-event-${data.eventType}`)
  }

  private handleRequestResponse(data: Record<string, unknown>): void {
    if (
      typeof data.requestId !== "string" ||
      typeof data.requestType !== "string" ||
      !isPlainObject(data.requestStatus) ||
      typeof data.requestStatus.result !== "boolean" ||
      typeof data.requestStatus.code !== "number"
    ) {
      this.dropFrame("invalid-request-response")
      return
    }

    const entry = this.pending.get(data.requestId)
    if (!entry) {
      this.dropFrame("unknown-request-id")
      return
    }
    if (entry.requestType !== data.requestType) {
      this.dropFrame("mismatched-request-type")
      return
    }
    this.pending.delete(data.requestId)
    clearTimeout(entry.timer)

    if (!data.requestStatus.result) {
      const comment = typeof data.requestStatus.comment === "string" ? data.requestStatus.comment.slice(0, 200) : undefined
      entry.reject(new Error(comment ? `OBS rejected ${data.requestType}: ${comment}` : `OBS rejected ${data.requestType} (code ${data.requestStatus.code})`))
      return
    }

    if (data.responseData !== undefined && !isPlainObject(data.responseData)) {
      entry.reject(new Error(`Malformed responseData for ${data.requestType}`))
      return
    }
    entry.resolve(data.responseData as Record<string, unknown> | undefined)
  }

  private sendRequest(
    requestType: "GetSceneList" | "SetCurrentProgramScene",
    requestData: Record<string, unknown>,
    correlationId?: string
  ): Promise<Record<string, unknown> | undefined> {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error("OBS socket is not open."))
    }
    if (this.pending.size >= MAX_PENDING_REQUESTS) {
      return Promise.reject(new Error("Too many pending OBS requests."))
    }

    const requestId = generateUlid()
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId)
        reject(new Error(`OBS request ${requestType} timed out after ${this.requestTimeoutMs}ms.`))
      }, this.requestTimeoutMs)

      this.pending.set(requestId, { requestType, correlationId, timer, resolve, reject })
      const ok = this.sendJson({
        op: OP_REQUEST,
        d: { requestType, requestId, requestData },
      })
      if (!ok) {
        clearTimeout(timer)
        this.pending.delete(requestId)
        reject(new Error("Failed to send OBS request."))
      }
    })
  }

  private sendJson(frame: Record<string, unknown>): boolean {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) return false
    try {
      this.socket.send(JSON.stringify(frame))
      return true
    } catch {
      return false
    }
  }

  private dropFrame(reason: string): void {
    this.logger?.warn({
      component: "obs",
      event: "obs.frame-dropped",
      metadata: { reason },
    })
  }

  private emitStatus(): void {
    this.onStatusChanged?.(this.getStatus())
  }
}
