/**
 * Het vaste Excel-formaat voor vragen: één rij per vraag.
 *
 *  id | vraag | A | B | C | D | E | juist | bevestigd | uitleg | afbeelding | status
 *
 * - id: leeg voor een nieuwe vraag; ingevuld (door de export) om een
 *   bestaande vraag bij te werken. Niet zelf invullen of wijzigen.
 * - vraag, A, B: verplicht. C, D, E optioneel (zonder gaten).
 * - juist: de letter van het juiste antwoord (A–E). Leeg of "?" = nog geen
 *   antwoord: de vraag blijft dan verborgen ("onvolledig").
 * - bevestigd: "nee" als het antwoord niet bevestigd is door de school
 *   (standaard "ja"). "C*" in de kolom juist betekent hetzelfde.
 * - uitleg: optioneel.
 * - afbeelding: bestandsnaam (of meerdere, gescheiden door ;) van een
 *   afbeelding in het zip-bestand dat je mee uploadt.
 * - status: "actief" (standaard) of "inactief" (verborgen).
 *
 * Extra kolommen (allemaal optioneel; oude bestanden zonder deze kolommen
 * blijven werken):
 *
 *  vraag_code | thema | bron | bron_detail | extra_uitleg | volgorde_vast | match_sleutel | toegevoegd
 *
 * - vraag_code: vaste code van de vraag, bv. MET-012; uniek per vak.
 * - match_sleutel: vingerafdruk van de oorspronkelijke vraag (zie matchKey.ts).
 */
import type { SheetSpec } from './xlsx'

export const BASE_COLUMNS = ['id', 'vraag', 'A', 'B', 'C', 'D', 'E', 'juist', 'bevestigd', 'uitleg', 'afbeelding', 'status'] as const
export const EXTRA_COLUMNS = ['vraag_code', 'thema', 'bron', 'bron_detail', 'extra_uitleg', 'volgorde_vast', 'match_sleutel', 'toegevoegd'] as const
export const COLUMNS = [...BASE_COLUMNS, ...EXTRA_COLUMNS] as const
type Col = (typeof COLUMNS)[number]

const LETTERS = ['A', 'B', 'C', 'D', 'E']
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const IMAGE_EXT = /\.(png|jpe?g|gif|webp)$/i
export const CODE_RE = /^[A-Z0-9][A-Z0-9._-]{0,39}$/

export { CODE_PREFIX, codePrefixWarning } from './codes'

/** Extra velden per vraag. null = leeg in Excel (wist nooit iets bij een import). */
export interface QuestionMeta {
  question_code: string | null
  topic: string | null
  source: string | null
  source_detail: string | null
  extra_explanation: string | null
  fixed_order: boolean | null
  /** JJJJ-MM-DD */
  added_on: string | null
}
export const META_KEYS: (keyof QuestionMeta)[] = ['question_code', 'topic', 'source', 'source_detail', 'extra_explanation', 'fixed_order', 'added_on']
export const META_LABELS: Record<keyof QuestionMeta, string> = {
  question_code: 'vraagcode', topic: 'thema', source: 'bron', source_detail: 'bron (detail)',
  extra_explanation: 'extra uitleg', fixed_order: 'vaste volgorde', added_on: 'toegevoegd',
}
export const emptyMeta = (): QuestionMeta => ({
  question_code: null, topic: null, source: null, source_detail: null, extra_explanation: null, fixed_order: null, added_on: null,
})

/** Datum uit Excel: 2026-12-24, 24/12/2026, 24-12-2026, 24.12.2026 of een Excel-datumgetal. */
export function parseDate(v: string): string | null {
  const s = v.trim()
  if (!s) return null
  let y: number, m: number, d: number
  let r = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ].*)?$/.exec(s)
  if (r) [y, m, d] = [+r[1], +r[2], +r[3]]
  else if ((r = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s))) [d, m, y] = [+r[1], +r[2], +r[3]]
  else if (/^\d{5}(\.\d+)?$/.test(s)) {
    const t = new Date(Date.UTC(1899, 11, 30) + Math.floor(Number(s)) * 86_400_000)
    ;[y, m, d] = [t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate()]
  } else return null
  const t = new Date(Date.UTC(y, m - 1, d))
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d || y < 2000 || y > 2100) return null
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
}

