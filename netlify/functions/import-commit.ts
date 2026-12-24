/**
 * Stap 2 van een import (enkel admin): de gekozen rijen definitief
 * toevoegen of bijwerken. Alle invoer wordt hier opnieuw gevalideerd; de
 * database-functie admin_import_rows controleert nogmaals de rol en de inhoud.
 *
 * Bewust NIET opgeslagen: herkomst van de vragen (bronbestand, auteur, reeks).
 * Enkel de beheerder ziet in het uploadoverzicht welke vragen uit welke
 * upload komen, zodat een upload terug op inactief kan.
 */
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { readImageZip, type ZipImage } from '../../shared/import/imageZip'
import { CODE_RE, cleanImageName, emptyMeta, type QuestionMeta } from '../../shared/import/excelQuestions'
import type { CommitResult } from '../../shared/import/preview'
import { HttpError, handler, json, readJson, requireCaller } from '../lib/server'
import { download, loadExisting } from '../lib/imports'

const Row = z
  .object({
    row: z.number().int().min(1).max(100_000),
    id: z.string().uuid().nullable(),
    text: z.string().trim().min(1).max(5000),
    options: z.array(z.string().trim().min(1).max(2000)).min(2).max(5),
    correct_index: z.number().int().min(0).max(4).nullable(),
    answer_confirmed: z.boolean(),
    explanation: z.string().trim().max(5000).nullable(),
    images: z.array(z.string().max(100)).max(10),
    status: z.enum(['actief', 'inactief']),
    meta: z.object({
      question_code: z.string().trim().toUpperCase().regex(CODE_RE).nullable(),
      topic: z.string().trim().max(100).nullable(),
      source: z.string().trim().max(100).nullable(),
      source_detail: z.string().trim().max(300).nullable(),
      extra_explanation: z.string().trim().max(10000).nullable(),
      fixed_order: z.boolean().nullable(),
      added_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
    }).optional(),
  })
  .refine((x) => x.correct_index === null || x.correct_index < x.options.length, 'Juist antwoord bestaat niet')
  .refine((x) => x.images.every((n) => n === cleanImageName(n) && /\.(png|jpe?g|gif|webp)$/i.test(n)), 'Ongeldige afbeeldingsnaam')

const Body = z.object({
  batch_id: z.string().uuid(),
  rows: z.array(Row).min(1).max(3000),
})

export default handler(async (req) => {
  const caller = await requireCaller(req, { admin: true })
  const body = Body.parse(await readJson(req, 5_000_000))
  const { db } = caller

  const { data: batch } = await db.from('import_batches').select('id, subject_id, status, report').eq('id', body.batch_id).maybeSingle()
  if (!batch) throw new HttpError(404, 'Import niet gevonden')
  if (batch.status !== 'voorbeeld') throw new HttpError(409, 'Deze import is al afgerond')
  const source = (batch.report as { source?: { xlsx?: string; zip?: string | null } })?.source ?? {}

  // bestaande vragen opnieuw controleren (niet vertrouwen op de browser)
  const ids = body.rows.map((r) => r.id).filter((x): x is string => !!x)
  if (new Set(ids).size !== ids.length) throw new HttpError(400, 'Dezelfde vraag staat meer dan eens in de import')
  const existing = await loadExisting(db, ids)
  for (const r of body.rows) {
    if (!r.id) continue
    const ex = existing.get(r.id)
    if (!ex) throw new HttpError(400, `Rij ${r.row}: deze vraag bestaat niet (meer)`)
    if (ex.subject_id !== batch.subject_id) throw new HttpError(400, `Rij ${r.row}: deze vraag hoort bij een ander vak`)
  }

  let zipImages = new Map<string, ZipImage>()
  if (source.zip && body.rows.some((r) => r.images.length)) {
    zipImages = (await readImageZip(await download(db, source.zip))).images
  }

  const uploadedNew: string[] = []
  const payload: { id: string; text: string; options: string[]; correct_index: number | null; answer_confirmed: boolean; explanation: string | null; status: string; images: string[]; meta: Partial<QuestionMeta> }[] = []
  const rowOf = new Map<number, number>()
  for (const r of body.rows) {
    const qid = r.id ?? randomUUID()
    const ex = r.id ? existing.get(r.id) : undefined
    const paths: string[] = []
    for (const name of r.images) {
      const dest = `${qid}/${name}`
      const img = zipImages.get(name)
      if (img) {
        const up = await db.storage.from('question-images').upload(dest, await img.load(), { contentType: img.contentType, upsert: true })
        if (up.error) throw new HttpError(500, `Afbeelding ${name} opslaan mislukt: ${up.error.message}`)
        if (!ex?.images.includes(name)) uploadedNew.push(dest)
      } else if (!ex?.images.includes(name)) {
        throw new HttpError(400, `Rij ${r.row}: afbeelding "${name}" niet gevonden`)
      }
      paths.push(dest)
    }
    rowOf.set(payload.length, r.row)
    payload.push({
      id: qid, text: r.text, options: r.options, correct_index: r.correct_index,
      answer_confirmed: r.answer_confirmed, explanation: r.explanation, status: r.status, images: paths,
      // enkel ingevulde extra velden: een lege cel wist niets
      meta: Object.fromEntries(Object.entries(r.meta ?? emptyMeta()).filter(([, v]) => v !== null)),
    })
  }

  const { data, error } = await db.rpc('admin_import_rows', {
    p: { subject_id: batch.subject_id, batch_id: batch.id, items: payload },
  })
  if (error) {
    if (uploadedNew.length) await db.storage.from('question-images').remove(uploadedNew)
    throw new HttpError(400, `Import mislukt: ${error.message}`)
  }
  const res = data as { results: { index: number; result: string; question_id?: string; message?: string; status?: string }[]; removed_images: string[] }

  // opruimen: afbeeldingen van rijen die niet toegevoegd werden, vervangen afbeeldingen, uploads
  const notSaved = new Set(res.results.filter((x) => x.result !== 'toegevoegd' && x.result !== 'bijgewerkt').map((x) => payload[x.index].id))
  const orphan = uploadedNew.filter((p) => notSaved.has(p.split('/')[0]))
  const toRemove = [...orphan, ...res.removed_images]
  if (toRemove.length) await db.storage.from('question-images').remove(toRemove)
  const uploads = [source.xlsx, source.zip].filter((x): x is string => !!x)
  if (uploads.length) await db.storage.from('imports').remove(uploads)

  const count = (k: string) => res.results.filter((x) => x.result === k).length
  const result: CommitResult = {
    added: count('toegevoegd'),
    updated: count('bijgewerkt'),
    unchanged: count('ongewijzigd'),
    existing: count('bestaat_al'),
    failed: count('fout'),
    incomplete: res.results.filter((x) => x.status === 'onvolledig').length,
    results: res.results.map((x) => ({ row: rowOf.get(x.index) ?? 0, result: x.result, question_id: x.question_id, message: x.message, status: x.status })),
  }
  return json(200, result)
})
