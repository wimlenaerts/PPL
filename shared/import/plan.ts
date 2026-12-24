/**
 * Fase 2 van de import: per vak beslissen wat elke Excel-rij doet, zonder
 * iets te overschrijven of resultaten te verliezen. Pure functies (geen
 * database), zodat alles los te testen is.
 *
 * Herkennen, binnen het vak, in deze volgorde:
 *   1. id (uit een export)
 *   2. vraag_code
 *   3. match_sleutel uit Excel, vergeleken met de vingerafdruk in de database
 *   4. dezelfde vraag en antwoorden (vingerafdruk van de huidige Excel-tekst)
 *   5. exact dezelfde genormaliseerde vraagtekst, als die in database én
 *      bestand precies één keer voorkomt
 *   6. anders nieuw; lijkt de vraag sterk op een bestaande, dan twijfelgeval.
 * Eén databasevraag hoort bij hoogstens één rij. Spreken id, code en
 * sleutel elkaar tegen, dan is de rij een conflict.
 *
 * Aanvullen:
 *   - leeg in de database, ingevuld in Excel  -> aanvullen
 *   - leeg in Excel                           -> niets (wist nooit iets)
 *   - juist onbekend en Excel heeft een letter -> aanvullen
 *   - andere vraag- of antwoordtekst          -> tekstverbetering (standaard aan)
 *   - ander juist antwoord                    -> conflict, nooit automatisch
 *   - ander ingevuld veld                     -> verschil, huidige waarde blijft
 *                                                (tenzij "alles uit Excel" voor dat veld)
 */
import { META_LABELS, type ExcelRow, type QuestionMeta } from './excelQuestions'
import { matchKey, matchNorm } from './matchKey'
import { fpQuestionNorm } from './dedup'
import { letterReference } from './letterRef'

export interface DbImage { name: string; path: string; sha256: string | null }

export interface DbQuestion {
  id: string
  subject_id: string
  text: string
  status: 'actief' | 'onvolledig' | 'inactief'
  answer_confirmed: boolean
  /** in volgorde van positie */
  options: { id: string; text: string }[]
  correct_option_id: string | null
  explanation: string | null
  meta: QuestionMeta
  match_key: string | null
  images: DbImage[]
  updated_at: string
  /** extra uitleg overgenomen uit een notitie: een import wijzigt ze niet */
  extra_locked?: boolean
}

export interface ZipImageInfo { name: string; sha256: string }

export type PlanKind = 'nieuw' | 'aangevuld' | 'tekst' | 'ongewijzigd' | 'twijfel' | 'conflict' | 'dubbel' | 'fout'
export const PLAN_KINDS: PlanKind[] = ['nieuw', 'aangevuld', 'tekst', 'ongewijzigd', 'twijfel', 'conflict', 'dubbel', 'fout']

export type FieldKey =
  | 'explanation' | 'answer_confirmed' | 'status' | 'images'
  | 'question_code' | 'topic' | 'source' | 'source_detail' | 'extra_explanation' | 'fixed_order' | 'added_on'

export const FIELD_LABELS: Record<FieldKey, string> = {
  explanation: 'uitleg', answer_confirmed: 'bevestigd', status: 'status', images: 'afbeeldingen',
  ...META_LABELS,
}

export interface FieldChange { field: FieldKey; label: string; old: string | null; new: string | null }

export interface TextChange {
  oldText: string
  oldOptions: string[]
  /** per Excel-antwoord: id van de bestaande antwoordoptie, of null (nieuw antwoord) */
  optionIds: (string | null)[]
  /** de antwoorden staan in de database in een andere volgorde (gekoppeld op inhoud) */
  reordered: boolean
}

export interface ImageState { name: string; state: 'nieuw' | 'zelfde' | 'anders' | 'ontbreekt' }

export interface Candidate { id: string; text: string; code: string | null; score: number; linked: PlanRow }

