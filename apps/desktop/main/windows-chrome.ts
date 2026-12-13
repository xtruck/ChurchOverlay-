import type { BrowserWindowConstructorOptions } from "electron"

/**
 * ARCHITECTURE.md section 154: the Windows 11 look for the operator window.
 *
 * On Windows the app draws its own title bar (the existing top bar becomes
 * draggable) and keeps the system's minimise / maximise / close buttons
 * through titleBarOverlay, so Snap Layouts on the maximise button still work.
 * Mica (the translucent material that picks up the desktop colour) is only
 * asked for on Windows 11 22H2 and later (build 22621+), where Electron
 * supports it; older Windows keeps an opaque dark background so nothing
 * ever shows through as black or transparent.
 *
 * Pure functions, so the choice is testable on any platform.
 */
export const TITLE_BAR_HEIGHT = 52 // must match header.topbar min-height in dashboard.css

const BACKGROUND = "#0b0e13" // --bg in dashboard.css
const SYMBOLS = "#ece7dc" // --text in dashboard.css
const FIRST_MICA_BUILD = 22621

export interface WindowsChrome {
  readonly titleBar: boolean
  readonly mica: boolean
}

export function windowsChromeFor(platform: string, osRelease: string): WindowsChrome {
  if (platform !== "win32") return { titleBar: false, mica: false }
  const build = Number(osRelease.split(".")[2])
  return { titleBar: true, mica: Number.isInteger(build) && build >= FIRST_MICA_BUILD }
}

export function windowOptionsFor(chrome: WindowsChrome): Partial<BrowserWindowConstructorOptions> {
  if (!chrome.titleBar) return {}
  return {
    titleBarStyle: "hidden",
    titleBarOverlay: { color: chrome.mica ? "rgba(0, 0, 0, 0)" : BACKGROUND, symbolColor: SYMBOLS, height: TITLE_BAR_HEIGHT },
    ...(chrome.mica ? { backgroundMaterial: "mica" as const, backgroundColor: "#00000000" } : { backgroundColor: BACKGROUND }),
  }
}

/** Query string the dashboard reads (window-chrome.js) to switch its CSS on. */
export function dashboardQueryFor(chrome: WindowsChrome): Record<string, string> | undefined {
  if (!chrome.titleBar) return undefined
  return { chrome: chrome.mica ? "win-mica" : "win" }
}