export interface ExcelRow {
  /** rijnummer in Excel (kop = rij 1) */
  row: number
  id: string | null
  text: string
  options: string[]
  correct_index: number | null
  answer_confirmed: boolean
  explanation: string | null
  /** genormaliseerde bestandsnamen */
  images: string[]
  status: 'actief' | 'inactief'
  meta: QuestionMeta
  /** match_sleutel uit Excel (16 tekens), of null */
  match_key: string | null
  /** false = kolom status leeg (dan telt de status niet als verschil) */
  status_set?: boolean
  /** false = kolom bevestigd leeg en geen * bij juist */
  confirmed_set?: boolean
  /** blokkerende fouten: de rij wordt niet geïmporteerd */
  errors: string[]
  /** waarschuwingen: de rij wordt wel geïmporteerd */
  warnings: string[]
}

export interface ParsedSheet {
  rows: ExcelRow[]
  problems: string[]
}

/** Maakt van een bestandsnaam een veilige naam voor de opslag. */
export function cleanImageName(name: string): string {
  const base = name.trim().split(/[\\/]/).pop() ?? ''
  return base
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/\s+/g, '-')
    .replace(/[^A-Za-z0-9._-]/g, '')
    .replace(/^[.-]+/, '')
    .slice(-100)
}

const norm = (s: string) => s.replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').trim()

function yesNo(v: string): boolean | null {
  const s = v.trim().toLowerCase()
  if (!s) return null
  if (['ja', 'j', 'yes', 'y', 'x', '1', 'true', 'waar', 'bevestigd'].includes(s)) return true
  if (['nee', 'n', 'no', '0', 'false', 'onwaar', 'niet bevestigd'].includes(s)) return false
  return null
}

