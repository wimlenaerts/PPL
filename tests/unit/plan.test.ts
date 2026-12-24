import { describe, expect, it } from 'vitest'
import { emptyMeta, type ExcelRow, type QuestionMeta } from '../../shared/import/excelQuestions'
import { matchKey } from '../../shared/import/matchKey'
import { buildOps, mapOptions, NO_DECISIONS, planSubject, similarity, type DbQuestion, type Decisions } from '../../shared/import/plan'
import { fileStem, guessSubject, pairZip } from '../../shared/import/subjectFiles'
import { letterReference } from '../../shared/import/letterRef'

const S = 'vak-met'
let n = 0
function xrow(p: Partial<ExcelRow> & { text: string; options: string[] }, meta: Partial<QuestionMeta> = {}): ExcelRow {
  n++
  return {
    row: p.row ?? n + 1, id: null, correct_index: 0, answer_confirmed: true, explanation: null, images: [], status: 'actief',
    match_key: null, status_set: true, confirmed_set: true, errors: [], warnings: [], ...p, meta: { ...emptyMeta(), ...meta },
  }
}
async function dbq(id: string, text: string, options: string[], correct: number | null, extra: Partial<DbQuestion> = {}, meta: Partial<QuestionMeta> = {}): Promise<DbQuestion> {
  const opts = options.map((t, i) => ({ id: `${id}-o${i}`, text: t }))
  return {
    id, subject_id: S, text, status: correct === null ? 'onvolledig' : 'actief', answer_confirmed: true, options: opts,
    correct_option_id: correct === null ? null : opts[correct].id, explanation: null,
    meta: { ...emptyMeta(), fixed_order: false, ...meta }, match_key: await matchKey(text, options), images: [], updated_at: '2026-12-01', ...extra,
  }
}
const plan = (rows: ExcelRow[], db: DbQuestion[], zip: { name: string; sha256: string }[] = []) =>
  planSubject({ subjectId: S, rows, db, zip, hasZip: zip.length > 0 })

