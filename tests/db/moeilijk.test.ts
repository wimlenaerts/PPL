/**
 * Statistieken per vraag over alle gebruikers (anoniem) en "moeilijk voor iedereen".
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { SUPER, createQuestion, createUser, errorOf, run, setupDatabase, subjectId, teardownDatabase, user } from './helpers'

let ADMIN: string, U: string, V: string, W: string, SUBJECT: string, HARD: string, EASY: string

beforeAll(async () => {
  await setupDatabase()
  ADMIN = await createUser('admin@example.test', { admin: true })
  U = await createUser('u@example.test')
  V = await createUser('v@example.test')
  W = await createUser('w@example.test')
  SUBJECT = await subjectId(30)
  HARD = await createQuestion(ADMIN, SUBJECT, 'Moeilijke meteovraag', ['a', 'b'], 0)
  EASY = await createQuestion(ADMIN, SUBJECT, 'Makkelijke meteovraag', ['a', 'b'], 0)
  // HARD: veel fout bij drie gebruikers (deels via het leerpad); EASY: alles juist
  for (const [uid, c, w] of [[U, 1, 2], [V, 0, 2]] as const)
    await run(SUPER, `insert into public.question_stats (user_id, question_id, times_correct, times_wrong) values ($1, $2, $3, $4)`, [uid, HARD, c, w])
  await run(SUPER, `insert into public.learn_items (user_id, question_id, level, due_on, correct, wrong) values ($1, $2, 0, current_date, 1, 1)`, [W, HARD])
  for (const uid of [U, V, W])
    await run(SUPER, `insert into public.question_stats (user_id, question_id, times_correct, times_wrong) values ($1, $2, 3, 0)`, [uid, EASY])
})
afterAll(teardownDatabase)

const summary = async (who: string, q: string) => (await run<{ j: any }>(user(who), `select public.question_stats_summary($1) as j`, [q])).rows[0].j

describe('moeilijke vragen', () => {
  it('eigen tellingen en anonieme totalen (tests + leerpad)', async () => {
    const s = await summary(U, HARD)
    expect(s.mine).toEqual({ correct: 1, wrong: 2 })
    expect(s.all).toEqual({ correct: 2, wrong: 5, users: 3 })
    expect(s.hard).toBe(true)
    expect((await summary(U, EASY)).hard).toBe(false)
  })
  it('geen totalen bij minder dan 3 gebruikers', async () => {
    const q = await createQuestion(ADMIN, SUBJECT, 'Weinig beantwoord', ['a', 'b'], 0)
    await run(SUPER, `insert into public.question_stats (user_id, question_id, times_correct, times_wrong) values ($1, $2, 0, 5)`, [U, q])
    expect((await summary(V, q)).all).toBeNull()
  })
  it('keuze moeilijk_iedereen geeft enkel de moeilijke vraag', async () => {
    const n = (await run<{ n: number }>(user(V), `select public.count_available($1::jsonb) as n`, [JSON.stringify({ kind: 'test', mode: 'oefen', subject_id: SUBJECT, selection: 'moeilijk_iedereen' })])).rows[0].n
    expect(n).toBe(1)
  })
  it('interne functies niet rechtstreeks op te roepen', async () => {
    expect(await errorOf(user(U), `select * from public._community_stats()`)).toMatch(/permission denied/)
  })
})
