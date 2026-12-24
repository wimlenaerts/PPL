/**
 * Fase 1: extra kolommen in Excel (vraag_code, thema, bron, bron_detail,
 * extra_uitleg, volgorde_vast, match_sleutel, toegevoegd) en de
 * vingerafdruk "match_sleutel".
 */
import { describe, expect, it } from 'vitest'
import { readNamedSheet, readXlsx, sheetNames, writeXlsx } from '../../shared/import/xlsx'
import { BASE_COLUMNS, COLUMNS, emptyMeta, parseDate, parseQuestionSheet, questionSheets, type ExportQuestion } from '../../shared/import/excelQuestions'
import { matchKey, matchNorm, matchSource } from '../../shared/import/matchKey'
import { classifyRows, type ExistingQuestion } from '../../shared/import/classify'

const VECTORS: [string, string[], string][] = [
  ['WS TKOF RWY 24 in een METAR betekent:', [
    'In de startrichting van baan 24 treedt windshear op',
    'In de startrichting van baan 24 treedt windshear op beneden 1600 ft',
    'De gemelde RVR-waarden gelden in de startrichting van baan 24',
    'Deze codering wordt in de METAR niet gebruikt'], 'd7e93fb99e09e322'],
  ['Het terugbuigen van radiogolven door de ionosfeer noemt men:', ['Reflectie', 'Tunneleffect', 'Ducteffect', 'A en B zijn juist'], 'c5a1b6ce187cb24f'],
  ['Als u een vliegtuig nadert dat van links komt ziet u dit aan:', [
    'Groen licht op zijn rechtervleugeltip, zichtbaar onder 70°.',
    'Idem als A, maar zichtbaar onder een hoek van 110°.',
    'Idem als A, maar dan rood licht.',
    'Idem als C, maar dan 110°.'], 'cff1d3a6e29d9268'],
]

describe('match_sleutel', () => {
  it('geeft de drie voorbeeldwaarden uit de opdracht', async () => {
    for (const [q, a, expected] of VECTORS) expect(await matchKey(q, a)).toBe(expected)
  })

  it('is onafhankelijk van de volgorde van de antwoorden en van lege antwoorden', async () => {
    const [q, a, expected] = VECTORS[0]
    expect(await matchKey(q, [...a].reverse())).toBe(expected)
    expect(await matchKey(q, [...a, '', '  ', null])).toBe(expected)
  })

  it('normaliseert zoals beschreven', () => {
    expect(matchNorm('  (nr.123) Wat is een FÖHN? ')).toBe('watiseenfohn')
    expect(matchNorm('Nr 12) Één °C')).toBe('eenc')
    expect(matchNorm('201 Wat is QNH?')).toBe('201watisqnh') // een los getal blijft staan
    expect(matchSource('Vraag', ['b', 'A'])).toBe('vraag|a|b')
  })
})

describe('datums in de kolom toegevoegd', () => {
  it('herkent de gangbare schrijfwijzen', () => {
    expect(parseDate('2026-12-24')).toBe('2026-12-24')
    expect(parseDate('2026-12-24 00:00:00')).toBe('2026-12-24')
    expect(parseDate('24/12/2026')).toBe('2026-12-24')
    expect(parseDate('5.1.2027')).toBe('2027-01-05')
    expect(parseDate('46380')).toBe('2026-12-24') // Excel-datumgetal
    expect(parseDate('31/02/2026')).toBeNull()
    expect(parseDate('morgen')).toBeNull()
  })
})

const ID = '0b5d2c1e-8f3a-4c2b-9d1e-123456789abc'
const exported: ExportQuestion = {
  id: ID, text: 'Wat is een TAF?', status: 'actief', answer_confirmed: true,
  options: [{ id: 'o1', text: 'Verwachting' }, { id: 'o2', text: 'Waarneming' }], correct_option_id: 'o1',
  explanation: 'TAF = Terminal Aerodrome Forecast', images: [],
  question_code: 'MET-012', topic: 'Weerberichten', source: 'Proefexamen', source_detail: 'Limburgse Vleugels, nr. 12',
  extra_explanation: 'Eerste alinea.\n\nLet op: tweede alinea.', fixed_order: true, added_on: '2026-12-24', match_key: 'd7e93fb99e09e322',
}

