/**
 * Toont het importrapport van één of meer Word-bestanden, zonder iets te
 * importeren. Gebruik:  npm run import-report -- voorbeelden/*.docx  [--detail]
 */
import { readFileSync } from 'node:fs'
import { basename } from 'node:path'
import { parseDocx, labelRef } from '../shared/import/parseQuestions'

const args = process.argv.slice(2)
const detail = args.includes('--detail')
const files = args.filter((a) => !a.startsWith('--'))

for (const f of files) {
  const r = await parseDocx(readFileSync(f))
  console.log(`\n=== ${basename(f)} — ${r.title ?? ''} (opmaak ${r.format})`)
  console.log('Deel | gevonden | importeerbaar | zonder antwoord | niet bevestigd (*) | dubbels | mogelijke dubbels | overgeslagen | afbeeldingen')
  for (const p of r.parts) {
    const x = p.report
    console.log(`${p.number}. ${p.name}\n     ${x.found} | ${x.importable} | ${x.withoutAnswer} | ${x.unconfirmed} | ${x.duplicates} | ${x.possibleDuplicates} | ${x.skipped} | ${x.images}`)
  }
  const t = r.totals
  console.log(`TOTAAL ${t.found} | ${t.importable} | ${t.withoutAnswer} | ${t.unconfirmed} | ${t.duplicates} | ${t.possibleDuplicates} | ${t.skipped} | ${t.images}`)
  const notable = r.parts.flatMap((p) => p.questions).filter((q) => q.issues.length || q.explanation || q.images.length)
  for (const q of notable) {
    if (!detail && !q.issues.length && !q.images.length) continue
    console.log(`  - ${labelRef(q.ref)} [${q.status}${q.include ? '' : ', niet importeren'}]${q.images.length ? ` (${q.images.length} afb.)` : ''}: ${q.issues.join('; ')}`)
    if (detail && q.explanation) console.log(`      uitleg: ${q.explanation.replace(/\n/g, ' ⏎ ')}`)
  }
  for (const w of r.warnings) console.log(`  ! ${w}`)
  for (const s of r.removedSentences) console.log(`  ✂ (${s.reason}, ${s.ref}) ${s.sentence}`)
}
