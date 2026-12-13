/*
 * ARCHITECTURE.md section 163: picks the filmed background that fits the verse
 * on screen. Two automatic modes, chosen in the Overlay settings:
 *   - "auto-theme": reads the verse (French or English) and its reference, and
 *     plays the film of the strongest theme (fire, repentance, peace, light...);
 *   - "auto-random": a different film for each verse.
 * Everything runs here, offline, in well under a millisecond: no model, no
 * network. The choice is deterministic (same verse, same film), so the OBS
 * overlay, the hall screen and the dashboard preview always agree, even
 * though each one picks on its own.
 */
;(function (root) {
  // Each theme: the film it plays, references that are that theme by
  // themselves, and word stems (accents removed, lower case) that point to it.
  var THEMES = [
    { id: "fire", film: "film-pentecost-flames", refs: ["acts:2"], stems: ["feu", "flamme", "brul", "embras", "consum", "fournaise", "fire", "flame", "burn", "blaze", "furnace"] },
    { id: "burning-bush", film: "film-burning-bush", refs: ["exodus:3"], stems: ["buisson", "bush", "sinai", "horeb", "moise", "moses"] },
    { id: "spirit", film: "film-pentecost-flames", refs: [], stems: ["esprit", "pentecot", "souffle", "onction", "oint", "spirit", "pentecost", "anoint"] },
    { id: "dove", film: "film-doves", refs: ["matthew:3", "mark:1"], stems: ["colombe", "dove", "pigeon"] },
    { id: "repentance", film: "film-dawn-mist", refs: ["psalm:51", "luke:15"], stems: ["repent", "repens", "pardon", "peche", "pecheur", "iniquit", "transgress", "confess", "purifi", "netto", "lave", "neige", "retour", "revien", "forgiv", "sin", "sinner", "iniquity", "wash", "snow", "return"] },
    { id: "cross", film: "film-cross-sunset", refs: ["john:19", "isaiah:53"], stems: ["croix", "crucifi", "sang", "salut", "sauv", "redemp", "rachet", "sacrifi", "agneau", "cross", "crucif", "blood", "salvation", "saved", "savior", "saviour", "redeem", "lamb"] },
    { id: "communion", film: "film-bread-wine", refs: ["luke:22", "1corinthians:11"], stems: ["pain", "coupe", "vin", "cene", "corps", "bread", "cup", "wine", "supper", "body"] },
    { id: "vine", film: "film-grapes", refs: ["john:15"], stems: ["vigne", "cep", "sarment", "vendang", "raisin", "fruit", "vine", "branch", "grape"] },
    { id: "harvest", film: "film-wheat-harvest", refs: ["matthew:13"], stems: ["moisson", "semen", "seme", "semeur", "grain", "epi", "ble", "glan", "harvest", "seed", "sow", "wheat", "reap"] },
    { id: "shepherd", film: "film-shepherd", refs: ["psalm:23", "john:10"], stems: ["berger", "brebis", "troupeau", "paturage", "agnelet", "shepherd", "sheep", "flock", "pasture"] },
    { id: "light", film: "film-light-rays", refs: ["john:8", "genesis:1"], stems: ["lumier", "eclair", "brill", "resplend", "illumin", "light", "shine", "radian", "bright"] },
    { id: "lamp", film: "film-oil-lamp", refs: ["matthew:25"], stems: ["lampe", "huile", "flambeau", "chandelier", "lamp", "oil", "lampstand", "candle"] },
    { id: "water", film: "film-calm-sea", refs: ["mark:4"], stems: ["eau", "mer", "fleuve", "riviere", "flot", "vague", "source", "tempete", "water", "sea", "river", "wave", "storm", "stream"] },
    { id: "peace", film: "film-calm-sea", refs: ["philippians:4"], stems: ["paix", "repos", "calme", "tranquil", "apais", "peace", "still", "quiet"] },
    { id: "creation", film: "film-starry-sky", refs: ["psalm:19", "psalm:8"], stems: ["etoile", "cieux", "ciel", "firmament", "astre", "cree", "creation", "star", "heaven", "sky", "create"] },
    { id: "strength", film: "film-misty-mountain", refs: ["psalm:121", "psalm:46"], stems: ["montagne", "rocher", "forteresse", "refuge", "force", "fort", "colline", "mountain", "rock", "fortress", "strength", "hill"] },
    { id: "hope", film: "film-dawn-mist", refs: ["lamentations:3"], stems: ["matin", "aurore", "aube", "esperan", "nouveau", "nouvelle", "resurrect", "ressusc", "morning", "dawn", "hope", "new", "risen"] },
    { id: "praise", film: "film-bokeh-lights", refs: ["psalm:150"], stems: ["louang", "louez", "chant", "gloire", "glorifi", "joie", "adore", "celebr", "alleluia", "praise", "sing", "glory", "joy", "worship", "rejoic", "hallelujah"] },
  ]
  // When no theme is clear: calm, neutral films that suit any verse.
  var NEUTRAL = ["film-light-rays", "film-dawn-mist", "film-bokeh-lights", "film-misty-mountain", "film-starry-sky"]
  var ALL_FILMS = ["film-burning-bush", "film-light-rays", "film-misty-mountain", "film-starry-sky", "film-bokeh-lights", "film-dawn-mist", "film-calm-sea", "film-bread-wine", "film-pentecost-flames", "film-grapes", "film-shepherd", "film-wheat-harvest", "film-oil-lamp", "film-doves", "film-cross-sunset"]
  var REF_WEIGHT = 3
  // Short stems only match whole words, so "sin" never fires inside "signe" or "raisin".
  var EXACT_BELOW = 4

  function fold(text) {
    return String(text || "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
  }
  function words(text) {
    return fold(text).split(/[^a-z0-9]+/).filter(Boolean)
  }
  function refKey(reference) {
    if (!reference || typeof reference.book !== "string") return ""
    return fold(reference.book).replace(/[^a-z0-9]/g, "") + ":" + reference.chapter
  }
  function hash(text) {
    var h = 2166136261
    for (var i = 0; i < text.length; i++) {
      h ^= text.charCodeAt(i)
      h = Math.imul(h, 16777619) >>> 0
    }
    return h
  }
  function verseText(verse) {
    if (!verse) return ""
    var text = String(verse.text || "")
    if (verse.secondary && verse.secondary.text) text += " " + verse.secondary.text
    return text
  }
  function verseKey(verse) {
    var r = verse && verse.reference
    return r ? fold(r.book) + " " + r.chapter + ":" + r.verse : fold(verseText(verse)).slice(0, 80)
  }

  /** The theme of a verse: { theme, film, score }, or null when nothing is clear. */
  function classifyVerse(verse) {
    var tokens = words(verseText(verse))
    var key = refKey(verse && verse.reference)
    var best = null
    for (var t = 0; t < THEMES.length; t++) {
      var theme = THEMES[t]
      var score = theme.refs.indexOf(key) >= 0 ? REF_WEIGHT : 0
      for (var w = 0; w < tokens.length; w++) {
        for (var s = 0; s < theme.stems.length; s++) {
          var stem = theme.stems[s]
          if (stem.length < EXACT_BELOW ? tokens[w] === stem || tokens[w] === stem + "s" : tokens[w].indexOf(stem) === 0) {
            score++
            break
          }
        }
      }
      if (score > 0 && (!best || score > best.score)) best = { theme: theme.id, film: theme.film, score: score }
    }
    return best
  }

  /** The film to play for this verse in a given automatic mode. */
  function pickFilm(mode, verse) {
    var key = verseKey(verse)
    if (mode === "auto-random") return ALL_FILMS[hash(key) % ALL_FILMS.length]
    var found = classifyVerse(verse)
    if (found) return found.film
    return NEUTRAL[hash(key) % NEUTRAL.length]
  }

  var api = { classifyVerse: classifyVerse, pickFilm: pickFilm, THEMES: THEMES, ALL_FILMS: ALL_FILMS }
  if (typeof module !== "undefined" && module.exports) module.exports = api
  if (root) root.ChurchOverlayVerseTheme = api
})(typeof window !== "undefined" ? window : undefined)
