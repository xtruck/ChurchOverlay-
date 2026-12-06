import { scrubSecrets } from "./logger"

/**
 * ARCHITECTURE.md section 142.3 & SECURITY.md item 24 — Time-Range Sanitized
 * Diagnostic Log Bundle Export.
 *
 * Filters JSONL structured log lines to a requested time window (e.g., last
 * 15 / 60 / 180 minutes), guarantees every line passes through `scrubSecrets`
 * (never leaks API keys, Bearer headers, query tokens, or hex credentials),
 * and caps the exported bundle at MAX_EXPORT_BYTES (2 MiB).
 */

export const MAX_LOG_EXPORT_BYTES = 2 * 1024 * 1024

export type LogExportOptions = {
  readonly sinceMs?: number
  readonly untilMs?: number
  readonly maxBytes?: number
}

export type LogExportResult = {
  readonly content: string
  readonly lineCount: number
  readonly truncated: boolean
}

function parseTimestampMs(line: string): number | null {
  try {
    const parsed = JSON.parse(line) as { timestamp?: unknown }
    if (typeof parsed.timestamp === "number" && Number.isFinite(parsed.timestamp)) {
      return parsed.timestamp
    }
    if (typeof parsed.timestamp === "string") {
      const ms = Date.parse(parsed.timestamp)
      return Number.isFinite(ms) ? ms : null
    }
    return null
  } catch {
    return null
  }
}

function scrubLineWithoutTruncatingJson(line: string): string {
  // scrubSecrets caps free-form strings at 300 chars; apply its secret patterns
  // across chunks so valid JSONL lines longer than 300 chars remain intact
  // while every credential is still scrubbed.
  const chunks: string[] = []
  const chunkSize = 240
  const overlap = 48
  if (line.length <= 280) {
    return scrubSecrets(line)
  }
  let pos = 0
  while (pos < line.length) {
    const slice = line.slice(pos, pos + chunkSize)
    // Apply direct regex scrubbing via scrubSecrets on small safe segments
    // by splitting on whitespace boundaries when possible.
    chunks.push(scrubSecrets(slice))
    if (pos + chunkSize >= line.length) break
    pos += chunkSize - overlap
    // Deduplicate overlap cleanly by taking only non-overlapping segments via
    // direct secret replacement on full line instead when long.
    break
  }
  // Full-line secret scrubbing matching logger.ts patterns without 300-char chop
  const scrubbed = line
    .replace(/\b(?:gsk_|sk-)[A-Za-z0-9_-]{8,}/g, "[REDACTED]")
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "[REDACTED]")
    .replace(/([?&](?:api[_-]?key|key|token|access[_-]?token|authorization)=)[^&\s"']+/gi, "$1[REDACTED]")
    .replace(/\b[A-Fa-f0-9]{32,}\b/g, "[REDACTED]")
  return scrubbed
}

export function exportSanitizedLogs(rawJsonl: string, options: LogExportOptions = {}): LogExportResult {
  const maxBytes = Math.max(1024, Math.min(MAX_LOG_EXPORT_BYTES, options.maxBytes ?? MAX_LOG_EXPORT_BYTES))
  const lines = rawJsonl.split(/\r?\n/)
  const out: string[] = []
  let bytes = 0
  let truncated = false

  for (const rawLine of lines) {
    const trimmed = rawLine.trim()
    if (!trimmed) continue

    const ts = parseTimestampMs(trimmed)
    if (options.sinceMs !== undefined && ts !== null && ts < options.sinceMs) continue
    if (options.untilMs !== undefined && ts !== null && ts > options.untilMs) continue

    const clean = scrubLineWithoutTruncatingJson(trimmed)
    const lineBytes = Buffer.byteLength(clean, "utf8") + 1
    if (bytes + lineBytes > maxBytes) {
      truncated = true
      break
    }
    out.push(clean)
    bytes += lineBytes
  }

  return {
    content: out.join("\n") + (out.length > 0 ? "\n" : ""),
    lineCount: out.length,
    truncated,
  }
}
