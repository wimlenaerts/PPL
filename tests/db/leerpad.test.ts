/**
 * Fase 4: leerpad.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { SUPER, createQuestion, createUser, errorOf, run, setupDatabase, subjectId, teardownDatabase, user } from './helpers'

let ADMIN: string, U: string, V: string, SUBJECT: string
const qs: string[] = []

beforeAll(async () => {
  await setupDatabase()
  ADMIN = await createUser('admin@example.test', { admin: true })
  U = await createUser('u@example.test')
  V = await createUser('v@example.test')
  SUBJECT = await subjectId(90)
  for (let i = 0; i < 12; i++) {
    const id = await createQuestion(ADMIN, SUBJECT, `Navigatievraag ${i}`, ['juist', 'fout1', 'fout2'], 0)
    await run(SUPER, `update public.questions set topic = $2, question_code = $3 where id = $1`, [id, i < 10 ? 'Kaarten' : 'Kompas', `NAV-${String(i).padStart(3, '0')}`])
    qs.push(id)
  }
})
afterAll(teardownDatabase)

const j = async (who: string, sql: string, params: unknown[] = []) => (await run<{ j: any }>(user(who), sql, params)).rows[0].j
const overview = (who: string, s: string | null = SUBJECT) => j(who, `select public.learn_overview($1) as j`, [s])
const start = (who: string, p: object) => j(who, `select public.learn_start($1::jsonb) as j`, [JSON.stringify(p)])
const get = (who: string, id: string) => j(who, `select public.learn_get($1) as j`, [id])
const correctOf = async (qid: string) => (await run<{ id: string }>(SUPER, `select correct_option_id as id from public.question_keys where question_id = $1`, [qid])).rows[0].id
const wrongOf = async (qid: string) => (await run<{ id: string }>(SUPER, `select o.id from public.question_options o join public.question_keys k on k.question_id = o.question_id where o.question_id = $1 and o.id <> k.correct_option_id limit 1`, [qid])).rows[0].id
const answer = async (who: string, lesson: string, ok: boolean) => {
  const l = await get(who, lesson)
  const qid = l.question.question_id
  return { qid, r: await j(who, `select public.learn_answer($1, $2, $3) as j`, [lesson, qid, ok ? await correctOf(qid) : await wrongOf(qid)]) }
}

describe('leerpad', () => {
  it('etappes per thema; kleine thema\'s samen in Gemengd', async () => {
    const o = await overview(U)
    expect(o.stages.map((s: any) => [s.key, s.total, s.lessons])).toEqual([['Kaarten', 10, 2], ['Gemengd', 2, 1]])
  })

  it('les van 8 vragen; een foute vraag komt terug tot ze juist is; vooruitgang na elke vraag bewaard', async () => {
    const id = await start(U, { kind: 'les', subject_id: SUBJECT, stage_key: 'Kaarten' })
    let l = await get(U, id)
    expect(l.total).toBe(8)
    // eerste vraag fout
    const first = await answer(U, id, false)
    expect(first.r).toMatchObject({ is_correct: false, requeued: true, level: 0 })
    // "ander toestel": dezelfde les opnieuw starten geeft dezelfde les terug
    expect(await start(U, { kind: 'les', subject_id: SUBJECT, stage_key: 'Kaarten' })).toBe(id)
    l = await get(U, id)
    expect(l.left).toBe(8)
    let last: any
    for (let i = 0; i < 8; i++) last = (await answer(U, id, true)).r
    expect(last).toMatchObject({ finished: true })
    l = await get(U, id)
    expect(l.status).toBe('klaar')
    expect(Number(l.score_pct)).toBe(87.5)
    const item = (await run(SUPER, `select level, seen from public.learn_items where user_id = $1 and question_id = $2`, [U, first.qid])).rows[0]
    expect(item).toEqual({ level: 1, seen: 2 })
  })

  it('volgende les toont eerst de nog niet geziene vragen', async () => {
    const id = await start(U, { kind: 'les', subject_id: SUBJECT, stage_key: 'Kaarten' })
    const l = await run<{ questions: string[] }>(SUPER, `select questions from public.learn_lessons where id = $1`, [id])
    const seen = (await run<{ q: string }>(SUPER, `select question_id as q from public.learn_items where user_id = $1 and seen > 0`, [U])).rows.map((r) => r.q)
    const qsInLesson = l.rows[0].questions
    expect(qsInLesson.slice(0, 2).every((q) => !seen.includes(q))).toBe(true)
    await run(user(U), `select public.learn_abandon($1)`, [id])
  })

  it('niveau: juist +1, fout -2 (min. 0), max. 5; herhalen na 1, 3, 7, 14, 30 dagen', async () => {
    const r = await run<{ l: number[] }>(SUPER, `select array[public._learn_interval(0), public._learn_interval(1), public._learn_interval(2), public._learn_interval(3), public._learn_interval(4), public._learn_interval(5)] as l`)
    expect(r.rows[0].l).toEqual([0, 1, 3, 7, 14, 30])
  })

  it('etappetest gehaald bij 80 %', async () => {
    const id = await start(U, { kind: 'test', subject_id: SUBJECT, stage_key: 'Kaarten' })
    const l = await get(U, id)
    let last: any
    for (let i = 0; i < l.total; i++) last = (await answer(U, id, i !== 0)).r // 9/10 juist
    expect(last).toMatchObject({ finished: true, passed: true })
    const o = await overview(U)
    expect(o.stages[0].passed).toBeTruthy()
  })

  it('startniveau uit bestaande resultaten (max. 2), die niet gewijzigd worden', async () => {
    await run(SUPER, `insert into public.question_stats (user_id, question_id, times_correct, correct_streak, last_seen) values ($1, $2, 6, 6, now())`, [V, qs[11]])
    await overview(V)
    const it = (await run(SUPER, `select level, seeded from public.learn_items where user_id = $1 and question_id = $2`, [V, qs[11]])).rows[0]
    expect(it).toEqual({ level: 2, seeded: true })
    const st = (await run(SUPER, `select times_correct from public.question_stats where user_id = $1 and question_id = $2`, [V, qs[11]])).rows[0]
    expect(st.times_correct).toBe(6)
  })

  it('herhalen: vragen die aan de beurt zijn', async () => {
    await run(SUPER, `update public.learn_items set due_on = public._learn_today() - 1 where user_id = $1`, [U])
    const id = await start(U, { kind: 'herhaling' })
    expect((await get(U, id)).total).toBeGreaterThan(0)
    expect(await errorOf(user(V), `select public.learn_start($1::jsonb)`, [JSON.stringify({ kind: 'herhaling' })])).toMatch(/niets te herhalen/)
  })

  it('punten, dagdoel en reeks; één gemiste dag per week breekt de reeks niet', async () => {
    await run(user(U), `select public.learn_save_settings($1::jsonb)`, [JSON.stringify({ daily_goal: 20 })])
    await run(SUPER, `delete from public.learn_days where user_id = $1`, [U])
    // vandaag, gisteren, (eergisteren gemist), 3 en 4 dagen geleden
    await run(SUPER, `insert into public.learn_days (user_id, day, points) select $1, public._learn_today() - d, 30 from unnest(array[0,1,3,4]) d`, [U])
    expect((await overview(U)).streak).toBe(4)
    // nog een gemiste dag binnen dezelfde week: reeks stopt daar
    await run(SUPER, `insert into public.learn_days (user_id, day, points) select $1, public._learn_today() - d, 30 from unnest(array[6,7]) d`, [U])
    expect((await overview(U)).streak).toBe(4)
  })

  it('leerpad telt apart van examens', async () => {
    expect((await run(SUPER, `select count(*)::int as n from public.attempts where user_id = $1`, [U])).rows[0].n).toBe(0)
  })

  it('gebruikers zien enkel hun eigen vooruitgang en kunnen niet rechtstreeks schrijven', async () => {
    const id = (await run<{ id: string }>(SUPER, `select id from public.learn_lessons where user_id = $1 limit 1`, [U])).rows[0].id
    expect(await errorOf(user(V), `select public.learn_get($1)`, [id])).toMatch(/niet gevonden/)
    expect((await run(user(V), `select * from public.learn_items where user_id = $1`, [U])).rows).toHaveLength(0)
    expect(await errorOf(user(U), `update public.learn_items set level = 5`)).toMatch(/permission denied/)
    expect(await errorOf(user(U), `insert into public.learn_days (user_id, day, points) values ($1, current_date, 9999)`, [U])).toMatch(/permission denied/)
  })
})

describe('dubbels samenvoegen met leerpad', () => {
  it('niveaus en leerpad-antwoorden gaan mee naar de vraag die blijft', async () => {
    const keep = await createQuestion(ADMIN, SUBJECT, 'Wat is een VOR?', ['Radiobaken', 'Kaart'], 0)
    const dup = (await run<{ id: string }>(SUPER, `insert into public.questions (subject_id, text, status, content_hash) values ($1, 'Wat is een VOR-baken?', 'inactief', repeat('b', 64)) returning id`, [SUBJECT])).rows[0].id
    await run(SUPER, `insert into public.question_options (question_id, text, position) values ($1, 'Radiobaken', 0), ($1, 'Kaart', 1)`, [dup])
    await run(SUPER, `insert into public.learn_items (user_id, question_id, level, due_on, seen) values ($1, $2, 3, current_date, 4)`, [U, dup])
    const lesson = (await run<{ id: string }>(SUPER, `insert into public.learn_lessons (user_id, subject_id, kind, questions, queue) values ($1, $2, 'herhaling', array[$3::uuid], array[$3::uuid]) returning id`, [U, SUBJECT, dup])).rows[0].id
    await run(SUPER, `insert into public.learn_answers (lesson_id, user_id, question_id, is_correct) values ($1, $2, $3, true)`, [lesson, U, dup])
    await run(user(ADMIN), `select public.admin_merge_questions($1, $2::uuid[])`, [keep, [dup]])
    const it = (await run(SUPER, `select level, seen from public.learn_items where user_id = $1 and question_id = $2`, [U, keep])).rows[0]
    expect(it).toEqual({ level: 3, seen: 4 })
    expect((await run(SUPER, `select count(*)::int as n from public.learn_answers where question_id = $1`, [keep])).rows[0].n).toBe(1)
  })
})
