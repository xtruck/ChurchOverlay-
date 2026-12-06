/**
 * ARCHITECTURE.md section 141.3: pure helpers for the dedicated Hall Screen
 * (2nd-monitor projector output). Kept free of Electron imports so display
 * selection and black-background URL building are unit-testable in plain Node.
 */

export type HallDisplayInfo = {
  readonly id: number
  readonly label: string
  readonly width: number
  readonly height: number
  readonly x: number
  readonly y: number
  readonly primary: boolean
}

export type HallScreenStatus = {
  readonly active: boolean
  readonly displayId: number | null
  readonly displays: readonly HallDisplayInfo[]
  readonly hallUrl: string | null
}

/**
 * Picks the target display for the Hall Screen:
 * 1. An explicit `preferredId` if still connected.
 * 2. Otherwise the first non-primary (external projector) display.
 * 3. Otherwise the primary display (single-monitor fallback).
 */
export function pickHallDisplay(
  displays: readonly HallDisplayInfo[],
  preferredId?: number | null
): HallDisplayInfo | null {
  if (displays.length === 0) return null
  if (preferredId !== undefined && preferredId !== null) {
    const exact = displays.find((d) => d.id === preferredId)
    if (exact) return exact
  }
  return displays.find((d) => !d.primary) ?? displays[0] ?? null
}

/**
 * Appends `bg=black` to the viewer overlay URL while preserving the
 * `#token=...` fragment intact (token stays out of query string / logs).
 */
export function buildHallScreenUrl(overlayUrl: string): string {
  const parsed = new URL(overlayUrl)
  parsed.searchParams.set("bg", "black")
  return parsed.toString()
}
