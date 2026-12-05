/**
 * Stap 2 van een import (enkel admin): de (eventueel aangepaste) vragen
 * definitief toevoegen. Alle invoer wordt hier opnieuw gevalideerd; de
 * database-functie admin_import controleert nogmaals de rol en voegt alles
 * in één transactie toe. Bestaande vragen worden niet aangeraakt.
 */
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { CommitResult } from '../../shared/import/preview'
import { HttpError, handler, json, readJson, requireCaller } from '../lib/server'

const Item = z
  .object({
    ref: z.string().max(20),
    section_name: z.string().trim().min(1).max(200),
    section_order: z.number().int().min(0).max(1000),
    topic: z.string().trim().max(100).nullable(),
    text: z.string().trim().min(1).max(5000),
    options: z.array(z.string().trim().min(1).max(2000)).max(5),
    correct_index: z.number().int().min(0).max(4).nullable(),
    answer_confirmed: z.boolean(),
    explanation: z.string().trim().max(5000).nullable(),
    images: z.array(z.string().max(200)).max(10),
  })
  .refine((x) => x.correct_index === null || x.correct_index < x.options.length, 'Juist antwoord bestaat niet')

const Body = z.object({
  batch_id: z.string().uuid(),
  items: z.array(Item).min(1).max(2000),
})

export default handler(async (req) => {
  const caller = await requireCaller(req, { admin: true })
  const body = Body.parse(await readJson(req, 5_000_000))
  const { db } = caller

  const { data: batch } = await db.from('import_batches').select('id, subject_id, status').eq('id', body.batch_id).maybeSingle()
  if (!batch) throw new HttpError(404, 'Import niet gevonden')
  if (batch.status !== 'voorbeeld') throw new HttpError(409, 'Deze import is al afgerond')

  const prefix = `batches/${batch.id}/`
  const copied: { qid: string; path: string }[] = []
  const payload = []
  for (const it of body.items) {
    const qid = randomUUID()
    const images: string[] = []
    for (const [n, src] of it.images.entries()) {
      if (!src.startsWith(prefix) || src.includes('..')) throw new HttpError(400, 'Ongeldig afbeeldingspad')
      const { data: blob, error } = await db.storage.from('imports').download(src)
      if (error || !blob) throw new HttpError(400, `Afbeelding ${src} niet gevonden`)
      const ext = (src.split('.').pop() ?? 'png').toLowerCase()
      const dest = `${qid}/${n + 1}.${ext}`
      const up = await db.storage.from('question-images').upload(dest, blob, { contentType: blob.type || `image/${ext}`, upsert: true })
      if (up.error) throw new HttpError(500, `Afbeelding opslaan mislukt: ${up.error.message}`)
      copied.push({ qid, path: dest })
      images.push(dest)
    }
    payload.push({
      id: qid,
      section_name: it.section_name,
      section_order: it.section_order,
      topic: it.topic,
      text: it.text,
      options: it.options,
      correct_index: it.correct_index,
      answer_confirmed: it.answer_confirmed,
      explanation: it.explanation,
      images,
      source_ref: `${it.ref}`,
    })
  }

  const { data, error } = await db.rpc('admin_import', {
    p: { subject_id: batch.subject_id, batch_id: batch.id, items: payload },
  })
  if (error) {
    await cleanup(copied.map((c) => c.path))
    throw new HttpError(400, `Import mislukt: ${error.message}`)
  }
  const rows = data as { index: number; result: string; question_id?: string; status?: string }[]

  // Afbeeldingen van niet-toegevoegde vragen opruimen
  const addedIds = new Set(rows.filter((r) => r.result === 'toegevoegd').map((r) => r.question_id))
  await cleanup(copied.filter((c) => !addedIds.has(c.qid)).map((c) => c.path))
  // Tijdelijke afbeeldingen opruimen (het .docx zelf blijft bewaard)
  const { data: staged } = await db.storage.from('imports').list(`batches/${batch.id}`)
  if (staged?.length) await db.storage.from('imports').remove(staged.map((f) => `${prefix}${f.name}`))

  async function cleanup(paths: string[]) {
    if (paths.length) await db.storage.from('question-images').remove(paths)
  }

  const result: CommitResult = {
    added: rows.filter((r) => r.result === 'toegevoegd').length,
    existing: rows.filter((r) => r.result === 'bestaat_al').length,
    invalid: rows.filter((r) => r.result === 'ongeldig').length,
    incomplete: rows.filter((r) => r.status === 'onvolledig').length,
    results: rows.map((r) => ({ ref: body.items[r.index].ref, result: r.result, question_id: r.question_id, status: r.status })),
  }
  return json(200, result)
})
