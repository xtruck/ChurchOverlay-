import dgram from "node:dgram"
import http from "node:http"
import { timingSafeEqual } from "node:crypto"
import { isPlainObject } from "../../../packages/shared/type-guards"

/**
 * ARCHITECTURE.md section 142.7 & SECURITY.md item 24 — Loopback OSC & HTTP
 * External Control Surface for Stream Deck / Bitfocus Companion.
 *
 * Security boundaries:
 * - Strictly bound to 127.0.0.1 (never 0.0.0.0).
 * - Opt-in (default OFF).
 * - UDP OSC packets capped at 4 KiB; HTTP bodies capped at 8 KiB.
 * - HTTP endpoints require constant-time token verification via
 *   `Authorization: Bearer <token>` or `X-ChurchOverlay-Token`.
 * - Closed command whitelist; every verse reference is still validated by
 *   AppCore's KnownValidVerseIndex + VerseSource pipeline.
 */

export const MAX_OSC_PACKET_BYTES = 4096
export const MAX_HTTP_BODY_BYTES = 8192
export const DEFAULT_OSC_PORT = 8791
export const DEFAULT_CONTROL_HTTP_PORT = 8792

export type OscArg = string | number | boolean

export type OscMessage = {
  readonly address: string
  readonly args: readonly OscArg[]
}

export type ExternalControlHandlers = {
  readonly clearVerse: () => Promise<void> | void
  readonly nextVerse: () => Promise<void> | void
  readonly prevVerse: () => Promise<void> | void
  readonly showVerse: (reference: string) => Promise<void> | void
  readonly nextScene: () => Promise<void> | void
  readonly prevScene: () => Promise<void> | void
  readonly startMic: () => Promise<void> | void
  readonly stopMic: () => Promise<void> | void
  readonly getStatus: () => Record<string, unknown>
}

export type ExternalControlOptions = {
  readonly oscPort?: number
  readonly httpPort?: number
  readonly token: string
  readonly handlers: ExternalControlHandlers
  readonly onError?: (err: Error) => void
}

const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/

function readOscString(buf: Buffer, offset: number): { value: string; nextOffset: number } | null {
  if (offset >= buf.length) return null
  const nullIdx = buf.indexOf(0, offset)
  if (nullIdx < 0) return null
  const value = buf.toString("utf8", offset, nullIdx)
  const padded = (nullIdx + 4) & ~3
  if (padded > buf.length) return null
  return { value, nextOffset: padded }
}

/** Pure-Node OSC 1.0 message decoder (returns null on malformed/oversized input). */
export function parseOscMessage(buf: Buffer): OscMessage | null {
  if (buf.length < 4 || buf.length > MAX_OSC_PACKET_BYTES) return null
  const addr = readOscString(buf, 0)
  if (!addr || !addr.value.startsWith("/")) return null

  const args: OscArg[] = []
  if (addr.nextOffset >= buf.length) {
    return { address: addr.value, args }
  }

  const tags = readOscString(buf, addr.nextOffset)
  if (!tags || !tags.value.startsWith(",")) {
    return { address: addr.value, args }
  }

  let offset = tags.nextOffset
  for (let i = 1; i < tags.value.length; i++) {
    const tag = tags.value[i]
    if (tag === "s") {
      const str = readOscString(buf, offset)
      if (!str) return null
      args.push(str.value)
      offset = str.nextOffset
    } else if (tag === "i") {
      if (offset + 4 > buf.length) return null
      args.push(buf.readInt32BE(offset))
      offset += 4
    } else if (tag === "f") {
      if (offset + 4 > buf.length) return null
      args.push(buf.readFloatBE(offset))
      offset += 4
    } else if (tag === "T") {
      args.push(true)
    } else if (tag === "F") {
      args.push(false)
    } else {
      return null
    }
  }

  return { address: addr.value, args }
}

function constantTimeTokenMatch(provided: string | undefined, expected: string): boolean {
  if (!provided || !expected) return false
  const a = Buffer.from(provided, "utf8")
  const b = Buffer.from(expected, "utf8")
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

function isValidReferenceArg(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    value.trim().length <= 120 &&
    !CONTROL_CHARS_RE.test(value)
  )
}

export class ExternalControlServer {
  private oscSocket: dgram.Socket | null = null
  private httpServer: http.Server | null = null
  private actualOscPort: number | null = null
  private actualHttpPort: number | null = null

  constructor(private readonly options: ExternalControlOptions) {
    if (!options.token.trim()) {
      throw new Error("ExternalControlServer requires a non-empty auth token")
    }
  }

  get listening(): boolean {
    return this.oscSocket !== null && this.httpServer !== null
  }

  get oscPort(): number | null {
    return this.actualOscPort
  }

  get httpPort(): number | null {
    return this.actualHttpPort
  }

