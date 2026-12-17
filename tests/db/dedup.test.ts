/**
 * Dubbels: vingerafdruk in de database (gelijk aan shared/import/dedup.ts),
 * herkennen bij de import, samenvoegen met behoud van gebruikersgegevens,
 * de unieke beperking (0008) en de aantallen per vak voor het dashboard.
 */
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { fingerprintSource } from '../../shared/import/dedup'
import { SUPER, createQuestion, createUser, errorOf, run, setupDatabase, subjectId, teardownDatabase, user } from './helpers'

let ADMIN: string, A: string, B: string, SUBJECT: string, OTHER: string

beforeAll(async () => {
  await setupDatabase()
  ADMIN = await createUser('admin@example.test', { admin: true })
  A = await createUser('a@example.test')
  B = await createUser('b@example.test')
  SUBJECT = await subjectId(50)
  OTHER = await subjectId(60)
})
afterAll(teardownDatabase)

const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex')

async function fp(id: string): Promise<string> {
  return (await run<{ f: string }>(SUPER, `select fingerprint as f from public.questions where id = $1`, [id])).rows[0].f
}

type Item = { id: string; text: string; options: string[]; correct_index: number | null; answer_confirmed: boolean; explanation: string | null; status: string; images: string[] }
const item = (o: Partial<Item> = {}): Item => ({
  id: randomUUID(), text: 'Vraag?', options: ['een', 'twee', 'drie'], correct_index: 1,
  answer_confirmed: true, explanation: null, status: 'actief', images: [], ...o,
})
async function importRows(items: Item[], subject = SUBJECT) {
  const r = await run<{ j: { results: { result: string; question_id: string; message?: string }[] } }>(
    user(ADMIN), `select public.admin_import_rows($1::jsonb) as j`, [JSON.stringify({ subject_id: subject, batch_id: null, items })])
  return r.rows[0].j.results
}

describe('vingerafdruk', () => {
  it('is in SQL en TypeScript dezelfde', async () => {
    const cases: [string, string[]][] = [
      ['Wat is een föhn?', ['Zeewind', 'Valwind aan lijzijde']],
      ['(nr.123) Wat verwacht je NIET in een anti-cyclone?', ['Daling', 'wijdverspreide sterke wind', 'Inversie']],
      ['201 Wat is QNH?', ['Druk op zeeniveau', '1013,25 hPa']],
      ['Vraag  zonder   opties', []],
      ['Ćrème brûlée — “quotes”', ['Één', 'een', '?', 'ﬁ ligatuur']],
    ]
    for (const [text, options] of cases) {
      const r = await run<{ f: string }>(SUPER, `select public._fingerprint($1, $2::text[]) as f`, [text, options])
      expect(r.rows[0].f, text).toBe(sha(fingerprintSource(text, options)))
    }
  })

  it('negeert accenten, hoofdletters, leestekens, volgorde van antwoorden en een nummer vooraan', async () => {
    const r = await run<{ a: string; b: string }>(SUPER, `
      select public._fingerprint('Wat is een föhn?', array['Zeewind', 'Valwind aan lijzijde']) as a,
             public._fingerprint('(nr.12)  wat is een FOHN', array['valwind, aan lijzijde', 'zeewind.']) as b`)
    expect(r.rows[0].a).toBe(r.rows[0].b)
  })

  it('wordt automatisch bijgehouden bij aanmaken en wijzigen', async () => {
    const id = await createQuestion(ADMIN, SUBJECT, 'Automatische vingerafdruk?', ['ja', 'nee'], 0)
    expect(await fp(id)).toBe(sha(fingerprintSource('Automatische vingerafdruk?', ['ja', 'nee'])))
    await run(user(ADMIN), `select public.admin_save_question($1::jsonb)`, [JSON.stringify({
      id, subject_id: SUBJECT, text: 'Automatische vingerafdruk?', options: [{ text: 'ja' }, { text: 'nee' }, { text: 'misschien' }], correct_index: 0, status: 'actief',
    })])
    expect(await fp(id)).toBe(sha(fingerprintSource('Automatische vingerafdruk?', ['ja', 'nee', 'misschien'])))
  })
})