/** Zet de rijen van het werkblad om naar vragen, met controles per rij. */
export function parseQuestionSheet(table: string[][]): ParsedSheet {
  const problems: string[] = []
  const headerIdx = table.findIndex((r) => r.some((c) => c.trim() !== ''))
  if (headerIdx < 0) return { rows: [], problems: ['Het werkblad is leeg.'] }
  const header = table[headerIdx].map((c) => c.trim().toLowerCase())
  const pos = new Map<Col, number>()
  for (const col of COLUMNS) {
    const i = header.indexOf(col.toLowerCase())
    if (i >= 0) pos.set(col, i)
  }
  const missing = (['vraag', 'A', 'B', 'juist'] as Col[]).filter((c) => !pos.has(c))
  if (missing.length) {
    return { rows: [], problems: [`Kolom(men) ontbreken in de eerste rij: ${missing.join(', ')}. Gebruik het sjabloon.`] }
  }
  const unknown = header.filter((h) => h && !COLUMNS.some((c) => c.toLowerCase() === h))
  if (unknown.length) problems.push(`Onbekende kolommen worden genegeerd: ${unknown.join(', ')}`)

  const rows: ExcelRow[] = []
  const seenIds = new Map<string, number>()
  const seenCodes = new Map<string, number>()
  for (let r = headerIdx + 1; r < table.length; r++) {
    const cells = table[r] ?? []
    const get = (c: Col) => (pos.has(c) ? (cells[pos.get(c)!] ?? '') : '')
    if (!cells.some((c) => c.trim() !== '')) continue
    const errors: string[] = []
    const warnings: string[] = []

    const idRaw = get('id').trim()
    let id: string | null = null
    if (idRaw) {
      if (!UUID.test(idRaw)) errors.push('De id is ongeldig. Laat de kolom id leeg voor een nieuwe vraag.')
      else {
        id = idRaw.toLowerCase()
        if (seenIds.has(id)) errors.push(`Dezelfde id staat ook in rij ${seenIds.get(id)}. Gekopieerde rij? Maak de id leeg.`)
        else seenIds.set(id, r + 1)
      }
    }

    const text = norm(get('vraag'))
    if (!text) errors.push('De vraag is leeg.')
    else if (text.length > 5000) errors.push('De vraag is langer dan 5000 tekens.')

    const raw = LETTERS.map((l) => norm(get(l as Col)))
    const lastFilled = raw.reduce((acc, v, i) => (v ? i : acc), -1)
    const options = raw.slice(0, lastFilled + 1)
    if (options.some((o) => !o)) errors.push('Er is een lege antwoordmogelijkheid tussen ingevulde (bv. C leeg, D ingevuld).')
    if (options.some((o) => o.length > 2000)) errors.push('Een antwoordmogelijkheid is langer dan 2000 tekens.')
    if (options.length < 2) errors.push('Minstens 2 antwoordmogelijkheden (A en B) nodig.')

    let correct: number | null = null
    let confirmed = true
    const j = get('juist').trim().toUpperCase()
    if (j && j !== '?') {
      const m = /^([A-E])\s*(\*)?$/.exec(j)
      if (!m) errors.push(`"${get('juist').trim()}" is geen geldige letter in de kolom juist (A–E).`)
      else {
        correct = LETTERS.indexOf(m[1])
        if (m[2]) confirmed = false
        if (correct >= options.length) errors.push(`Het juiste antwoord ${m[1]} is leeg.`)
      }
    } else {
      warnings.push('Nog geen juist antwoord: de vraag blijft verborgen tot het antwoord ingevuld is.')
    }
    const bev = get('bevestigd')
    if (bev.trim()) {
      const y = yesNo(bev)
      if (y === null) errors.push(`"${bev.trim()}" in de kolom bevestigd moet ja of nee zijn.`)
      else if (!y) confirmed = false
    }

    const explanation = norm(get('uitleg')) || null
    if (explanation && explanation.length > 5000) errors.push('De uitleg is langer dan 5000 tekens.')

    const images: string[] = []
    for (const part of get('afbeelding').split(/[;\n,]+/).map((s) => s.trim()).filter(Boolean)) {
      const clean = cleanImageName(part)
      if (!clean || !IMAGE_EXT.test(clean)) errors.push(`"${part}" is geen afbeelding (png, jpg, gif of webp).`)
      else if (!images.includes(clean)) images.push(clean)
    }
    if (images.length > 10) errors.push('Maximaal 10 afbeeldingen per vraag.')

    const st = get('status').trim().toLowerCase()
    let status: 'actief' | 'inactief' = 'actief'
    if (st === 'inactief' || st === 'verborgen') status = 'inactief'
    else if (st && st !== 'actief' && st !== 'onvolledig') errors.push(`Status "${get('status').trim()}" moet actief of inactief zijn.`)

    const meta = emptyMeta()
    const code = get('vraag_code').trim().toUpperCase()
    if (code) {
      if (!CODE_RE.test(code)) errors.push(`Vraagcode "${get('vraag_code').trim()}" is ongeldig: enkel letters, cijfers, punt, - en _ (max. 40 tekens).`)
      else if (seenCodes.has(code)) errors.push(`Vraagcode ${code} staat ook in rij ${seenCodes.get(code)}.`)
      else { seenCodes.set(code, r + 1); meta.question_code = code }
    }
    const short = (col: Col, max: number, label: string): string | null => {
      const v = norm(get(col)).replace(/\s+/g, ' ')
      if (v.length > max) errors.push(`${label} is langer dan ${max} tekens.`)
      return v || null
    }
    meta.topic = short('thema', 100, 'Het thema')
    meta.source = short('bron', 100, 'De bron')
    meta.source_detail = short('bron_detail', 300, 'Bron (detail)')
    meta.extra_explanation = norm(get('extra_uitleg')) || null
    if (meta.extra_explanation && meta.extra_explanation.length > 10000) errors.push('De extra uitleg is langer dan 10000 tekens.')
    const fixed = get('volgorde_vast')
    if (fixed.trim()) {
      meta.fixed_order = yesNo(fixed)
      if (meta.fixed_order === null) errors.push(`"${fixed.trim()}" in de kolom volgorde_vast moet ja of nee zijn.`)
    }
    const added = get('toegevoegd')
    if (added.trim()) {
      meta.added_on = parseDate(added)
      if (!meta.added_on) warnings.push(`De datum "${added.trim()}" in de kolom toegevoegd is niet herkend en wordt overgeslagen.`)
    }
    let matchKey: string | null = get('match_sleutel').trim().toLowerCase() || null
    if (matchKey && !/^[0-9a-f]{16}$/.test(matchKey)) {
      warnings.push(`De match_sleutel "${get('match_sleutel').trim()}" is ongeldig (16 tekens 0-9 en a-f verwacht) en wordt overgeslagen.`)
      matchKey = null
    }

    rows.push({ row: r + 1, id, text, options, correct_index: correct, answer_confirmed: confirmed, explanation, images, status, meta, match_key: matchKey, status_set: !!st, confirmed_set: !!bev.trim() || /\*/.test(j), errors, warnings })
  }
  if (!rows.length) problems.push('Er staan geen vragen in het werkblad.')
  return { rows, problems }
}

export interface ExportQuestion {
  id: string
  text: string
  status: string
  answer_confirmed: boolean
  options: { id: string; text: string }[]
  correct_option_id: string | null
  explanation: string | null
  images: string[]
  question_code?: string | null
  topic?: string | null
  source?: string | null
  source_detail?: string | null
  extra_explanation?: string | null
  fixed_order?: boolean | null
  added_on?: string | null
  match_key?: string | null
}

const WIDTHS = [10, 60, 30, 30, 30, 30, 30, 8, 11, 45, 22, 10, 12, 26, 18, 36, 70, 13, 18, 12]

