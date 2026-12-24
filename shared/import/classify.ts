/**
 * Beslist per Excel-rij wat de import ermee doet. Pure functie (geen
 * database), zodat ze los te testen is. import-parse levert de gegevens aan.
 *
 *  nieuw              rij zonder id die nog niet bestaat
 *  bijwerken          rij met id (uit een export) die iets wijzigt
 *  aanvullen          rij zonder id die al bestaat, maar extra informatie heeft
 *                     (juist antwoord waar er geen was, uitleg, afbeelding):
 *                     de bestaande vraag wordt aangevuld, niets wordt overschreven
 *  ongewijzigd        rij met id zonder wijzigingen
 *  bestaat_al         rij zonder id die al bestaat: overgeslagen
 *  dubbel_in_bestand  zelfde vraag als een eerdere rij in dit bestand: overgeslagen
 *  fout               niet te importeren (reden in errors)
 */
import { META_KEYS, META_LABELS, emptyMeta, type ExcelRow, type QuestionMeta } from './excelQuestions'
import type { PreviewRow, RowAction } from './preview'
import { fingerprintSource, fpNorm } from './dedup'

export interface ExistingQuestion {
  id: string
  subject_id: string
  text: string
  status: string
  answer_confirmed: boolean
  options: string[]
  correct_index: number | null
  explanation: string | null
  /** bestandsnamen (zonder map) */
  images: string[]
  meta: QuestionMeta
}

export interface ClassifyInput {
  subjectId: string
  rows: ExcelRow[]
  /** bestaande vragen voor rijen MET id */
  byId: Map<string, ExistingQuestion>
  /** bestaande vraag met dezelfde vingerafdruk, per Excel-rijnummer (rijen ZONDER id) */
  matchByRow: Map<number, ExistingQuestion>
  zipNames: Set<string>
  hasZip: boolean
}

export const ALL_ACTIONS: RowAction[] = ['nieuw', 'bijwerken', 'aanvullen', 'ongewijzigd', 'bestaat_al', 'dubbel_in_bestand', 'fout']
export const WRITES: RowAction[] = ['nieuw', 'bijwerken', 'aanvullen']

const LETTERS = ['A', 'B', 'C', 'D', 'E']
const letter = (i: number | null) => (i === null ? 'geen' : LETTERS[i])

function statusOf(r: { status: string; correct_index: number | null; options: string[] }) {
  return r.status === 'inactief' ? 'inactief' : r.correct_index !== null && r.options.length >= 2 ? 'actief' : 'onvolledig'
}

export function differences(r: ExcelRow, q: ExistingQuestion): string[] {
  const ch: string[] = []
  if (r.text !== q.text) ch.push('vraagtekst')
  if (r.options.join('\u0000') !== q.options.join('\u0000')) ch.push('antwoordmogelijkheden')
  if (r.correct_index !== q.correct_index) ch.push(`juist antwoord ${letter(q.correct_index)} → ${letter(r.correct_index)}`)
  if (r.answer_confirmed !== q.answer_confirmed) ch.push(r.answer_confirmed ? 'nu bevestigd' : 'niet meer bevestigd')
  if ((r.explanation ?? null) !== (q.explanation ?? null)) ch.push('uitleg')
  const newStatus = statusOf(r)
  if (newStatus !== q.status) ch.push(`status ${q.status} → ${newStatus}`)
  if (r.images.join('|') !== q.images.join('|')) ch.push('afbeeldingen')
  for (const k of META_KEYS) {
    if (r.meta[k] !== null && r.meta[k] !== q.meta[k]) ch.push(META_LABELS[k])
  }
  return ch
}

/** Extra velden: lege velden in de vragenbank aanvullen, ingevulde behouden. */
export function supplementMeta(r: ExcelRow, ex: ExistingQuestion) {
  const meta = emptyMeta()
  const changes: string[] = []
  const warnings: string[] = []
  for (const k of META_KEYS) {
    const v = r.meta[k]
    if (v === null || v === ex.meta[k]) continue
    if (k === 'fixed_order') {
      if (v === true) { meta.fixed_order = true; changes.push('vaste volgorde') }
      continue
    }
    if (ex.meta[k] === null) {
      ;(meta as unknown as Record<string, unknown>)[k] = v
      changes.push(`${META_LABELS[k]} toegevoegd`)
    } else {
      warnings.push(`${META_LABELS[k][0].toUpperCase()}${META_LABELS[k].slice(1)} verschilt van de vragenbank; de huidige waarde blijft behouden.`)
    }
  }
  return { meta, changes, warnings }
}