describe('import herkent dubbels', () => {
  it('slaat een variant met accenten of nummer vooraan over als bestaat_al', async () => {
    const [first] = await importRows([item({ text: 'Wat is de föhn-wind?', options: ['Warm', 'Koud'] })])
    expect(first.result).toBe('toegevoegd')
    const [again] = await importRows([item({ text: '201 Wat is de fohn wind', options: ['koud', 'warm'] })])
    expect(again).toMatchObject({ result: 'bestaat_al', question_id: first.question_id })
  })

  it('voegt een dubbel binnen dezelfde upload maar één keer toe', async () => {
    const res = await importRows([item({ text: 'Twee keer in één bestand?' }), item({ text: 'twee keer in een bestand' })])
    expect(res.map((r) => r.result)).toEqual(['toegevoegd', 'bestaat_al'])
    expect(res[1].question_id).toBe(res[0].question_id)
  })

  it('zelfde tekst met andere antwoorden is een andere vraag', async () => {
    const res = await importRows([
      item({ text: 'Koolmonoxidevergiftiging kan veroorzaakt worden door...', options: ['een lek in de uitlaat', 'hyperventilatie'] }),
      item({ text: 'Koolmonoxidevergiftiging kan veroorzaakt worden door...', options: ['roken', 'hoogte'] }),
    ])
    expect(res.map((r) => r.result)).toEqual(['toegevoegd', 'toegevoegd'])
  })

  it('weigert een wijziging die een vraag gelijk maakt aan een andere', async () => {
    const [a] = await importRows([item({ text: 'Eerste unieke vraag?' })])
    const [b] = await importRows([item({ text: 'Tweede unieke vraag?' })])
    expect(a.result).toBe('toegevoegd')
    const [res] = await importRows([item({ id: b.question_id, text: 'Eerste unieke vraag' })])
    expect(res.result).toBe('fout')
    expect(res.message).toMatch(/dezelfde vraag als een andere vraag/)
  })

  it('dezelfde vraag in een ander vak is geen dubbel', async () => {
    const [res] = await importRows([item({ text: 'Wat is de föhn-wind?', options: ['Warm', 'Koud'] })], OTHER)
    expect(res.result).toBe('toegevoegd')
  })
})

describe('migratie 0007 op een bestaande database', () => {
  it('werkt ook als er al vragen in staan (en past hun wijzigingsdatum niet aan)', async () => {
    const dir = join(import.meta.dirname, '../../supabase/migrations')
    const m7 = readFileSync(join(dir, process.env.MIGRATION_0007 ?? '20261217000007_dubbels.sql'), 'utf8')
    const m8 = readFileSync(join(dir, '20261217000008_dubbels_uniek.sql'), 'utf8')
    await createQuestion(ADMIN, SUBJECT, 'Bestond al voor migratie 0007?', ['ja', 'nee'], 0)
    const before = await run<{ n: number; stamp: string }>(SUPER, `select count(*)::int as n, max(updated_at)::text as stamp from public.questions`)
    expect(before.rows[0].n).toBeGreaterThan(0)
    await run(SUPER, `update public.questions set fingerprint = null`)
    const stamp = (await run<{ stamp: string }>(SUPER, `select max(updated_at)::text as stamp from public.questions`)).rows[0].stamp
    // zoals de SQL Editor van Supabase: het hele bestand in één keer
    expect(await errorOf(SUPER, m7)).toBeNull()
    const after = await run<{ empty: number; stamp: string }>(SUPER, `select count(*) filter (where fingerprint is null)::int as empty, max(updated_at)::text as stamp from public.questions`)
    expect(after.rows[0]).toEqual({ empty: 0, stamp })
    expect(await errorOf(SUPER, m8)).toBeNull()
  })
})

