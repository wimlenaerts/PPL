/**
 * Fase 3: antwoorden in elke volgorde, behalve bij vaste volgorde.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { SUPER, createQuestion, createUser, run, setupDatabase, subjectId, teardownDatabase, user } from './helpers'

let ADMIN: string, U: string, SUBJECT: string, Q: string, FIXED: string

beforeAll(async () => {
  await setupDatabase()
  ADMIN = await createUser('admin@example.test', { admin: true })
  U = await createUser('u@example.test')
  SUBJECT = await subjectId(80)
  Q = await createQuestion(ADMIN, SUBJECT, 'Welke kleur heeft de linkervleugeltip?', ['Rood', 'Groen', 'Wit', 'Geel'], 0)
  FIXED = await createQuestion(ADMIN, SUBJECT, 'Welke zijn juist?', ['Rood', 'Groen', 'Wit', 'Rood en groen'], 3)
  await run(SUPER, `update public.questions set fixed_order = true where id = $1`, [FIXED])
})
afterAll(teardownDatabase)

const start = async (ids: string[]) =>
  (await run<{ id: string }>(user(U), `select public.start_attempt($1::jsonb) as id`, [JSON.stringify({ kind: 'test', mode: 'oefen', count: ids.length, question_ids: ids })])).rows[0].id
const attempt = async (id: string) => (await run<{ j: any }>(user(U), `select public.get_attempt($1) as j`, [id])).rows[0].j

describe('husselen', () => {
  it('100 keer husselen: het juiste antwoord wordt altijd goed gerekend, vaste volgorde blijft vast', async () => {
    const correct = (await run<{ id: string }>(SUPER, `select correct_option_id as id from public.question_keys where question_id = $1`, [Q])).rows[0].id
    const fixedOrder = (await run<{ id: string }>(SUPER, `select id from public.question_options where question_id = $1 order by position`, [FIXED])).rows.map((r) => r.id)
    const firsts = new Set<string>()
    for (let i = 0; i < 100; i++) {
      const id = await start([Q, FIXED])
      const a = await attempt(id)
      const q = a.questions.find((x: any) => x.question_id === Q)
      const f = a.questions.find((x: any) => x.question_id === FIXED)
      firsts.add(q.options[0].id)
      expect(f.options.map((o: any) => o.id)).toEqual(fixedOrder)
      const r = (await run<{ j: any }>(user(U), `select public.answer_question($1, $2, $3) as j`, [id, Q, correct])).rows[0].j
      expect(r.is_correct).toBe(true)
      // nakijken: zelfde volgorde als tijdens de vraag
      const again = await attempt(id)
      expect(again.questions.find((x: any) => x.question_id === Q).options.map((o: any) => o.id)).toEqual(q.options.map((o: any) => o.id))
    }
    expect(firsts.size).toBeGreaterThan(1)
  })

  it('na het antwoord in oefenmodus: extra uitleg, bron en vraagcode', async () => {
    await run(SUPER, `update public.question_keys set extra_explanation = 'Let op: groen is rechts.' where question_id = $1`, [Q])
    await run(SUPER, `update public.questions set question_code = 'AGK-001', source = 'Proefexamen' where id = $1`, [Q])
    const id = await start([Q])
    const before = (await attempt(id)).questions[0]
    expect(before.extra_explanation).toBeNull()
    expect(before.question_code).toBe('AGK-001')
    const opt = before.options[0].id
    await run(user(U), `select public.answer_question($1, $2, $3)`, [id, Q, opt])
    const after = (await attempt(id)).questions[0]
    expect(after.extra_explanation).toBe('Let op: groen is rechts.')
    expect(after.source).toBe('Proefexamen')
  })
})
