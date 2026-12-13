import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import { join } from "node:path"

/**
 * ARCHITECTURE.md section 161: the Parakeet TDT 0.6B v3 local engine.
 *
 * Runs in an Electron utility process (never in main, never through the
 * RunAsNode fuse, which stays off, section 149) and speaks the same tiny HTTP
 * contract as whisper.cpp's whisper-server and the faster-whisper sidecar, so
 * LocalWhisperProvider and WhisperServerProcess work unchanged:
 *
 *   GET  /health     -> 200 once the model is loaded, 503 before
 *   POST /inference  -> multipart with "file" (16 kHz mono 16-bit WAV) -> {"text": "..."}
 *
 * Binds to 127.0.0.1 only. The native runtime (sherpa-onnx-node and its
 * Windows package) and the model are downloaded on demand by
 * apps/desktop/main/parakeet-installer.ts; this file only loads them.
 * Parakeet returns punctuated, cased text and does no translation, so the
 * language, prompt and temperature fields are accepted and ignored.
 */

export const MAX_BODY_BYTES = 16 * 1024 * 1024 // ~8 min of 16 kHz mono 16-bit audio

export type SidecarArgs = {
  readonly modulesDir: string
  readonly modelDir: string
  readonly port: number
  readonly threads: number
}

export function parseArgs(argv: readonly string[]): SidecarArgs {
  const get = (flag: string): string => {
    const index = argv.indexOf(flag)
    const value = index >= 0 ? argv[index + 1] : undefined
    if (value === undefined || value.startsWith("--")) throw new Error(`missing ${flag}`)
    return value
  }
  const port = Number(get("--port"))
  const threads = Number(get("--threads"))
  if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new Error("invalid --port")
  if (!Number.isInteger(threads) || threads <= 0 || threads > 64) throw new Error("invalid --threads")
  return { modulesDir: get("--modules-dir"), modelDir: get("--model-dir"), port, threads }
}

/** Minimal multipart/form-data reader: returns each named field's raw bytes. */
export function parseMultipart(contentType: string | undefined, body: Buffer): Map<string, Buffer> {
  const match = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType ?? "")
  if (!match) throw new Error("missing multipart boundary")
  const boundary = Buffer.from("--" + (match[1] ?? match[2] ?? "").trim())
  const fields = new Map<string, Buffer>()
  let start = body.indexOf(boundary)
  while (start >= 0) {
    const partStart = start + boundary.length
    if (body.subarray(partStart, partStart + 2).toString() === "--") break
    const next = body.indexOf(boundary, partStart)
    if (next < 0) break
    let part = body.subarray(partStart, next)
    if (part.subarray(0, 2).toString() === "\r\n") part = part.subarray(2)
    if (part.subarray(part.length - 2).toString() === "\r\n") part = part.subarray(0, part.length - 2)
    const split = part.indexOf("\r\n\r\n")
    if (split >= 0) {
      const head = part.subarray(0, split).toString("utf8")
      const name = /name="([^"]*)"/i.exec(head)?.[1]
      if (name !== undefined) fields.set(name, part.subarray(split + 4))
    }
    start = next
  }
  return fields
}

/** 16 kHz mono 16-bit PCM WAV -> Float32 samples in [-1, 1). Anything else is refused. */
export function wavToFloat32(data: Buffer): Float32Array {
  if (data.length < 12 || data.toString("ascii", 0, 4) !== "RIFF" || data.toString("ascii", 8, 12) !== "WAVE") {
    throw new Error("not a WAV file")
  }
  let offset = 12
  let format: { channels: number; rate: number; bits: number } | null = null
  while (offset + 8 <= data.length) {
    const id = data.toString("ascii", offset, offset + 4)
    const size = data.readUInt32LE(offset + 4)
    const bodyStart = offset + 8
    if (id === "fmt ") {
      format = { channels: data.readUInt16LE(bodyStart + 2), rate: data.readUInt32LE(bodyStart + 4), bits: data.readUInt16LE(bodyStart + 14) }
    } else if (id === "data") {
      if (!format || format.channels !== 1 || format.rate !== 16000 || format.bits !== 16) throw new Error("expected 16 kHz mono 16-bit PCM WAV")
      const end = Math.min(data.length, bodyStart + size)
      const count = Math.floor((end - bodyStart) / 2)
      const samples = new Float32Array(count)
      for (let i = 0; i < count; i++) samples[i] = data.readInt16LE(bodyStart + i * 2) / 32768
      return samples
    }
    offset = bodyStart + size + (size % 2)
  }
  throw new Error("WAV has no data chunk")
}