describe('unieke beperking (0008)', () => {
  it('Beheer › Vragen kan geen dubbel opslaan', async () => {
    await createQuestion(ADMIN, SUBJECT, 'Unieke vraag in editor?', ['x', 'y'], 0)
    const err = await errorOf(user(ADMIN), `select public.admin_save_question($1::jsonb)`, [JSON.stringify({
      subject_id: SUBJECT, text: 'unieke vraag in editor', options: [{ text: 'Y' }, { text: 'X' }], correct_index: 0, status: 'actief',
    })])
    expect(err).toMatch(/bestaat al|duplicate key/)
  })

  it('het script stopt met een melding zolang er nog dubbels zijn', async () => {
    const sql = readFileSync(join(import.meta.dirname, '../../supabase/migrations/20261217000008_dubbels_uniek.sql'), 'utf8')
    await run(SUPER, `drop index public.questions_subject_fingerprint_key`)
    await run(SUPER, `alter table public.question_options disable trigger question_options_fingerprint`)
    await run(SUPER, `alter table public.questions disable trigger questions_fingerprint`)
    const q = await createQuestion(ADMIN, SUBJECT, 'Tijdelijke dubbel?', ['p', 'q'], 0)
    // zelfde inhoud rechtstreeks in de tabel zetten (kan alleen zonder de beperking)
    const dup = (await run<{ id: string }>(SUPER, `
      insert into public.questions (subject_id, text, status, content_hash, fingerprint)
      select subject_id, 'Tijdelijke dubbel', 'onvolledig', md5(random()::text) || md5(random()::text), fingerprint
        from public.questions where id = $1 returning id`, [q])).rows[0].id
    await run(SUPER, `insert into public.question_options (question_id, text, position) values ($1, 'P', 0), ($1, 'Q.', 1)`, [dup])
    await run(SUPER, `alter table public.questions enable trigger questions_fingerprint`)
    await run(SUPER, `alter table public.question_options enable trigger question_options_fingerprint`)
    expect(await errorOf(SUPER, sql)).toMatch(/nog 1 groepen dubbele vragen/)
    await run(SUPER, `delete from public.questions where id = $1`, [dup])
    expect(await errorOf(SUPER, sql)).toBeNull()
  })
})