export interface PlanRow {
  row: number
  kind: PlanKind
  /** bestaande vraag (null bij nieuw) */
  qid: string | null
  via: 'id' | 'code' | 'sleutel' | 'inhoud' | 'tekst' | 'twijfel' | null
  text: string
  options: string[]
  textChange: TextChange | null
  /** juist antwoord aanvullen: index in de Excel-antwoorden */
  correctFill: number | null
  fills: FieldChange[]
  diffs: FieldChange[]
  candidates: Candidate[]
  images: ImageState[]
  conflicts: string[]
  errors: string[]
  warnings: string[]
}

export interface PlanInput {
  subjectId: string
  rows: ExcelRow[]
  db: DbQuestion[]
  zip: ZipImageInfo[]
  hasZip: boolean
}

export interface Plan {
  rows: PlanRow[]
  counts: Record<PlanKind, number> & { figuren_ontbreken: number }
  /** vragen van het vak die in de database staan maar niet in het bestand */
  notInExcel: number
  unusedZip: string[]
}

const LETTERS = ['A', 'B', 'C', 'D', 'E']
const SIMILAR = 0.8

// ---------------------------------------------------------------------
// hulpfuncties
// ---------------------------------------------------------------------

/** Gelijkenis tussen twee vraagteksten (0..1), op lettergroepjes van 2. */
export function similarity(a: string, b: string): number {
  const x = fpQuestionNorm(a), y = fpQuestionNorm(b)
  if (!x || !y) return 0
  if (x === y) return 1
  const grams = (s: string) => {
    const m = new Map<string, number>()
    for (let i = 0; i < s.length - 1; i++) m.set(s.slice(i, i + 2), (m.get(s.slice(i, i + 2)) ?? 0) + 1)
    return m
  }
  const ga = grams(x), gb = grams(y)
  let both = 0
  for (const [g, n] of ga) both += Math.min(n, gb.get(g) ?? 0)
  return (2 * both) / (x.length - 1 + y.length - 1)
}

/** Koppelt de Excel-antwoorden aan de bestaande antwoordopties. */
export function mapOptions(excel: string[], db: { id: string; text: string }[]) {
  const e = excel.map(matchNorm), d = db.map((o) => matchNorm(o.text))
  const ids: (string | null)[] = excel.map(() => null)
  const used = new Set<number>()
  let reordered = false
  if (e.length === d.length && e.every((v, i) => v === d[i])) {
    return { ids: db.map((o) => o.id) as (string | null)[], reordered: false, unused: [] as string[] }
  }
  // eerst dezelfde inhoud (eventueel op een andere plaats)
  e.forEach((v, i) => {
    const j = d.findIndex((w, k) => w === v && !used.has(k))
    if (j >= 0) { ids[i] = db[j].id; used.add(j); if (i !== j) reordered = true }
  })
  // dan dezelfde plaats: verbeterde tekst van hetzelfde antwoord
  e.forEach((_, i) => {
    if (ids[i] === null && i < db.length && !used.has(i)) { ids[i] = db[i].id; used.add(i) }
  })
  const unused = db.filter((_, k) => !used.has(k)).map((o) => o.id)
  return { ids, reordered, unused }
}

const show = (v: unknown): string | null =>
  v === null || v === undefined || v === '' ? null : typeof v === 'boolean' ? (v ? 'ja' : 'nee') : String(v)

function emptyRow(r: ExcelRow): PlanRow {
  return {
    row: r.row, kind: 'nieuw', qid: null, via: null, text: r.text, options: r.options, textChange: null,
    correctFill: null, fills: [], diffs: [], candidates: [], images: [], conflicts: [], errors: [...r.errors], warnings: [...r.warnings],
  }
}

function finish(p: PlanRow): PlanRow {
  if (p.errors.length) p.kind = 'fout'
  else if (p.conflicts.length) p.kind = 'conflict'
  else if (p.kind === 'twijfel' || p.kind === 'dubbel' || p.kind === 'nieuw') { /* blijft */ }
  else if (p.textChange) p.kind = 'tekst'
  else if (p.fills.length || p.correctFill !== null) p.kind = 'aangevuld'
  else p.kind = 'ongewijzigd'
  return p
}

