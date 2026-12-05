/** Gedeelde typen tussen de import-functions en de beheerpagina. */
export interface PreviewQuestion {
  ref: string
  number: number
  text: string
  options: string[]
  correct_index: number | null
  answer_confirmed: boolean
  explanation: string | null
  /** paden in de bucket "imports" (tijdelijk) */
  images: string[]
  status: 'actief' | 'onvolledig' | 'overgeslagen' | 'dubbel' | 'bestaat_al'
  include: boolean
  issues: string[]
  duplicate_of: string | null
  possible_duplicate_of: string | null
  existing_question_id: string | null
  topic: string | null
}

export interface PreviewPart {
  number: number
  name: string
  order: number
  report: {
    found: number
    importable: number
    withoutAnswer: number
    unconfirmed: number
    duplicates: number
    possibleDuplicates: number
    skipped: number
    images: number
    existing: number
  }
  questions: PreviewQuestion[]
}

export interface ImportPreview {
  batch_id: string
  subject_id: string
  file_name: string
  title: string | null
  format: string
  parts: PreviewPart[]
  warnings: string[]
  removed_sentences: { ref: string | null; sentence: string; reason: string }[]
}

export interface CommitItem {
  ref: string
  section_name: string
  section_order: number
  topic: string | null
  text: string
  options: string[]
  correct_index: number | null
  answer_confirmed: boolean
  explanation: string | null
  images: string[]
}

export interface CommitResult {
  added: number
  existing: number
  invalid: number
  incomplete: number
  results: { ref: string; result: string; question_id?: string; status?: string }[]
}
