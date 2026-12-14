// Plain browser JS, no build step (same convention as reference-format.js).
// ARCHITECTURE.md section 170: the Settings side navigation, moved out of
// dashboard.js. The buttons scroll to a themed group (buttons, not hash
// links, so no in-page navigation ever happens, section 153) and the button
// of the group being read is marked aria-current, so the operator always
// sees where they are in a long page.
//
// Cheap on an 8 GB PC with no GPU: one passive scroll listener, at most one
// measurement per animation frame, no IntersectionObserver per card.
;(function () {
  /**
   * Pure: given each group's top edge relative to the scroll container's top
   * (in pixels, in document order), returns the id of the group being read.
   * A group counts as reached once its top passes `offset` pixels below the
   * container's top; before the first one, the first group is current. At
   * the very bottom of the page the last group wins, even if it is short.
   */
  function activeGroupId(groups, offset, atBottom) {
    if (!Array.isArray(groups) || groups.length === 0) return null
    if (atBottom) return groups[groups.length - 1].id
    let current = groups[0].id
    for (const group of groups) {
      if (group.top <= offset) current = group.id
      else break
    }
    return current
  }

  function setup(doc, win) {
    const view = doc.getElementById("view-settings")
    const buttons = Array.from(doc.querySelectorAll("[data-settings-jump]"))
    if (!view || buttons.length === 0) return
    const groups = buttons.map((b) => doc.getElementById(b.dataset.settingsJump)).filter(Boolean)

    function mark(id) {
      for (const button of buttons) {
        if (button.dataset.settingsJump === id) button.setAttribute("aria-current", "true")
        else button.removeAttribute("aria-current")
      }
    }

    buttons.forEach((button) => {
      button.addEventListener("click", () => {
        const group = doc.getElementById(button.dataset.settingsJump)
        if (!group) return
        const reduce = win.matchMedia && win.matchMedia("(prefers-reduced-motion: reduce)").matches
        group.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" })
        mark(group.id)
      })
    })

    let scheduled = false
    function update() {
      scheduled = false
      const rootTop = view.getBoundingClientRect().top
      const tops = groups.map((g) => ({ id: g.id, top: g.getBoundingClientRect().top - rootTop }))
      const atBottom = view.scrollTop > 0 && view.scrollTop + view.clientHeight >= view.scrollHeight - 2
      const id = activeGroupId(tops, 120, atBottom)
      if (id) mark(id)
    }
    function schedule() {
      if (scheduled) return
      scheduled = true
      win.requestAnimationFrame(update)
    }
    view.addEventListener("scroll", schedule, { passive: true })
    win.addEventListener("churchoverlay:viewchange", (event) => {
      if (event.detail && event.detail.view === "settings") schedule()
    })
    schedule()
  }

  globalThis.ChurchOverlaySettingsNav = { activeGroupId, setup }

  if (typeof document !== "undefined" && typeof window !== "undefined") {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => setup(document, window))
    else setup(document, window)
  }
})()
