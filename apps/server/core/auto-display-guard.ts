import type { VerseReference } from "../../../packages/contracts"

/**
 * ARCHITECTURE.md section 141.1: operator-safety guardrails for automatic
 * verse display ("Auto" mode). Pure, deterministic, bounded memory.
 *
 * 1. Manual-override pause: after an operator explicitly overrides the screen
 *    (`verse:override`), automatic detections during the next `manualOverridePauseMs`
 *    (default 15 s) are held as `verse:pending` instead of overwriting the
 *    operator's manual choice. Nothing spoken is lost — it waits in the queue.
 * 2. Duplicate cooldown: a reference auto-displayed within `duplicateCooldownMs`
 *    (default 90 s) is not auto-shown again (prevents a preacher repeating the
 *    same citation from flickering the screen). An explicit `verse:clear`
 *    resets both guardrails so the screen is immediately ready again.
 */

export const DEFAULT_MANUAL_OVERRIDE_PAUSE_MS = 15_000
export const DEFAULT_DUPLICATE_COOLDOWN_MS = 90_000
const MAX_TRACKED_REFERENCES = 100

export type AutoDisplayGuardOptions = {
  readonly manualOverridePauseMs?: number
  readonly duplicateCooldownMs?: number
  readonly now?: () => number
}

export type AutoDisplayDecision =
  | { readonly action: "show" }
  | { readonly action: "hold-pending"; readonly reason: "manual-override-pause"; readonly remainingMs: number }
  | { readonly action: "suppress"; readonly reason: "duplicate-cooldown"; readonly ageMs: number }

function referenceKey(ref: VerseReference): string {
  return `${ref.book.toLowerCase()}|${ref.chapter}|${ref.verse}`
}

export class AutoDisplayGuard {
  private readonly manualOverridePauseMs: number
  private readonly duplicateCooldownMs: number
  private readonly now: () => number
  private manualOverrideUntil = 0
  private readonly lastAutoShown = new Map<string, number>()

  constructor(options: AutoDisplayGuardOptions = {}) {
    this.manualOverridePauseMs = options.manualOverridePauseMs ?? DEFAULT_MANUAL_OVERRIDE_PAUSE_MS
    this.duplicateCooldownMs = options.duplicateCooldownMs ?? DEFAULT_DUPLICATE_COOLDOWN_MS
    this.now = options.now ?? Date.now
  }

  /** Called when the operator explicitly displays a verse via `verse:override`. */
  noteManualOverride(): void {
    if (this.manualOverridePauseMs <= 0) return
    this.manualOverrideUntil = this.now() + this.manualOverridePauseMs
  }

  /** Called when the operator clears the screen (`verse:clear`), releasing holds and cooldowns. */
  noteClear(): void {
    this.manualOverrideUntil = 0
    this.lastAutoShown.clear()
  }

  /**
   * Evaluates whether an auto-detected verse should go straight to screen,
   * wait in `verse:pending`, or be suppressed as a recent duplicate.
   * Only records into the cooldown map when returning `{ action: "show" }`.
   */
  evaluateAutoShow(reference: VerseReference): AutoDisplayDecision {
    const now = this.now()
    if (this.manualOverridePauseMs > 0 && now < this.manualOverrideUntil) {
      return {
        action: "hold-pending",
        reason: "manual-override-pause",
        remainingMs: this.manualOverrideUntil - now,
      }
    }

    const key = referenceKey(reference)
    if (this.duplicateCooldownMs > 0) {
      const prev = this.lastAutoShown.get(key)
      if (prev !== undefined) {
        const ageMs = now - prev
        if (ageMs < this.duplicateCooldownMs) {
          return { action: "suppress", reason: "duplicate-cooldown", ageMs }
        }
      }
    }

    this.lastAutoShown.delete(key)
    this.lastAutoShown.set(key, now)
    while (this.lastAutoShown.size > MAX_TRACKED_REFERENCES) {
      const oldest = this.lastAutoShown.keys().next().value
      if (oldest === undefined) break
      this.lastAutoShown.delete(oldest)
    }
    return { action: "show" }
  }
}
