/**
 * Stap 1 van een import (enkel admin): leest een geüpload Excel-bestand
 * (+ optioneel een zip met afbeeldingen) uit de privébucket "imports",
 * controleert elke rij en vergelijkt met de bestaande vragen.
 * Er wordt NOG NIETS in de vragenbank geschreven.
 */
import { z } from 'zod'
import { readXlsx } from '../../shared/import/xlsx'
import { parseQuestionSheet, type ExcelRow } from '../../shared/import/excelQuestions'
import { readImageZip } from '../../shared/import/imageZip'
import type { ImportPreview, PreviewRow, RowAction } from '../../shared/import/preview'
import { HttpError, handler, json, readJson, requireCaller } from '../lib/server'
import { download, loadExisting, type ExistingQuestion } from '../lib/imports'

const Body = z.object({
  subject_id: z.string().uuid(),
  xlsx_path: z.string().regex(/^uploads\/[0-9a-f-]{36}\.xlsx$/, 'Ongeldig bestandspad'),
  zip_path: z.string().regex(/^uploads\/[0-9a-f-]{36}\.zip$/, 'Ongeldig bestandspad').nullable(),
  file_name: z.string().trim().min(1).max(255),
})

const LETTERS = ['A', 'B', 'C', 'D', 'E']

function differences(r: ExcelRow, q: ExistingQuestion): string[] {
  const ch: string[] = []
  if (r.text !== q.text) ch.push('vraagtekst')
  if (r.options.join('\u0000') !== q.options.join('\u0000')) ch.push('antwoordmogelijkheden')
  if (r.correct_index !== q.correct_index) {
    const l = (i: number | null) => (i === null ? 'geen' : LETTERS[i])
    ch.push(`juist antwoord ${l(q.correct_index)} → ${l(r.correct_index)}`)
  }
  if (r.answer_confirmed !== q.answer_confirmed) ch.push(r.answer_confirmed ? 'nu bevestigd' : 'niet meer bevestigd')
  if ((r.explanation ?? null) !== (q.explanation ?? null)) ch.push('uitleg')
  const newStatus = r.status === 'inactief' ? 'inactief' : r.correct_index !== null && r.options.length >= 2 ? 'actief' : 'onvolledig'
  if (newStatus !== q.status) ch.push(`status ${q.status} → ${newStatus}`)
  if (r.images.join('|') !== q.images.join('|')) ch.push('afbeeldingen')
  return ch
}

const contentKey = (r: ExcelRow) =>
  `${r.text.toLowerCase().replace(/\s+/g, ' ')}\u0000${[...r.options].map((o) => o.toLowerCase().replace(/\s+/g, ' ')).sort().join('\u0000')}`

