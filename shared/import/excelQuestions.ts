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
 */
import type { SheetSpec } from './xlsx'

export const COLUMNS = ['id', 'vraag', 'A', 'B', 'C', 'D', 'E', 'juist', 'bevestigd', 'uitleg', 'afbeelding', 'status'] as const
type Col = (typeof COLUMNS)[number]

const LETTERS = ['A', 'B', 'C', 'D', 'E']
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const IMAGE_EXT = /\.(png|jpe?g|gif|webp)$/i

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

    rows.push({ row: r + 1, id, text, options, correct_index: correct, answer_confirmed: confirmed, explanation, images, status, errors, warnings })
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
}

const WIDTHS = [10, 60, 30, 30, 30, 30, 30, 8, 11, 45, 22, 10]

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
  ['', ''],
  ['Werkwijze', '1) Download het sjabloon of exporteer de vragen van een vak. 2) Vul aan of pas aan; voeg nieuwe vragen onderaan toe met een lege id. 3) Upload het bestand bij Beheer > Importeren (met het zip-bestand als er nieuwe afbeeldingen zijn). 4) Controleer het voorbeeld en bevestig.'],
  ['Let op', 'Eén bestand = één vak. Rijen verwijderen uit Excel verwijdert de vraag NIET; zet de status op inactief om een vraag te verbergen.'],
]
