/*
 * ARCHITECTURE.md section 154: reads ?chrome= that the main process adds on
 * Windows only, and turns on the matching CSS before the first paint
 * (loaded in <head>). "win": custom title bar. "win-mica": custom title bar
 * on a Mica window. Any other value, or none, changes nothing.
 */
;(function (root) {
  function chromeClasses(search) {
    var value = ""
    try {
      value = new URLSearchParams(search || "").get("chrome") || ""
    } catch (_error) {
      return []
    }
    if (value === "win") return ["win-titlebar"]
    if (value === "win-mica") return ["win-titlebar", "win-mica"]
    return []
  }
  if (typeof module !== "undefined" && module.exports) module.exports = { chromeClasses: chromeClasses }
  if (root && root.document && root.location) {
    var classes = chromeClasses(root.location.search)
    for (var i = 0; i < classes.length; i++) root.document.documentElement.classList.add(classes[i])
  }
})(typeof window !== "undefined" ? window : undefined)
