// Plain browser JS, no build step (same convention as reference-format.js:
// a globalThis module with its own unit tests, loaded before dashboard.js).
// ARCHITECTURE.md section 170: the History view's PURE aggregation moved out
// of dashboard.js, the first step of splitting that file. dashboard.js keeps
// only the DOM rendering; everything that turns raw session entries into
// numbers and labels lives here and is tested directly
// (history-view.test.ts).
//
// Labels: a reference recorded from a French translation, or viewed with the
// interface in French, reads "Jean 3:16", never the raw id "john 3:16".
;(function () {
  const format = globalThis.ChurchOverlayReferenceFormat

  function localDateKey(timestamp) {
    const d = new Date(timestamp)
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0")
  }

  function hasRange(ref) {
    return typeof ref.verseEnd === "number" && ref.verseEnd > ref.verse
  }

  function referenceKey(ref) {
    return ref.book + " " + ref.chapter + ":" + ref.verse + (hasRange(ref) ? "-" + ref.verseEnd : "")
  }

  function isFrenchTranslation(translation) {
    return format.FRENCH_TRANSLATIONS.has(String(translation || "").toLowerCase())
  }

  function bookLabel(book, french) {
    return french ? format.FRENCH_BOOK_NAMES[book] || format.capitalize(book) : format.capitalize(book)
  }

  function referenceLabel(ref, french) {
    return bookLabel(ref.book, french) + " " + ref.chapter + ":" + ref.verse + (hasRange(ref) ? "-" + ref.verseEnd : "")
  }

  // A short excerpt for a list row: whole words, at most `max` characters.
  function excerpt(text, max) {
    const clean = String(text || "").replace(/\s+/g, " ").trim()
    const limit = max || 90
    if (clean.length <= limit) return clean
    const cut = clean.slice(0, limit)
    const space = cut.lastIndexOf(" ")
    return (space > limit * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,;:.]+$/, "") + "…"
  }

  /**
   * Turns raw history entries ({reference, text, translation, timestamp})
   * into what the History view shows. `options.dateKey` lets tests pin the
   * day boundary; the dashboard uses the operator's local day.
   */
  function summarizeHistory(entries, options) {
    const opts = options || {}
    const dateKey = opts.dateKey || localDateKey
    const topLimit = opts.topLimit || 10
    const dayLimit = opts.dayLimit || 14
    const list = Array.isArray(entries) ? entries.filter((e) => e && e.reference && typeof e.reference.book === "string") : []

    const verses = new Map()
    const books = new Map()
    const days = new Map()
    for (const entry of list) {
      const ref = entry.reference
      const key = referenceKey(ref)
      const verse = verses.get(key)
      if (verse) {
        verse.count++
        if (entry.timestamp > verse.lastShown) {
          verse.lastShown = entry.timestamp
          if (entry.text) verse.text = entry.text
          verse.translation = entry.translation
        }
      } else {
        verses.set(key, { key, reference: ref, count: 1, text: entry.text || "", translation: entry.translation, lastShown: entry.timestamp })
      }
      books.set(ref.book, (books.get(ref.book) || 0) + 1)
      const day = dateKey(entry.timestamp)
      if (!days.has(day)) days.set(day, [])
      days.get(day).push(entry)
    }

    // Ties keep the most recently shown first: it is the one the operator remembers.
    const topVerses = Array.from(verses.values())
      .sort((a, b) => b.count - a.count || b.lastShown - a.lastShown)
      .slice(0, topLimit)

    let topBook = null
    for (const [book, count] of books) {
      if (!topBook || count > topBook.count) topBook = { book, count }
    }

    const recentDays = Array.from(days.entries())
      .sort((a, b) => (a[0] < b[0] ? 1 : a[0] > b[0] ? -1 : 0))
      .slice(0, dayLimit)
      .map(([day, dayEntries]) => ({
        day,
        count: dayEntries.length,
        entries: dayEntries.slice().sort((a, b) => a.timestamp - b.timestamp),
      }))

    return {
      total: list.length,
      dayCount: days.size,
      bookCount: books.size,
      topBook,
      topVerses,
      days: recentDays,
    }
  }

  globalThis.ChurchOverlayHistory = {
    localDateKey,
    referenceKey,
    isFrenchTranslation,
    bookLabel,
    referenceLabel,
    excerpt,
    summarizeHistory,
  }
})()
