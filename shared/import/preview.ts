/** Gedeelde typen tussen de import-functions en de beheerpagina (Excel-import). */
import type { QuestionMeta } from './excelQuestions'

export type RowAction = 'nieuw' | 'bijwerken' | 'aanvullen' | 'ongewijzigd' | 'bestaat_al' | 'dubbel_in_bestand' | 'fout'

export interface PreviewRow {
  /** rijnummer in Excel */
  row: number
  action: RowAction
  /** id van de bestaande vraag (bijwerken / aanvullen / ongewijzigd / bestaat_al) */
  id: string | null
  text: string
  options: string[]
  correct_index: number | null
  answer_confirmed: boolean
  explanation: string | null
  /** bestandsnamen */
  images: string[]
  status: 'actief' | 'inactief'
  /** extra velden die geschreven worden (null = niet wijzigen) */
  meta: QuestionMeta
  /** wat er wijzigt t.o.v. de huidige vraag */
  changes: string[]
  errors: string[]
  warnings: string[]
}

export interface ImportPreview {
  batch_id: string
  subject_id: string
  file_name: string
  rows: PreviewRow[]
  problems: string[]
  counts: Record<RowAction, number>
}

export interface CommitRow {
  row: number
  id: string | null
  text: string
  options: string[]
  correct_index: number | null
  answer_confirmed: boolean
  explanation: string | null
  images: string[]
  status: 'actief' | 'inactief'
  meta: QuestionMeta
}

export interface CommitResult {
  added: number
  updated: number
  unchanged: number
  existing: number
  failed: number
  incomplete: number
  results: { row: number; result: string; question_id?: string; message?: string; status?: string }[]
}
