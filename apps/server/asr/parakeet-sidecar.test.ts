import { test } from "node:test"
import assert from "node:assert/strict"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { createHandler, parseArgs, parseMultipart, transcribe, wavToFloat32, type Recognizer } from "./parakeet-sidecar"

function wav(samples: number[], rate = 16000, channels = 1): Buffer {
  const data = Buffer.alloc(samples.length * 2)
  samples.forEach((s, i) => data.writeInt16LE(s, i * 2))
  const header = Buffer.alloc(44)
  header.write("RIFF", 0, "ascii")
  header.writeUInt32LE(36 + data.length, 4)
  header.write("WAVE", 8, "ascii")
  header.write("fmt ", 12, "ascii")
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(channels, 22)
  header.writeUInt32LE(rate, 24)
  header.writeUInt32LE(rate * 2 * channels, 28)
  header.writeUInt16LE(2 * channels, 32)
  header.writeUInt16LE(16, 34)
  header.write("data", 36, "ascii")
  header.writeUInt32LE(data.length, 40)
  return Buffer.concat([header, data])
}

function multipart(fields: Record<string, Buffer | string>): { body: Buffer; type: string } {
  const boundary = "----co" + Date.now()
  const parts: Buffer[] = []
  for (const [name, value] of Object.entries(fields)) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"${name === "file" ? '; filename="a.wav"' : ""}\r\n\r\n`))
    parts.push(Buffer.isBuffer(value) ? value : Buffer.from(value))
    parts.push(Buffer.from("\r\n"))
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`))
  return { body: Buffer.concat(parts), type: `multipart/form-data; boundary=${boundary}` }
}

class FakeRecognizer implements Recognizer {
  lastSamples = 0
  createStream() {
    return { acceptWaveform: (input: { samples: Float32Array }) => (this.lastSamples = input.samples.length) }
  }
  decode(): void {}
  getResult() {
    return { text: "  Ouvrez vos Bibles à Jean 3:16. " }
  }
}

test("parakeet sidecar: arguments are required and bounded", () => {
  assert.deepEqual(parseArgs(["--modules-dir", "m", "--model-dir", "d", "--port", "4000", "--threads", "4"]), { modulesDir: "m", modelDir: "d", port: 4000, threads: 4 })
  assert.throws(() => parseArgs(["--model-dir", "d", "--port", "4000", "--threads", "4"]), /--modules-dir/)
  assert.throws(() => parseArgs(["--modules-dir", "m", "--model-dir", "d", "--port", "0", "--threads", "4"]), /--port/)
  assert.throws(() => parseArgs(["--modules-dir", "m", "--model-dir", "d", "--port", "4000", "--threads", "999"]), /--threads/)
})

test("parakeet sidecar: reads the WAV the provider sends, refuses any other format", () => {
  const samples = wavToFloat32(wav([0, 16384, -32768]))
  assert.deepEqual(Array.from(samples), [0, 0.5, -1])
  assert.throws(() => wavToFloat32(wav([1, 2], 44100)), /16 kHz mono/)
  assert.throws(() => wavToFloat32(wav([1, 2], 16000, 2)), /16 kHz mono/)
  assert.throws(() => wavToFloat32(Buffer.from("not a wav at all")), /not a WAV/)
})

test("parakeet sidecar: multipart fields come back byte for byte", () => {
  const audio = wav([1, 2, 3])
  const { body, type } = multipart({ language: "fr", file: audio })
  const fields = parseMultipart(type, body)
  assert.equal(fields.get("language")?.toString(), "fr")
  assert.ok(fields.get("file")?.equals(audio))
  assert.throws(() => parseMultipart("multipart/form-data", body), /boundary/)
})

test("parakeet sidecar: transcribe trims the text and skips empty audio", () => {
  const fake = new FakeRecognizer()
  assert.equal(transcribe(fake, new Float32Array(0)), "")
  assert.equal(transcribe(fake, new Float32Array(10)), "Ouvrez vos Bibles à Jean 3:16.")
  assert.equal(fake.lastSamples, 10)
})

test("parakeet sidecar: speaks the whisper-server contract (/health, /inference)", async () => {
  let recognizer: Recognizer | null = null
  const handler = createHandler(() => recognizer)
  const server = createServer((req, res) => void handler(req, res))
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  try {
    assert.equal((await fetch(`${base}/health`)).status, 503, "loading: not ready yet")
    recognizer = new FakeRecognizer()
    assert.equal((await fetch(`${base}/health`)).status, 200)
    const { body, type } = multipart({ file: wav([100, 200, 300]), language: "auto", response_format: "verbose_json" })
    const reply = await fetch(`${base}/inference`, { method: "POST", headers: { "content-type": type }, body })
    assert.equal(reply.status, 200)
    assert.deepEqual(await reply.json(), { text: "Ouvrez vos Bibles à Jean 3:16." })
    const bad = multipart({ language: "fr" })
    assert.equal((await fetch(`${base}/inference`, { method: "POST", headers: { "content-type": bad.type }, body: bad.body })).status, 400)
    assert.equal((await fetch(`${base}/other`)).status, 404)
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})