  async start(): Promise<void> {
    if (this.listening) return

    const oscPort = this.options.oscPort ?? DEFAULT_OSC_PORT
    const httpPort = this.options.httpPort ?? DEFAULT_CONTROL_HTTP_PORT

    const socket = dgram.createSocket("udp4")
    socket.on("error", (err) => this.options.onError?.(err))
    socket.on("message", (msg) => {
      const parsed = parseOscMessage(msg)
      if (!parsed) return
      void this.dispatch(parsed.address, parsed.args[0]).catch((err) => {
        this.options.onError?.(err instanceof Error ? err : new Error(String(err)))
      })
    })

    await new Promise<void>((resolve, reject) => {
      socket.once("error", reject)
      socket.bind(oscPort, "127.0.0.1", () => {
        socket.off("error", reject)
        const addr = socket.address()
        this.actualOscPort = typeof addr === "object" ? addr.port : oscPort
        resolve()
      })
    })
    this.oscSocket = socket

    const server = http.createServer((req, res) => {
      void this.handleHttpRequest(req, res)
    })
    server.on("error", (err) => this.options.onError?.(err))

    try {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject)
        server.listen(httpPort, "127.0.0.1", () => {
          server.off("error", reject)
          const addr = server.address()
          this.actualHttpPort = typeof addr === "object" && addr ? addr.port : httpPort
          resolve()
        })
      })
      this.httpServer = server
    } catch (err) {
      await this.stop()
      throw err
    }
  }

  async stop(): Promise<void> {
    if (this.oscSocket) {
      const sock = this.oscSocket
      this.oscSocket = null
      this.actualOscPort = null
      await new Promise<void>((resolve) => sock.close(() => resolve()))
    }
    if (this.httpServer) {
      const srv = this.httpServer
      this.httpServer = null
      this.actualHttpPort = null
      await new Promise<void>((resolve) => srv.close(() => resolve()))
    }
  }

  private async dispatch(address: string, arg?: unknown): Promise<{ ok: boolean; status?: number; body?: unknown }> {
    const h = this.options.handlers
    switch (address) {
      case "/churchoverlay/verse/clear":
        await h.clearVerse()
        return { ok: true }
      case "/churchoverlay/verse/next":
        await h.nextVerse()
        return { ok: true }
      case "/churchoverlay/verse/prev":
        await h.prevVerse()
        return { ok: true }
      case "/churchoverlay/verse/show":
        if (!isValidReferenceArg(arg)) {
          return { ok: false, status: 400, body: { error: "Invalid verse reference" } }
        }
        await h.showVerse(arg.trim())
        return { ok: true }
      case "/churchoverlay/rundown/next":
        await h.nextScene()
        return { ok: true }
      case "/churchoverlay/rundown/prev":
        await h.prevScene()
        return { ok: true }
      case "/churchoverlay/mic/start":
        await h.startMic()
        return { ok: true }
      case "/churchoverlay/mic/stop":
        await h.stopMic()
        return { ok: true }
      default:
        return { ok: false, status: 404, body: { error: "Unknown command" } }
    }
  }

  private extractBearerToken(req: http.IncomingMessage): string | undefined {
    const auth = req.headers.authorization
    if (typeof auth === "string" && auth.toLowerCase().startsWith("bearer ")) {
      return auth.slice(7).trim()
    }
    const headerToken = req.headers["x-churchoverlay-token"]
    return typeof headerToken === "string" ? headerToken.trim() : undefined
  }

  private async handleHttpRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    res.setHeader("Content-Type", "application/json; charset=utf-8")
    res.setHeader("X-Content-Type-Options", "nosniff")
    res.setHeader("Cache-Control", "no-store")

    if (!constantTimeTokenMatch(this.extractBearerToken(req), this.options.token)) {
      res.statusCode = 401
      res.end(JSON.stringify({ error: "Unauthorized" }))
      return
    }

    const urlPath = (req.url ?? "/").split("?")[0] ?? "/"
    if (req.method === "GET" && urlPath === "/churchoverlay/status") {
      res.statusCode = 200
      res.end(JSON.stringify({ ok: true, status: this.options.handlers.getStatus() }))
      return
    }

    if (req.method !== "POST") {
      res.statusCode = 405
      res.end(JSON.stringify({ error: "Method not allowed" }))
      return
    }

    let rawBody = ""
    let tooLarge = false
    for await (const chunk of req) {
      rawBody += Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk)
      if (Buffer.byteLength(rawBody, "utf8") > MAX_HTTP_BODY_BYTES) {
        tooLarge = true
        break
      }
    }
    if (tooLarge) {
      res.statusCode = 413
      res.end(JSON.stringify({ error: "Request body too large" }))
      return
    }

    let arg: unknown = undefined
    if (rawBody.trim().length > 0) {
      try {
        const parsed = JSON.parse(rawBody) as unknown
        if (!isPlainObject(parsed)) {
          res.statusCode = 400
          res.end(JSON.stringify({ error: "Body must be a JSON object" }))
          return
        }
        arg = parsed.reference
      } catch {
        res.statusCode = 400
        res.end(JSON.stringify({ error: "Malformed JSON" }))
        return
      }
    }

    try {
      const result = await this.dispatch(urlPath, arg)
      res.statusCode = result.ok ? 200 : (result.status ?? 400)
      res.end(JSON.stringify(result.ok ? { ok: true } : result.body))
    } catch (err) {
      this.options.onError?.(err instanceof Error ? err : new Error(String(err)))
      res.statusCode = 500
      res.end(JSON.stringify({ error: "Command failed" }))
    }
  }
}
