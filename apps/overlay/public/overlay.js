// Plain browser JS, no build step — this page is served as-is by
// StaticServer, not compiled from apps/overlay/src/. It is a real,
// functional overlay client, not a mockup: it speaks the same
// WsMessage protocol (packages/contracts/ws.ts) the real app uses.
//
// The viewer token travels in the URL (?token=...) — the only workable
// option for this page, since it must also be loadable as a plain URL by
// OBS's Browser Source, which has no IPC/contextBridge available the way
// the Electron dashboard renderer does. See ARCHITECTURE.md section 26's
// reasoning: what that section actually forbids is putting the token in
// the *WebSocket handshake* URL — which this does NOT do (the token is
// sent correctly via Sec-WebSocket-Protocol, below, exactly as required).
(function () {
  const params = new URLSearchParams(window.location.search)
  const natureBackgroundVideo = document.getElementById("nature-background-video")
  const natureBackgroundRequested = params.get("background") === "nature"
  // ARCHITECTURE.md section 141.3: solid opaque black background for hall projectors / dedicated PCs.
  if (params.get("bg") === "black" || params.get("fond") === "noir") {
    document.documentElement.classList.add("bg-black")
  }
  const isGalleryPreview = new URLSearchParams(window.location.hash.slice(1)).get("token") === "gallery"
  // The token is in the URL fragment (#token=..., never sent to a server); ?token= is the older form.
  const token = new URLSearchParams(window.location.hash.slice(1)).get("token") || params.get("token")
  const wsPort = params.get("wsPort") || window.location.port

  const statusEl = document.getElementById("status")
  const brandNameEl = document.getElementById("brand-name")
  const brandLogoEl = document.getElementById("brand-logo")
  const posterLayerEl = document.getElementById("poster-layer")
  const posterImageEl = document.getElementById("poster-image")
  const verseEl = document.getElementById("verse")
  const verseCardEl = document.getElementById("verse-card")
  const textEl = document.getElementById("verse-text")
  const secondaryTextEl = document.getElementById("verse-secondary-text")
  const refEl = document.getElementById("verse-reference")
  const mediaLayerEl = document.getElementById("media-layer")
  const mediaImageEl = document.getElementById("media-image")
  const mediaVideoEl = document.getElementById("media-video")
  const mediaAudioEl = document.getElementById("media-audio")
  // Embedded previews (dashboard live view, design editor) load this same page
  // as a second copy beside the real output. Only the real output may make
  // sound, or every video/song is heard twice (echo).
  const previewMuted = params.get("muted") === "1" || params.get("designPreview") === "1"
  mediaVideoEl.muted = previewMuted
  mediaAudioEl.muted = previewMuted
  const announcementEl = document.getElementById("announcement")
  const announcementTitleEl = document.getElementById("announcement-title")
  const announcementBodyEl = document.getElementById("announcement-body")
  const definitionEl = document.getElementById("definition")
  const definitionTermEl = document.getElementById("definition-term")
  const definitionBodyEl = document.getElementById("definition-body")
  const canvasLayerEl = document.getElementById("canvas-layer")
  const outlineLayerEl = document.getElementById("outline-layer")
  const outlineBadgeEl = document.getElementById("outline-badge")
  const outlineTitleEl = document.getElementById("outline-title")
  const outlineTextEl = document.getElementById("outline-text")

  // The connection pill is a diagnostic, not content: it used to stay on
  // the congregation screen (and in the stream) for the whole service.
  // It starts hidden (index.html), is hidden the moment the socket is
  // connected, and appears only when a problem outlasts a short grace period
  // — so a normal page load or a sub-second reconnect never puts diagnostic
  // chrome on the stream. `immediate` is for states no retry will fix
  // (missing token), which should be visible straight away.
  const STATUS_GRACE_MS = 1500
  let statusShowTimer = null
  function setStatus(text, healthy, immediate) {
    statusEl.textContent = text
    clearTimeout(statusShowTimer)
    if (healthy) {
      statusEl.classList.add("status-hidden")
      return
    }
    if (immediate) {
      statusEl.classList.remove("status-hidden")
      return
    }
    if (statusEl.classList.contains("status-hidden")) {
      statusShowTimer = setTimeout(() => statusEl.classList.remove("status-hidden"), STATUS_GRACE_MS)
    }
  }

  // Bounded, backoff-aware reconnect (ARCHITECTURE.md section 48, AGENTS.md
  // section 37 — "infinite retry loops" specifically forbidden). This is a
  // live, always-on broadcast overlay, so it must keep trying indefinitely
  // rather than give up after N attempts — "bounded" here means the DELAY
  // is capped and grows via backoff, not that reconnection ever stops.
  // Duplicated (not shared) with dashboard.js's identical copy — same
  // no-build-step reasoning as float32ToInt16 elsewhere in this codebase.
  const BASE_RECONNECT_DELAY_MS = 1000
  const MAX_RECONNECT_DELAY_MS = 30000
  let reconnectAttempts = 0

  function nextReconnectDelay() {
    const delay = Math.min(BASE_RECONNECT_DELAY_MS * 2 ** reconnectAttempts, MAX_RECONNECT_DELAY_MS)
    reconnectAttempts += 1
    return delay
  }

  function capitalize(book) {
    return book.replace(/\b\w/g, (c) => c.toUpperCase())
  }

  // ARCHITECTURE.md section 72: canonical (English) book id -> proper
  // French display name, WITH accents/capitalization restored for display
  // — deliberately separate from RegexDetector's FRENCH_BOOK_ALIASES
  // (apps/server/detector/regex-detector.ts), which strips accents for
  // robust *matching* and can't be reused as-is for display. Duplicated
  // here rather than sent over the wire: this is static, non-secret
  // reference data, the same "duplicated, not shared, no build step"
  // precedent as float32ToInt16/reconnect-backoff elsewhere in this file.
  const FRENCH_BOOK_NAMES = {
    genesis: "Genèse", exodus: "Exode", leviticus: "Lévitique", numbers: "Nombres",
    deuteronomy: "Deutéronome", joshua: "Josué", judges: "Juges", ruth: "Ruth",
    "1 samuel": "1 Samuel", "2 samuel": "2 Samuel", "1 kings": "1 Rois", "2 kings": "2 Rois",
    "1 chronicles": "1 Chroniques", "2 chronicles": "2 Chroniques", ezra: "Esdras",
    nehemiah: "Néhémie", esther: "Esther", job: "Job", psalm: "Psaumes",
    proverbs: "Proverbes", ecclesiastes: "Ecclésiaste", "song of solomon": "Cantique des Cantiques",
    isaiah: "Ésaïe", jeremiah: "Jérémie", lamentations: "Lamentations", ezekiel: "Ézéchiel",
    daniel: "Daniel", hosea: "Osée", joel: "Joël", amos: "Amos", obadiah: "Abdias",
    jonah: "Jonas", micah: "Michée", nahum: "Nahum", habakkuk: "Habacuc",
    zephaniah: "Sophonie", haggai: "Aggée", zechariah: "Zacharie", malachi: "Malachie",
    matthew: "Matthieu", mark: "Marc", luke: "Luc", john: "Jean", acts: "Actes",
    romans: "Romains", "1 corinthians": "1 Corinthiens", "2 corinthians": "2 Corinthiens",
    galatians: "Galates", ephesians: "Éphésiens", philippians: "Philippiens",
    colossians: "Colossiens", "1 thessalonians": "1 Thessaloniciens",
    "2 thessalonians": "2 Thessaloniciens", "1 timothy": "1 Timothée", "2 timothy": "2 Timothée",
    titus: "Tite", philemon: "Philémon", hebrews: "Hébreux", james: "Jacques",
    "1 peter": "1 Pierre", "2 peter": "2 Pierre", "1 john": "1 Jean", "2 john": "2 Jean",
    "3 john": "3 Jean", jude: "Jude", revelation: "Apocalypse",
  }

  // French-only display used to show the ENGLISH book name ("John 3:16")
  // under a French verse. The verse's own translation id says which
  // language the congregation is reading — Louis Segond 1910 is "ls1910".
  // ARCHITECTURE.md section 107: "darby" (J.N. Darby, French, public
  // domain) added alongside the existing Louis Segond aliases — both name
  // a French-language translation, so both should render French book names.
  const FRENCH_TRANSLATIONS = new Set(["ls1910", "lsg", "segond", "darby"])
  function languageOf(translation) {
    return FRENCH_TRANSLATIONS.has(String(translation || "").toLowerCase()) ? "fr" : "en"
  }

  // Section 152: a verse read inside an announced range labels the whole
  // span ("Psaume 23:1-6") while its text shows the verse itself, numbered.
  function labelReference(payload) {
    const r = payload && payload.readingRange
    if (r && Number.isInteger(r.start) && Number.isInteger(r.end) && r.end > r.start) {
      return { reference: Object.assign({}, payload.reference, { verse: r.start }), verseEnd: r.end }
    }
    return { reference: payload.reference, verseEnd: payload.verseEnd }
  }

  // Innovation pass (ARCHITECTURE.md section 145): a detected verse RANGE shows as one
  // joined verse whose reference is the range's START; `verseEnd` on the payload turns
  // the reference line into "Book C:V-E" ("Jean 3:16-18"). Additive: a payload without
  // verseEnd renders exactly as before.
  function referenceText(ref, language, verseEnd) {
    const name = language === "fr" ? FRENCH_BOOK_NAMES[ref.book] || capitalize(ref.book) : capitalize(ref.book)
    return name + " " + ref.chapter + ":" + ref.verse + (typeof verseEnd === "number" && verseEnd > ref.verse ? "-" + verseEnd : "")
  }

  // ARCHITECTURE.md section 72: a viewer confirmed both languages must be
  // visible in bilingual mode, not just the verse text — "I say Jean, it shows
  // John" read as a bug. The reference line is therefore built from one part
  // per language, in the same order as the verse blocks (the primary language
  // first, French in practice), each part tagged with its own language so it
  // follows the same typographic rule as the verse text: English italic,
  // French upright. Two identical parts (two French translations) show once.
  function referenceParts(verse, primaryLanguage) {
    const label = labelReference(verse)
    const parts = [{ text: referenceText(label.reference, primaryLanguage, label.verseEnd), language: primaryLanguage }]
    if (verse.secondary) {
      const language = languageOf(verse.secondary.translation)
      const text = referenceText(label.reference, language, label.verseEnd)
      if (text !== parts[0].text) parts.push({ text, language })
    }
    return parts
  }

  // The reference line is written with text nodes and spans only (never innerHTML).
  function renderReference(parts) {
    refEl.textContent = ""
    parts.forEach((part, i) => {
      if (i > 0) refEl.appendChild(document.createTextNode(" \u00b7 "))
      const span = document.createElement("span")
      span.className = "vc-ref-part"
      span.lang = part.language
      span.dataset.language = part.language
      span.textContent = part.text
      refEl.appendChild(span)
    })
  }

  // Auto-fit: the verse must fill the frame as widely as it can (it is read from
  // the back of a church) without ever running off it or being clipped, for one
  // short verse and for a long multi-verse passage alike. measureFit() picks the
  // LARGEST font size at which the whole card (primary text, secondary text and
  // reference, plus the design's own padding and chrome) fits a target box that
  // is a fraction of the frame (VerseMotion.fitLimits: ~95% x 92% fullscreen,
  // full-width x 50% lower-third). It is a binary search over the size, probing
  // the live layout in one synchronous pass: no paint happens between probes,
  // so nothing flickers, and ~9 probes replace the old pixel-by-pixel descent.
  // It re-runs on text change (present()), resize, a layout or style change, and
  // after web fonts load (their metrics differ from the fallback face).
  //
  // Bilingual mode (ARCHITECTURE.md section 63.4): both blocks use the SAME
  // font size (SECONDARY_FONT_RATIO = 1; italic, not size, tells the languages
  // apart) and are measured together as one card.
  //
  // ARCHITECTURE.md section 82 / 133: the box and the size range depend on the
  // layout and the card design (the cinema letterbox takes frame height).
  // They come from the pure VerseMotion.fitLimits() and largestFit(), which
  // are unit tested.
  const Motion = window.VerseMotion
  // The second language is the same size as the first (italic tells them apart):
  // a smaller English block was unreadable from the back of the room.
  const SECONDARY_FONT_RATIO = 1
  const MIN_SECONDARY_FONT_PX = 10

  // Section 147: the background comes from THREE places, most specific wins:
  // the design gallery's override, the operator's `overlay:style` choice, and
  // the legacy ?background=nature URL parameter (kept so existing OBS browser
  // sources keep working). One resolver drives the video layer (nature and the
  // filmed "film-*" loops; section 147.5 removed the drawn CSS scenes). The list mirrors the
  // contract's closed OVERLAY_BACKGROUNDS enum (duplicated here — no build
  // step, same precedent as CARD_DESIGNS).
  const BACKGROUNDS = ["none", "nature", "auto-theme", "auto-random", "film-burning-bush", "film-light-rays", "film-misty-mountain", "film-starry-sky", "film-bokeh-lights", "film-dawn-mist", "film-calm-sea", "film-bread-wine", "film-pentecost-flames", "film-grapes", "film-shepherd", "film-wheat-harvest", "film-oil-lamp", "film-doves", "film-cross-sunset"]
  const isVideoBackground = (id) => id === "nature" || id.indexOf("film-") === 0
  // Every video is a LOCAL file beside the page: the id comes from the closed
  // list above, so it can never point anywhere else.
  const videoFile = (id) => (id === "nature" ? "backgrounds/nature-loop.mp4" : "backgrounds/" + id + ".mp4")
  let styleBackground = "none"
  let galleryBackground = null // any valid id while the design gallery previews one
  // Section 163: "auto-theme" and "auto-random" are resolved to one film for
  // the verse on screen (verse-theme.js, local and deterministic). Before any
  // verse, and when the helper is missing, a calm neutral film plays.
  let autoVerse = null
  const isAutoBackground = (id) => id === "auto-theme" || id === "auto-random"
  function resolveAuto(id) {
    if (!isAutoBackground(id)) return id
    const themer = window.ChurchOverlayVerseTheme
    if (!autoVerse || !themer || typeof themer.pickFilm !== "function") return "film-light-rays"
    const film = themer.pickFilm(id, autoVerse)
    return BACKGROUNDS.includes(film) && !isAutoBackground(film) ? film : "film-light-rays"
  }
  function effectiveBackground() {
    if (galleryBackground) return resolveAuto(galleryBackground)
    if (styleBackground !== "none") return resolveAuto(styleBackground)
    if (natureBackgroundRequested) return "nature"
    return "none"
  }
  function noteVerseForBackground(verse) {
    autoVerse = verse
    const chosen = galleryBackground || styleBackground
    if (isAutoBackground(chosen)) syncBackgrounds()
  }

  function unloadVideo() {
    natureBackgroundVideo.pause()
    natureBackgroundVideo.removeAttribute("src")
    natureBackgroundVideo.removeAttribute("poster")
    delete natureBackgroundVideo.dataset.localSource
    natureBackgroundVideo.load()
  }
  function isLocal(url) {
    return url.protocol === window.location.protocol && (url.protocol === "file:" || url.origin === window.location.origin)
  }

  function syncBackgrounds() {
    const root = document.documentElement
    const bg = effectiveBackground()
    const video = isVideoBackground(bg)
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches
    // "nature-background" is the VIDEO layer's switch (it predates the films):
    // it shows the backdrop, the lighter veil and the no-blur card rules.
    root.classList.toggle("nature-background", video)
    if (natureBackgroundVideo.dataset.localSource === bg && !reducedMotion) return
    root.classList.remove("nature-video-ready", "film-still", "nature-background-fallback")
    if (!video) { unloadVideo(); return }
    if (reducedMotion) {
      unloadVideo()
      if (bg === "nature") { root.classList.add("nature-background-fallback"); return }
      // A film freezes into its own still frame (a poster, no decoding at all).
      const still = new URL("backgrounds/" + bg + ".jpg", document.baseURI)
      if (!isLocal(still)) { root.classList.add("nature-background-fallback"); return }
      natureBackgroundVideo.setAttribute("poster", still.href)
      root.classList.add("film-still", "nature-video-ready")
      return
    }
    const source = bg === "nature" && typeof window.__galleryNatureVideoSrc === "string"
      ? window.__galleryNatureVideoSrc
      : videoFile(bg)
    const url = new URL(source, document.baseURI)
    if (!isLocal(url)) {
      unloadVideo()
      root.classList.add("nature-background-fallback")
      return
    }
    natureBackgroundVideo.removeAttribute("poster")
    natureBackgroundVideo.dataset.localSource = bg
    natureBackgroundVideo.src = url.href
    natureBackgroundVideo.load()
    // A late event from the PREVIOUS file must not mark the new one.
    const current = () => natureBackgroundVideo.dataset.localSource === bg && effectiveBackground() === bg
    natureBackgroundVideo.addEventListener("playing", () => {
      if (!current()) return
      root.classList.add("nature-video-ready")
      root.classList.remove("nature-background-fallback")
    }, { once: true })
    natureBackgroundVideo.addEventListener("error", () => {
      if (!current()) return
      root.classList.remove("nature-video-ready")
      root.classList.add("nature-background-fallback")
    }, { once: true })
    const playback = natureBackgroundVideo.play()
    if (playback && typeof playback.catch === "function") {
      playback.catch(() => { if (current()) root.classList.add("nature-background-fallback") })
    }
  }
  if (isGalleryPreview) {
    // The design gallery previews any single background over its sample verse.
    window.__setGalleryBackground = (id) => {
      galleryBackground = typeof id === "string" && BACKGROUNDS.includes(id) && id !== "none" ? id : null
      syncBackgrounds()
    }
    // Older gallery builds only knew the nature toggle.
    window.__setGalleryNatureBackground = (enabled) => {
      window.__setGalleryBackground(enabled === true ? "nature" : null)
    }
  }
  const natureMotionPreference = window.matchMedia("(prefers-reduced-motion: reduce)")
  if (natureMotionPreference.addEventListener) natureMotionPreference.addEventListener("change", syncBackgrounds)
  syncBackgrounds()

  function clearVerseSizing() {
    textEl.style.fontSize = ""
    secondaryTextEl.style.fontSize = ""
    verseCardEl.style.removeProperty("--fit-scale")
    delete verseCardEl.dataset.fitLimited
  }

  function setFontSize(fontSize) {
    textEl.style.fontSize = fontSize + "px"
    // Designs that size ornaments from the verse type (poster's quote mark) read this.
    verseCardEl.style.setProperty("--vc-font", fontSize + "px")
    if (secondaryTextEl.classList.contains("visible")) {
      secondaryTextEl.style.fontSize = Math.max(MIN_SECONDARY_FONT_PX, fontSize * SECONDARY_FONT_RATIO) + "px"
    }
  }

  // The measuring half of the auto-fit. Runs only while no reveal animation is
  // in flight: transformed words would inflate the card's scroll size. Measure
  // text, not the card itself: decorative pseudo-elements (for example the
  // halo's outer glow) may intentionally extend beyond the full-width band.
  function contentScrollWidth() {
    return Math.max(
      textEl.scrollWidth,
      secondaryTextEl.classList.contains("visible") ? secondaryTextEl.scrollWidth : 0,
      refEl.scrollWidth,
    )
  }

  // Height the card needs for its content: the bottom of the last in-flow
  // child plus the card's own bottom padding and border. Not card.scrollHeight:
  // a design's decorative glow (an absolutely positioned ::before that extends
  // past the card, clipped by its overflow: hidden) inflates scrollHeight and
  // made those designs pick needlessly small type.
  const FIT_CHILDREN = [textEl, secondaryTextEl, document.getElementById("verse-ornament"), document.getElementById("verse-ref-row")]
  function cardContentHeight() {
    let bottom = 0
    for (const el of FIT_CHILDREN) {
      if (el && el.offsetParent) bottom = Math.max(bottom, el.offsetTop + el.offsetHeight)
    }
    const cs = getComputedStyle(verseCardEl)
    return bottom + parseFloat(cs.paddingBottom) + parseFloat(cs.borderBottomWidth)
  }

  function measureFit() {
    const limits = Motion.fitLimits(verseEl.classList.contains("fullscreen"), currentCard, { height: window.innerHeight })
    const maxWidth = window.innerWidth * limits.maxWidthFraction
    const maxHeight = window.innerHeight * limits.maxHeightFraction
    clearVerseSizing()
    const fits = (px) => {
      setFontSize(px)
      return contentScrollWidth() <= maxWidth + 0.5 && cardContentHeight() <= maxHeight + 0.5
    }
    let fontSize = Motion.largestFit(limits.minFontPx, limits.maxFontPx, fits)
    // Wrapping is not perfectly monotone in the size (balanced lines, the
    // design's own paddings): confirm the pick and step down a few pixels if a
    // quirk of the search left it just over the box. Bounded.
    for (let guard = 0; guard < 48 && fontSize > limits.minFontPx && !fits(fontSize); guard++) fontSize -= 1
    setFontSize(fontSize)

    // Extremely long bilingual passages can still exceed the box at the
    // legibility floor. Scale the complete card as a last resort rather than
    // clipping or allowing it to escape the screen.
    const overflowWidth = contentScrollWidth() / maxWidth
    const overflowHeight = cardContentHeight() / maxHeight
    const scale = Math.min(1, 1 / Math.max(overflowWidth, overflowHeight))
    if (fontSize <= limits.minFontPx) verseCardEl.dataset.fitLimited = "true"
    else delete verseCardEl.dataset.fitLimited
    // Sub-pixel rounding noise (a 0.9996 ratio) is not an overflow: it would only blur the type.
    if (scale < 0.995) verseCardEl.style.setProperty("--fit-scale", String(scale))
  }
  let refitAfterSettle = false
  function fitVerseText() {
    if (!verseEl.classList.contains("visible")) return
    if (motionPhase !== "idle") {
      refitAfterSettle = true
      return
    }
    measureFit()
  }

  // ---------------------------------------------------------------------
  // ARCHITECTURE.md section 133: verse card choreography. A small explicit
  // state machine (AGENTS.md section 48) over #verse's classes:
  //   idle -> entering -> idle                      (enter / fade / resync)
  //   idle -> swap-out -> swap-in -> idle           (verse replaces verse)
  // A verse:show during swap-out only replaces the pending verse (latest
  // wins); a clear cancels everything. Every timer is checked against the
  // phase it was started for, so a stale timer can never resurrect a verse.
  // ---------------------------------------------------------------------
  const MOTION_CLASSES = ["vc-enter", "vc-swap-out", "vc-swap-in", "vc-fade", "vc-fade-out", "vc-cut", "vc-dense"]
  const GENTLE_OUT_MS = 180
  const FADE_SETTLE_MS = 320
  const reducedMotionQuery = window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : null
  let motionPhase = "idle"
  let motionTimer = 0
  let pendingVerse = null
  let currentCard = "classic"
  let currentTransition = "cinematic"
  // When the current socket opened (performance.now()); see LATE_JOIN_WINDOW_MS.
  let connectedAt = -Infinity
  let wordEls = []

  function resetMotion() {
    clearTimeout(motionTimer)
    motionTimer = 0
    pendingVerse = null
    motionPhase = "idle"
    verseEl.classList.remove(...MOTION_CLASSES)
  }

  // Verse text is written ONLY through textContent / text nodes, one span per
  // reveal unit (AGENTS.md section 20, SECURITY.md: never innerHTML).
  // ARCHITECTURE.md section 141.2: optional `highlight` emphasizes matching
  // words via CSS class only — never injects or alters verse text.
  function renderWords(el, text, withDropCap, highlight) {
    el.textContent = ""
    const units = Motion.splitRevealUnits(text)
    const cap = withDropCap && units.length ? Motion.splitDropCap(units[0]) : null
    const hl = typeof highlight === "string" ? highlight.trim() : ""
    const hlStart = hl.length > 0 ? text.toLowerCase().indexOf(hl.toLowerCase()) : -1
    const hlEnd = hlStart >= 0 ? hlStart + hl.length : -1
    let cursor = 0
    const frag = document.createDocumentFragment()
    if (cap) {
      // Decorative copy of the initial for the manuscript design (hidden by
      // CSS elsewhere); the real letter stays in the text as .vc-capsrc.
      const drop = document.createElement("span")
      drop.className = "vc-dropcap"
      drop.setAttribute("aria-hidden", "true")
      drop.textContent = cap.cap
      frag.appendChild(drop)
    }
    units.forEach((unit, i) => {
      if (i > 0) frag.appendChild(document.createTextNode(" "))
      const foundAt = text.indexOf(unit, cursor)
      const unitStart = foundAt >= 0 ? foundAt : cursor
      const unitEnd = unitStart + unit.length
      cursor = unitEnd
      const isHighlighted = hlStart >= 0 && unitEnd > hlStart && unitStart < hlEnd
      const w = document.createElement("span")
      w.className = isHighlighted ? "vc-w vc-hl" : "vc-w"
      if (i === 0 && cap) {
        const src = document.createElement("span")
        src.className = "vc-capsrc"
        src.textContent = cap.cap
        w.appendChild(src)
        if (cap.rest) w.appendChild(document.createTextNode(cap.rest))
      } else {
        w.textContent = unit
      }
      frag.appendChild(w)
    })
    el.appendChild(frag)
    return Array.from(el.querySelectorAll(".vc-w"))
  }

  function renderVerseContent(verse) {
    // The page is declared English; say so when the verse is French (screen
    // readers, hyphenation). The language drives the typography too: CSS keys
    // the English italic off data-language, never off primary/secondary.
    // A bilingual payload whose primary carries no translation id is the
    // French-primary pair (section 63.4).
    const primaryLanguage = verse.secondary && !verse.translation ? "fr" : languageOf(verse.translation)
    textEl.lang = primaryLanguage
    textEl.dataset.language = primaryLanguage
    verseEl.classList.toggle("bilingual", Boolean(verse.secondary))
    wordEls = renderWords(textEl, String(verse.text), true, verse.highlight)
    renderReference(referenceParts(verse, primaryLanguage))

    if (verse.secondary) {
      const secondaryLanguage = languageOf(verse.secondary.translation)
      secondaryTextEl.lang = secondaryLanguage
      secondaryTextEl.dataset.language = secondaryLanguage
      // Same word-by-word reveal as the primary block, continuing after it.
      wordEls = wordEls.concat(renderWords(secondaryTextEl, String(verse.secondary.text), false))
      secondaryTextEl.classList.add("visible")
    } else {
      secondaryTextEl.classList.remove("visible")
      secondaryTextEl.removeAttribute("data-language")
      secondaryTextEl.removeAttribute("lang")
      secondaryTextEl.textContent = ""
    }
  }

  function lineIndexes() {
    return Motion.groupLines(wordEls.map((w) => w.offsetTop))
  }

  // Measures the settled layout, then hands every word its start delay.
  function applyRevealPlan(swap) {
    let lines = lineIndexes()
    // A one-line verse gets a raised initial instead of a two-line drop cap.
    const single = lines.length > 0 && lines[lines.length - 1] === 0
    if (single !== verseCardEl.classList.contains("vc-single")) {
      verseCardEl.classList.toggle("vc-single", single)
      measureFit()
      lines = lineIndexes()
    }
    const plan = Motion.revealPlan(lines, currentCard, { swap })
    wordEls.forEach((w, i) => w.style.setProperty("--d", String(plan.delays[i])))
    verseEl.style.setProperty("--vc-word-dur", String(plan.wordDur))
    verseEl.style.setProperty("--vc-ref-dur", String(plan.refDur))
    verseEl.style.setProperty("--vc-sec-delay", String(plan.secondaryDelay))
    verseEl.style.setProperty("--vc-ref-delay", String(plan.refDelay))
    verseEl.classList.toggle("vc-dense", plan.dense)
    return plan
  }

  function settle() {
    motionTimer = 0
    verseEl.classList.remove("vc-enter", "vc-swap-in", "vc-fade", "vc-dense")
    motionPhase = "idle"
    if (refitAfterSettle) {
      refitAfterSettle = false
      measureFit()
    }
  }

  // Shows `verse` now, with the choreography `kind` (see pickVerseTransition).
  function present(verse, kind) {
    resetMotion()
    verseCardEl.classList.remove("vc-single")
    renderVerseContent(verse)
    // Classes that change the CONTAINER's transition must be in place before
    // it becomes visible, or the default transition would already be running.
    if (kind === "cut") verseEl.classList.add("vc-cut")
    else if (kind !== "enter" && kind !== "swap-in") verseEl.classList.add("vc-fade")
    verseEl.classList.add("visible")
    measureFit()
    if (kind === "cut") return
    if (kind === "enter" || kind === "swap-in") {
      const plan = applyRevealPlan(kind === "swap-in")
      // measureFit()/applyRevealPlan() forced a style flush, so re-adding
      // the class restarts every keyframe even on the same elements.
      verseEl.classList.add(kind === "enter" ? "vc-enter" : "vc-swap-in")
      motionPhase = "entering"
      motionTimer = setTimeout(settle, plan.settleMs)
      return
    }
    motionPhase = "entering"
    motionTimer = setTimeout(settle, FADE_SETTLE_MS)
  }

  function startSwapOut(verse, gentle) {
    resetMotion()
    pendingVerse = verse
    const outMs = gentle ? GENTLE_OUT_MS : Motion.swapOutMs(currentCard)
    verseEl.style.setProperty("--vc-out-dur", String(outMs))
    void verseEl.offsetWidth
    verseEl.classList.add(gentle ? "vc-fade-out" : "vc-swap-out")
    motionPhase = "swap-out"
    motionTimer = setTimeout(() => {
      if (motionPhase !== "swap-out" || !pendingVerse) return
      const next = pendingVerse
      present(next, gentle ? "fade-swap" : "swap-in")
    }, outMs)
  }

  function chooseTransition(wasVisible) {
    return Motion.pickVerseTransition({
      wasVisible,
      msSinceConnect: performance.now() - connectedAt,
      reducedMotion: !!(reducedMotionQuery && reducedMotionQuery.matches),
      motion: currentTransition,
    })
  }

  function showVerse(verse) {
    if (motionPhase === "swap-out") {
      // The outgoing half is already running: the newest verse simply takes the slot.
      pendingVerse = verse
      return
    }
    const kind = chooseTransition(verseEl.classList.contains("visible"))
    if (kind === "swap" || kind === "fade-swap") startSwapOut(verse, kind === "fade-swap")
    else present(verse, kind)
  }

  function clearVerse() {
    resetMotion()
    if (currentTransition === "cut") verseEl.classList.add("vc-cut")
    verseEl.classList.remove("visible")
  }

  // ARCHITECTURE.md section 82 — "fullscreen" is the confirmed default
  // (matches the CSS's own unprefixed #verse rules being the lower-third
  // base and .fullscreen being the override... but the class itself
  // starts ABSENT until the server's own layout:update arrives, so a
  // brand-new connection defaults to fullscreen here too, before the
  // first real message even lands, keeping the very first render correct
  // rather than lower-third-then-flip).
  verseEl.classList.add("fullscreen")

  function setVerseLayout(layout) {
    verseEl.classList.toggle("fullscreen", layout === "fullscreen")
    if (verseEl.classList.contains("visible")) requestAnimationFrame(() => fitVerseText())
  }

  // ARCHITECTURE.md section 110: the whole look (palette, card design, church
  // name and logo) arrives as ONE server-validated `overlay:style` event, sent
  // on connect and on every operator edit. This page only ever READS it
  // (section 20: the overlay is a viewer, never a control client) and writes
  // it into CSS custom properties / textContent, never innerHTML.
  // branding:update is still received for older servers but no longer drives
  // anything visual: organization name and accent now live in the style.
  // Every non-classic design (classic is the class-less default look).
  // Section 133 added the cinematic set; its follow-up adds halo, signal and folio.
  const CARD_DESIGNS = ["banner", "minimal", "elegant", "glass", "ribbon", "cinema", "manuscript", "stained", "poster", "split", "bold", "halo", "signal", "folio"]
  const CARD_CLASSES = CARD_DESIGNS.map((d) => "tpl-" + d)
  const BRAND_FONTS = {
    serif: '"Instrument Serif", Georgia, "Times New Roman", serif',
    sans: '"Instrument Sans", -apple-system, "Segoe UI", system-ui, sans-serif',
    mono: '"JetBrains Mono", "SF Mono", Consolas, monospace',
  }
  const HEX = /^#[0-9a-fA-F]{6}$/
  // Revisions order updates (section 22). Reset on every (re)connect so a
  // restarted server, whose counter starts again, never looks "stale".
  let lastStyleRevision = -1

  function rgbTriple(hex) {
    return parseInt(hex.slice(1, 3), 16) + ", " + parseInt(hex.slice(3, 5), 16) + ", " + parseInt(hex.slice(5, 7), 16)
  }
  // 40% toward black: the bottom of the fullscreen backdrop gradient.
  function darken(hex) {
    const part = (i) => Math.round(parseInt(hex.slice(i, i + 2), 16) * 0.6).toString(16).padStart(2, "0")
    return "#" + part(1) + part(3) + part(5)
  }
  function isDark(hex) {
    const lum = (0.2126 * parseInt(hex.slice(1, 3), 16) + 0.7152 * parseInt(hex.slice(3, 5), 16) + 0.0722 * parseInt(hex.slice(5, 7), 16)) / 255
    return lum < 0.45
  }
  function setVar(name, value) {
    document.documentElement.style.setProperty(name, value)
  }
  function placeBrandItem(el, item) {
    el.style.left = item.x + "%"
    el.style.top = item.y + "%"
    el.style.opacity = String(item.opacity)
    el.style.transform = "translate(-50%, -50%) rotate(" + item.rotation + "deg) scale(" + item.scale + ")"
  }

  function applyOverlayStyle(style) {
    if (!style || typeof style.revision !== "number" || style.revision <= lastStyleRevision) return
    const c = style.colors
    if (!c || ![c.backdrop, c.card, c.text, c.textSecondary, c.accent, c.border].every((v) => typeof v === "string" && HEX.test(v))) return
    lastStyleRevision = style.revision

    // Section 147: the operator's background choice (closed-list validated;
    // anything else keeps the plain palette gradient).
    styleBackground = BACKGROUNDS.includes(style.background) ? style.background : "none"
    // Section 147.4: intensity (video opacity) and veil (darkness over
    // it), clamped again here; anything not a finite number keeps the CSS default.
    const unit = (v, lo, hi) => (typeof v === "number" && Number.isFinite(v) ? String(Math.min(hi, Math.max(lo, v))) : "")
    const intensity = unit(style.backgroundIntensity, 0.2, 1)
    const veil = unit(style.backgroundVeil, 0, 0.8)
    if (intensity) setVar("--bg-intensity", intensity); else document.documentElement.style.removeProperty("--bg-intensity")
    if (veil) setVar("--bg-veil", veil); else document.documentElement.style.removeProperty("--bg-veil")
    syncBackgrounds()

    setVar("--accent", c.accent)
    setVar("--accent-rgb", rgbTriple(c.accent))
    setVar("--ov-card-rgb", rgbTriple(c.card))
    setVar("--ov-card-a", String(c.cardOpacity))
    setVar("--ov-text", c.text)
    setVar("--ov-text2", c.textSecondary)
    setVar("--ov-border", c.border)
    setVar("--ov-backdrop", c.backdrop)
    setVar("--ov-backdrop-2", darken(c.backdrop))
    // Dark text sits on a light card: the heavy black halo made it look smudged,
    // so it gets a faint light edge instead. Light text keeps the legibility halo.
    setVar("--ov-shadow", isDark(c.text) ? "0 0.015em 0.02em rgba(255, 255, 255, 0.35)" : "0 0.03em 0.1em rgba(0, 0, 0, 0.85), 0 0 0.4em rgba(0, 0, 0, 0.4)")

    setVar("--ov-text2-rgb", rgbTriple(c.textSecondary))
    setVar("--ov-border-rgb", rgbTriple(c.border))

    // Only names from the closed list ever become a class or attribute value.
    const card = CARD_DESIGNS.includes(style.card) ? style.card : "classic"
    const transition = Motion.TRANSITIONS.includes(style.transition) ? style.transition : "cinematic"
    const lookChanged = card !== currentCard || transition !== currentTransition
    currentCard = card
    currentTransition = transition
    verseCardEl.classList.remove(...CARD_CLASSES)
    if (card !== "classic") verseCardEl.classList.add("tpl-" + card)
    verseEl.dataset.card = card
    verseCardEl.classList.toggle("no-card", c.cardOpacity === 0)

    const name = style.brand && style.brand.name
    if (name && name.visible && name.text) {
      brandNameEl.textContent = name.text
      brandNameEl.style.fontFamily = BRAND_FONTS[name.font] || BRAND_FONTS.sans
      brandNameEl.style.fontWeight = String(name.weight)
      brandNameEl.style.setProperty("--brand-size", String(name.size))
      if (name.color && HEX.test(name.color)) brandNameEl.style.setProperty("--brand-color", name.color)
      else brandNameEl.style.removeProperty("--brand-color")
      brandNameEl.classList.toggle("plate", !!name.plate)
      placeBrandItem(brandNameEl, name)
      brandNameEl.classList.add("visible")
    } else {
      brandNameEl.classList.remove("visible")
    }

    const logo = style.brand && style.brand.logo
    if (logo && logo.visible && logo.version > 0) {
      const src = "/brand/logo?v=" + logo.version
      if (brandLogoEl.getAttribute("src") !== src) brandLogoEl.setAttribute("src", src)
      placeBrandItem(brandLogoEl, logo)
      brandLogoEl.classList.add("visible")
    } else {
      brandLogoEl.classList.remove("visible")
      brandLogoEl.removeAttribute("src")
    }

    if (designPreview) requestAnimationFrame(reportBrandRects)

    // The design preview replays the entrance whenever the operator picks a
    // different design or transition, so the choreography can be judged there.
    if (designPreview && lookChanged) {
      replayDesignSample()
      return
    }
    // Colours and card chrome change the card's box: refit the verse text.
    if (verseEl.classList.contains("visible")) requestAnimationFrame(() => fitVerseText())
  }

  // The dashboard's design preview (section 110.7): a clearly-placeholder
  // card, shown only in that preview. It carries no Bible text, so nothing
  // here can display an unverified verse (sections 13-14).
  const designPreview = params.get("designPreview") === "1"
  // Outbound only, and only inside the dashboard's design preview: tells the
  // editor where each brand item really is (percent of the frame) so its drag
  // handles fit. The page never listens for messages, so this is not a
  // control channel (section 20).
  function rectPercent(el) {
    if (!el.classList.contains("visible")) return null
    const r = el.getBoundingClientRect()
    return { left: (r.left / window.innerWidth) * 100, top: (r.top / window.innerHeight) * 100, width: (r.width / window.innerWidth) * 100, height: (r.height / window.innerHeight) * 100 }
  }
  function reportBrandRects() {
    if (window.parent === window) return
    window.parent.postMessage({ type: "churchoverlay:brand-rects", name: rectPercent(brandNameEl), logo: rectPercent(brandLogoEl) }, "*")
  }
  if (designPreview) {
    brandLogoEl.addEventListener("load", reportBrandRects)
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(reportBrandRects)
  }
  const DESIGN_SAMPLE = { text: "This is how your verse will look.", reference: { book: "reference", chapter: 1, verse: 1 }, translation: "sample" }
  function showDesignSample() {
    present(DESIGN_SAMPLE, "cut")
  }
  function replayDesignSample() {
    const kind = chooseTransition(false)
    present(DESIGN_SAMPLE, kind === "resync" ? "enter" : kind)
  }

  // One refit per frame however many resize events arrive (an OBS source drag,
  // a dashboard preview being resized): fitVerseText() itself defers while a
  // reveal animation is in flight and refits when it settles.
  let refitFrame = 0
  function scheduleRefit() {
    if (refitFrame) return
    refitFrame = requestAnimationFrame(() => {
      refitFrame = 0
      fitVerseText()
    })
  }
  window.addEventListener("resize", scheduleRefit)
  if (document.fonts) {
    // The first verse can arrive before the web fonts do: refit once they have
    // loaded, since their metrics differ from the fallback face the first fit used.
    if (document.fonts.ready) document.fonts.ready.then(scheduleRefit)
    if (document.fonts.addEventListener) document.fonts.addEventListener("loadingdone", scheduleRefit)
  }

  // Media Library (ARCHITECTURE.md section 60) had server/dashboard support
  // fully built but no audience-facing display at all until this. Image/
  // video fill #media-layer (a full-frame "scene"); audio has no visual —
  // it just plays, never touching that layer's visibility.
  let activeMediaCueId = null

  // Mirrors MediaPlaybackController.computeCurrentPositionMs() exactly
  // (ARCHITECTURE.md section 60.5's timestamp-and-recompute sync model) —
  // the overlay is a separate client and must derive "where we actually
  // are" from the same formula the server used to build the payload,
  // never trust a stale positionMs as if it were still current.
  function computePositionSeconds(playback) {
    if (!playback) return 0
    if (playback.state === "paused") return playback.positionMs / 1000
    return (playback.positionMs + (Date.now() - playback.asOfServerTime)) / 1000
  }

  function syncPlayback(el, playback) {
    if (!playback) return
    // Only correct drift beyond ~0.4s — re-seeking on every message would
    // cause visible stutter for a value that is already close enough.
    const seek = () => {
      const targetSeconds = computePositionSeconds(playback)
      if (Math.abs(el.currentTime - targetSeconds) > 0.4) el.currentTime = targetSeconds
    }
    // A freshly assigned src has no metadata yet and a seek then is dropped
    // (a late-joining screen would start at 0): wait for it.
    if (el.readyState < 1) el.addEventListener("loadedmetadata", seek, { once: true })
    else seek()
    if (playback.state === "playing") {
      // A browser (not OBS) blocks autoplay without a click: say so instead of staying silently mute.
      el.play().catch((err) => console.warn("media playback blocked:", err && err.name))
    }
    else el.pause()
  }

  function showMedia(payload) {
    const { cue, playback } = payload
    const isNewCue = activeMediaCueId !== cue.id
    activeMediaCueId = cue.id
    // Section 147: when the operator sends media sound to the mixing desk from
    // the app itself, every overlay copy (OBS browser source, hall screen) stays
    // silent, or the sound would be heard twice and reach OBS a second time.
    const appPlaysSound = payload.audioByApp === true
    mediaVideoEl.muted = previewMuted || appPlaysSound
    mediaAudioEl.muted = previewMuted || appPlaysSound
    const url = "/media/" + cue.id

    if (cue.kind === "image") {
      mediaVideoEl.pause()
      mediaVideoEl.style.display = "none"
      mediaVideoEl.removeAttribute("src")
      mediaAudioEl.pause()
      mediaAudioEl.removeAttribute("src")
      if (isNewCue) mediaImageEl.src = url
      mediaImageEl.style.display = "block"
      mediaLayerEl.classList.add("visible")
      return
    }

    if (cue.kind === "video") {
      mediaImageEl.style.display = "none"
      mediaImageEl.removeAttribute("src")
      mediaAudioEl.pause()
      mediaAudioEl.removeAttribute("src")
      if (isNewCue) mediaVideoEl.src = url
      mediaVideoEl.style.display = "block"
      mediaLayerEl.classList.add("visible")
      syncPlayback(mediaVideoEl, playback)
      return
    }

    // audio — no visual takeover at all; whatever else is showing (verse,
    // announcement, or nothing) stays exactly as it is.
    mediaImageEl.style.display = "none"
    mediaImageEl.removeAttribute("src")
    mediaVideoEl.pause()
    mediaVideoEl.style.display = "none"
    mediaVideoEl.removeAttribute("src")
    mediaLayerEl.classList.remove("visible")
    if (isNewCue) mediaAudioEl.src = url
    syncPlayback(mediaAudioEl, playback)
  }

  function clearMedia() {
    activeMediaCueId = null
    mediaImageEl.style.display = "none"
    mediaImageEl.removeAttribute("src")
    mediaVideoEl.pause()
    mediaVideoEl.style.display = "none"
    mediaVideoEl.removeAttribute("src")
    mediaAudioEl.pause()
    mediaAudioEl.removeAttribute("src")
    mediaLayerEl.classList.remove("visible")
  }

  // Principal poster (ARCHITECTURE.md section 67) — a persistent backdrop,
  // not a scene. No playback/position sync needed (posters are always a
  // static image, enforced server-side) and no "restore" logic: this
  // layer is simply always on while a poster is appointed, sitting at the
  // lowest z-index so everything else already renders correctly on top
  // of it without either side needing to know about the other.
  function showPoster(payload) {
    posterImageEl.src = "/media/" + payload.cue.id
    posterLayerEl.classList.add("visible")
  }

  function clearPoster() {
    posterImageEl.removeAttribute("src")
    posterLayerEl.classList.remove("visible")
  }

  function showAnnouncement(payload) {
    announcementTitleEl.textContent = payload.title
    announcementBodyEl.textContent = payload.body
    announcementEl.classList.add("visible")
  }

  function clearAnnouncement() {
    announcementEl.classList.remove("visible")
  }

  function showDefinition(payload) {
    definitionTermEl.textContent = payload.term
    definitionBodyEl.textContent = payload.definition
    definitionEl.classList.add("visible")
  }

  function clearDefinition() {
    definitionEl.classList.remove("visible")
  }

  let outlineAutoClearTimer = null
  function showOutline(payload) {
    if (!outlineLayerEl) return
    clearTimeout(outlineAutoClearTimer)
    outlineBadgeEl.textContent = `POINT ${payload.pointNumber || 1}`
    outlineTitleEl.textContent = payload.title || ""
    if (payload.text) {
      outlineTextEl.textContent = payload.text
      outlineTextEl.style.display = "block"
    } else {
      outlineTextEl.style.display = "none"
    }
    outlineLayerEl.classList.add("visible")
    // Auto-fade outline point after 14s unless dismissed
    outlineAutoClearTimer = setTimeout(clearOutline, 14000)
  }

  function clearOutline() {
    clearTimeout(outlineAutoClearTimer)
    if (outlineLayerEl) outlineLayerEl.classList.remove("visible")
  }

  // Canvas scene (ARCHITECTURE.md section 66) — the first content type
  // rendered from a whole list of positioned layers rather than one fixed
  // template's fields. Every layer is a real DOM node, absolutely
  // positioned by percentage inside #canvas-layer (never a <canvas>/WebGL
  // surface), so each layer keeps its own font/CSS the same as the rest
  // of this page. Duplicated in apps/desktop/renderer/dashboard.js as
  // renderCanvasLayers() for the editor's own live preview — keep both in
  // sync, same no-build-step reasoning as fitVerseText()'s neighbors.
  const CANVAS_FONT_FAMILIES = {
    serif: "'Instrument Serif', Georgia, 'Times New Roman', serif",
    sans: "'Instrument Sans', -apple-system, 'Segoe UI', system-ui, sans-serif",
    mono: "'JetBrains Mono', 'SF Mono', Consolas, monospace",
  }

  function buildCanvasLayerElement(layer) {
    let el
    if (layer.kind === "text") {
      el = document.createElement("div")
      el.className = "canvas-layer-item canvas-layer-text"
      el.textContent = layer.text
      el.style.fontFamily = CANVAS_FONT_FAMILIES[layer.fontFamily] || CANVAS_FONT_FAMILIES.sans
      el.style.fontSize = layer.fontSizePx + "px"
      el.style.color = layer.color
      el.style.textAlign = layer.align
    } else if (layer.kind === "image") {
      el = document.createElement(layer.mediaKind === "video" ? "video" : "img")
      el.className = "canvas-layer-item canvas-layer-image"
      el.src = "/media/" + layer.mediaCueId
      if (layer.mediaKind === "video") {
        el.autoplay = true
        el.loop = true
        el.muted = true
        el.playsInline = true
      } else {
        el.alt = ""
      }
    } else {
      // "background" — fills the whole stage, ignoring its own x/y/width/
      // height (a background is always the full 0/0/100/100 frame by
      // definition); only its color/media choice varies.
      el = document.createElement("div")
      el.className = "canvas-layer-item"
      el.style.left = "0%"
      el.style.top = "0%"
      el.style.width = "100%"
      el.style.height = "100%"
      el.style.zIndex = layer.zIndex
      if (layer.mediaCueId) {
        const mediaEl = document.createElement(layer.mediaKind === "video" ? "video" : "img")
        mediaEl.className = "canvas-layer-media"
        mediaEl.src = "/media/" + layer.mediaCueId
        if (layer.mediaKind === "video") {
          mediaEl.autoplay = true
          mediaEl.loop = true
          mediaEl.muted = true
          mediaEl.playsInline = true
        } else {
          mediaEl.alt = ""
        }
        el.appendChild(mediaEl)
      } else if (layer.color) {
        el.style.background = layer.color
      }
      return el
    }
    el.style.left = layer.x + "%"
    el.style.top = layer.y + "%"
    el.style.width = layer.width + "%"
    el.style.height = layer.height + "%"
    el.style.zIndex = layer.zIndex
    return el
  }

  function showCanvas(payload) {
    canvasLayerEl.innerHTML = ""
    const sorted = payload.layers.slice().sort((a, b) => a.zIndex - b.zIndex)
    for (const layer of sorted) {
      canvasLayerEl.appendChild(buildCanvasLayerElement(layer))
    }
    canvasLayerEl.classList.add("visible")
  }

  function clearCanvas() {
    canvasLayerEl.classList.remove("visible")
    canvasLayerEl.innerHTML = ""
  }

  function clearAllContent() {
    clearVerse()
    clearMedia()
    clearPoster()
    clearAnnouncement()
    clearDefinition()
    clearOutline()
    clearCanvas()
  }
  const disconnectFailsafe = Motion.createDisconnectFailsafe(clearAllContent)

  function connect() {
    if (!token) {
      setStatus("no viewer token in URL (add ?token=...)", false, true)
      return
    }
    setStatus("connecting…")
    // ARCHITECTURE.md section 65.6: once allowPhoneRemote is on, the WS
    // server binds to 0.0.0.0 (LAN-reachable), and this overlay page can
    // just as well be opened from a different machine on the network
    // (e.g. a separate OBS PC) as from the same one serving it. Using
    // window.location.hostname — the address this very page was loaded
    // from — instead of a hardcoded "127.0.0.1" is exactly the fix
    // remote.js already applies for the identical reason (its own
    // comment above this line's counterpart). A same-machine setup still
    // works unchanged: window.location.hostname is "127.0.0.1" (or
    // "localhost") in that case too.
    const ws = new WebSocket("ws://" + window.location.hostname + ":" + wsPort, [token])

    ws.addEventListener("open", () => {
      disconnectFailsafe.cancel()
      lastStyleRevision = -1
      reconnectAttempts = 0
      // Section 133: a verse re-sent right after this (connect-time resync,
      // late-joining OBS source) fades in instead of replaying the full intro.
      connectedAt = performance.now()
      setStatus("connected", true)
    })
    ws.addEventListener("close", () => {
      if (!designPreview) disconnectFailsafe.start()
      const delay = nextReconnectDelay()
      setStatus("disconnected — retrying in " + Math.round(delay / 1000) + "s…")
      setTimeout(connect, delay)
    })
    ws.addEventListener("error", () => setStatus("connection error"))
    ws.addEventListener("message", (event) => {
      let message
      try {
        message = JSON.parse(event.data)
      } catch {
        return
      }
      // The design preview shows only its placeholder, never live content.
      if (designPreview && (message.type === "verse:show" || message.type === "verse:clear")) return
      // A payload without a reference is malformed (remote.js and the
      // dashboard guard the same way): referenceText() would throw on
      // ref.book of undefined INSIDE this listener, killing the rest of
      // the message switch (media, announcements, outline) with it.
      // Ignore it and stay on the last good verse.
      if (message.type === "verse:show" && message.payload && message.payload.reference) {
        noteVerseForBackground(message.payload)
        showVerse(message.payload)
      } else if (message.type === "verse:clear") {
        clearVerse()
      } else if (message.type === "media:show") {
        showMedia(message.payload)
      } else if (message.type === "media:clear") {
        clearMedia()
      } else if (message.type === "announcement:show") {
        showAnnouncement(message.payload)
      } else if (message.type === "announcement:clear") {
        clearAnnouncement()
      } else if (message.type === "definition:show") {
        showDefinition(message.payload)
      } else if (message.type === "definition:clear") {
        clearDefinition()
      } else if (message.type === "canvas:show") {
        showCanvas(message.payload)
      } else if (message.type === "canvas:clear") {
        clearCanvas()
      } else if (message.type === "poster:show") {
        showPoster(message.payload)
      } else if (message.type === "poster:clear") {
        clearPoster()
      } else if (message.type === "layout:update") {
        setVerseLayout(message.payload.layout)
      } else if (message.type === "overlay:style") {
        applyOverlayStyle(message.payload)
      } else if (message.type === "outline:show") {
        showOutline(message.payload)
      } else if (message.type === "outline:clear") {
        clearOutline()
      }
    })
  }

  // Local emergency clear (ARCHITECTURE.md section 35): must not require
  // a server round trip, and must never become a channel for issuing
  // application commands — this only ever hides the LOCAL visual state.
  // "local visual state" is the whole overlay, not just the verse card —
  // an operator hitting Escape in an emergency needs everything gone, not
  // just whichever content type happened to be on screen.
  window.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !designPreview) {
      clearVerse()
      clearMedia()
      clearAnnouncement()
      clearDefinition()
      clearOutline()
      clearCanvas()
    }
  })

  if (designPreview) showDesignSample()
  connect()
})()
