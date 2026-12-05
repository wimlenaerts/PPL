import { rpc } from './api'
import type { AttemptKind, AttemptMode, ImageFilter, Selection } from './types'

export interface StartOptions {
  kind: AttemptKind
  mode?: AttemptMode
  subject_id?: string | null
  section_ids?: string[]
  selection?: Selection
  images?: ImageFilter
  count: number
  question_ids?: string[]
}

export function startAttempt(o: StartOptions): Promise<string> {
  const p: Record<string, unknown> = { ...o }
  if (!o.subject_id) delete p.subject_id
  if (!o.section_ids?.length) delete p.section_ids
  if (!o.question_ids) delete p.question_ids
  if (o.kind === 'flashcards') delete p.mode
  return rpc<string>('start_attempt', { p })
}
