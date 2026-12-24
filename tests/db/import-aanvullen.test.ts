/**
 * Fase 2: importeren zonder iets kwijt te raken, van plan tot database.
 */
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { emptyMeta, type ExcelRow, type QuestionMeta } from '../../shared/import/excelQuestions'
import { matchKey } from '../../shared/import/matchKey'
import { buildOps, NO_DECISIONS, planSubject, type Decisions } from '../../shared/import/plan'
import { fromSnapshot, toPayload, type SnapshotJson } from '../../shared/import/payload'
import { SUPER, createQuestion, createUser, errorOf, run, setupDatabase, subjectId, teardownDatabase, user } from './helpers'

let ADMIN: string, A: string, MET: string
let n = 100

beforeAll(async () => {
  await setupDatabase()
  ADMIN = await createUser('admin@example.test', { admin: true })
  A = await createUser('a@example.test')
  MET = await subjectId(30)
})
afterAll(teardownDatabase)

function xrow(p: Partial<ExcelRow> & { text: string; options: string[] }, meta: Partial<QuestionMeta> = {}): ExcelRow {
  n++
  return {
    row: n, id: null, correct_index: 0, answer_confirmed: true, explanation: null, images: [], status: 'actief',
    match_key: null, status_set: false, confirmed_set: false, errors: [], warnings: [], ...p, meta: { ...emptyMeta(), ...meta },
  }
}

const snapshot = async (subject = MET) =>
  (await run<{ s: SnapshotJson }>(user(ADMIN), `select public.admin_import_snapshot($1) as s`, [subject])).rows[0].s

/** Volledige import zoals de browser die doet. */
async function importRows(rows: ExcelRow[], d: Decisions = NO_DECISIONS, zip: { name: string; sha256: string }[] = []) {
  const snap = await snapshot()
  const db = fromSnapshot(snap)
  const plan = await planSubject({ subjectId: MET, rows, db, zip, hasZip: zip.length > 0 })
  const ops = buildOps(plan, rows, db, d)
  const { payload, uploads } = toPayload(MET, 'Meteorologie.xlsx', ops, db, new Map(zip.map((z) => [z.name, z.sha256])), plan.counts)
  const res = ops.length
    ? (await run<{ r: Record<string, unknown> }>(user(ADMIN), `select public.admin_import_apply($1::jsonb) as r`, [JSON.stringify(payload)])).rows[0].r
    : null
  return { plan, ops, res, uploads }
}

const qrow = async (id: string) =>
  (await run(SUPER, `select q.*, k.correct_option_id, k.explanation, k.extra_explanation from public.questions q
                     left join public.question_keys k on k.question_id = q.id where q.id = $1`, [id])).rows[0]
const opts = async (id: string) =>
  (await run<{ id: string; text: string }>(SUPER, `select id, text from public.question_options where question_id = $1 order by position`, [id])).rows

