/**
 * Logica van tests, statistieken en flashcards (alles op de server).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { SUPER, createQuestion, createUser, errorOf, run, setupDatabase, subjectId, teardownDatabase, user } from './helpers'

let ADMIN: string, U: string, met: string, hp: string
const qs: string[] = []

type J = any // eslint-disable-line @typescript-eslint/no-explicit-any

async function rpcJ(uid: string, sql: string, params: unknown[] = []): Promise<J> {
  return (await run<{ j: J }>(user(uid), sql, params)).rows[0].j
}
async function start(uid: string, p: object): Promise<string> {
  return (await run<{ id: string }>(user(uid), `select public.start_attempt($1::jsonb) as id`, [JSON.stringify(p)])).rows[0].id
}
async function correctOption(qid: string): Promise<string> {
  return (await run<{ id: string }>(SUPER, `select correct_option_id as id from public.question_keys where question_id = $1`, [qid])).rows[0].id
}
async function wrongOption(qid: string): Promise<string> {
  return (await run<{ id: string }>(SUPER, `select o.id from public.question_options o join public.question_keys k on k.question_id = o.question_id where o.question_id = $1 and o.id <> k.correct_option_id limit 1`, [qid])).rows[0].id
}

beforeAll(async () => {
  await setupDatabase()
  ADMIN = await createUser('admin@example.test', { admin: true })
  U = await createUser('u@example.test')
  met = await subjectId(30)
  hp = await subjectId(20)
  for (let i = 0; i < 4; i++) qs.push(await createQuestion(ADMIN, met, `Meteovraag ${i}`, ['a', 'b', 'c'], i % 3, { explanation: `uitleg ${i}` }))
  qs.push(await createQuestion(ADMIN, hp, 'HP-vraag', ['x', 'y'], 0))
  await run(SUPER, `update public.subjects set pass_mark = 60 where id = $1`, [met])
})
afterAll(teardownDatabase)

describe('oefenmodus', () => {
  it('geeft meteen feedback, het antwoord ligt daarna vast', async () => {
    const id = await start(U, { kind: 'test', mode: 'oefen', subject_id: met, count: 2 })
    const a = await rpcJ(U, `select public.get_attempt($1) as j`, [id])
    expect(a.questions).toHaveLength(2)
    expect(a.questions[0].correct_option_id).toBeNull() // nog niet beantwoord
    const q = a.questions[0]
    const wrong = await wrongOption(q.question_id)
    const r = await rpcJ(U, `select public.answer_question($1, $2, $3) as j`, [id, q.question_id, wrong])
    expect(r.is_correct).toBe(false)
    expect(r.correct_option_id).toBe(await correctOption(q.question_id))
    expect(r.explanation).toMatch(/^uitleg/)
    // opnieuw antwoorden verandert niets
    const r2 = await rpcJ(U, `select public.answer_question($1, $2, $3) as j`, [id, q.question_id, r.correct_option_id])
    expect(r2.locked).toBe(true)
    expect(r2.is_correct).toBe(false)
    // het tweede (onbeantwoorde) antwoord blijft geheim
    const b = await rpcJ(U, `select public.get_attempt($1) as j`, [id])
    expect(b.questions[0].correct_option_id).not.toBeNull()
    expect(b.questions[1].correct_option_id).toBeNull()
    const s = await rpcJ(U, `select public.submit_attempt($1) as j`, [id])
    expect(s).toMatchObject({ correct: 0, total: 2, score_pct: 0 })
  })

  it('weigert een optie van een andere vraag', async () => {
    const id = await start(U, { kind: 'test', mode: 'oefen', subject_id: met, count: 1 })
    const a = await rpcJ(U, `select public.get_attempt($1) as j`, [id])
    const other = qs.find((x) => x !== a.questions[0].question_id)!
    expect(await errorOf(user(U), `select public.answer_question($1, $2, $3)`, [id, a.questions[0].question_id, await correctOption(other)])).toMatch(/Ongeldig antwoord/)
    await run(user(U), `select public.delete_attempt($1)`, [id])
  })
})

describe('examenmodus', () => {
  it('nakijken op de server, score en geslaagd volgens de slaaggrens van het vak', async () => {
    const id = await start(U, { kind: 'test', mode: 'examen', subject_id: met, count: 4 })
    const a = await rpcJ(U, `select public.get_attempt($1) as j`, [id])
    expect(a.time_limit_s).toBe(4 * 75)
    expect(a.pass_mark).toBe(60)
    // 3 juist, 1 fout; eerst fout en dan verbeteren mag in examenmodus
    for (const [i, q] of a.questions.entries()) {
      await run(user(U), `select public.answer_question($1, $2, $3)`, [id, q.question_id, await wrongOption(q.question_id)])
      if (i < 3) await run(user(U), `select public.answer_question($1, $2, $3)`, [id, q.question_id, await correctOption(q.question_id)])
    }
    const s = await rpcJ(U, `select public.submit_attempt($1) as j`, [id])
    expect(s).toMatchObject({ correct: 3, total: 4, score_pct: 75 })
    const row = (await run(SUPER, `select passed, status from public.attempts where id = $1`, [id])).rows[0]
    expect(row).toEqual({ passed: true, status: 'ingediend' })
    // na indienen geen wijzigingen meer
    expect(await errorOf(user(U), `select public.answer_question($1, $2, null)`, [id, a.questions[0].question_id])).toMatch(/al ingediend/)
  })

  it('weigert antwoorden na de tijdslimiet en dient automatisch in', async () => {
    const id = await start(U, { kind: 'test', mode: 'examen', subject_id: hp, count: 1 })
    const a = await rpcJ(U, `select public.get_attempt($1) as j`, [id])
    await run(SUPER, `update public.attempts set time_used_s = time_limit_s + 100 where id = $1`, [id])
    expect(await errorOf(user(U), `select public.answer_question($1, $2, $3)`, [id, a.questions[0].question_id, await correctOption(qs[4])])).toMatch(/tijd is om/)
    const b = await rpcJ(U, `select public.get_attempt($1) as j`, [id])
    expect(b.status).toBe('ingediend')
    expect(b.score_pct).toBe(0)
  })

  it('de tijd telt op de server, met max. 30 s per stap', async () => {
    const id = await start(U, { kind: 'test', mode: 'examen', subject_id: hp, count: 1 })
    await run(SUPER, `update public.attempts set last_active_at = now() - interval '10 minutes' where id = $1`, [id])
    const r = await rpcJ(U, `select public.attempt_heartbeat($1, 0) as j`, [id])
    expect(r.time_used_s).toBe(30)
    await run(user(U), `select public.delete_attempt($1)`, [id])
  })
})

describe('statistieken en foute vragen', () => {
  it('een vraag blijft "fout" tot ze twee keer na elkaar juist is', async () => {
    const qid = qs[4]
    const answer = async (correct: boolean) => {
      const id = await start(U, { kind: 'test', mode: 'oefen', question_ids: [qid], count: 1 })
      await run(user(U), `select public.answer_question($1, $2, $3)`, [id, qid, correct ? await correctOption(qid) : await wrongOption(qid)])
      await run(user(U), `select public.submit_attempt($1)`, [id])
    }
    const inWrongList = async () =>
      (await run(user(U), `select * from public.my_question_ids('fout') where question_id = $1`, [qid])).rows.length === 1

    await answer(false)
    expect(await inWrongList()).toBe(true)
    const counts = await rpcJ(U, `select public.my_list_counts() as j`)
    expect(counts.find((c: J) => c.code === 20).fout).toBe(1)
    await answer(true)
    expect(await inWrongList()).toBe(true) // één keer juist is niet genoeg
    await answer(false)
    await answer(true)
    expect(await inWrongList()).toBe(true) // reeks begint opnieuw
    await answer(true)
    expect(await inWrongList()).toBe(false) // twee keer na elkaar juist
    const st = (await run(SUPER, `select times_correct, times_wrong, correct_streak from public.question_stats where user_id = $1 and question_id = $2`, [U, qid])).rows[0]
    expect(st).toEqual({ times_correct: 3, times_wrong: 2, correct_streak: 2 })
  })

  it('selectie "nog niet gezien" en "fout beantwoord" bij het starten', async () => {
    const nNew = (await run<{ n: number }>(user(U), `select public.count_available('{"kind":"test","mode":"oefen","selection":"nieuw"}'::jsonb) as n`)).rows[0].n
    const seen = (await run<{ n: string }>(SUPER, `select count(*) as n from public.question_stats where user_id = $1`, [U])).rows[0].n
    expect(nNew).toBe(qs.length - Number(seen))
  })

  it('dashboard, rapporten en reset per vak', async () => {
    const d = await rpcJ(U, `select public.dashboard() as j`)
    expect(d.week).toHaveLength(7)
    expect(d.overall.tests).toBeGreaterThan(0)
    expect(d.subjects.find((s: J) => s.code === 30).avg_score).not.toBeNull()
    const t = await rpcJ(U, `select public.report_totals() as j`)
    expect(t.tests).toBeGreaterThan(0)
    await run(user(U), `select public.reset_progress($1)`, [met])
    const p = await rpcJ(U, `select public.report_progress() as j`)
    const m = p.find((s: J) => s.code === 30)
    expect(m.seen).toBe(0)
    expect(m.test_score).toBeNull() // tests van vóór de reset tellen niet meer mee
    expect(m.last_reset).not.toBeNull()
    const att = (await run(user(U), `select id from public.attempts where subject_id = $1`, [met])).rows
    expect(att.length).toBeGreaterThan(0) // geschiedenis blijft bewaard
  })
})

describe('vragenbank', () => {
  it('zoeken per tekst, lijst en pagina, zonder antwoorden', async () => {
    const search = (p: object) => rpcJ(U, `select public.search_questions($1::jsonb) as j`, [JSON.stringify(p)])
    let r = await search({ q: 'meteovraag', subject_id: met, limit: 3 })
    expect(r.total).toBe(4)
    expect(r.items).toHaveLength(3)
    expect(JSON.stringify(r)).not.toMatch(/correct_option|explanation|uitleg/)
    r = await search({ q: 'meteovraag', subject_id: met, limit: 3, offset: 3 })
    expect(r.items).toHaveLength(1)
    await run(user(U), `insert into public.flags (question_id) values ($1)`, [qs[1]])
    r = await search({ list: 'gemarkeerd' })
    expect(r.items.map((x: J) => x.id)).toEqual([qs[1]])
    expect(r.items[0].flagged).toBe(true)
    expect(await errorOf(user(U), `select public.search_questions('{"limit":1000}'::jsonb)`)).toMatch(/Ongeldige/)
    expect(await errorOf(user(U), `select public.search_questions('{"list":"x"}'::jsonb)`)).toMatch(/Onbekende lijst/)
  })
})

describe('flashcards', () => {
  it('"wist ik niet" komt later terug en telt als moeilijk', async () => {
    const id = await start(U, { kind: 'flashcards', subject_id: met, count: 2 })
    const a = await rpcJ(U, `select public.get_attempt($1) as j`, [id])
    expect(a.mode).toBeNull()
    const [c1, c2] = a.questions
    const rev = await rpcJ(U, `select public.flashcard_reveal($1, $2) as j`, [id, c1.question_id])
    expect(rev.correct_option_id).toBe(await correctOption(c1.question_id))
    let g = await rpcJ(U, `select public.flashcard_grade($1, $2, false) as j`, [id, c1.question_id])
    expect(g).toEqual({ remaining: 2, finished: false })
    const b = await rpcJ(U, `select public.get_attempt($1) as j`, [id])
    expect(b.questions.map((x: J) => x.question_id)).toEqual([c2.question_id, c1.question_id]) // achteraan
    g = await rpcJ(U, `select public.flashcard_grade($1, $2, true) as j`, [id, c2.question_id])
    expect(g.remaining).toBe(1)
    g = await rpcJ(U, `select public.flashcard_grade($1, $2, true) as j`, [id, c1.question_id])
    expect(g).toEqual({ remaining: 0, finished: true })
    const done = await rpcJ(U, `select public.get_attempt($1) as j`, [id])
    expect(done.status).toBe('ingediend')
    expect(done.correct).toBe(1) // eerste keer gekend: enkel c2
    const hard = (await run(user(U), `select * from public.my_question_ids('moeilijk') where question_id = $1`, [c1.question_id])).rows
    expect(hard).toHaveLength(1)
  })
})
