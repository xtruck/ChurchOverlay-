/**
 * ARCHITECTURE.md section 142.3 — One-Click Pre-Service Health Check.
 *
 * Deterministic, side-effect-free probe aggregator that gives a church
 * volunteer a clear Green / Warning / Fail checklist before a service starts.
 */

export type HealthStatus = "ok" | "warn" | "fail"

export type HealthCheckItem = {
  readonly id: "asr" | "bible" | "overlay" | "obs" | "hall-screen" | "external-control"
  readonly status: HealthStatus
  readonly detail: string
}

export type HealthCheckReport = {
  readonly checkedAt: number
  readonly overall: HealthStatus
  readonly checks: readonly HealthCheckItem[]
}

export type PreServiceHealthInput = {
  readonly hasCloudAsrKey: boolean
  readonly localAsrReady: boolean
  readonly offlineBibleLoaded: boolean
  readonly bibleLookupProbe?: () => Promise<boolean>
  readonly wsRunning: boolean
  readonly overlayClients: number
  readonly obsEnabled: boolean
  readonly obsConnected: boolean
  readonly externalDisplays: number
  readonly externalControlEnabled: boolean
  readonly externalControlListening: boolean
  readonly now?: () => number
}

export async function runPreServiceHealthCheck(input: PreServiceHealthInput): Promise<HealthCheckReport> {
  const checkedAt = (input.now ?? (() => Date.now()))()
  const checks: HealthCheckItem[] = []

  // 1. ASR readiness
  if (input.hasCloudAsrKey && input.localAsrReady) {
    checks.push({ id: "asr", status: "ok", detail: "Cloud ASR configured + offline backup ready" })
  } else if (input.hasCloudAsrKey) {
    checks.push({ id: "asr", status: "ok", detail: "Cloud ASR configured" })
  } else if (input.localAsrReady) {
    checks.push({ id: "asr", status: "warn", detail: "Offline ASR only (no cloud ASR key)" })
  } else {
    checks.push({ id: "asr", status: "fail", detail: "No ASR provider configured" })
  }

  // 2. Bible source & offline fallback
  let probeOk = true
  if (input.bibleLookupProbe) {
    try {
      probeOk = await input.bibleLookupProbe()
    } catch {
      probeOk = false
    }
  }
  if (probeOk && input.offlineBibleLoaded) {
    checks.push({ id: "bible", status: "ok", detail: "Bible lookup ready + offline fallback loaded" })
  } else if (probeOk) {
    checks.push({ id: "bible", status: "warn", detail: "Online Bible ready (offline fallback unavailable)" })
  } else if (input.offlineBibleLoaded) {
    checks.push({ id: "bible", status: "warn", detail: "Online Bible unreachable; offline fallback active" })
  } else {
    checks.push({ id: "bible", status: "fail", detail: "Bible lookup failed and no offline fallback" })
  }

  // 3. Overlay / WebSocket server
  if (!input.wsRunning) {
    checks.push({ id: "overlay", status: "fail", detail: "Local WebSocket server is not running" })
  } else if (input.overlayClients > 0) {
    checks.push({ id: "overlay", status: "ok", detail: `WebSocket running (${input.overlayClients} viewer connected)` })
  } else {
    checks.push({ id: "overlay", status: "warn", detail: "WebSocket running (no OBS/Hall viewer connected yet)" })
  }

  // 4. OBS Scene Control (only evaluated strictly when enabled)
  if (!input.obsEnabled) {
    checks.push({ id: "obs", status: "ok", detail: "OBS scene control disabled (optional)" })
  } else if (input.obsConnected) {
    checks.push({ id: "obs", status: "ok", detail: "Connected to OBS Studio on 127.0.0.1" })
  } else {
    checks.push({ id: "obs", status: "fail", detail: "OBS scene control enabled but disconnected" })
  }

  // 5. Hall Screen (2nd monitor)
  if (input.externalDisplays > 0) {
    checks.push({ id: "hall-screen", status: "ok", detail: `${input.externalDisplays} external display(s) detected` })
  } else {
    checks.push({ id: "hall-screen", status: "warn", detail: "Single display detected (no external projector)" })
  }

  // 6. External control (OSC / HTTP for Stream Deck / Companion)
  if (!input.externalControlEnabled) {
    checks.push({ id: "external-control", status: "ok", detail: "Stream Deck / OSC control disabled (optional)" })
  } else if (input.externalControlListening) {
    checks.push({ id: "external-control", status: "ok", detail: "Loopback OSC/HTTP control active on 127.0.0.1" })
  } else {
    checks.push({ id: "external-control", status: "fail", detail: "External control enabled but failed to bind" })
  }

  const overall: HealthStatus = checks.some((c) => c.status === "fail")
    ? "fail"
    : checks.some((c) => c.status === "warn")
      ? "warn"
      : "ok"

  return { checkedAt, overall, checks }
}