describe('herkennen', () => {
  it('nieuwe vraag', async () => {
    const p = await plan([xrow({ text: 'Wat is een TAF?', options: ['Verwachting', 'Waarneming'] })], [])
    expect(p.rows[0].kind).toBe('nieuw')
    expect(p.counts.nieuw).toBe(1)
  })

  it('bestaande vraag via vraag_code, ongewijzigd', async () => {
    const q = await dbq('q1', 'Wat is een TAF?', ['Verwachting', 'Waarneming'], 0, {}, { question_code: 'MET-001' })
    const p = await plan([xrow({ text: 'Wat is een TAF?', options: ['Verwachting', 'Waarneming'] }, { question_code: 'MET-001' })], [q])
    expect(p.rows[0]).toMatchObject({ kind: 'ongewijzigd', qid: 'q1', via: 'code' })
  })

  it('verbeterde tekst: herkend via match_sleutel van de oude tekst, met behoud van id en antwoord-id\'s', async () => {
    const q = await dbq('q1', 'Wat betkent CAVOK?', ['Wolken en zicht ok', 'Geen wind'], 0)
    const r = xrow({ text: 'Wat betekent CAVOK?', options: ['Wolken en zicht OK', 'Geen wind'], match_key: q.match_key }, { question_code: 'MET-007' })
    const p = await plan([r], [q])
    expect(p.rows[0]).toMatchObject({ kind: 'tekst', qid: 'q1', via: 'sleutel' })
    expect(p.rows[0].textChange?.optionIds).toEqual(['q1-o0', 'q1-o1'])
    const ops = buildOps(p, [r], [q], NO_DECISIONS)
    expect(ops).toEqual([expect.objectContaining({ op: 'update', id: 'q1', text: 'Wat betekent CAVOK?', meta: { question_code: 'MET-007' } })])
    // tekstverbetering uitgevinkt: enkel de vraagcode wordt aangevuld
    const ops2 = buildOps(p, [r], [q], { ...NO_DECISIONS, skipText: [r.row] })
    expect(ops2[0]).not.toHaveProperty('text')
    expect(ops2[0]).toMatchObject({ meta: { question_code: 'MET-007' } })
  })

  it('"A en B zijn juist" in de database wordt herkend op vraagtekst en krijgt de nieuwe tekst', async () => {
    const q = await dbq('q1', 'Het terugbuigen van radiogolven noemt men:', ['Reflectie', 'Tunneleffect', 'Ducteffect', 'A en B zijn juist'], 0)
    const r = xrow({ text: 'Het terugbuigen van radiogolven noemt men:', options: ['Reflectie', 'Tunneleffect', 'Ducteffect', 'Reflectie en tunneleffect'] })
    const p = await plan([r], [q])
    expect(p.rows[0]).toMatchObject({ kind: 'tekst', via: 'tekst', qid: 'q1' })
    expect(p.rows[0].textChange?.optionIds).toEqual(['q1-o0', 'q1-o1', 'q1-o2', 'q1-o3'])
  })

  it('id, code en sleutel die elkaar tegenspreken: conflict', async () => {
    const a = await dbq('qa', 'Vraag een', ['x', 'y'], 0, {}, { question_code: 'MET-001' })
    const b = await dbq('qb', 'Vraag twee', ['x', 'y'], 0)
    const p = await plan([xrow({ text: 'Vraag twee', options: ['x', 'y'], match_key: b.match_key }, { question_code: 'MET-001' })], [a, b])
    expect(p.rows[0].kind).toBe('conflict')
  })

  it('één databasevraag hoort bij één rij', async () => {
    const q = await dbq('q1', 'Vraag een', ['x', 'y'], 0)
    const p = await plan([xrow({ text: 'Vraag een', options: ['x', 'y'] }), xrow({ text: 'Vraag een', options: ['y', 'x'] })], [q])
    expect(p.rows.map((r) => r.kind)).toEqual(['ongewijzigd', 'dubbel'])
  })

  it('zelfde vraagtekst met andere antwoorden (twee echte vragen) wordt niet blind gekoppeld', async () => {
    const a = await dbq('qa', 'Koolmonoxidevergiftiging kan veroorzaakt worden door...', ['een lek in de uitlaat', 'te veel zuurstof'], 0)
    const b = await dbq('qb', 'Koolmonoxidevergiftiging kan veroorzaakt worden door...', ['roken', 'water'], 0)
    const p = await plan([
      xrow({ text: 'Koolmonoxidevergiftiging kan veroorzaakt worden door...', options: ['een lek in de uitlaat', 'te veel zuurstof'] }),
      xrow({ text: 'Koolmonoxidevergiftiging kan veroorzaakt worden door...', options: ['roken', 'water'] }),
    ], [a, b])
    expect(p.rows.map((r) => [r.kind, r.qid])).toEqual([['ongewijzigd', 'qa'], ['ongewijzigd', 'qb']])
  })

  it('sterk gelijkende vraag zonder sleutel: twijfelgeval, standaard overgeslagen', async () => {
    const q = await dbq('q1', 'Welke wolk geeft de meeste kans op hagel?', ['Cumulonimbus', 'Stratus'], 0)
    const r = xrow({ text: 'Welke wolk geeft de grootste kans op hagel?', options: ['Cumulonimbus', 'Stratus', 'Cirrus'] })
    const p = await plan([r], [q])
    expect(p.rows[0].kind).toBe('twijfel')
    expect(p.rows[0].candidates[0].id).toBe('q1')
    expect(buildOps(p, [r], [q], NO_DECISIONS)).toEqual([])
    expect(buildOps(p, [r], [q], { ...NO_DECISIONS, doubt: { [r.row]: 'nieuw' } })[0].op).toBe('insert')
    const linked = buildOps(p, [r], [q], { ...NO_DECISIONS, doubt: { [r.row]: 'q1' } })
    expect(linked[0]).toMatchObject({ op: 'update', id: 'q1' })
  })

  it('dubbel binnen hetzelfde bestand: één keer toegevoegd', async () => {
    const p = await plan([xrow({ text: 'Vraag', options: ['a', 'b'] }), xrow({ text: 'vraag!', options: ['b', 'a'] })], [])
    expect(p.rows.map((r) => r.kind)).toEqual(['nieuw', 'dubbel'])
  })
})

