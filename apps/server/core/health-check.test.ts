import test from "node:test"
import assert from "node:assert/strict"
import { runPreServiceHealthCheck } from "./health-check"

test("runPreServiceHealthCheck: reports ok when all core subsystems are ready", async () => {
  const report = await runPreServiceHealthCheck({
    hasCloudAsrKey: true,
    localAsrReady: true,
    offlineBibleLoaded: true,
    bibleLookupProbe: async () => true,
    wsRunning: true,
    overlayClients: 1,
    obsEnabled: true,
    obsConnected: true,
    externalDisplays: 1,
    externalControlEnabled: false,
    externalControlListening: false,
    now: () => 1_700_000_000_000,
  })
  assert.equal(report.overall, "ok")
  assert.equal(report.checks.length, 6)
  assert.ok(report.checks.every((c) => c.status === "ok"))
})

test("runPreServiceHealthCheck: flags missing ASR or disconnected enabled OBS as fail", async () => {
  const report = await runPreServiceHealthCheck({
    hasCloudAsrKey: false,
    localAsrReady: false,
    offlineBibleLoaded: true,
    bibleLookupProbe: async () => false,
    wsRunning: true,
    overlayClients: 0,
    obsEnabled: true,
    obsConnected: false,
    externalDisplays: 0,
    externalControlEnabled: true,
    externalControlListening: false,
  })
  assert.equal(report.overall, "fail")
  assert.equal(report.checks.find((c) => c.id === "asr")?.status, "fail")
  assert.equal(report.checks.find((c) => c.id === "bible")?.status, "warn")
  assert.equal(report.checks.find((c) => c.id === "obs")?.status, "fail")
  assert.equal(report.checks.find((c) => c.id === "external-control")?.status, "fail")
})