/** Vergelijkt een Excel-rij met de gekoppelde databasevraag. */
export function compareRow(r: ExcelRow, q: DbQuestion, zip: Map<string, string>, hasZip: boolean, via: PlanRow['via']): PlanRow {
  const p = emptyRow(r)
  p.qid = q.id
  p.via = via
  p.kind = 'ongewijzigd'
  const dbOpts = q.options.map((o) => o.text)

  // tekst en antwoorden
  const m = mapOptions(r.options, q.options)
  if (m.unused.length) {
    p.conflicts.push(`In de vragenbank heeft deze vraag ${q.options.length} antwoorden, in Excel ${r.options.length}. Een antwoord verwijderen gebeurt nooit automatisch (er kunnen antwoorden van gebruikers aan hangen): pas het aan via Beheer › Vragen.`)
  }
  if (r.text !== q.text || r.options.join('\u0000') !== dbOpts.join('\u0000')) {
    p.textChange = { oldText: q.text, oldOptions: dbOpts, optionIds: m.ids, reordered: m.reordered }
    if (m.reordered) p.warnings.push('De antwoorden staan in de vragenbank in een andere volgorde dan in Excel. Ze zijn op inhoud gekoppeld, zodat bewaarde antwoorden blijven kloppen. Kijk dit na.')
  }

  // juist antwoord
  if (r.correct_index !== null) {
    const dbIdx = q.correct_option_id ? m.ids.indexOf(q.correct_option_id) : -1
    if (!q.correct_option_id) p.correctFill = r.correct_index
    else if (dbIdx !== r.correct_index) {
      const dbText = q.options.find((o) => o.id === q.correct_option_id)?.text ?? '?'
      p.conflicts.push(`Juist antwoord verschilt: in Excel ${LETTERS[r.correct_index]} ("${r.options[r.correct_index]}"), in de vragenbank "${dbText}". Wordt nooit automatisch gewijzigd.`)
    }
  }

  const cmp = (field: FieldKey, excel: unknown, db: unknown) => {
    if (excel === null || excel === undefined || excel === '') return
    if (excel === db) return
    const c: FieldChange = { field, label: FIELD_LABELS[field], old: show(db), new: show(excel) }
    if (db === null || db === undefined || db === '') p.fills.push(c)
    else p.diffs.push(c)
  }
  cmp('explanation', r.explanation, q.explanation)
  if (r.confirmed_set !== false && r.answer_confirmed !== q.answer_confirmed) {
    const c: FieldChange = { field: 'answer_confirmed', label: FIELD_LABELS.answer_confirmed, old: show(q.answer_confirmed), new: show(r.answer_confirmed) }
    if (r.answer_confirmed) p.fills.push(c)
    else p.diffs.push(c)
  }
  if (r.status_set !== false) {
    const dbSt = q.status === 'inactief' ? 'inactief' : 'actief'
    if (r.status !== dbSt) p.diffs.push({ field: 'status', label: FIELD_LABELS.status, old: dbSt, new: r.status })
  }
  for (const k of ['question_code', 'topic', 'source', 'source_detail', 'extra_explanation', 'added_on'] as const) cmp(k, r.meta[k], q.meta[k])
  if (q.extra_locked) {
    const d = p.diffs.find((c) => c.field === 'extra_explanation')
    if (d) d.label += ' (vergrendeld: overgenomen uit een notitie, blijft staan)'
  }

  // vaste volgorde: ja vult aan, nee tegenover ja is een verschil
  const ref = letterReference(r.options)
  const wantFixed = r.meta.fixed_order === true || (ref !== null && r.meta.fixed_order !== false)
  if (ref) p.warnings.push(`Antwoord verwijst naar een letter ("${ref}"): de antwoorden blijven in vaste volgorde.`)
  if (wantFixed && !q.meta.fixed_order) p.fills.push({ field: 'fixed_order', label: FIELD_LABELS.fixed_order, old: 'nee', new: 'ja' })
  else if (r.meta.fixed_order === false && q.meta.fixed_order) p.diffs.push({ field: 'fixed_order', label: FIELD_LABELS.fixed_order, old: 'ja', new: 'nee' })

  // afbeeldingen
  const dbNames = q.images.map((i) => i.name)
  if (r.images.length) {
    const same = r.images.join('|') === dbNames.join('|')
    p.images = r.images.map((name) => {
      const dbImg = q.images.find((i) => i.name === name)
      const z = zip.get(name)
      if (dbImg) return { name, state: z && dbImg.sha256 && z !== dbImg.sha256 ? 'anders' : 'zelfde' }
      return { name, state: z ? 'nieuw' : 'ontbreekt' }
    })
    if (!dbNames.length) p.fills.push({ field: 'images', label: FIELD_LABELS.images, old: null, new: r.images.join('; ') })
    else if (!same) p.diffs.push({ field: 'images', label: FIELD_LABELS.images, old: dbNames.join('; '), new: r.images.join('; ') })
    for (const i of p.images) {
      if (i.state === 'ontbreekt') p.warnings.push(`Afbeelding "${i.name}" niet gevonden${hasZip ? ' in het zip-bestand' : ': kies het zip-bestand met de afbeeldingen'}.`)
      if (i.state === 'anders') p.warnings.push(`Afbeelding "${i.name}" heeft een andere inhoud dan in de vragenbank. Standaard blijft de huidige.`)
    }
  }
  return finish(p)
}

