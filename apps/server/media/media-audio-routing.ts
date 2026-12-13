import type { MediaAudioRoutingPayload } from "../../../packages/contracts"

/**
 * ARCHITECTURE.md section 160: who makes the sound of a video or song, and
 * whether transcription pauses while it plays.
 *
 * - byApp false (default, the behaviour before this section): every overlay
 *   copy plays the sound itself (the OBS browser source, the hall screen).
 * - byApp true: the dashboard plays it on an output device the operator picks
 *   (a jack or USB interface wired to a desk channel), and every overlay copy
 *   stays muted. The sound then reaches the stream once, through the desk.
 * - holdAsrDuringMedia true: no audio is sent to transcription while a
 *   video or song is audibly playing, so a sermon clip or a worship song is
 *   never read as the preacher (no false verse, no echo of the clip).
 */
export type MediaAudioRouting = MediaAudioRoutingPayload

export const DEFAULT_MEDIA_AUDIO_ROUTING: MediaAudioRouting = Object.freeze({ byApp: false, holdAsrDuringMedia: false })

export function isMediaAudioRouting(value: unknown): value is MediaAudioRouting {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  return Object.keys(record).length === 2 && typeof record.byApp === "boolean" && typeof record.holdAsrDuringMedia === "boolean"
}

export type HoldTransition = "start" | "end" | null

/**
 * Tracks whether transcription is on hold for media, and reports only the
 * edges, so the caller logs one line and flushes the open utterance once per
 * clip rather than on every audio frame.
 */
export class MediaAsrHold {
  private held = false

  /** Called once per audio frame. Returns "start"/"end" on an edge, otherwise null. */
  update(routing: MediaAudioRouting, mediaAudible: boolean): HoldTransition {
    const next = routing.holdAsrDuringMedia && mediaAudible
    if (next === this.held) return null
    this.held = next
    return next ? "start" : "end"
  }

  isHeld(): boolean {
    return this.held
  }
}
