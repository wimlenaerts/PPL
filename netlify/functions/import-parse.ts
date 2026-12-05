/**
 * Stap 1 van een import (enkel admin): leest een geüpload .docx uit de
 * privébucket "imports", verwerkt het en geeft een voorbeeld terug.
 * Er wordt NOG NIETS in de vragenbank geschreven.
 */
import { z } from 'zod'
import { parseDocx } from '../../shared/import/parseQuestions'
import type { ImportPreview, PreviewPart, PreviewQuestion } from '../../shared/import/preview'
import { HttpError, handler, json, readJson, requireCaller } from '../lib/server'

const Body = z.object({
  subject_id: z.string().uuid(),
  storage_path: z.string().regex(/^uploads\/[0-9a-f-]{36}\.docx$/, 'Ongeldig bestandspad'),
  file_name: z.string().trim().min(1).max(255),
})

const MAX_DOCX_BYTES = 25 * 1024 * 1024

export default handler(async (req) => {
  const caller = await requireCaller(req, { admin: true })
  const body = Body.parse(await readJson(req, 10_000))
  const { db } = caller

  const { data: subject } = await db.from('subjects').select('id').eq('id', body.subject_id).maybeSingle()
  if (!subject) throw new HttpError(400, 'Onbekend vak')

  const { data: blob, error: dlErr } = await db.storage.from('imports').download(body.storage_path)
  if (dlErr || !blob) throw new HttpError(400, 'Geüpload bestand niet gevonden')
  if (blob.size > MAX_DOCX_BYTES) throw new HttpError(413, 'Bestand is te groot (max. 25 MB)')
  const bytes = new Uint8Array(await blob.arrayBuffer())

  let parsed
  try {
    parsed = await parseDocx(bytes)
  } catch (e) {
    throw new HttpError(400, (e as Error).message || 'Bestand kon niet gelezen worden')
  }

  const { data: batch, error: bErr } = await db
    .from('import_batches')
    .insert({ subject_id: body.subject_id, file_name: body.file_name, created_by: caller.userId })
    .select('id')
    .single()
  if (bErr || !batch) throw new HttpError(500, 'Importlogboek aanmaken mislukt')

  // Afbeeldingen tijdelijk in de importmap zetten (privé)
  const imagePaths = new Map<string, string>()
  let i = 0
  for (const img of parsed.images.values()) {
    const ext = img.contentType.split('/')[1].replace('jpeg', 'jpg')
    const path = `batches/${batch.id}/${++i}.${ext}`
    const { error } = await db.storage.from('imports').upload(path, img.data, { contentType: img.contentType, upsert: true })
    if (error) throw new HttpError(500, `Afbeelding opslaan mislukt: ${error.message}`)
    imagePaths.set(img.zipPath, path)
  }

  // Bestaan deze vragen al in de vragenbank (zelfde tekst + opties)?
  const candidates = parsed.parts.flatMap((p) => p.questions).filter((q) => q.status !== 'overgeslagen')
  const existing = new Map<string, string>()
  if (candidates.length) {
    const { data, error } = await db.rpc('admin_check_duplicates', {
      p_subject: body.subject_id,
      p_items: candidates.map((q) => ({ text: q.text, options: q.options.map((o) => o.text) })),
    })
    if (error) throw new HttpError(500, 'Controle op bestaande vragen mislukt')
    for (const row of data as { index: number; question_id: string | null }[]) {
      if (row.question_id) existing.set(candidates[row.index].ref, row.question_id)
    }
  }

  const parts: PreviewPart[] = parsed.parts.map((p) => {
    const questions: PreviewQuestion[] = p.questions.map((q) => {
      const ex = existing.get(q.ref) ?? null
      return {
        ref: q.ref,
        number: q.number,
        text: q.text,
        options: q.options.map((o) => o.text),
        correct_index: q.correctIndex,
        answer_confirmed: q.answerConfirmed,
        explanation: q.explanation,
        images: q.images.map((z) => imagePaths.get(z)).filter((x): x is string => !!x),
        status: ex && q.status !== 'dubbel' ? 'bestaat_al' : q.status,
        include: ex ? false : q.include,
        issues: ex ? [...q.issues, 'Bestaat al in de vragenbank (wordt niet opnieuw geïmporteerd)'] : q.issues,
        duplicate_of: q.duplicateOf,
        possible_duplicate_of: q.possibleDuplicateOf,
        existing_question_id: ex,
        topic: null,
      }
    })
    const existingCount = questions.filter((q) => q.status === 'bestaat_al').length
    return {
      number: p.number,
      name: p.name,
      order: p.order,
      report: {
        ...p.report,
        importable: questions.filter((q) => q.include).length,
        existing: existingCount,
      },
      questions,
    }
  })

  const preview: ImportPreview = {
    batch_id: batch.id,
    subject_id: body.subject_id,
    file_name: body.file_name,
    title: parsed.title,
    format: parsed.format,
    parts,
    warnings: parsed.warnings,
    removed_sentences: parsed.removedSentences,
  }

  await db
    .from('import_batches')
    .update({
      report: {
        title: parsed.title,
        format: parsed.format,
        parts: parts.map((p) => ({ number: p.number, name: p.name, ...p.report })),
        warnings: parsed.warnings,
        removed_sentences: parsed.removedSentences,
        source: body.storage_path,
      },
    })
    .eq('id', batch.id)

  return json(200, preview)
})
