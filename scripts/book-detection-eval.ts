/** Prints the section 167 book-name detection score: `npx tsc && node dist/scripts/book-detection-eval.js`. */
import { RegexDetector } from "../apps/server/detector/regex-detector"
import { evaluateBookDetection } from "../apps/server/detector/book-detection-corpus"

const report = evaluateBookDetection(new RegexDetector())
const pct = (c: number, t: number): string => `${((100 * c) / t).toFixed(1)} %`
console.log(`Total: ${report.correct}/${report.total} (${pct(report.correct, report.total)})`)
for (const [group, g] of Object.entries(report.byGroup)) console.log(`  ${group}: ${g.correct}/${g.total} (${pct(g.correct, g.total)})`)
console.log(`False positives: ${report.falsePositives.length}/${report.negativeTotal}`)
for (const f of report.falsePositives) console.log(`  FP  ${f.text} -> ${f.got}`)
if (process.argv.includes("--failures")) for (const f of report.failures) console.log(`  KO  ${f.text}  attendu ${f.expected}  obtenu ${f.got}`)
