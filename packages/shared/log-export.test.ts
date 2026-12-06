import test from "node:test"
import assert from "node:assert/strict"
import { exportSanitizedLogs } from "./log-export"

test("exportSanitizedLogs: filters by time range, scrubs inline secrets, and enforces byte cap", () => {
  const lines = [
    JSON.stringify({ timestamp: 1_000, level: "info", event: "old.event" }),
    JSON.stringify({ timestamp: 5_000, level: "error", event: "asr.fail", error: "Bearer secret_token_12345 failed with gsk_1234567890abcdef" }),
    JSON.stringify({ timestamp: 6_000, level: "info", event: "ws.connect", metadata: { url: "http://127.0.0.1/?token=abcdef1234567890abcdef1234567890" } }),
    JSON.stringify({ timestamp: 9_000, level: "info", event: "future.event" }),
  ].join("\n")

  const exported = exportSanitizedLogs(lines, { sinceMs: 4_000, untilMs: 8_000 })
  assert.equal(exported.lineCount, 2)
  assert.equal(exported.truncated, false)
  assert.equal(exported.content.includes("old.event"), false)
  assert.equal(exported.content.includes("future.event"), false)
  assert.equal(exported.content.includes("secret_token_12345"), false)
  assert.equal(exported.content.includes("gsk_1234567890abcdef"), false)
  assert.equal(exported.content.includes("abcdef1234567890abcdef1234567890"), false)
  assert.ok(exported.content.includes("[REDACTED]"))

  const capped = exportSanitizedLogs(lines.repeat(100), { maxBytes: 1024 })
  assert.equal(capped.truncated, true)
  assert.ok(Buffer.byteLength(capped.content, "utf8") <= 1024)
})
