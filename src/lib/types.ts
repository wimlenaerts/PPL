export type Role = 'user' | 'admin'
export type QuestionStatus = 'actief' | 'onvolledig' | 'inactief'
export type AttemptKind = 'test' | 'flashcards'
export type AttemptMode = 'oefen' | 'examen'
export type Selection = 'alle' | 'nieuw' | 'fout' | 'gemarkeerd' | 'moeilijk' | 'moeilijk_iedereen'
export type ImageFilter = 'alle' | 'met' | 'zonder'

export interface Profile {
  id: string
  email: string | null
  display_name: string | null
  role: Role
  active: boolean
  created_at: string
}

export interface Subject {
  id: string
  code: number
  name: string
  pass_mark: number
  exam_seconds_per_question: number
  sort_order: number
  active: boolean
}

export interface Section {
  id: string
  subject_id: string
  name: string
  sort_order: number
}

export interface Question {
  id: string
  subject_id: string
  section_id: string | null
  topic: string | null
  text: string
  status: QuestionStatus
  answer_confirmed: boolean
  created_at: string
  updated_at: string
}

export interface OptionItem {
  id: string
  text: string
}

export interface AttemptQuestion {
  question_id: string
  position: number
  subject_id: string
  section_id: string | null
  topic: string | null
  text: string
  answer_confirmed: boolean
  marked: boolean
  done: boolean
  options: OptionItem[]
  images: string[]
  answered: boolean
  selected_option_id: string | null
  knew: boolean | null
  is_correct: boolean | null
  correct_option_id: string | null
  explanation: string | null
  extra_explanation?: string | null
  question_code?: string | null
  source?: string | null
  source_detail?: string | null
  fixed_order?: boolean
}

export interface AttemptSettings {
  kind: AttemptKind
  mode?: AttemptMode
  subject_id?: string | null
  section_ids?: string[]
  selection?: Selection
  images?: ImageFilter
  count: number
  from_list?: boolean
}

export interface AttemptDetail {
  id: string
  kind: AttemptKind
  mode: AttemptMode | null
  status: 'bezig' | 'ingediend'
  subject_id: string | null
  subject_name: string | null
  settings: AttemptSettings
  started_at: string
  submitted_at: string | null
  time_limit_s: number | null
  time_used_s: number
  current_index: number
  correct: number | null
  total: number | null
  score_pct: number | null
  pass_mark: number | null
  passed: boolean | null
  questions: AttemptQuestion[]
}

export interface AttemptRow {
  id: string
  kind: AttemptKind
  mode: AttemptMode | null
  subject_id: string | null
  status: 'bezig' | 'ingediend'
  started_at: string
  submitted_at: string | null
  time_used_s: number
  time_limit_s: number | null
  correct: number | null
  total: number | null
  score_pct: number | null
  pass_mark: number | null
  passed: boolean | null
  settings: AttemptSettings
}
