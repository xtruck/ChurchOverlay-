/**
 * ARCHITECTURE.md section 142.4 — Stability-Gated Live Cue Ledger.
 *
 * Inspired by Church Cap's word-timestamp-aware cue ledger:
 * - Sealed (final) transcript lines are appended immutably to a bounded history
 *   (MAX_SEALED_CUES = 200).
 * - Interim (partial) transcripts update a single mutable `liveTail` slot in
 *   place without rewriting sealed cues, eliminating caption flicker on phone
 *   `/live` screens.
 * - Optional stabilization: trims the last potentially unstable word of a
 *   rapidly changing partial if it has not been repeated across 2 consecutive
 *   updates, surfacing the stable prefix immediately.
 */

export const MAX_SEALED_CUES = 200

export type SealedCue = {
  readonly id: number
  readonly text: string
  readonly timestamp: number
}

export type CueLedgerSnapshot = {
  readonly sealed: readonly SealedCue[]
  readonly stablePartial: string
  readonly unstableTail: string
}

export class LiveCueLedger {
  private readonly sealed: SealedCue[] = []
  private nextId = 1
  private previousPartialWords: string[] = []
  private stablePartial = ""
  private unstableTail = ""

  pushPartial(rawText: string): CueLedgerSnapshot {
    const trimmed = rawText.trim()
    if (!trimmed) {
      this.previousPartialWords = []
      this.stablePartial = ""
      this.unstableTail = ""
      return this.getSnapshot()
    }
    const words = trimmed.split(/\s+/)
    // Words matching the previous partial prefix are stable; hold only the
    // trailing live edge (at most the last 2 words) as unstable until confirmed.
    let shared = 0
    while (
      shared < words.length &&
      shared < this.previousPartialWords.length &&
      (words[shared] as string).toLowerCase() === (this.previousPartialWords[shared] as string).toLowerCase()
    ) {
      shared++
    }
    const stableCount = Math.max(shared, Math.max(0, words.length - 1))
    this.stablePartial = words.slice(0, stableCount).join(" ")
    this.unstableTail = words.slice(stableCount).join(" ")
    this.previousPartialWords = words
    return this.getSnapshot()
  }

  pushFinal(rawText: string, timestamp: number = Date.now()): CueLedgerSnapshot {
    const text = rawText.trim()
    this.previousPartialWords = []
    this.stablePartial = ""
    this.unstableTail = ""
    if (text) {
      this.sealed.push({ id: this.nextId++, text, timestamp })
      if (this.sealed.length > MAX_SEALED_CUES) {
        this.sealed.splice(0, this.sealed.length - MAX_SEALED_CUES)
      }
    }
    return this.getSnapshot()
  }

  clear(): void {
    this.sealed.length = 0
    this.previousPartialWords = []
    this.stablePartial = ""
    this.unstableTail = ""
  }

  getSnapshot(): CueLedgerSnapshot {
    return {
      sealed: [...this.sealed],
      stablePartial: this.stablePartial,
      unstableTail: this.unstableTail,
    }
  }
}
