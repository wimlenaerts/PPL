import { describe, expect, it } from 'vitest'
import { findDuplicates, fingerprintSource, fpNorm, fpQuestionNorm, type DupQuestion } from '../../shared/import/dedup'
import { classifyRows, type ExistingQuestion } from '../../shared/import/classify'
import { emptyMeta, type ExcelRow } from '../../shared/import/excelQuestions'

describe('normalisatie', () => {
  it('kleine letters, zonder accenten, leestekens en dubbele spaties', () => {
    expect(fpNorm('  Wat is een  FÖHN-wind?!  ')).toBe('wat is een fohn wind')
    expect(fpNorm('Één, twee & drie…')).toBe('een twee drie')
    expect(fpNorm('1013,25 hPa')).toBe('1013 25 hpa')
  })

  it('haalt een nummer vooraan de vraag weg', () => {
    expect(fpQuestionNorm('(nr.123) Wat is QNH?')).toBe('wat is qnh')
    expect(fpQuestionNorm('201 Wat is QNH?')).toBe('wat is qnh')
    expect(fpQuestionNorm('Nr 7 - Wat is QNH?')).toBe('wat is qnh')
    expect(fpQuestionNorm('Vraag 12: Wat is QNH?')).toBe('wat is qnh')
    // een getal dat de vraag zelf is, blijft staan als er niets op volgt
    expect(fpQuestionNorm('1000')).toBe('1000')
  })

  it('maar niet vooraan een antwoordmogelijkheid', () => {
    expect(fingerprintSource('x', ['2 uur', '3 uur'])).not.toBe(fingerprintSource('x', ['uur', 'uur']))
  })

  it('antwoordmogelijkheden zijn een verzameling: de volgorde telt niet', () => {
    expect(fingerprintSource('Vraag?', ['b', 'A', 'c'])).toBe(fingerprintSource('vraag', ['a', 'C', 'B']))
    expect(fingerprintSource('Vraag?', ['a', 'b'])).not.toBe(fingerprintSource('Vraag?', ['a', 'b', 'c']))
  })
})

const q = (o: Partial<DupQuestion> & { id: string }): DupQuestion => ({
  subject_id: 'S', text: 'Vraag?', options: ['a', 'b', 'c'], correct_index: 0, answer_confirmed: true,
  explanation: null, images: 0, status: 'actief', created_at: '2026-12-01T00:00:00Z', ...o,
})

describe('dubbels zoeken', () => {
  it('vindt echte dubbels en stelt de rij met de meeste informatie voor', () => {
    const groups = findDuplicates([
      q({ id: '1', text: '201 Wat is QNH?', correct_index: null, created_at: '2026-11-01T00:00:00Z' }),
      q({ id: '2', text: 'Wat is QNH', explanation: 'uitleg', created_at: '2026-12-02T00:00:00Z' }),
      q({ id: '3', text: 'wat is qnh?', created_at: '2026-12-01T00:00:00Z' }),
    ])
    expect(groups).toHaveLength(1)
    expect(groups[0]).toMatchObject({ kind: 'dubbel', keep: '2' })
    expect(groups[0].questions.map((x) => x.id)).toEqual(['2', '3', '1'])
  })

  it('bij gelijke informatie blijft de oudste', () => {
    const [g] = findDuplicates([q({ id: 'nieuw', created_at: '2026-12-05T00:00:00Z' }), q({ id: 'oud', created_at: '2026-11-05T00:00:00Z' })])
    expect(g.keep).toBe('oud')
  })

  it('zelfde tekst met andere antwoorden is geen dubbel (koolmonoxide)', () => {
    expect(findDuplicates([
      q({ id: '1', text: 'Koolmonoxidevergiftiging kan veroorzaakt worden door...', options: ['lek in de uitlaat', 'hyperventilatie', 'stress'] }),
      q({ id: '2', text: 'Koolmonoxidevergiftiging kan veroorzaakt worden door...', options: ['roken', 'hoogte', 'kou'] }),
    ])).toEqual([])
  })

  it('meldt bijna-dubbels apart: licht andere antwoorden of een ander juist antwoord', () => {
    const groups = findDuplicates([
      q({ id: '1', options: ['a', 'b', 'c'] }),
      q({ id: '2', options: ['a', 'b', 'd'] }),
      q({ id: '3', text: 'Andere?', correct_index: 0 }),
      q({ id: '4', text: 'Andere?', correct_index: 1 }),
    ])
    expect(groups.map((g) => [g.kind, g.questions.map((x) => x.id).sort()])).toEqual([
      ['bijna', ['1', '2']],
      ['bijna', ['3', '4']],
    ])
  })

  it('vergelijkt alleen binnen hetzelfde vak', () => {
    expect(findDuplicates([q({ id: '1' }), q({ id: '2', subject_id: 'T' })])).toEqual([])
  })
})