describe('import aanvullen', () => {
  let OLD: string, ANTI: string
  const oldOpts = ['Reflectie', 'Tunneleffect', 'Ducteffect', 'A en B zijn juist']

  beforeAll(async () => {
    OLD = await createQuestion(ADMIN, MET, 'Het terugbuigen van radiogolven door de ionosfeer noemt men:', oldOpts, 0,
      { explanation: 'Mijn eigen uitleg' })
    ANTI = (await run<{ id: string }>(user(ADMIN), `select public.admin_save_question($1::jsonb) as id`, [JSON.stringify({
      subject_id: MET, text: 'Wat verwacht je niet in een anti-cyclone?', status: 'onvolledig',
      options: ['Mist', 'Rustig weer', 'Inversie', 'Wijdverspreide sterke wind'].map((t) => ({ text: t })), correct_index: null,
    })])).rows[0].id
    // een gebruiker beantwoordt de oude vraag (resultaat dat moet blijven)
    const att = (await run<{ id: string }>(SUPER, `insert into public.attempts (user_id, kind, mode, subject_id) values ($1, 'test', 'oefen', $2) returning id`, [A, MET])).rows[0].id
    const o = await opts(OLD)
    await run(SUPER, `insert into public.attempt_questions (attempt_id, question_id, position, option_order) values ($1, $2, 0, $3)`, [att, OLD, o.map((x) => x.id)])
    await run(SUPER, `insert into public.attempt_answers (attempt_id, question_id, selected_option_id, is_correct) values ($1, $2, $3, false)`, [att, OLD, o[3].id])
    await run(SUPER, `insert into public.question_stats (user_id, question_id, times_wrong) values ($1, $2, 1)`, [A, OLD])
  })

  it('eerste upload: herkent, verbetert tekst, vult aan, voegt nieuw toe; resultaten blijven', async () => {
    const before = await snapshot()
    const key = await matchKey('Het terugbuigen van radiogolven door de ionosfeer noemt men:', oldOpts)
    const rows = [
      xrow({ text: 'Het terugbuigen van radiogolven door de ionosfeer noemt men:', options: ['Reflectie', 'Tunneleffect', 'Ducteffect', 'Reflectie en tunneleffect'],
        match_key: key, explanation: 'Uitleg uit Excel' }, { question_code: 'MET-050', topic: 'Radio', extra_explanation: 'Verdieping' }),
      xrow({ text: 'Wat verwacht je niet in een anti-cyclone?', options: ['Mist', 'Rustig weer', 'Inversie', 'Wijdverspreide sterke wind'], correct_index: 3, explanation: 'Hoge druk: weinig wind.' },
        { question_code: 'MET-022' }),
      xrow({ text: 'Wat is een TAF?', options: ['Een verwachting', 'Een waarneming'], images: ['met-1.png'] }, { question_code: 'MET-100', topic: 'Berichten' }),
    ]
    const { plan, res, uploads } = await importRows(rows, NO_DECISIONS, [{ name: 'met-1.png', sha256: 'a'.repeat(64) }])
    expect(plan.rows.map((r) => r.kind)).toEqual(['tekst', 'aangevuld', 'nieuw'])
    expect(res).toMatchObject({ inserted: 1, updated: 2 })
    expect(uploads).toHaveLength(1)

    const o = await qrow(OLD)
    expect(o.text).toBe(rows[0].text)
    expect(o.question_code).toBe('MET-050')
    expect(o.explanation).toBe('Mijn eigen uitleg') // eigen uitleg blijft
    expect(o.extra_explanation).toBe('Verdieping')
    const oo = await opts(OLD)
    expect(oo[3].text).toBe('Reflectie en tunneleffect') // zelfde antwoord-id, nieuwe tekst
    const a = await qrow(ANTI)
    expect(a.status).toBe('actief')
    expect(a.correct_option_id).toBe((await opts(ANTI))[3].id)
    expect(a.explanation).toBe('Hoge druk: weinig wind.') // lege uitleg aangevuld

    const after = await snapshot()
    expect(after.counts).toEqual(before.counts)
    const ans = await run(SUPER, `select selected_option_id from public.attempt_answers where question_id = $1`, [OLD])
    expect(ans.rows[0].selected_option_id).toBe(oo[3].id)
  })

  it('tweede upload van hetzelfde bestand verandert niets', async () => {
    const s = await snapshot()
    const db = fromSnapshot(s)
    const old = db.find((q) => q.id === OLD)!
    const rows = db.map((q) => xrow({
      text: q.text, options: q.options.map((o) => o.text),
      correct_index: q.correct_option_id ? q.options.findIndex((o) => o.id === q.correct_option_id) : null,
      explanation: q.explanation, match_key: q.id === OLD ? 'ffffffffffffffff' : q.match_key, images: q.images.map((i) => i.name),
    }, { ...q.meta }))
    expect(old).toBeTruthy()
    const { plan, ops } = await importRows(rows, NO_DECISIONS, [{ name: 'met-1.png', sha256: 'a'.repeat(64) }])
    expect(plan.counts).toMatchObject({ nieuw: 0, aangevuld: 0, tekst: 0, conflict: 0 })
    expect(ops).toEqual([])
  })

  it('ander juist antwoord: conflict en niets gewijzigd', async () => {
    const q = await qrow(ANTI)
    const { plan, ops } = await importRows([xrow({ text: q.text, options: (await opts(ANTI)).map((o) => o.text), correct_index: 0 }, { question_code: 'MET-022' })])
    expect(plan.rows[0].kind).toBe('conflict')
    expect(ops).toEqual([])
  })

  it('één fout in een vak: niets van dat vak wordt bewaard', async () => {
    const before = await snapshot()
    const bad = {
      subject_id: MET, file_name: 'x.xlsx', summary: {}, ops: [
        { op: 'insert', row: 2, id: randomUUID(), text: 'Nieuwe vraag één', options: ['a', 'b'], correct_index: 0, meta: {} },
        { op: 'insert', row: 3, id: randomUUID(), text: 'Nieuwe vraag twee', options: ['a', 'b'], correct_index: 0, meta: { question_code: 'MET-050' } },
      ],
    }
    const err = await errorOf(user(ADMIN), `select public.admin_import_apply($1::jsonb)`, [JSON.stringify(bad)])
    expect(err).toMatch(/Rij 3/)
    const after = await snapshot()
    expect(after.questions.length).toBe(before.questions.length)
  })

  it('juist antwoord wordt nooit overschreven, ook niet met een rechtstreekse aanroep', async () => {
    const o = await opts(ANTI)
    await run(user(ADMIN), `select public.admin_import_apply($1::jsonb)`, [JSON.stringify({
      subject_id: MET, file_name: 'x.xlsx', summary: {}, ops: [{ op: 'update', row: 2, id: ANTI, correct_option_id: o[0].id }],
    })])
    expect((await qrow(ANTI)).correct_option_id).toBe(o[3].id)
  })

  it('laatste import terugdraaien: vorige toestand terug, resultaten blijven', async () => {
    const before = await snapshot()
    const { res } = await importRows([
      xrow({ text: 'Wat is een METAR?', options: ['Waarneming', 'Verwachting'] }, { question_code: 'MET-101' }),
      xrow({ text: (await qrow(OLD)).text, options: (await opts(OLD)).map((o) => o.text) }, { question_code: 'MET-050', source: 'Proefexamen 2026' }),
    ])
    const batch = res!.batch_id as string
    expect((await qrow(OLD)).source).toBe('Proefexamen 2026')
    const u = (await run<{ r: Record<string, number> }>(user(ADMIN), `select public.admin_import_undo($1) as r`, [batch])).rows[0].r
    expect(u).toMatchObject({ restored: 1, deleted: 1, hidden: 0 })
    expect((await qrow(OLD)).source).toBeNull()
    const after = await snapshot()
    expect(after.questions.length).toBe(before.questions.length)
    expect(after.counts).toEqual(before.counts)
    // nog eens terugdraaien kan niet
    expect(await errorOf(user(ADMIN), `select public.admin_import_undo($1)`, [batch])).toMatch(/kan niet/)
  })

  it('terugdraaien verbergt een nieuwe vraag die al beantwoord werd', async () => {
    const { res } = await importRows([xrow({ text: 'Wat is een SIGMET?', options: ['Waarschuwing', 'Verwachting'] })])
    const qid = (await run<{ id: string }>(SUPER, `select id from public.questions where text = 'Wat is een SIGMET?'`)).rows[0].id
    await run(SUPER, `insert into public.question_stats (user_id, question_id, times_correct) values ($1, $2, 1)`, [A, qid])
    const u = (await run<{ r: Record<string, number> }>(user(ADMIN), `select public.admin_import_undo($1) as r`, [res!.batch_id])).rows[0].r
    expect(u).toMatchObject({ deleted: 0, hidden: 1 })
    expect((await qrow(qid)).status).toBe('inactief')
  })

  it('enkel beheerders mogen importeren, de snapshot lezen of terugdraaien', async () => {
    expect(await errorOf(user(A), `select public.admin_import_snapshot($1)`, [MET])).toBeTruthy()
    expect(await errorOf(user(A), `select public.admin_import_apply($1::jsonb)`, [JSON.stringify({ subject_id: MET, ops: [] })])).toBeTruthy()
    expect(await errorOf(user(A), `select public.admin_import_log()`)).toBeTruthy()
    expect(await errorOf(user(A), `select * from public.import_changes`)).toMatch(/permission denied/)
  })

  it('importlogboek toont tellingen vóór en na', async () => {
    const log = (await run<{ l: { counts_before: unknown; counts_after: unknown }[] }>(user(ADMIN), `select public.admin_import_log() as l`)).rows[0].l
    expect(log.length).toBeGreaterThan(0)
    expect(log[0].counts_before).toEqual(log[0].counts_after)
  })
})