function newRow(r: ExcelRow, zip: Map<string, string>, hasZip: boolean): PlanRow {
  const p = emptyRow(r)
  p.kind = 'nieuw'
  p.images = r.images.map((name) => ({ name, state: zip.has(name) ? 'nieuw' : 'ontbreekt' }))
  for (const i of p.images) {
    if (i.state === 'ontbreekt') p.warnings.push(`Afbeelding "${i.name}" niet gevonden${hasZip ? ' in het zip-bestand' : ': kies het zip-bestand met de afbeeldingen'}. De vraag wordt zonder deze afbeelding toegevoegd.`)
  }
  const ref = letterReference(r.options)
  if (ref) p.warnings.push(`Antwoord verwijst naar een letter ("${ref}"): de antwoorden blijven in vaste volgorde.`)
  return finish(p)
}

// ---------------------------------------------------------------------
// plan per vak
// ---------------------------------------------------------------------

export async function planSubject(input: PlanInput): Promise<Plan> {
  const zip = new Map(input.zip.map((z) => [z.name, z.sha256]))
  const db = input.db.filter((q) => q.subject_id === input.subjectId)
  const byId = new Map(input.db.map((q) => [q.id, q]))
  const byCode = new Map<string, DbQuestion>()
  const byKey = new Map<string, DbQuestion[]>()
  const byNorm = new Map<string, DbQuestion[]>()
  for (const q of db) {
    if (q.meta.question_code) byCode.set(q.meta.question_code, q)
    if (q.match_key) byKey.set(q.match_key, [...(byKey.get(q.match_key) ?? []), q])
    const n = fpQuestionNorm(q.text)
    byNorm.set(n, [...(byNorm.get(n) ?? []), q])
  }
  const valid = input.rows.filter((r) => !r.errors.length)
  const fileNorm = new Map<string, number>()
  for (const r of valid) { const n = fpQuestionNorm(r.text); fileNorm.set(n, (fileNorm.get(n) ?? 0) + 1) }
  const ownKey = new Map<number, string>()
  for (const r of valid) ownKey.set(r.row, await matchKey(r.text, r.options))

  const linked = new Map<string, number>() // qid -> rij
  const out = new Map<number, PlanRow>()
  const link = (r: ExcelRow, q: DbQuestion, via: PlanRow['via']) => {
    const earlier = linked.get(q.id)
    if (earlier !== undefined) {
      const p = emptyRow(r)
      p.qid = q.id
      p.conflicts.push(`Deze vraag is al gekoppeld aan rij ${earlier} (zelfde vraag in de vragenbank). Eén vraag kan maar bij één rij horen.`)
      out.set(r.row, finish(p))
      return
    }
    linked.set(q.id, r.row)
    out.set(r.row, compareRow(r, q, zip, input.hasZip, via))
  }

  // ronde 1: id, vraag_code, match_sleutel uit Excel
  for (const r of input.rows) {
    if (r.errors.length) { out.set(r.row, finish(emptyRow(r))); continue }
    const found: { via: PlanRow['via']; q: DbQuestion }[] = []
    const problems: string[] = []
    if (r.id) {
      const q = byId.get(r.id)
      if (!q) problems.push('Deze id bestaat niet (meer) in dit vak. Maak de id leeg om de rij als nieuwe vraag toe te voegen.')
      else found.push({ via: 'id', q })
    }
    if (r.meta.question_code) {
      const q = byCode.get(r.meta.question_code)
      if (q) found.push({ via: 'code', q })
    }
    if (r.match_key) {
      const qs = byKey.get(r.match_key) ?? []
      if (qs.length === 1) found.push({ via: 'sleutel', q: qs[0] })
      else if (qs.length > 1 && !found.some((f) => qs.includes(f.q))) {
        problems.push(`Er staan ${qs.length} vragen met deze match_sleutel in de vragenbank (dubbels). Voeg ze eerst samen via Beheer › Dubbels.`)
      }
    }
    const distinct = [...new Set(found.map((f) => f.q.id))]
    if (problems.length && r.id) {
      const p = emptyRow(r); p.errors.push(...problems); out.set(r.row, finish(p)); continue
    }
    if (distinct.length > 1) {
      const p = emptyRow(r)
      p.conflicts.push(`id, vraag_code en match_sleutel wijzen naar verschillende vragen: ${found.map((f) => `${f.via} → "${f.q.text.slice(0, 60)}"${f.q.meta.question_code ? ` (${f.q.meta.question_code})` : ''}`).join('; ')}.`)
      out.set(r.row, finish(p)); continue
    }
    if (problems.length) {
      const p = emptyRow(r); p.conflicts.push(...problems); out.set(r.row, finish(p)); continue
    }
    if (distinct.length === 1) link(r, found[0].q, found[0].via)
  }

  // ronde 2: zelfde vraag en antwoorden (huidige tekst)
  for (const r of valid) {
    if (out.has(r.row)) continue
    const qs = (byKey.get(ownKey.get(r.row)!) ?? []).filter((q) => !linked.has(q.id))
    if (qs.length >= 1) link(r, qs[0], 'inhoud')
  }

  // ronde 3: exact dezelfde vraagtekst, één keer in database en bestand
  for (const r of valid) {
    if (out.has(r.row)) continue
    const n = fpQuestionNorm(r.text)
    const qs = byNorm.get(n) ?? []
    if (qs.length === 1 && fileNorm.get(n) === 1 && !linked.has(qs[0].id)) link(r, qs[0], 'tekst')
  }

  // ronde 4: nieuw, dubbel in het bestand of twijfel
  const newKeys = new Map<string, number>()
  for (const r of valid) {
    if (out.has(r.row)) continue
    const k = ownKey.get(r.row)!
    const sameDb = (byKey.get(k) ?? []).find((q) => linked.has(q.id))
    if (sameDb) {
      const p = emptyRow(r)
      p.kind = 'dubbel'
      p.warnings.push(`Zelfde vraag als rij ${linked.get(sameDb.id)}: wordt maar één keer verwerkt.`)
      out.set(r.row, finish(p)); continue
    }
    if (newKeys.has(k)) {
      const p = emptyRow(r)
      p.kind = 'dubbel'
      p.warnings.push(`Zelfde vraag als rij ${newKeys.get(k)}: wordt maar één keer toegevoegd.`)
      out.set(r.row, finish(p)); continue
    }
    newKeys.set(k, r.row)
    const cands = db
      .filter((q) => !linked.has(q.id))
      .map((q) => ({ q, score: similarity(r.text, q.text) }))
      .filter((c) => c.score >= SIMILAR)
      .sort((a, b) => b.score - a.score)
      .slice(0, 3)
    if (cands.length) {
      const p = newRow(r, zip, input.hasZip)
      p.kind = 'twijfel'
      p.candidates = cands.map(({ q, score }) => ({
        id: q.id, text: q.text, code: q.meta.question_code, score: Math.round(score * 100) / 100,
        linked: compareRow(r, q, zip, input.hasZip, 'twijfel'),
      }))
      p.warnings.unshift('Lijkt sterk op een bestaande vraag. Kies of het dezelfde vraag is, of een nieuwe.')
      out.set(r.row, p)
    } else out.set(r.row, newRow(r, zip, input.hasZip))
  }

  const rows = input.rows.map((r) => out.get(r.row)!)
  const counts = Object.fromEntries(PLAN_KINDS.map((k) => [k, 0])) as Plan['counts']
  counts.figuren_ontbreken = 0
  const used = new Set<string>()
  for (const p of rows) {
    counts[p.kind]++
    for (const i of p.images) {
      used.add(i.name)
      if (i.state === 'ontbreekt' && p.kind !== 'fout' && p.kind !== 'conflict') counts.figuren_ontbreken++
    }
  }
  const notInExcel = db.filter((q) => !linked.has(q.id) && !rows.some((p) => p.candidates.some((c) => c.id === q.id))).length
  const unusedZip = input.zip.map((z) => z.name).filter((n) => !used.has(n))
  return { rows, counts, notInExcel, unusedZip }
}

