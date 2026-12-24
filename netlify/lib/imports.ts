/** Gedeelde hulpfuncties voor de import-functions. */
import type { SupabaseClient } from '@supabase/supabase-js'
import { HttpError } from './server'
import type { ExistingQuestion } from '../../shared/import/classify'
import type { QuestionMeta } from '../../shared/import/excelQuestions'

const MAX_BYTES = 50 * 1024 * 1024

export type { ExistingQuestion }

export async function download(db: SupabaseClient, path: string): Promise<Uint8Array> {
  const { data, error } = await db.storage.from('imports').download(path)
  if (error || !data) throw new HttpError(400, 'Geüpload bestand niet gevonden')
  if (data.size > MAX_BYTES) throw new HttpError(413, 'Bestand is te groot (max. 50 MB)')
  return new Uint8Array(await data.arrayBuffer())
}

type Key = { correct_option_id: string | null; explanation: string | null; extra_explanation: string | null }

/** Huidige toestand van bestaande vragen (enkel admin kan de sleutels lezen). */
export async function loadExisting(db: SupabaseClient, ids: string[]): Promise<Map<string, ExistingQuestion>> {
  const out = new Map<string, ExistingQuestion>()
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100)
    const { data, error } = await db
      .from('questions')
      .select('id, subject_id, text, status, answer_confirmed, question_code, topic, source, source_detail, fixed_order, added_on, question_options(id, text, position), question_keys(correct_option_id, explanation, extra_explanation), question_images(storage_path, sort_order)')
      .in('id', chunk)
    if (error) throw new HttpError(500, 'Bestaande vragen ophalen mislukt')
    for (const q of data as unknown as {
      id: string; subject_id: string; text: string; status: string; answer_confirmed: boolean
      question_code: string | null; topic: string | null; source: string | null; source_detail: string | null
      fixed_order: boolean; added_on: string | null
      question_options: { id: string; text: string; position: number }[]
      question_keys: Key | Key[] | null
      question_images: { storage_path: string; sort_order: number }[]
    }[]) {
      const opts = [...q.question_options].sort((a, b) => a.position - b.position)
      const key = Array.isArray(q.question_keys) ? q.question_keys[0] : q.question_keys
      const ci = key?.correct_option_id ? opts.findIndex((o) => o.id === key.correct_option_id) : -1
      out.set(q.id, {
        id: q.id, subject_id: q.subject_id, text: q.text, status: q.status, answer_confirmed: q.answer_confirmed,
        options: opts.map((o) => o.text), correct_index: ci >= 0 ? ci : null, explanation: key?.explanation ?? null,
        images: [...q.question_images].sort((a, b) => a.sort_order - b.sort_order).map((im) => im.storage_path.split('/').pop() ?? ''),
        meta: {
          question_code: q.question_code, topic: q.topic, source: q.source, source_detail: q.source_detail,
          extra_explanation: key?.extra_explanation ?? null, fixed_order: q.fixed_order, added_on: q.added_on,
        } satisfies QuestionMeta,
      })
    }
  }
  return out
}