// ---------------------------------------------------------------------
// Import: wat gebeurt er met elke Excel-rij?
// ---------------------------------------------------------------------
let rowNr = 1
const row = (o: Partial<ExcelRow> = {}): ExcelRow => ({
  row: ++rowNr, id: null, text: 'Vraag?', options: ['a', 'b', 'c'], correct_index: 0, answer_confirmed: true,
  explanation: null, images: [], status: 'actief', meta: emptyMeta(), match_key: null, errors: [], warnings: [], ...o,
})
const existing = (o: Partial<ExistingQuestion> = {}): ExistingQuestion => ({
  id: 'bestaand', subject_id: 'S', text: 'Vraag?', status: 'actief', answer_confirmed: true,
  options: ['a', 'b', 'c'], correct_index: 0, explanation: null, images: [], meta: { ...emptyMeta(), fixed_order: false }, ...o,
})
const classify = (rows: ExcelRow[], matchByRow = new Map<number, ExistingQuestion>(), byId = new Map<string, ExistingQuestion>(), zip: string[] = []) =>
  classifyRows({ subjectId: 'S', rows, byId, matchByRow, zipNames: new Set(zip), hasZip: zip.length > 0 })

describe('import', () => {
  it('nieuwe vraag', () => {
    const r = classify([row()])
    expect(r.rows[0].action).toBe('nieuw')
    expect(r.counts.nieuw).toBe(1)
  })

  it('bestaande vraag zonder extra informatie: overgeslagen', () => {
    const r1 = row()
    const r = classify([r1], new Map([[r1.row, existing()]]))
    expect(r.rows[0]).toMatchObject({ action: 'bestaat_al', id: 'bestaand' })
    expect(r.counts.bestaat_al).toBe(1)
  })

  it('bestaande vraag zonder antwoord, Excel heeft het antwoord: aanvullen', () => {
    const r1 = row({ text: '201 Wat verwacht je niet in een anti-cyclone?', options: ['wijdverspreide sterke wind', 'daling', 'inversie'], correct_index: 0, explanation: 'Weinig drukverschil.' })
    const ex = existing({ text: 'Wat verwacht je niet in een anti-cyclone?', options: ['Daling', 'Inversie', 'Wijdverspreide sterke wind'], correct_index: null, status: 'onvolledig' })
    const r = classify([r1], new Map([[r1.row, ex]]))
    expect(r.rows[0]).toMatchObject({
      action: 'aanvullen', id: 'bestaand',
      // de bestaande tekst en volgorde blijven; enkel het ontbrekende wordt ingevuld
      text: ex.text, options: ex.options, correct_index: 2, explanation: 'Weinig drukverschil.', status: 'actief',
    })
    expect(r.rows[0].changes).toEqual(['juist antwoord toegevoegd (C)', 'uitleg toegevoegd'])
  })

  it('aanvullen overschrijft geen ander juist antwoord, maar waarschuwt', () => {
    const r1 = row({ correct_index: 1 })
    const r = classify([r1], new Map([[r1.row, existing({ correct_index: 0 })]]))
    expect(r.rows[0].action).toBe('bestaat_al')
    expect(r.rows[0].warnings.join(' ')).toMatch(/juiste antwoord "b".*"a"/)
  })

  it('afbeelding aanvullen vraagt het zip-bestand', () => {
    const r1 = row({ images: ['kaart.png'] })
    const zonder = classify([r1], new Map([[r1.row, existing()]]))
    expect(zonder.rows[0].action).toBe('fout')
    const met = classify([r1], new Map([[r1.row, existing()]]), new Map(), ['kaart.png'])
    expect(met.rows[0]).toMatchObject({ action: 'aanvullen', images: ['kaart.png'] })
  })

  it('dubbel binnen hetzelfde bestand: maar één keer toegevoegd', () => {
    const r = classify([row({ text: 'Wat is QNH?' }), row({ text: '(nr.5) wat is qnh', options: ['C', 'b', 'A'] })])
    expect(r.rows.map((x) => x.action)).toEqual(['nieuw', 'dubbel_in_bestand'])
    expect(r.rows[1].warnings[0]).toMatch(/Zelfde vraag als rij/)
    expect(r.counts).toMatchObject({ nieuw: 1, dubbel_in_bestand: 1, fout: 0 })
  })

  it('bijwerken met id (uit een export) en ongewijzigd', () => {
    const ex = existing({ id: '11111111-1111-1111-1111-111111111111' })
    const byId = new Map([[ex.id, ex]])
    const r = classify([row({ id: ex.id, explanation: 'nieuw' }), row({ id: '22222222-2222-2222-2222-222222222222' })], new Map(), byId)
    expect(r.rows[0]).toMatchObject({ action: 'bijwerken', changes: ['uitleg'] })
    expect(r.rows[1].action).toBe('fout')
    const same = classify([row({ id: ex.id })], new Map(), byId)
    expect(same.rows[0].action).toBe('ongewijzigd')
  })

  it('telt alles voor het voorbeeldscherm', () => {
    const a = row({ text: 'Een?' }), b = row({ text: 'Twee?' }), c = row({ text: 'een' }), d = row({ text: 'Drie?', errors: ['De vraag is leeg.'] })
    const r = classify([a, b, c, d], new Map([[b.row, existing({ text: 'Twee?' })]]))
    expect(r.counts).toEqual({ nieuw: 1, bijwerken: 0, aanvullen: 0, ongewijzigd: 0, bestaat_al: 1, dubbel_in_bestand: 1, fout: 1 })
  })
})