describe('aanvullen', () => {
  it('lege velden aanvullen, eigen uitleg behouden, juist antwoord aanvullen (anti-cyclone)', async () => {
    const q = await dbq('q1', 'Wat verwacht je niet in een anti-cyclone?', ['Mist', 'Rustig weer', 'Inversie', 'Wijdverspreide sterke wind'], null,
      { explanation: 'Mijn eigen uitleg' })
    const r = xrow({ text: 'Wat verwacht je niet in een anti-cyclone?', options: ['Mist', 'Rustig weer', 'Inversie', 'Wijdverspreide sterke wind'], correct_index: 3, explanation: 'Uitleg uit Excel' },
      { question_code: 'MET-022', topic: 'Fronten en druksystemen', extra_explanation: 'Verdieping' })
    const p = await plan([r], [q])
    expect(p.rows[0].kind).toBe('aangevuld')
    expect(p.rows[0].correctFill).toBe(3)
    expect(p.rows[0].diffs.map((d) => d.field)).toEqual(['explanation'])
    const [op] = buildOps(p, [r], [q], NO_DECISIONS)
    expect(op).toMatchObject({ op: 'update', correct_option_id: 'q1-o3', meta: { question_code: 'MET-022', topic: 'Fronten en druksystemen', extra_explanation: 'Verdieping' } })
    expect(op).not.toHaveProperty('explanation')
    // "alles uit Excel" voor uitleg
    const [op2] = buildOps(p, [r], [q], { ...NO_DECISIONS, takeExcel: ['explanation'] })
    expect(op2).toMatchObject({ explanation: 'Uitleg uit Excel' })
  })

  it('leeg veld in Excel wist niets', async () => {
    const q = await dbq('q1', 'Vraag', ['a', 'b'], 0, { explanation: 'x' }, { topic: 'Wind', source: 'Proefexamen' })
    const p = await plan([xrow({ text: 'Vraag', options: ['a', 'b'] })], [q])
    expect(p.rows[0].kind).toBe('ongewijzigd')
  })

  it('ander juist antwoord: conflict, nooit gewijzigd', async () => {
    const q = await dbq('q1', 'Vraag', ['a', 'b'], 0)
    const r = xrow({ text: 'Vraag', options: ['a', 'b'], correct_index: 1 })
    const p = await plan([r], [q])
    expect(p.rows[0].kind).toBe('conflict')
    expect(buildOps(p, [r], [q], NO_DECISIONS)).toEqual([])
  })

  it('antwoorden in een andere volgorde: gekoppeld op inhoud', async () => {
    const q = await dbq('q1', 'Vraag', ['a', 'b', 'c'], 2)
    const p = await plan([xrow({ text: 'Vraag', options: ['c', 'a', 'b'], correct_index: 0 })], [q])
    expect(p.rows[0].kind).toBe('tekst')
    expect(p.rows[0].textChange).toMatchObject({ reordered: true, optionIds: ['q1-o2', 'q1-o0', 'q1-o1'] })
  })

  it('minder antwoorden dan in de vragenbank: conflict (nooit een antwoord verwijderen)', async () => {
    const q = await dbq('q1', 'Vraag', ['a', 'b', 'c'], 0)
    const p = await plan([xrow({ text: 'Vraag', options: ['a', 'b'] })], [q])
    expect(p.rows[0].kind).toBe('conflict')
  })

  it('afbeeldingen: toevoegen, zelfde inhoud overslaan, andere inhoud melden, ontbrekende tellen', async () => {
    const q1 = await dbq('q1', 'Vraag een', ['a', 'b'], 0)
    const q2 = await dbq('q2', 'Vraag twee', ['a', 'b'], 0, { images: [{ name: 'met-1.png', path: 'q2/met-1.png', sha256: 'aaa' }] })
    const q3 = await dbq('q3', 'Vraag drie', ['a', 'b'], 0, { images: [{ name: 'met-2.png', path: 'q3/met-2.png', sha256: 'bbb' }] })
    const zip = [{ name: 'met-1.png', sha256: 'aaa' }, { name: 'met-2.png', sha256: 'ccc' }, { name: 'met-3.png', sha256: 'ddd' }]
    const rows = [
      xrow({ text: 'Vraag een', options: ['a', 'b'], images: ['met-3.png'] }),
      xrow({ text: 'Vraag twee', options: ['a', 'b'], images: ['met-1.png'] }),
      xrow({ text: 'Vraag drie', options: ['a', 'b'], images: ['met-2.png'] }),
      xrow({ text: 'Vraag vier', options: ['a', 'b'], images: ['ontbreekt.png'] }),
    ]
    const p = await plan(rows, [q1, q2, q3], zip)
    expect(p.rows.map((r) => [r.kind, r.images.map((i) => i.state).join()])).toEqual([
      ['aangevuld', 'nieuw'], ['ongewijzigd', 'zelfde'], ['ongewijzigd', 'anders'], ['nieuw', 'ontbreekt'],
    ])
    expect(p.counts.figuren_ontbreken).toBe(1)
    const d: Decisions = { ...NO_DECISIONS, replaceImages: [rows[2].row] }
    const ops = buildOps(p, rows, [q1, q2, q3], d)
    expect(ops.find((o) => o.row === rows[2].row)).toMatchObject({ images: [{ name: 'met-2.png', from: 'zip', replace: true }] })
    expect(ops.find((o) => o.row === rows[3].row)).toMatchObject({ op: 'insert', images: [] })
  })

  it('verwijzing naar een letter zet de vaste volgorde aan', async () => {
    const r = xrow({ text: 'Welke zijn juist?', options: ['x', 'y', 'B en C zijn juist'] })
    const p = await plan([r], [])
    expect(p.rows[0].warnings.join()).toContain('vaste volgorde')
    expect(buildOps(p, [r], [], NO_DECISIONS)[0]).toMatchObject({ meta: { fixed_order: true } })
  })

  it('tweede upload van dezelfde gegevens: niets te doen', async () => {
    const q = await dbq('q1', 'Vraag', ['a', 'b'], 1, { explanation: 'u' }, { question_code: 'MET-001', topic: 'Wind', extra_explanation: 'e', fixed_order: false })
    const r = xrow({ text: 'Vraag', options: ['a', 'b'], correct_index: 1, explanation: 'u', match_key: q.match_key }, { question_code: 'MET-001', topic: 'Wind', extra_explanation: 'e', fixed_order: false })
    const p = await plan([r], [q])
    expect(p.counts).toMatchObject({ nieuw: 0, aangevuld: 0, tekst: 0, ongewijzigd: 1 })
    expect(buildOps(p, [r], [q], NO_DECISIONS)).toEqual([])
  })

  it('vragen in de database die niet in Excel staan worden enkel geteld', async () => {
    const q = await dbq('q1', 'Vraag', ['a', 'b'], 0)
    const q2 = await dbq('q2', 'Andere vraag over iets heel anders', ['a', 'b'], 0)
    const p = await plan([xrow({ text: 'Vraag', options: ['a', 'b'] })], [q, q2])
    expect(p.notInExcel).toBe(1)
  })
})

