import test from "node:test"
import assert from "node:assert/strict"
import dgram from "node:dgram"
import { ExternalControlServer, parseOscMessage } from "./external-control"

function oscPad(str: string): Buffer {
  const bytes = Buffer.from(`${str}\0`, "utf8")
  const paddedLen = (bytes.length + 3) & ~3
  const out = Buffer.alloc(paddedLen)
  bytes.copy(out)
  return out
}

function buildOscPacket(address: string, ...strings: string[]): Buffer {
  const tags = `,${"s".repeat(strings.length)}`
  return Buffer.concat([oscPad(address), oscPad(tags), ...strings.map(oscPad)])
}

test("parseOscMessage: decodes valid OSC 1.0 strings and rejects malformed/oversized packets", () => {
  const pkt = buildOscPacket("/churchoverlay/verse/show", "Jean 3:16")
  const parsed = parseOscMessage(pkt)
  assert.deepEqual(parsed, { address: "/churchoverlay/verse/show", args: ["Jean 3:16"] })

  assert.equal(parseOscMessage(Buffer.from("bad")), null)
  assert.equal(parseOscMessage(Buffer.alloc(5000)), null)
})

test("ExternalControlServer: executes whitelisted OSC UDP and token-authenticated loopback HTTP commands", async () => {
  const events: string[] = []
  const server = new ExternalControlServer({
    oscPort: 0,
    httpPort: 0,
    token: "secret-companion-token",
    handlers: {
      clearVerse: () => { events.push("verse:clear") },
      nextVerse: () => { events.push("verse:next") },
      prevVerse: () => { events.push("verse:prev") },
      showVerse: (ref) => { events.push(`verse:show:${ref}`) },
      nextScene: () => { events.push("rundown:next") },
      prevScene: () => { events.push("rundown:prev") },
      startMic: () => { events.push("mic:start") },
      stopMic: () => { events.push("mic:stop") },
      getStatus: () => ({ mic: "idle" }),
    },
  })

  await server.start()
  try {
    const httpBase = `http://127.0.0.1:${server.httpPort}`

    // Unauthenticated request is rejected
    const unauth = await fetch(`${httpBase}/churchoverlay/status`)
    assert.equal(unauth.status, 401)

    // Authenticated GET status succeeds
    const statusRes = await fetch(`${httpBase}/churchoverlay/status`, {
      headers: { Authorization: "Bearer secret-companion-token" },
    })
    assert.equal(statusRes.status, 200)
    assert.deepEqual(await statusRes.json(), { ok: true, status: { mic: "idle" } })

    // Authenticated POST verse/show dispatches
    const showRes = await fetch(`${httpBase}/churchoverlay/verse/show`, {
      method: "POST",
      headers: {
        "X-ChurchOverlay-Token": "secret-companion-token",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ reference: "Jean 3:16" }),
    })
    assert.equal(showRes.status, 200)

    // Unknown command returns 404
    const unknownRes = await fetch(`${httpBase}/churchoverlay/evil`, {
      method: "POST",
      headers: { Authorization: "Bearer secret-companion-token" },
    })
    assert.equal(unknownRes.status, 404)

    // UDP OSC packet dispatches cleanly
    const client = dgram.createSocket("udp4")
    const packet = buildOscPacket("/churchoverlay/verse/clear")
    await new Promise<void>((resolve, reject) => {
      client.send(packet, server.oscPort ?? 0, "127.0.0.1", (err) => {
        client.close()
        if (err) reject(err)
        else resolve()
      })
    })
    await new Promise((r) => setTimeout(r, 60))

    assert.deepEqual(events, ["verse:show:Jean 3:16", "verse:clear"])
  } finally {
    await server.stop()
  }
})
