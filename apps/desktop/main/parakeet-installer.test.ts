import { test } from "node:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { gzipSync } from "node:zlib"
import { ParakeetInstaller, readNpmTarball, type ParakeetInstallState } from "./parakeet-installer"
import { PARAKEET_MODEL, PARAKEET_RUNTIME } from "./parakeet-manifest"

/** A minimal npm-style tarball (ustar + gzip). */
function makeTgz(files: Record<string, string>, typeFlag = "0"): Buffer {
  const blocks: Buffer[] = []
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content)
    const header = Buffer.alloc(512)
    header.write(name, 0, 100, "utf8")
    header.write("0000644\0", 100, "ascii")
    header.write(data.length.toString(8).padStart(11, "0") + "\0", 124, "ascii")
    header.write(typeFlag, 156, "ascii")
    header.write("ustar\0", 257, "ascii")
    blocks.push(header, data, Buffer.alloc((512 - (data.length % 512)) % 512))
  }
  blocks.push(Buffer.alloc(1024))
  return gzipSync(Buffer.concat(blocks))
}

const sha = (data: Buffer) => createHash("sha256").update(data).digest("hex")

async function serve(routes: Record<string, Buffer>) {
  const server = createServer((req, res) => {
    const body = routes[req.url ?? ""]
    if (!body) return res.writeHead(404).end()
    res.writeHead(200, { "content-length": String(body.length) }).end(body)
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => new Promise<void>((r) => server.close(() => r())) }
}

test("readNpmTarball: keeps regular files under package/, strips the prefix", () => {
  const files = readNpmTarball(makeTgz({ "package/index.js": "x", "package/lib/a.dll": "dll", "other/evil.js": "no" }))
  assert.deepEqual([...files.keys()].sort(), ["index.js", "lib/a.dll"])
  assert.equal(files.get("lib/a.dll")?.toString(), "dll")
})

test("ParakeetInstaller: Windows x64 only, and nothing is installed until asked", async () => {
  const root = await mkdtemp(join(tmpdir(), "parakeet-"))
  try {
    assert.equal((await new ParakeetInstaller({ rootDir: root, platform: "linux", arch: "x64" }).status()).state, "unsupported")
    assert.equal((await new ParakeetInstaller({ rootDir: root, platform: "win32", arch: "x64" }).status()).state, "not-installed")
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test("ParakeetInstaller: downloads, verifies and lays out the runtime and the model, then reports ready", async () => {
  const wrapper = makeTgz({ "package/sherpa-onnx.js": "module.exports = 1" })
  const native = makeTgz({ "package/sherpa-onnx.node": "bin", "package/onnxruntime.dll": "dll" })
  const tokens = Buffer.from("a 0\n")
  const encoder = Buffer.from("encoder")
  const server = await serve({ "/w.tgz": wrapper, "/n.tgz": native, "/tokens.txt": tokens, "/encoder.int8.onnx": encoder })
  const root = await mkdtemp(join(tmpdir(), "parakeet-"))
  try {
    const installer = new ParakeetInstaller({
      rootDir: root,
      platform: "win32",
      arch: "x64",
      manifest: {
        runtime: [
          { name: "sherpa-onnx-node", url: `${server.base}/w.tgz`, sha256: sha(wrapper), size: wrapper.length },
          { name: "sherpa-onnx-win-x64", url: `${server.base}/n.tgz`, sha256: sha(native), size: native.length },
        ],
        model: {
          id: "parakeet-test",
          files: [
            { path: "tokens.txt", url: `${server.base}/tokens.txt`, sha256: sha(tokens), size: tokens.length },
            { path: "encoder.int8.onnx", url: `${server.base}/encoder.int8.onnx`, sha256: sha(encoder), size: encoder.length },
          ],
        },
      },
    })
    const seen: ParakeetInstallState["state"][] = []
    const result = await installer.install((s) => seen.push(s.state))
    assert.equal(result.state, "ready")
    assert.ok(seen.includes("downloading"))
    assert.equal(await readFile(join(root, "runtime", "node_modules", "sherpa-onnx-win-x64", "onnxruntime.dll"), "utf8"), "dll")
    assert.equal(await readFile(join(root, "models", "parakeet-test", "encoder.int8.onnx"), "utf8"), "encoder")
    assert.equal((await installer.status()).state, "ready")
  } finally {
    await server.close()
    await rm(root, { recursive: true, force: true })
  }
})

test("ParakeetInstaller: a download that fails its SHA-256 is refused and nothing looks installed", async () => {
  const wrapper = makeTgz({ "package/sherpa-onnx.js": "x" })
  const server = await serve({ "/w.tgz": wrapper })
  const root = await mkdtemp(join(tmpdir(), "parakeet-"))
  try {
    const installer = new ParakeetInstaller({
      rootDir: root,
      platform: "win32",
      arch: "x64",
      manifest: { runtime: [{ name: "sherpa-onnx-node", url: `${server.base}/w.tgz`, sha256: "0".repeat(64), size: wrapper.length }], model: { id: "m", files: [] } },
    })
    const result = await installer.install()
    assert.equal(result.state, "error")
    assert.match(result.state === "error" ? result.error : "", /verification/)
    assert.equal((await installer.status()).state, "not-installed")
  } finally {
    await server.close()
    await rm(root, { recursive: true, force: true })
  }
})

test("Parakeet manifest: every artifact is https, pinned and hashed", () => {
  for (const file of [...PARAKEET_RUNTIME, ...PARAKEET_MODEL.files]) {
    assert.match(file.url, /^https:\/\//)
    assert.match(file.sha256, /^[0-9a-f]{64}$/)
    assert.ok(file.size > 0)
  }
  for (const file of PARAKEET_MODEL.files) assert.match(file.url, /\/resolve\/[0-9a-f]{40}\//, "model files are pinned to a revision")
})