/** The only part of sherpa-onnx-node this sidecar uses (typed here; the module is loaded at runtime). */
export type Recognizer = {
  createStream(): { acceptWaveform(input: { samples: Float32Array; sampleRate: number }): void }
  decode(stream: unknown): void
  getResult(stream: unknown): { text: string }
}

export function transcribe(recognizer: Recognizer, samples: Float32Array): string {
  if (samples.length === 0) return ""
  const stream = recognizer.createStream()
  stream.acceptWaveform({ samples, sampleRate: 16000 })
  recognizer.decode(stream)
  return recognizer.getResult(stream).text.trim()
}

export function loadRecognizer(args: SidecarArgs): Recognizer {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const sherpa = require(join(args.modulesDir, "sherpa-onnx-node")) as { OfflineRecognizer: new (config: unknown) => Recognizer }
  return new sherpa.OfflineRecognizer({
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: {
      transducer: {
        encoder: join(args.modelDir, "encoder.int8.onnx"),
        decoder: join(args.modelDir, "decoder.int8.onnx"),
        joiner: join(args.modelDir, "joiner.int8.onnx"),
      },
      tokens: join(args.modelDir, "tokens.txt"),
      numThreads: args.threads,
      provider: "cpu",
      modelType: "nemo_transducer",
      debug: 0,
    },
  })
}

function send(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body)
  res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(text) })
  res.end(text)
}

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on("data", (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        reject(new Error("body too large"))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on("end", () => resolve(Buffer.concat(chunks)))
    req.on("error", reject)
  })
}

/** HTTP handler factory, separate from the model so tests can drive it with a fake recognizer. */
export function createHandler(getRecognizer: () => Recognizer | null) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (req.method === "GET" && req.url === "/health") {
      if (getRecognizer()) send(res, 200, { status: "ok" })
      else send(res, 503, { status: "loading model" })
      return
    }
    if (req.method !== "POST" || req.url !== "/inference") {
      send(res, 404, { error: "not found" })
      return
    }
    const recognizer = getRecognizer()
    if (!recognizer) {
      send(res, 503, { error: "model not loaded" })
      return
    }
    try {
      const fields = parseMultipart(req.headers["content-type"], await readBody(req))
      const file = fields.get("file")
      if (!file) throw new Error("missing file field")
      send(res, 200, { text: transcribe(recognizer, wavToFloat32(file)) })
    } catch (error) {
      // The detail goes to stderr (the app's log), never into the HTTP answer (CodeQL js/stack-trace-exposure).
      process.stderr.write(`parakeet: request refused: ${error instanceof Error ? error.message : String(error)}\n`)
      send(res, 400, { error: "bad request" })
    }
  }
}

function main(): void {
  const args = parseArgs(process.argv.slice(2))
  let recognizer: Recognizer | null = null
  const server = createServer((req, res) => {
    void createHandler(() => recognizer)(req, res)
  })
  server.listen(args.port, "127.0.0.1", () => {
    // Load after listening so /health answers 503 (loading) instead of refusing connections.
    setImmediate(() => {
      try {
        const loaded = loadRecognizer(args)
        transcribe(loaded, new Float32Array(16000)) // warm-up: the first decode allocates the graph
        recognizer = loaded
      } catch (error) {
        process.stderr.write(`parakeet: model load failed: ${error instanceof Error ? error.message : String(error)}\n`)
        process.exit(3)
      }
    })
  })
}

if (require.main === module) main()
