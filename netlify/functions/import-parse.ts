/**
 * Stap 1 van een import (enkel admin): leest een geüpload Excel-bestand
 * (+ optioneel een zip met afbeeldingen) uit de privébucket "imports",
 * controleert elke rij en vergelijkt met de bestaande vragen.
 * Er wordt NOG NIETS in de vragenbank geschreven.
 */
import { z } from 'zod'
import { readXlsx } from '../../shared/import/xlsx'
import { codePrefixWarning, parseQuestionSheet } from '../../shared/import/excelQuestions'
import { readImageZip } from '../../shared/import/imageZip'
import type { ImportPreview } from '../../shared/import/preview'
import { classifyRows, type ExistingQuestion } from '../../shared/import/classify'
import { HttpError, handler, json, readJson, requireCaller } from '../lib/server'
import { download, loadExisting } from '../lib/imports'

const Body = z.object({
  subject_id: z.string().uuid(),
  xlsx_path: z.string().regex(/^uploads\/[0-9a-f-]{36}\.xlsx$/, 'Ongeldig bestandspad'),
  zip_path: z.string().regex(/^uploads\/[0-9a-f-]{36}\.zip$/, 'Ongeldig bestandspad').nullable(),
  file_name: z.string().trim().min(1).max(255),
})

export default handler(async (req) => {
  const caller = await requireCaller(req, { admin: true })
  const body = Body.parse(await readJson(req, 10_000))
  const { db } = caller

  const { data: subject } = await db.from('subjects').select('id, code, name').eq('id', body.subject_id).maybeSingle()
  if (!subject) throw new HttpError(400, 'Onbekend vak')

  let sheet
  try {
    sheet = parseQuestionSheet(await readXlsx(await download(db, body.xlsx_path)))
  } catch (e) {
    if (e instanceof HttpError) throw e
    throw new HttpError(400, (e as Error).message || 'Het Excel-bestand kon niet gelezen worden')
  }
  const problems = [...sheet.problems]
  for (const r of sheet.rows) {
    const w = codePrefixWarning(r.meta.question_code, subject.code, subject.name)
    if (w) r.warnings.push(w)
  }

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

  // nieuwe rijen: bestaan ze al (zelfde vak + vingerafdruk van vraag en antwoorden)?
  const newRows = sheet.rows.filter((r) => !r.id && !r.errors.length)
  const matchId = new Map<number, string>()
  if (newRows.length) {
    const { data, error } = await db.rpc('admin_check_duplicates', {
      p_subject: body.subject_id,
      p_items: newRows.map((r) => ({ text: r.text, options: r.options })),
    })
    if (error) throw new HttpError(500, 'Controle op bestaande vragen mislukt')
    for (const d of data as { index: number; question_id: string | null }[]) {
      if (d.question_id) matchId.set(newRows[d.index].row, d.question_id)
    }
  }
  const matches = await loadExisting(db, [...new Set(matchId.values())])
  const matchByRow = new Map<number, ExistingQuestion>()
  for (const [row, qid] of matchId) {
    const q = matches.get(qid)
    if (q) matchByRow.set(row, q)
  }

  const { rows, counts, unusedZip } = classifyRows({
    subjectId: body.subject_id, rows: sheet.rows, byId: existing, matchByRow, zipNames, hasZip: !!body.zip_path,
  })
  for (const name of unusedZip) problems.push(`Afbeelding ${name} in het zip-bestand wordt door geen enkele vraag gebruikt.`)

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
