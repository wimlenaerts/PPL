/**
 * Fase 1: extra velden per vraag (vraag_code, thema, bron, bron_detail,
 * volgorde_vast, toegevoegd, match_sleutel, extra_uitleg).
 */
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { matchKey } from '../../shared/import/matchKey'
import { SUPER, createQuestion, createUser, errorOf, run, setupDatabase, subjectId, teardownDatabase, user } from './helpers'

let ADMIN: string, A: string, SUBJECT: string, OTHER: string

beforeAll(async () => {
  await setupDatabase()
  ADMIN = await createUser('admin@example.test', { admin: true })
  A = await createUser('a@example.test')
  SUBJECT = await subjectId(50)
  OTHER = await subjectId(60)
})
afterAll(teardownDatabase)

/** de drie voorbeelden uit de opdracht */
export const VECTORS: [string, string[], string][] = [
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

const q = async (id: string) =>
  (await run(SUPER, `select q.*, k.extra_explanation from public.questions q
                     left join public.question_keys k on k.question_id = q.id where q.id = $1`, [id])).rows[0]

const save = (p: object) => run<{ id: string }>(user(ADMIN), `select public.admin_save_question($1::jsonb) as id`, [JSON.stringify(p)])

describe('match_sleutel in de database', () => {
  it('geeft de drie voorbeeldwaarden, gelijk aan TypeScript', async () => {
    for (const [text, options, expected] of VECTORS) {
      const r = await run<{ k: string }>(SUPER, `select public._match_key($1, $2::text[]) as k`, [text, options])
      expect(r.rows[0].k).toBe(expected)
      expect(await matchKey(text, options)).toBe(expected)
    }
  })

  it('is gelijk in SQL en TypeScript voor moeilijke teksten', async () => {
    const cases: [string, string[]][] = [
      ['(nr.123) Wat verwacht je niet in een anti-cyclone?', ['Daling', 'wijdverspreide sterke wind', ' ', 'Inversie']],
      ['  Nr 7) Ćrème brûlée — “quotes”\n', ['Één', 'een', 'ﬁ ligatuur', '½ uur']],
      ['201 Wat is QNH?', ['Druk op zeeniveau', '1013,25 hPa']],
    ]
    for (const [text, options] of cases) {
      const r = await run<{ k: string }>(SUPER, `select public._match_key($1, $2::text[]) as k`, [text, options])
      expect(r.rows[0].k, text).toBe(await matchKey(text, options))
    }
  })

  it('wordt bijgehouden bij nieuwe vragen en gewijzigde antwoorden', async () => {
    const [text, options, expected] = VECTORS[1]
    const id = await createQuestion(ADMIN, SUBJECT, text, options, 0)
    expect((await q(id)).match_key).toBe(expected)
    await run(SUPER, `update public.question_options set text = 'Reflectie en breking' where question_id = $1 and position = 0`, [id])
    expect((await q(id)).match_key).toBe(await matchKey(text, ['Reflectie en breking', ...options.slice(1)]))
  })
})

describe('extra velden in Beheer › Vragen', () => {
  it('bewaart en leest alle extra velden', async () => {
    const r = await save({
      subject_id: SUBJECT, text: 'Wat is een TAF?', status: 'actief', options: [{ text: 'Verwachting' }, { text: 'Waarneming' }],
      correct_index: 0, topic: 'Weerberichten', question_code: 'met-901', source: 'Proefexamen',
      source_detail: 'Limburgse Vleugels, december 2026, nr. 12', fixed_order: true, added_on: '2026-12-24',
      extra_explanation: 'Een TAF is een verwachting.\n\nLet op: geen waarneming.',
    })
    const row = await q(r.rows[0].id)
    expect(row).toMatchObject({
      question_code: 'MET-901', topic: 'Weerberichten', source: 'Proefexamen', fixed_order: true,
      source_detail: 'Limburgse Vleugels, december 2026, nr. 12',
      extra_explanation: 'Een TAF is een verwachting.\n\nLet op: geen waarneming.',
    })
    expect(String(row.added_on.toISOString?.() ?? row.added_on)).toContain('2026-12-2')
    const got = await run<{ j: Record<string, unknown> }>(user(ADMIN), `select public.admin_get_question($1) as j`, [r.rows[0].id])
    expect(got.rows[0].j).toMatchObject({ question_code: 'MET-901', extra_explanation: expect.stringContaining('Let op:') })
  })

  it('laat extra velden ongemoeid als ze niet meegegeven worden', async () => {
    const id = (await save({ subject_id: SUBJECT, text: 'Behoud?', status: 'actief', options: [{ text: 'a' }, { text: 'b' }], correct_index: 1, question_code: 'MET-902', source: 'Losse vragen' })).rows[0].id
    await save({ id, subject_id: SUBJECT, text: 'Behoud? (verbeterd)', status: 'actief', options: [{ text: 'a' }, { text: 'b' }], correct_index: 1 })
    expect(await q(id)).toMatchObject({ question_code: 'MET-902', source: 'Losse vragen', text: 'Behoud? (verbeterd)' })
    // leeg meegegeven in Beheer = leegmaken
    await save({ id, subject_id: SUBJECT, text: 'Behoud? (verbeterd)', status: 'actief', options: [{ text: 'a' }, { text: 'b' }], correct_index: 1, source: '' })
    expect((await q(id)).source).toBeNull()
  })

  it('vraagcode is uniek per vak, maar mag in een ander vak terugkomen', async () => {
    const base = { status: 'actief', options: [{ text: 'a' }, { text: 'b' }], correct_index: 0 }
    await save({ ...base, subject_id: SUBJECT, text: 'Code 1', question_code: 'MET-950' })
    const err = await errorOf(user(ADMIN), `select public.admin_save_question($1::jsonb)`,
      [JSON.stringify({ ...base, subject_id: SUBJECT, text: 'Code 2', question_code: 'met-950' })])
    expect(err).toMatch(/Vraagcode MET-950 bestaat al/)
    await save({ ...base, subject_id: OTHER, text: 'Code 3', question_code: 'MET-950' })
    const bad = await errorOf(user(ADMIN), `select public.admin_save_question($1::jsonb)`,
      [JSON.stringify({ ...base, subject_id: SUBJECT, text: 'Code 4', question_code: 'MET 950!' })])
    expect(bad).toMatch(/ongeldig/)
  })

  it('export bevat de extra velden en de extra uitleg', async () => {
    const r = await run<{ j: { format: string; questions: Record<string, unknown>[] } }>(user(ADMIN), `select public.admin_export() as j`)
    expect(r.rows[0].j.format).toBe('ppl-oefentool/2')
    const one = r.rows[0].j.questions.find((x) => x.question_code === 'MET-901')!
    expect(one).toMatchObject({ source: 'Proefexamen', fixed_order: true, match_key: expect.stringMatching(/^[0-9a-f]{16}$/) })
    expect(one.extra_explanation).toContain('TAF')
  })
})

describe('extra velden bij de import', () => {
  type Item = Record<string, unknown>
  const item = (o: Item = {}): Item => ({
    id: randomUUID(), text: 'Importvraag?', options: ['een', 'twee'], correct_index: 0,
    answer_confirmed: true, explanation: null, status: 'actief', images: [], ...o,
  })
  const importRows = async (items: Item[]) =>
    (await run<{ j: { results: { result: string; question_id: string; message?: string }[] } }>(
      user(ADMIN), `select public.admin_import_rows($1::jsonb) as j`,
      [JSON.stringify({ subject_id: SUBJECT, batch_id: null, items })])).rows[0].j.results

  it('nieuwe vraag krijgt de extra velden', async () => {
    const it1 = item({ text: 'Nieuw met code', meta: { question_code: 'MET-960', topic: 'Wind', source: 'Proefexamen', extra_explanation: 'Uitleg', fixed_order: false, added_on: '2026-12-05' } })
    const [r] = await importRows([it1])
    expect(r.result).toBe('toegevoegd')
    expect(await q(r.question_id)).toMatchObject({ question_code: 'MET-960', topic: 'Wind', extra_explanation: 'Uitleg' })
  })

  it('vult lege velden aan bij een ongewijzigde vraag, een lege cel wist niets', async () => {
    const id = (await save({ subject_id: SUBJECT, text: 'Aanvullen?', status: 'actief', options: [{ text: 'x' }, { text: 'y' }], correct_index: 0, source: 'Losse vragen' })).rows[0].id
    const base = { id, text: 'Aanvullen?', options: ['x', 'y'], correct_index: 0 }
    let [r] = await importRows([item({ ...base, meta: { question_code: 'MET-961', source: '', topic: 'Mist' } })])
    expect(r.result).toBe('bijgewerkt')
    expect(await q(id)).toMatchObject({ question_code: 'MET-961', source: 'Losse vragen', topic: 'Mist' })
    ;[r] = await importRows([item({ ...base, meta: { question_code: 'MET-961', topic: 'Mist' } })])
    expect(r.result).toBe('ongewijzigd')
  })

  it('een vraagcode die al bij een andere vraag hoort geeft een fout, zonder iets te wijzigen', async () => {
    const [r] = await importRows([item({ text: 'Botsende code', meta: { question_code: 'MET-960' } })])
    expect(r.result).toBe('fout')
    expect(r.message).toMatch(/MET-960 bestaat al/)
    const n = await run<{ n: number }>(SUPER, `select count(*)::int as n from public.questions where text = 'Botsende code'`)
    expect(n.rows[0].n).toBe(0)
  })
})

describe('beveiliging', () => {
  it('een gewone gebruiker kan de extra uitleg niet rechtstreeks lezen', async () => {
    const r = await run(user(A), `select extra_explanation from public.question_keys`)
    expect(r.rows).toHaveLength(0)
    expect(await errorOf(user(A), `select public._set_question_meta(gen_random_uuid(), '{}'::jsonb, true)`)).toMatch(/permission denied/)
    expect(await errorOf(user(A), `select public.admin_save_question('{}'::jsonb)`)).toBeTruthy()
  })
})
