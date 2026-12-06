/**
 * ARCHITECTURE.md section 142.3 — Church Domain Glossary.
 *
 * Bounded, sanitized list of church-specific terms (pastor names, sermon
 * series titles, theological words, uncommon book pronunciations) used to
 * improve Deepgram keyterm boosting and Whisper initial prompting.
 */

export const MAX_CHURCH_GLOSSARY_TERMS = 60
export const MAX_CHURCH_GLOSSARY_TERM_LENGTH = 48

const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/g

/**
 * Normalize raw user input (array of strings OR newline/comma-separated text)
 * into a bounded, deduplicated, safe list of glossary terms.
 */
export function normalizeChurchGlossary(input: string | readonly string[] | null | undefined): string[] {
  if (!input) return []
  const rawItems = Array.isArray(input)
    ? input
    : typeof input === "string"
      ? input.split(/[\r\n,;]+/)
      : []

  const seen = new Set<string>()
  const result: string[] = []
  for (const raw of rawItems) {
    if (typeof raw !== "string") continue
    const cleaned = raw.replace(CONTROL_CHARS_RE, "").replace(/\s+/g, " ").trim()
    if (!cleaned || cleaned.length > MAX_CHURCH_GLOSSARY_TERM_LENGTH) continue
    const key = cleaned.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    result.push(cleaned)
    if (result.length >= MAX_CHURCH_GLOSSARY_TERMS) break
  }
  return result
}

/**
 * Build a concise Whisper prompt suffix for the church glossary (bounded to
 * keep total Whisper prompt tokens well within Whisper's 224-token budget).
 */
export function formatGlossaryForWhisperPrompt(terms: readonly string[], maxChars = 240): string {
  if (terms.length === 0) return ""
  const out: string[] = []
  let len = 0
  for (const term of terms) {
    const addition = out.length === 0 ? term : `, ${term}`
    if (len + addition.length > maxChars) break
    out.push(term)
    len += addition.length
  }
  return out.join(", ")
}