/** Werkblad "Vragen" (+ uitlegblad) voor export of als leeg sjabloon. */
export function questionSheets(questions: ExportQuestion[]): SheetSpec[] {
  const rows: string[][] = [[...COLUMNS]]
  for (const q of questions) {
    const opts = q.options.map((o) => o.text)
    const ci = q.options.findIndex((o) => o.id === q.correct_option_id)
    rows.push([
      q.id,
      q.text,
      ...LETTERS.map((_, i) => opts[i] ?? ''),
      ci >= 0 ? LETTERS[ci] : '',
      q.answer_confirmed ? 'ja' : 'nee',
      q.explanation ?? '',
      q.images.map((p) => p.split('/').pop() ?? '').join('; '),
      q.status === 'inactief' ? 'inactief' : 'actief',
      q.question_code ?? '',
      q.topic ?? '',
      q.source ?? '',
      q.source_detail ?? '',
      q.extra_explanation ?? '',
      q.fixed_order ? 'ja' : 'nee',
      q.match_key ?? '',
      (q.added_on ?? '').slice(0, 10),
    ])
  }
  return [
    { name: 'Vragen', rows, widths: WIDTHS, hidden: [0], header: true },
    { name: 'Uitleg', rows: INSTRUCTIONS, widths: [16, 100], header: true },
  ]
}

export const INSTRUCTIONS: string[][] = [
  ['Kolom', 'Wat vul je in?'],
  ['id', 'NIET invullen of wijzigen (verborgen kolom). Leeg = nieuwe vraag. Bij een export staat hier de code van de bestaande vraag, zodat ze bijgewerkt wordt in plaats van dubbel toegevoegd.'],
  ['vraag', 'De vraagtekst (verplicht). Een nieuwe regel in een cel kan met Alt+Enter.'],
  ['A – E', 'De antwoordmogelijkheden. A en B zijn verplicht, C, D en E optioneel. Laat geen gaten (niet C leeg en D ingevuld).'],
  ['juist', 'De letter van het juiste antwoord, bv. C. Leeg of ? = nog onbekend: de vraag blijft verborgen tot je het antwoord invult. C* = antwoord niet bevestigd door de school.'],
  ['bevestigd', 'ja (standaard) of nee. Nee = het antwoord is beredeneerd maar niet bevestigd; gebruikers zien dan een label.'],
  ['uitleg', 'Optioneel: uitleg bij het juiste antwoord.'],
  ['afbeelding', 'Optioneel: bestandsnaam van de afbeelding, bv. kaart-noordzee.png. Meerdere: scheiden met ;. Upload de afbeeldingen samen in één zip-bestand. Bij een export staan hier de huidige afbeeldingen; laat ze staan om ze te behouden, maak de cel leeg om ze te verwijderen.'],
  ['status', 'actief (standaard) of inactief (verborgen voor gebruikers).'],
  ['vraag_code', 'Optioneel: vaste code van de vraag, bv. MET-012. Uniek per vak en verandert nooit. Hiermee herkent de app de vraag, ook als je de tekst verbetert.'],
  ['thema', 'Optioneel: onderwerp binnen het vak, bv. Wind.'],
  ['bron', 'Optioneel: herkomst van de vraag, bv. Proefexamen.'],
  ['bron_detail', 'Optioneel: herkomst in detail, bv. school, maand en vraagnummer.'],
  ['extra_uitleg', 'Optioneel: verdieping bij het juiste antwoord, mag meerdere alinea\'s bevatten. Een zin die met "Let op:" begint, valt op.'],
  ['volgorde_vast', 'ja = de antwoorden worden niet door elkaar gezet (bv. bij "Idem als A"). Standaard nee.'],
  ['match_sleutel', 'NIET zelf invullen: vingerafdruk van de vraag en haar antwoorden. Hiermee herkent de app een vraag waarvan de tekst intussen verbeterd is.'],
  ['toegevoegd', 'Optioneel: datum waarop de vraag toegevoegd werd, bv. 2026-12-24.'],
  ['', ''],
  ['Werkwijze', '1) Download het sjabloon of exporteer de vragen van een vak. 2) Vul aan of pas aan; voeg nieuwe vragen onderaan toe met een lege id. 3) Upload het bestand bij Beheer > Importeren (met het zip-bestand als er nieuwe afbeeldingen zijn). 4) Controleer het voorbeeld en bevestig.'],
  ['Let op', 'Eén bestand = één vak. Rijen verwijderen uit Excel verwijdert de vraag NIET; zet de status op inactief om een vraag te verbergen. Een lege cel in een extra kolom wist niets in de app.'],
]
