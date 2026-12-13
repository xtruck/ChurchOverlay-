export type MediaCueKind = "image" | "video" | "audio"

export type MediaCue = {
  readonly kind: MediaCueKind
  readonly id: string
  /** Also the voice-trigger phrase (ARCHITECTURE.md section 60.3) — operator-assigned at import time, unique. */
  readonly title: string
  /** Optional server-owned auto-clear duration for this cue. */
  readonly autoClearMs?: number | null
}

export type MediaPlaybackState = {
  readonly state: "playing" | "paused"
  readonly positionMs: number
  /** Server clock reading when positionMs was true — see ARCHITECTURE.md section 60.5's sync model. */
  readonly asOfServerTime: number
}

export type MediaShowPayload = {
  readonly cue: MediaCue
  /** Present only for kind "video"/"audio"; omitted for "image", which has no playback concept. */
  readonly playback?: MediaPlaybackState
  /**
   * Section 152: true when the dashboard itself plays this cue's sound toward
   * the mixing desk. Every overlay copy (OBS browser source, hall screen) then
   * keeps its media muted. Absent means false: overlays play the sound, as before.
   */
  readonly audioByApp?: boolean
}

/**
 * media:audio-routing (operator-only command, section 152): who plays media
 * sound, and whether transcription pauses while a video or song is audible.
 */
export type MediaAudioRoutingPayload = {
  readonly byApp: boolean
  readonly holdAsrDuringMedia: boolean
}

/**
 * Payload for the "poster:show" WS event (ARCHITECTURE.md section 67.3).
 * `cue.kind` is always "image" — enforced at the AppCore layer when
 * `poster:set` is handled, not re-typed here.
 */
export type PosterShowPayload = {
  readonly cue: MediaCue
}

/**
 * poster:set-duration's payload (ARCHITECTURE.md section 82.2) — operator-
 * configurable, off (manual-clear-only) by default. `null` means "no
 * auto-clear," matching this codebase's established optional-capability,
 * off-by-default convention rather than inventing a sentinel number.
 */
export type PosterSetDurationPayload = {
  readonly durationMs: number | null
}

export type MediaSetDurationPayload = {
  readonly mediaCueId: string
  readonly durationMs: number | null
}