/** Wat een Excel-rij toevoegt aan een bestaande vraag, zonder iets te overschrijven. */
export function supplement(r: ExcelRow, ex: ExistingQuestion) {
  const changes: string[] = []
  const warnings: string[] = []
  let ci = ex.correct_index
  let confirmed = ex.answer_confirmed
  if (r.correct_index !== null) {
    const want = fpNorm(r.options[r.correct_index])
    if (ex.correct_index === null) {
      const idx = ex.options.findIndex((o) => fpNorm(o) === want)
      if (idx >= 0) {
        ci = idx
        confirmed = r.answer_confirmed
        changes.push(`juist antwoord toegevoegd (${LETTERS[idx]})`)
      }
    } else if (fpNorm(ex.options[ex.correct_index]) !== want) {
      warnings.push(`In Excel is het juiste antwoord "${r.options[r.correct_index]}", in de vragenbank "${ex.options[ex.correct_index]}". Niet gewijzigd: pas het zo nodig aan via Beheer › Vragen.`)
    } else if (!ex.answer_confirmed && r.answer_confirmed) {
      confirmed = true
      changes.push('antwoord nu bevestigd')
    }
  }
  let explanation = ex.explanation
  if (!ex.explanation && r.explanation) {
    explanation = r.explanation
    changes.push('uitleg toegevoegd')
  }
  let images = ex.images
  if (!ex.images.length && r.images.length) {
    images = r.images
    changes.push(r.images.length === 1 ? 'afbeelding toegevoegd' : 'afbeeldingen toegevoegd')
  }
  const status: 'actief' | 'inactief' = ex.status === 'inactief' ? 'inactief' : 'actief'
  const m = supplementMeta(r, ex)
  changes.push(...m.changes)
  warnings.push(...m.warnings)
  return {
    changes, warnings,
    row: { text: ex.text, options: ex.options, correct_index: ci, answer_confirmed: confirmed, explanation, images, status, meta: m.meta },
  }
}

export function classifyRows(input: ClassifyInput): { rows: PreviewRow[]; counts: Record<RowAction, number>; unusedZip: string[] } {
  const seen = new Map<string, number>()
  const used = new Set<string>()
  const rows: PreviewRow[] = input.rows.map((r) => {
    const errors = [...r.errors]
    const warnings = [...r.warnings]
    let action: RowAction = 'nieuw'
    let changes: string[] = []
    let id: string | null = r.id
    let out = { text: r.text, options: r.options, correct_index: r.correct_index, answer_confirmed: r.answer_confirmed, explanation: r.explanation, images: r.images, status: r.status, meta: r.meta }

    const ex = r.id ? input.byId.get(r.id) : undefined
    if (r.id && !ex) errors.push('Deze id bestaat niet (meer). Maak de id leeg om de rij als nieuwe vraag toe te voegen.')
    else if (ex && ex.subject_id !== input.subjectId) errors.push('Deze vraag hoort bij een ander vak. Upload het bestand bij het juiste vak.')

    if (!errors.length) {
      const key = fingerprintSource(r.text, r.options)
      const earlier = seen.get(key)
      if (earlier !== undefined) {
        if (r.id) errors.push(`Zelfde vraag en antwoorden als rij ${earlier}. Verwijder een van beide rijen.`)
        else {
          action = 'dubbel_in_bestand'
          warnings.push(`Zelfde vraag als rij ${earlier}: wordt maar één keer toegevoegd.`)
        }
      } else seen.set(key, r.row)
    }

    if (!errors.length && action !== 'dubbel_in_bestand') {
      if (ex) {
        changes = differences(r, ex)
        action = changes.length ? 'bijwerken' : 'ongewijzigd'
      } else {
        const match = input.matchByRow.get(r.row)
        if (match) {
          id = match.id
          const s = supplement(r, match)
          warnings.push(...s.warnings)
          if (s.changes.length) {
            action = 'aanvullen'
            changes = s.changes
            out = s.row
          } else action = 'bestaat_al'
        }
      }
    }

    // afbeeldingen controleren, alleen voor rijen die iets wegschrijven
    for (const name of r.images) used.add(name)
    if (!errors.length && WRITES.includes(action)) {
      const known = action === 'aanvullen' ? [] : ex?.images ?? []
      for (const name of out.images) {
        if (action === 'aanvullen' && input.matchByRow.get(r.row)?.images.includes(name)) continue
        if (!input.zipNames.has(name) && !known.includes(name)) {
          errors.push(`Afbeelding "${name}" niet gevonden${input.hasZip ? ' in het zip-bestand' : ': upload een zip-bestand met de afbeeldingen'}.`)
        }
      }
    }
    if (errors.length) action = 'fout'

    return { row: r.row, action, id, ...out, changes, errors, warnings }
  })
  const counts = Object.fromEntries(ALL_ACTIONS.map((a) => [a, 0])) as Record<RowAction, number>
  for (const r of rows) counts[r.action]++
  const unusedZip = [...input.zipNames].filter((n) => !used.has(n))
  return { rows, counts, unusedZip }
}