describe('Excel met de extra kolommen', () => {
  it('export -> lezen -> parsen verliest niets', async () => {
    const table = await readXlsx(await writeXlsx(questionSheets([exported])))
    expect(table[0]).toEqual([...COLUMNS])
    const { rows, problems } = parseQuestionSheet(table)
    expect(problems).toEqual([])
    expect(rows[0].errors).toEqual([])
    expect(rows[0].meta).toEqual({
      question_code: 'MET-012', topic: 'Weerberichten', source: 'Proefexamen', source_detail: 'Limburgse Vleugels, nr. 12',
      extra_explanation: 'Eerste alinea.\n\nLet op: tweede alinea.', fixed_order: true, added_on: '2026-12-24',
    })
    expect(rows[0].match_key).toBe('d7e93fb99e09e322')
    expect(rows[0]).toMatchObject({ id: ID, text: 'Wat is een TAF?', correct_index: 0, explanation: 'TAF = Terminal Aerodrome Forecast' })
  })

  it('een oud bestand met enkel de eerste twaalf kolommen blijft werken', () => {
    const { rows, problems } = parseQuestionSheet([[...BASE_COLUMNS], ['', 'Oud?', 'a', 'b', '', '', '', 'B', 'ja', '', '', 'actief']])
    expect(problems).toEqual([])
    expect(rows[0]).toMatchObject({ text: 'Oud?', correct_index: 1, meta: emptyMeta(), match_key: null, errors: [] })
  })

  it('leest kolommen op naam, in elke volgorde, en meldt onbekende kolommen', () => {
    const { rows, problems } = parseQuestionSheet([
      ['thema', 'vraag', 'juist', 'B', 'A', 'vraag_code', 'opmerking'],
      ['Wind', 'Wat?', 'A', 'twee', 'een', 'met-1', 'iets'],
    ])
    expect(problems).toEqual(['Onbekende kolommen worden genegeerd: opmerking'])
    expect(rows[0]).toMatchObject({ options: ['een', 'twee'], correct_index: 0, meta: { topic: 'Wind', question_code: 'MET-1' } })
  })

  it('controleert de extra kolommen', () => {
    const H = ['vraag', 'A', 'B', 'juist', 'vraag_code', 'volgorde_vast', 'match_sleutel', 'toegevoegd']
    const { rows } = parseQuestionSheet([H,
      ['Een?', 'a', 'b', 'A', 'MET-1', 'misschien', 'xyz', 'ooit'],
      ['Twee?', 'a', 'b', 'A', 'met-1', '', '', ''],
      ['Drie?', 'a', 'b', 'A', 'MET 3!', '', '', ''],
    ])
    expect(rows[0].errors.join(' ')).toMatch(/volgorde_vast moet ja of nee/)
    expect(rows[0].warnings.join(' ')).toMatch(/match_sleutel .* ongeldig/)
    expect(rows[0].warnings.join(' ')).toMatch(/datum "ooit"/)
    expect(rows[1].errors.join(' ')).toMatch(/MET-1 staat ook in rij 2/)
    expect(rows[2].errors.join(' ')).toMatch(/ongeldig/)
  })

  it('leest het blad "Vragen", ook als het niet het eerste blad is', async () => {
    const bytes = await writeXlsx([
      { name: 'Uitleg', rows: [['Kolom', 'Wat?']] },
      { name: 'Vragen', rows: [['vraag', 'A', 'B', 'juist'], ['Waar?', 'a', 'b', 'B']] },
      { name: 'Onvolledig', rows: [['vraag', 'A', 'B', 'juist'], ['Half?', 'a', 'b', '?']] },
    ])
    expect(await sheetNames(bytes)).toEqual(['Uitleg', 'Vragen', 'Onvolledig'])
    expect((await readXlsx(bytes))[1][0]).toBe('Waar?')
    expect((await readNamedSheet(bytes, 'onvolledig'))?.[1][0]).toBe('Half?')
    expect(await readNamedSheet(bytes, 'Nakijken')).toBeNull()
  })
})

describe('extra velden bij het vergelijken met de vragenbank', () => {
  const ex = (o: Partial<ExistingQuestion> = {}): ExistingQuestion => ({
    id: 'q1', subject_id: 'S', text: 'Wat?', status: 'actief', answer_confirmed: true, options: ['a', 'b'],
    correct_index: 0, explanation: null, images: [], meta: { ...emptyMeta(), fixed_order: false, source: 'Losse vragen' }, ...o,
  })
  const parsed = (cells: Record<string, string>) => {
    const H = ['vraag', 'A', 'B', 'juist', ...Object.keys(cells)]
    return parseQuestionSheet([H, ['Wat?', 'a', 'b', 'A', ...Object.values(cells)]]).rows
  }

  it('vult lege velden aan, behoudt ingevulde en meldt het verschil', () => {
    const rows = parsed({ vraag_code: 'MET-5', bron: 'Proefexamen', thema: 'Wind' })
    const res = classifyRows({ subjectId: 'S', rows, byId: new Map(), matchByRow: new Map([[rows[0].row, ex()]]), zipNames: new Set(), hasZip: false })
    expect(res.rows[0].action).toBe('aanvullen')
    expect(res.rows[0].meta).toMatchObject({ question_code: 'MET-5', topic: 'Wind', source: null })
    expect(res.rows[0].changes).toEqual(['vraagcode toegevoegd', 'thema toegevoegd'])
    expect(res.rows[0].warnings.join(' ')).toMatch(/Bron verschilt/)
  })

  it('niets nieuw = bestaat al', () => {
    const rows = parsed({ bron: '' })
    const res = classifyRows({ subjectId: 'S', rows, byId: new Map(), matchByRow: new Map([[rows[0].row, ex()]]), zipNames: new Set(), hasZip: false })
    expect(res.rows[0].action).toBe('bestaat_al')
  })
})