// ---------------------------------------------------------------------
// keuzes van de beheerder -> wijzigingen voor de database
// ---------------------------------------------------------------------

export interface Decisions {
  /** rijen waarvan de tekstverbetering NIET doorgevoerd wordt */
  skipText: number[]
  /** velden waarvoor bij een verschil de waarde uit Excel genomen wordt */
  takeExcel: FieldKey[]
  /** twijfelgevallen: rij -> id van de bestaande vraag, 'nieuw' of 'overslaan' (standaard) */
  doubt: Record<string, string>
  /** rijen waarvan een afbeelding met andere inhoud vervangen wordt */
  replaceImages: number[]
  /** ook vergrendelde extra uitleg (overgenomen uit een notitie) vervangen */
  unlockExtra?: boolean
}

export const NO_DECISIONS: Decisions = { skipText: [], takeExcel: [], doubt: {}, replaceImages: [] }

export interface OpImage { name: string; from: 'zip' | 'db'; path?: string; sha256?: string | null; replace?: boolean }

export interface InsertOp {
  op: 'insert'
  row: number
  text: string
  options: string[]
  correct_index: number | null
  answer_confirmed: boolean
  explanation: string | null
  status: 'actief' | 'inactief'
  meta: Partial<QuestionMeta>
  images: OpImage[]
}

