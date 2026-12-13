import type { VerseReference } from "../../../packages/contracts"

/**
 * ARCHITECTURE.md section 164.1: an older reference never replaces a newer one
 * on its own.
 *
 * The owner's report: he says "Psaume 1, verset 1 … Psaume 1, verset 10"; the
 * screen shows 1:10, then about 15 s later 1:1 comes back by itself. A late or
 * repeated fragment ("… verset 1") re-heard after the screen has moved on (a
 * batch chunk's overlap, a slow final, the preacher's own self-correction
 * echoed by the room) resolves against the verse on screen and used to be shown
 * as if it were new.
 *
 * Rule: while a verse put on screen less than `windowMs` ago is showing, an
 * absolute reference that was already HEARD before that verse went up is not
 * shown automatically. It is offered to the operator instead (verse:pending),
 * so nothing is lost and one click shows it. Relative commands ("verset
 * suivant", "verset précédent") never pass through here: they are always new
 * intent. Pure, deterministic, bounded memory.
 */

export const DEFAULT_STALE_WINDOW_MS = 40_000
const MAX_TRACKED = 200

export type StaleReferenceDecision =
  | { readonly action: "show" }
  | { readonly action: "hold-pending"; readonly reason: "older-than-screen"; readonly heardMsBeforeScreen: number }

const keyOf = (ref: VerseReference): string => `${ref.book.toLowerCase()}|${ref.chapter}|${ref.verse}`

export class StaleReferenceGuard {
  private readonly heardAt = new Map<string, number>()
  private screen: { key: string; at: number } | null = null

  constructor(
    private readonly windowMs: number = DEFAULT_STALE_WINDOW_MS,
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * Records that a reference was heard (detected, resolved from a bare verse, or
   * merged away by the settle window). Only the first hearing in a window counts,
   * so hearing it again later does not make it "new".
   */
  noteHeard(ref: VerseReference): void {
    const at = this.now()
    const key = keyOf(ref)
    const prev = this.heardAt.get(key)
    if (prev !== undefined && at - prev <= this.windowMs) return
    this.heardAt.delete(key)
    this.heardAt.set(key, at)
    while (this.heardAt.size > MAX_TRACKED) {
      const oldest = this.heardAt.keys().next().value
      if (oldest === undefined) break
      this.heardAt.delete(oldest)
    }
  }

  /** Any verse put on screen, whatever asked for it (detection, operator, navigation). */
  noteShown(ref: VerseReference): void {
    this.screen = { key: keyOf(ref), at: this.now() }
  }

  /** The screen was cleared: nothing is on it to protect. */
  noteClear(): void {
    this.screen = null
  }

  /** Call BEFORE noteHeard for the same reference. */
  evaluate(ref: VerseReference): StaleReferenceDecision {
    if (this.windowMs <= 0 || !this.screen) return { action: "show" }
    const now = this.now()
    const key = keyOf(ref)
    if (key === this.screen.key) return { action: "show" }
    if (now - this.screen.at > this.windowMs) return { action: "show" }
    const heard = this.heardAt.get(key)
    if (heard === undefined || now - heard > this.windowMs) return { action: "show" }
    if (heard > this.screen.at) return { action: "show" }
    return { action: "hold-pending", reason: "older-than-screen", heardMsBeforeScreen: this.screen.at - heard }
  }
}