describe('samenvoegen', () => {
  it('zet geschiedenis, statistieken, vlaggen, notities en meldingen over en bewaart een back-up', async () => {
    const keep = await createQuestion(ADMIN, SUBJECT, 'Samen te voegen?', ['alfa', 'beta', 'gamma'], 0)
    // bijna-dubbel: één andere optie, geen uitleg bij de blijvende vraag
    const dup = await createQuestion(ADMIN, SUBJECT, 'Samen te voegen', ['Alfa', 'beta', 'delta'], 0, { explanation: 'Uitleg van de dubbel.' })
    const optsOf = async (id: string) =>
      (await run<{ id: string; text: string }>(SUPER, `select id, text from public.question_options where question_id = $1 order by position`, [id])).rows
    const dupOpts = await optsOf(dup)
    const keepOpts = await optsOf(keep)

    // A beantwoordt de dubbel juist, B fout met een optie die niet bestaat in de blijvende vraag
    for (const [who, opt] of [[A, dupOpts[0].id], [B, dupOpts[2].id]] as const) {
      const att = await run<{ id: string }>(user(who), `select public.start_attempt($1::jsonb) as id`, [
        JSON.stringify({ kind: 'test', mode: 'oefen', question_ids: [dup], count: 1 })])
      await run(user(who), `select public.answer_question($1, $2, $3)`, [att.rows[0].id, dup, opt])
    }
    // A had ook de blijvende vraag al eens fout
    const attK = await run<{ id: string }>(user(A), `select public.start_attempt($1::jsonb) as id`, [
      JSON.stringify({ kind: 'test', mode: 'oefen', question_ids: [keep], count: 1 })])
    await run(user(A), `select public.answer_question($1, $2, $3)`, [attK.rows[0].id, keep, keepOpts[1].id])
    await run(user(A), `insert into public.flags (question_id) values ($1)`, [dup])
    await run(user(A), `insert into public.notes (question_id, body) values ($1, 'notitie bij dubbel')`, [dup])
    await run(user(A), `insert into public.notes (question_id, body) values ($1, 'notitie bij origineel')`, [keep])
    await run(user(B), `insert into public.question_reports (question_id, message) values ($1, 'Is dit dubbel?')`, [dup])

    // een gewone gebruiker mag niet samenvoegen
    expect(await errorOf(user(A), `select public.admin_merge_questions($1, $2::uuid[])`, [keep, [dup]])).toMatch(/Alleen voor beheerders|permission/)
    // niet over vakken heen
    const other = await createQuestion(ADMIN, OTHER, 'Ander vak?', ['a', 'b'], 0)
    expect(await errorOf(user(ADMIN), `select public.admin_merge_questions($1, $2::uuid[])`, [keep, [other]])).toMatch(/hetzelfde vak/)

    await run(user(ADMIN), `select public.admin_merge_questions($1, $2::uuid[])`, [keep, [dup]])

    expect((await run(SUPER, `select 1 from public.questions where id = $1`, [dup])).rows).toHaveLength(0)
    const stats = await run<{ user_id: string; times_correct: number; times_wrong: number }>(SUPER,
      `select user_id, times_correct, times_wrong from public.question_stats where question_id = $1`, [keep])
    const sA = stats.rows.find((s) => s.user_id === A)!
    const sB = stats.rows.find((s) => s.user_id === B)!
    expect([sA.times_correct, sA.times_wrong]).toEqual([1, 1])
    expect([sB.times_correct, sB.times_wrong]).toEqual([0, 1])
    const answers = await run<{ user_id: string; selected_option_id: string | null; is_correct: boolean }>(SUPER, `
      select a.user_id, aa.selected_option_id, aa.is_correct from public.attempt_answers aa
        join public.attempts a on a.id = aa.attempt_id where aa.question_id = $1`, [keep])
    expect(answers.rows).toHaveLength(3)
    const aAns = answers.rows.filter((x) => x.user_id === A).map((x) => x.selected_option_id)
    expect(aAns).toContain(keepOpts[0].id) // "Alfa" -> "alfa"
    expect(answers.rows.find((x) => x.user_id === B)!.selected_option_id).toBeNull() // "delta" bestaat niet
    const aq = await run<{ option_order: string[] }>(SUPER, `select option_order from public.attempt_questions where question_id = $1`, [keep])
    for (const r of aq.rows) expect([...r.option_order].sort()).toEqual(keepOpts.map((o) => o.id).sort())
    expect((await run(SUPER, `select 1 from public.flags where question_id = $1 and user_id = $2`, [keep, A])).rows).toHaveLength(1)
    const note = await run<{ body: string }>(SUPER, `select body from public.notes where question_id = $1 and user_id = $2`, [keep, A])
    expect(note.rows[0].body).toBe('notitie bij origineel\n\nnotitie bij dubbel')
    expect((await run(SUPER, `select 1 from public.question_reports where question_id = $1`, [keep])).rows).toHaveLength(1)
    const key = await run<{ explanation: string; correct_option_id: string }>(SUPER, `select explanation, correct_option_id from public.question_keys where question_id = $1`, [keep])
    expect(key.rows[0]).toEqual({ explanation: 'Uitleg van de dubbel.', correct_option_id: keepOpts[0].id })
    const log = await run<{ removed: { text: string } }>(SUPER, `select removed from public.question_merge_log where removed_id = $1`, [dup])
    expect(log.rows[0].removed.text).toBe('Samen te voegen')
    // de back-up is niet leesbaar voor gewone gebruikers
    expect((await run(user(A), `select * from public.question_merge_log`)).rows).toHaveLength(0)
  })

  it('vult een ontbrekend juist antwoord aan en zet de vraag dan actief', async () => {
    const [noKey] = await importRows([item({ text: 'Wat verwacht je niet in een anti-cyclone?', options: ['Daling', 'Inversie', 'Mooi weer', 'wijdverspreide sterke wind'], correct_index: null })])
    const withKey = await createQuestion(ADMIN, SUBJECT, 'Wat verwacht je niet in een anti-cycloon?', ['Daling', 'Inversie', 'Mooi weer', 'wijdverspreide sterke wind'], 3)
    await run(user(ADMIN), `select public.admin_merge_questions($1, $2::uuid[])`, [noKey.question_id, [withKey]])
    const q = await run<{ status: string; letter: number }>(SUPER, `
      select q.status, o.position as letter from public.questions q
        join public.question_keys k on k.question_id = q.id join public.question_options o on o.id = k.correct_option_id
       where q.id = $1`, [noKey.question_id])
    expect(q.rows[0]).toEqual({ status: 'actief', letter: 3 })
  })
})

describe('aantal vragen per vak', () => {
  it('gebruiker ziet actieve aantallen, beheerder ook inactief en onvolledig', async () => {
    type C = { code: number; actief: number; onvolledig: number | null; inactief: number | null }
    const asUser = (await run<{ j: C[] }>(user(A), `select public.subject_question_counts() as j`)).rows[0].j
    const asAdmin = (await run<{ j: C[] }>(user(ADMIN), `select public.subject_question_counts() as j`)).rows[0].j
    const direct = await run<{ n: number }>(SUPER, `select count(*)::int as n from public.questions where subject_id = $1 and status = 'actief'`, [SUBJECT])
    expect(asUser.find((s) => s.code === 50)).toMatchObject({ actief: direct.rows[0].n, onvolledig: null, inactief: null })
    expect(asAdmin.find((s) => s.code === 50)!.onvolledig).toEqual(expect.any(Number))
  })
})