export default handler(async (req) => {
  const caller = await requireCaller(req, { admin: true })
  const body = Body.parse(await readJson(req, 10_000))
  const { db } = caller

  const { data: subject } = await db.from('subjects').select('id').eq('id', body.subject_id).maybeSingle()
  if (!subject) throw new HttpError(400, 'Onbekend vak')

  let sheet
  try {
    sheet = parseQuestionSheet(await readXlsx(await download(db, body.xlsx_path)))
  } catch (e) {
    if (e instanceof HttpError) throw e
    throw new HttpError(400, (e as Error).message || 'Het Excel-bestand kon niet gelezen worden')
  }
  const problems = [...sheet.problems]

  let zipNames = new Set<string>()
  if (body.zip_path) {
    try {
      const z = await readImageZip(await download(db, body.zip_path))
      zipNames = new Set(z.images.keys())
      problems.push(...z.problems)
    } catch (e) {
      if (e instanceof HttpError) throw e
      throw new HttpError(400, (e as Error).message)
    }
  }

  const ids = sheet.rows.map((r) => r.id).filter((x): x is string => !!x)
  const existing = await loadExisting(db, ids)

  // nieuwe rijen: bestaan ze al (zelfde tekst + opties)?
  const newRows = sheet.rows.filter((r) => !r.id && !r.errors.length)
  const dupOf = new Map<number, string>()
  if (newRows.length) {
    const { data, error } = await db.rpc('admin_check_duplicates', {
      p_subject: body.subject_id,
      p_items: newRows.map((r) => ({ text: r.text, options: r.options })),
    })
    if (error) throw new HttpError(500, 'Controle op bestaande vragen mislukt')
    for (const d of data as { index: number; question_id: string | null }[]) {
      if (d.question_id) dupOf.set(newRows[d.index].row, d.question_id)
    }
  }

  const seenContent = new Map<string, number>()
  const used = new Set<string>()
  const rows: PreviewRow[] = sheet.rows.map((r) => {
    const errors = [...r.errors]
    const warnings = [...r.warnings]
    let action: RowAction = 'nieuw'
    let changes: string[] = []
    let id: string | null = r.id
    const ex = r.id ? existing.get(r.id) : undefined
    if (r.id && !ex) errors.push('Deze id bestaat niet (meer). Maak de id leeg om de rij als nieuwe vraag toe te voegen.')
    else if (ex && ex.subject_id !== body.subject_id) errors.push('Deze vraag hoort bij een ander vak. Upload het bestand bij het juiste vak.')

    if (!errors.length) {
      const key = contentKey(r)
      if (seenContent.has(key)) errors.push(`Staat dubbel in dit bestand (zie rij ${seenContent.get(key)}).`)
      else seenContent.set(key, r.row)
    }
    for (const name of r.images) {
      used.add(name)
      if (!zipNames.has(name) && !(ex && ex.images.includes(name))) {
        errors.push(`Afbeelding "${name}" niet gevonden${body.zip_path ? ' in het zip-bestand' : ': upload een zip-bestand met de afbeeldingen'}.`)
      }
    }

    if (errors.length) action = 'fout'
    else if (ex) {
      changes = differences(r, ex)
      action = changes.length ? 'bijwerken' : 'ongewijzigd'
    } else if (dupOf.has(r.row)) {
      action = 'bestaat_al'
      id = dupOf.get(r.row)!
    }
    return {
      row: r.row, action, id, text: r.text, options: r.options, correct_index: r.correct_index,
      answer_confirmed: r.answer_confirmed, explanation: r.explanation, images: r.images, status: r.status,
      changes, errors, warnings,
    }
  })
  for (const name of zipNames) if (!used.has(name)) problems.push(`Afbeelding ${name} in het zip-bestand wordt door geen enkele vraag gebruikt.`)

  const counts = { nieuw: 0, bijwerken: 0, ongewijzigd: 0, bestaat_al: 0, fout: 0 } as Record<RowAction, number>
  for (const r of rows) counts[r.action]++

  // vorige, niet-bevestigde voorbeelden van deze beheerder opruimen (bestanden uit de privébucket)
  const { data: stale } = await db.from('import_batches').select('id, report').eq('status', 'voorbeeld').eq('created_by', caller.userId)
  if (stale?.length) {
    const keep = new Set([body.xlsx_path, body.zip_path])
    const files = stale
      .flatMap((b) => { const s = (b.report as { source?: { xlsx?: string; zip?: string | null } })?.source; return [s?.xlsx, s?.zip] })
      .filter((x): x is string => !!x && /^uploads\/[0-9a-f-]{36}\.(xlsx|zip)$/.test(x) && !keep.has(x))
    if (files.length) await db.storage.from('imports').remove(files)
    await db.from('import_batches').update({ status: 'geannuleerd' }).in('id', stale.map((b) => b.id))
  }

  const { data: batch, error: bErr } = await db
    .from('import_batches')
    .insert({
      subject_id: body.subject_id,
      file_name: body.file_name,
      created_by: caller.userId,
      report: { format: 'excel', counts, problems, source: { xlsx: body.xlsx_path, zip: body.zip_path } },
    })
    .select('id')
    .single()
  if (bErr || !batch) throw new HttpError(500, 'Importlogboek aanmaken mislukt')

  const preview: ImportPreview = { batch_id: batch.id, subject_id: body.subject_id, file_name: body.file_name, rows, problems, counts }
  return json(200, preview)
})
