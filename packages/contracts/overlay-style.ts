/**
 * ARCHITECTURE.md section 110: types and closed enum lists for the overlay
 * style system. Types only: no behaviour lives in contracts.
 */

/** Section 133 appends design families in order; this is the dashboard picker's closed-list order. */
export const OVERLAY_CARD_DESIGNS = [
  "classic",
  "banner",
  "minimal",
  "elegant",
  "glass",
  "ribbon",
  "cinema",
  "manuscript",
  "stained",
  "poster",
  "split",
  "bold",
  "halo",
  "signal",
  "folio",
] as const
export type OverlayCardDesign = (typeof OVERLAY_CARD_DESIGNS)[number]

/**
 * Section 133: how verse cards move. "cinematic" = each design's own
 * choreography (the default), "gentle" = a short plain fade, "cut" = no motion.
 * Mirrored by VerseMotion.TRANSITIONS in apps/overlay/public/verse-motion.js.
 */
export const OVERLAY_TRANSITIONS = ["cinematic", "gentle", "cut"] as const
export type OverlayTransition = (typeof OVERLAY_TRANSITIONS)[number]

export const OVERLAY_BRAND_FONTS = ["serif", "sans", "mono"] as const
export type OverlayBrandFont = (typeof OVERLAY_BRAND_FONTS)[number]

/**
 * Section 147: what plays BEHIND the verse card. "none" is the plain palette
 * gradient (the classic look), "nature" is the local video loop that the
 * ?background=nature URL parameter already offered — now operator-selectable —
 * and the "film-*" ids are real filmed loops (Pexels licence, credited in
 * THIRD_PARTY_NOTICES.md) played from local files beside nature-loop.mp4,
 * never from the network. Section 147.5: the five drawn CSS scenes that used
 * to sit between them were removed; a saved scene id now falls back to "none".
 */
export const OVERLAY_FILM_BACKGROUNDS = [
  "film-burning-bush",
  "film-light-rays",
  "film-misty-mountain",
  "film-starry-sky",
  "film-bokeh-lights",
  "film-dawn-mist",
  "film-calm-sea",
  "film-bread-wine",
  "film-pentecost-flames",
  "film-grapes",
  "film-shepherd",
  "film-wheat-harvest",
  "film-oil-lamp",
  "film-doves",
  "film-cross-sunset",
] as const
/**
 * Section 163: two automatic modes that pick one of the films above for each
 * verse shown. "auto-theme" plays the film that fits what the verse is about
 * (fire, repentance, peace, light...); "auto-random" plays a different film
 * for each verse. The overlay resolves them locally (verse-theme.js), with no
 * network and no model, and deterministically so every screen agrees.
 */
export const OVERLAY_AUTO_BACKGROUNDS = ["auto-theme", "auto-random"] as const
export const OVERLAY_BACKGROUNDS = ["none", "nature", ...OVERLAY_AUTO_BACKGROUNDS, ...OVERLAY_FILM_BACKGROUNDS] as const
export type OverlayBackground = (typeof OVERLAY_BACKGROUNDS)[number]
export type OverlayFilmBackground = (typeof OVERLAY_FILM_BACKGROUNDS)[number]
export type OverlayAutoBackground = (typeof OVERLAY_AUTO_BACKGROUNDS)[number]

/**
 * Section 147.4: how strongly a video background shows. `backgroundIntensity`
 * is the video's opacity over the palette gradient (lower = calmer, more
 * muted); `backgroundVeil` is how dark the readability veil over it is.
 */
export const BACKGROUND_INTENSITY = { min: 0.2, max: 1, default: 0.85 } as const
export const BACKGROUND_VEIL = { min: 0, max: 0.8, default: 0.3 } as const

export const OVERLAY_PALETTE_GROUPS = ["classic", "light", "liturgical", "bold", "high-contrast", "clear-text"] as const
export type OverlayPaletteGroup = (typeof OVERLAY_PALETTE_GROUPS)[number]

export const CUSTOM_PALETTE_ID = "custom"

/** The seven colour roles. All values are `#rrggbb` except `cardOpacity` (0-1). */
export interface OverlayColors {
  backdrop: string
  card: string
  cardOpacity: number
  text: string
  textSecondary: string
  accent: string
  border: string
}

/** Where and how a brand item sits. x/y are percent of the frame, the item centre. */
export interface OverlayPlacement {
  x: number
  y: number
  scale: number
  rotation: number
  opacity: number
}

export interface OverlayBrandName extends OverlayPlacement {
  visible: boolean
  text: string
  font: OverlayBrandFont
  /** px at 1080p */
  size: number
  weight: number
  /** `#rrggbb`; absent means the palette's text colour. */
  color?: string
  plate: boolean
}

export interface OverlayBrandLogo extends OverlayPlacement {
  visible: boolean
  /** 0 = no logo stored; every change bumps it so viewers cache-bust the image. */
  version: number
}

export interface OverlayStyleSettings {
  paletteId: string
  customColors?: OverlayColors
  card: OverlayCardDesign
  /** Section 133. Absent in settings stored before it existed: normalizes to "cinematic". */
  transition: OverlayTransition
  /** Section 147. Absent in settings stored before it existed: normalizes to "none" (the classic gradient). */
  background: OverlayBackground
  /** Section 147.4. Absent in older settings: normalizes to BACKGROUND_INTENSITY.default. */
  backgroundIntensity: number
  /** Section 147.4. Absent in older settings: normalizes to BACKGROUND_VEIL.default. */
  backgroundVeil: number
  brand: { name: OverlayBrandName; logo: OverlayBrandLogo }
}

/** What viewers receive on `overlay:style`: settings plus ordering and resolved colours. */
export interface OverlayStyle extends OverlayStyleSettings {
  revision: number
  colors: OverlayColors
}
