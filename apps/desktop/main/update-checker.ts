import { isPlainObject } from "../../../packages/shared/type-guards"

/**
 * ARCHITECTURE.md section 142.8 & SECURITY.md item 24 — On-Demand Release
 * Update Checker.
 *
 * Queries the official GitHub Releases API only when the operator clicks
 * "Check for updates". Strictly validates response shape, SemVer tag, and
 * release URL prefix (`https://github.com/xtruck/ChurchOverlay-/releases/`).
 * Never auto-downloads or executes unverified binaries.
 */

export const RELEASES_API_URL = "https://api.github.com/repos/xtruck/ChurchOverlay-/releases/latest"
export const ALLOWED_RELEASE_URL_PREFIX = "https://github.com/xtruck/ChurchOverlay-/releases/"
const DEFAULT_TIMEOUT_MS = 8_000

export type UpdateCheckResult =
  | {
      readonly status: "up-to-date"
      readonly currentVersion: string
      readonly latestVersion: string
    }
  | {
      readonly status: "update-available"
      readonly currentVersion: string
      readonly latestVersion: string
      readonly releaseUrl: string
      readonly releaseNotes: string
    }
  | {
      readonly status: "error"
      readonly currentVersion: string
      readonly error: string
    }

export function parseSemver(raw: string): [number, number, number] | null {
  const match = raw.trim().match(/^v?(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?$/)
  if (!match) return null
  return [Number(match[1]), Number(match[2]), Number(match[3])]
}

/** Returns > 0 if a > b, < 0 if a < b, 0 if equal (ignoring pre-release suffixes). */
export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a)
  const pb = parseSemver(b)
  if (!pa || !pb) return 0
  for (let i = 0; i < 3; i++) {
    const diff = (pa[i] as number) - (pb[i] as number)
    if (diff !== 0) return diff
  }
  return 0
}

export async function checkForUpdates(options: {
  readonly currentVersion: string
  readonly fetchImpl?: typeof fetch
  readonly timeoutMs?: number
}): Promise<UpdateCheckResult> {
  const fetchFn = options.fetchImpl ?? fetch
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)

  try {
    const response = await fetchFn(RELEASES_API_URL, {
      method: "GET",
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": `ChurchOverlay/${options.currentVersion}`,
      },
      signal: controller.signal,
    })

    if (!response.ok) {
      return {
        status: "error",
        currentVersion: options.currentVersion,
        error: `GitHub API responded with HTTP ${response.status}`,
      }
    }

    const body: unknown = await response.json()
    if (!isPlainObject(body)) {
      return { status: "error", currentVersion: options.currentVersion, error: "Invalid release response shape" }
    }

    const tagName = typeof body.tag_name === "string" ? body.tag_name.trim() : ""
    const htmlUrl = typeof body.html_url === "string" ? body.html_url.trim() : ""
    const notes = typeof body.body === "string" ? body.body.trim().slice(0, 1000) : ""

    if (!parseSemver(tagName)) {
      return { status: "error", currentVersion: options.currentVersion, error: "Invalid release version tag" }
    }
    if (!htmlUrl.startsWith(ALLOWED_RELEASE_URL_PREFIX)) {
      return { status: "error", currentVersion: options.currentVersion, error: "Untrusted release URL rejected" }
    }

    const normalizedLatest = tagName.replace(/^v/i, "")
    if (compareSemver(normalizedLatest, options.currentVersion) > 0) {
      return {
        status: "update-available",
        currentVersion: options.currentVersion,
        latestVersion: normalizedLatest,
        releaseUrl: htmlUrl,
        releaseNotes: notes,
      }
    }

    return {
      status: "up-to-date",
      currentVersion: options.currentVersion,
      latestVersion: normalizedLatest,
    }
  } catch (err) {
    return {
      status: "error",
      currentVersion: options.currentVersion,
      error: err instanceof Error ? err.message : "Update check failed",
    }
  } finally {
    clearTimeout(timer)
  }
}
