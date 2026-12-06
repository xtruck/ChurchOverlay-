import test from "node:test"
import assert from "node:assert/strict"
import { checkForUpdates, compareSemver } from "./update-checker"

test("compareSemver: orders major, minor, and patch versions cleanly", () => {
  assert.ok(compareSemver("1.1.0", "1.0.7") > 0)
  assert.ok(compareSemver("2.0.0", "1.9.9") > 0)
  assert.equal(compareSemver("v1.0.7", "1.0.7"), 0)
  assert.ok(compareSemver("1.0.6", "1.0.7") < 0)
})

test("checkForUpdates: detects newer valid release and rejects untrusted URLs", async () => {
  const newer = await checkForUpdates({
    currentVersion: "1.0.7",
    fetchImpl: (async () =>
      new Response(
        JSON.stringify({
          tag_name: "v1.1.0",
          html_url: "https://github.com/xtruck/ChurchOverlay-/releases/tag/v1.1.0",
          body: "Added Reading Mode and Hall Screen.",
        }),
        { status: 200 }
      )) as typeof fetch,
  })
  assert.equal(newer.status, "update-available")
  if (newer.status === "update-available") {
    assert.equal(newer.latestVersion, "1.1.0")
    assert.equal(newer.releaseUrl, "https://github.com/xtruck/ChurchOverlay-/releases/tag/v1.1.0")
  }

  const spoofed = await checkForUpdates({
    currentVersion: "1.0.7",
    fetchImpl: (async () =>
      new Response(
        JSON.stringify({
          tag_name: "v9.9.9",
          html_url: "https://evil.example/malware.exe",
        }),
        { status: 200 }
      )) as typeof fetch,
  })
  assert.equal(spoofed.status, "error")
})