describe('hulpfuncties', () => {
  it('mapOptions: verbeterde tekst op dezelfde plaats', () => {
    expect(mapOptions(['a', 'bb'], [{ id: '1', text: 'a' }, { id: '2', text: 'b' }])).toEqual({ ids: ['1', '2'], reordered: false, unused: [] })
  })
  it('similarity', () => {
    expect(similarity('Welke wolk geeft hagel?', 'welke wolk geeft hagel')).toBe(1)
    expect(similarity('Welke wolk geeft hagel?', 'Hoe hoog vliegt een ballon?')).toBeLessThan(0.5)
  })
  it('vak en zip uit de bestandsnaam', () => {
    const subjects = [
      { id: '10', code: 10, name: 'Luchtvaartwetgeving' }, { id: '20', code: 20, name: 'Human Performance (menselijke prestaties en beperkingen)' },
      { id: '30', code: 30, name: 'Meteorologie' }, { id: '40', code: 40, name: 'Communicatie' },
    ]
    expect(guessSubject('Air_Law.xlsx', subjects)?.id).toBe('10')
    expect(guessSubject('Human_Performance.xlsx', subjects)?.id).toBe('20')
    expect(guessSubject('Meteorologie_upload_2026-12-24.xlsx', subjects)?.id).toBe('30')
    expect(guessSubject('Communicatie_oefenvragen_Nov2026.xlsx', subjects)?.id).toBe('40')
    expect(guessSubject('iets.xlsx', subjects)).toBeNull()
    expect(fileStem('Air_Law-afbeeldingen.zip')).toBe('Air_Law')
    expect(pairZip('Air_Law.xlsx', ['Meteorologie-afbeeldingen.zip', 'Air_Law-afbeeldingen.zip'])).toBe('Air_Law-afbeeldingen.zip')
    expect(pairZip('Meteorologie_upload_2026-12-24.xlsx', ['Meteorologie_upload_2026-12-24-afbeeldingen.zip'])).toBe('Meteorologie_upload_2026-12-24-afbeeldingen.zip')
  })
  it('letterverwijzingen zonder valse meldingen', () => {
    expect(letterReference(['A en B zijn juist'])).not.toBeNull()
    expect(letterReference(['B, C en D'])).not.toBeNull()
    expect(letterReference(['Idem als A, maar dan rood licht.'])).not.toBeNull()
    for (const t of ['mode A en C', 'mode A of C', 'klasse C en D', 'luchtruim C of D', 'Alle andere antwoorden zijn juist']) {
      expect(letterReference([t])).toBeNull()
    }
  })
})