export interface UpdateOp {
  op: 'update'
  row: number
  id: string
  text?: string
  options?: { id: string | null; text: string }[]
  /** juist antwoord: id van een bestaande optie, of index in options */
  correct_option_id?: string
  correct_index?: number
  answer_confirmed?: boolean
  explanation?: string | null
  status?: 'actief' | 'inactief'
  meta?: Partial<QuestionMeta>
  images?: OpImage[]
  unlock_extra?: boolean
}

export type ImportOp = InsertOp | UpdateOp

/** Welke rij uiteindelijk geldt (twijfel opgelost) en wat er gebeurt. */
export function resolveRow(p: PlanRow, d: Decisions): PlanRow | null {
  if (p.kind !== 'twijfel') return p
  const choice = d.doubt[String(p.row)] ?? 'overslaan'
  if (choice === 'overslaan') return null
  if (choice === 'nieuw') return { ...p, kind: 'nieuw', candidates: [] }
  return p.candidates.find((c) => c.id === choice)?.linked ?? null
}

export function buildOps(plan: Plan, rows: ExcelRow[], db: DbQuestion[], d: Decisions): ImportOp[] {
  const excel = new Map(rows.map((r) => [r.row, r]))
  const byId = new Map(db.map((q) => [q.id, q]))
  const ops: ImportOp[] = []
  const taken = new Set<string>()
  for (const raw of plan.rows) {
    const p = resolveRow(raw, d)
    if (!p) continue
    const r = excel.get(p.row)!
    if (p.kind === 'fout' || p.kind === 'conflict' || p.kind === 'dubbel' || p.kind === 'twijfel') continue
    if (p.kind === 'nieuw') {
      const meta: Partial<QuestionMeta> = {}
      for (const [k, v] of Object.entries(r.meta)) if (v !== null) (meta as Record<string, unknown>)[k] = v
      if (letterReference(r.options) && r.meta.fixed_order !== false) meta.fixed_order = true
      ops.push({
        op: 'insert', row: p.row, text: r.text, options: r.options, correct_index: r.correct_index,
        answer_confirmed: r.answer_confirmed, explanation: r.explanation, status: r.status, meta,
        images: p.images.filter((i) => i.state === 'nieuw').map((i) => ({ name: i.name, from: 'zip' })),
      })
      continue
    }
    const q = byId.get(p.qid!)
    if (!q || taken.has(q.id)) continue
    taken.add(q.id)
    const op: UpdateOp = { op: 'update', row: p.row, id: q.id }
    const useText = p.textChange && !d.skipText.includes(p.row)
    if (useText && p.textChange) {
      op.text = r.text
      op.options = r.options.map((t, i) => ({ id: p.textChange!.optionIds[i], text: t }))
    }
    if (p.correctFill !== null) {
      const ids = p.textChange?.optionIds ?? q.options.map((o) => o.id)
      const id = ids[p.correctFill]
      if (id) op.correct_option_id = id
      else if (useText) op.correct_index = p.correctFill
    }
    const meta: Partial<QuestionMeta> = {}
    const apply = (c: FieldChange) => {
      if (c.field === 'extra_explanation' && q.extra_locked) {
        if (!d.unlockExtra || !d.takeExcel.includes('extra_explanation')) return
        op.unlock_extra = true
      }
      switch (c.field) {
        case 'explanation': op.explanation = r.explanation; break
        case 'answer_confirmed': op.answer_confirmed = r.answer_confirmed; break
        case 'status': op.status = r.status; break
        case 'fixed_order': meta.fixed_order = c.new === 'ja'; break
        case 'images': op.images = imagesFor(p, q, d); break
        default: (meta as Record<string, unknown>)[c.field] = r.meta[c.field as keyof QuestionMeta]
      }
    }
    p.fills.forEach(apply)
    p.diffs.filter((c) => d.takeExcel.includes(c.field)).forEach(apply)
    if (!op.images && d.replaceImages.includes(p.row) && p.images.some((i) => i.state === 'anders')) op.images = imagesFor(p, q, d)
    if (Object.keys(meta).length) op.meta = meta
    if (Object.keys(op).length > 3) ops.push(op)
  }
  return ops
}

function imagesFor(p: PlanRow, q: DbQuestion, d: Decisions): OpImage[] {
  const replace = d.replaceImages.includes(p.row)
  const out: OpImage[] = []
  for (const i of p.images) {
    const dbImg = q.images.find((x) => x.name === i.name)
    if (dbImg && !(i.state === 'anders' && replace)) out.push({ name: i.name, from: 'db', path: dbImg.path })
    else if (i.state === 'nieuw' || (i.state === 'anders' && replace)) out.push({ name: i.name, from: 'zip', replace: !!dbImg })
  }
  return out
}
