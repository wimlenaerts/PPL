/**
 * Zet Word-bestanden met oefenvragen eenmalig om naar het vaste Excel-formaat
 * (+ een zip met de afbeeldingen), om daarna via Beheer › Importeren te uploaden.
 * Er gaat geen herkomst mee: enkel vraag, antwoorden, juist antwoord, uitleg en afbeeldingen.
 *
 * Gebruik:  npm run word-naar-excel -- <uitvoermap> bestand1.docx [bestand2.docx …]
 *
 * Let op: de uitvoer bevat vragen. Zet de uitvoermap NOOIT in de repository.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import JSZip from 'jszip'
import { parseDocx } from '../shared/import/parseQuestions'
import { writeXlsx } from '../shared/import/xlsx'
import { questionSheets, type ExportQuestion } from '../shared/import/excelQuestions'

const [outDir, ...files] = process.argv.slice(2)
if (!outDir || !files.length) {
  console.error('Gebruik: npm run word-naar-excel -- <uitvoermap> bestand.docx [...]')
  process.exit(1)
}
mkdirSync(outDir, { recursive: true })

const EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' }

for (const f of files) {
  const name = basename(f).replace(/\.docx$/i, '')
  const prefix = name.split(/[_\s]/)[0].toLowerCase().replace(/[^a-z0-9]/g, '') || 'afb'
  const r = await parseDocx(readFileSync(f))
  const zip = new JSZip()
  const imageNames = new Map<string, string>()
  const questions: ExportQuestion[] = []
  const tooFew: ExportQuestion[] = []
  let skipped = 0
  for (const q of r.parts.flatMap((p) => p.questions)) {
    // dubbels en overgeslagen vragen gaan niet mee; vragen zonder antwoord wel (juist = ?)
    if (q.status !== 'actief' && q.status !== 'onvolledig') { skipped++; continue }
    const images: string[] = []
    for (const key of q.images) {
      const img = r.images.get(key)
      const ext = img && EXT[img.contentType]
      if (!img || !ext) continue
      let n = imageNames.get(key)
      if (!n) {
        n = `${prefix}-${String(imageNames.size + 1).padStart(3, '0')}.${ext}`
        imageNames.set(key, n)
        zip.file(n, img.data)
      }
      images.push(n)
    }
    const options = q.options.map((o, i) => ({ id: String(i), text: o.text }))
    ;(options.length >= 2 ? questions : tooFew).push({
      id: '', // leeg = nieuwe vraag
      text: q.text,
      status: 'actief',
      answer_confirmed: q.answerConfirmed,
      options,
      correct_option_id: q.correctIndex === null ? null : String(q.correctIndex),
      explanation: q.explanation,
      images,
    })
  }
  const sheets = questionSheets(questions)
  if (tooFew.length) {
    // minder dan 2 antwoordmogelijkheden: apart tabblad, wordt niet geïmporteerd
    const extra = questionSheets(tooFew)[0]
    sheets.splice(1, 0, { ...extra, name: 'Onvolledig' })
  }
  for (const sheet of sheets.filter((x) => x.name !== 'Uitleg')) {
    for (const row of sheet.rows.slice(1)) {
      if (!row[7]) row[7] = '?'
      if (row[7] === '?') row[8] = ''
    }
  }
  writeFileSync(join(outDir, `${name}.xlsx`), await writeXlsx(sheets))
  if (imageNames.size) writeFileSync(join(outDir, `${name}-afbeeldingen.zip`), await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }))
  const noAnswer = questions.filter((q) => q.correct_option_id === null).length
  console.log(`${name}: ${questions.length} vragen (${noAnswer} zonder antwoord), ${imageNames.size} afbeeldingen, ${skipped} dubbels/overgeslagen niet opgenomen` +
    (tooFew.length ? `, ${tooFew.length} met minder dan 2 antwoordmogelijkheden in tabblad "Onvolledig"` : ''))
}
