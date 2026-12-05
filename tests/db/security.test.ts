/**
 * Beveiligingstests (harde eis 8):
 *  (a) een niet-ingelogde bezoeker kan geen enkele tabel lezen;
 *  (b) gebruiker A kan de gegevens van gebruiker B niet lezen of wijzigen;
 *  (c) een gewone gebruiker kan geen vragen (of vakken, antwoorden, ...) wijzigen.
 * Plus: RLS staat aan op elke tabel, het juiste antwoord lekt niet in
 * examenmodus, en een gedeactiveerde gebruiker ziet niets meer.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  ANON, SUPER, createQuestion, createUser, errorOf, run, setupDatabase, subjectId, teardownDatabase, user,
} from './helpers'

let A: string, B: string, ADMIN: string, GONE: string
let met: string
let q1: string, q2: string
let attemptB: string
let reportB: string

const PUBLIC_TABLES_SQL = `
  select c.relname as name, c.relrowsecurity as rls
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind in ('r', 'p')
  order by c.relname`

beforeAll(async () => {
  await setupDatabase()
  A = await createUser('a@example.test')
  B = await createUser('b@example.test')
  ADMIN = await createUser('admin@example.test', { admin: true })
  GONE = await createUser('weg@example.test')
  met = await subjectId(30)
  q1 = await createQuestion(ADMIN, met, 'Wat is het dauwpunt?', ['Ijs', 'Saturatie', 'Condensatie', 'Droog'], 1, {
    explanation: 'Afkoelen tot verzadiging.',
  })
  q2 = await createQuestion(ADMIN, met, 'Wat is een föhn?', ['Zeewind', 'Valwind aan lijzijde'], 1)

  // Gegevens van gebruiker B
  const r = await run<{ id: string }>(user(B), `select public.start_attempt($1::jsonb) as id`, [
    JSON.stringify({ kind: 'test', mode: 'oefen', subject_id: met, count: 2 }),
  ])
  attemptB = r.rows[0].id
  const opt = await run<{ id: string }>(SUPER, `select id from public.question_options where question_id = $1 limit 1`, [q1])
  await run(user(B), `select public.answer_question($1, $2, $3)`, [attemptB, q1, opt.rows[0].id])
  await run(user(B), `insert into public.flags (question_id) values ($1)`, [q1])
  await run(user(B), `insert into public.notes (question_id, body) values ($1, 'geheime notitie van B')`, [q1])
  const rep = await run<{ id: string }>(user(B), `insert into public.question_reports (question_id, message) values ($1, 'Typfout in optie') returning id`, [q1])
  reportB = rep.rows[0].id
  await run(user(B), `select public.reset_progress($1)`, [await subjectId(40)])

  // Gebruiker die daarna gedeactiveerd wordt
  await run(user(GONE), `insert into public.flags (question_id) values ($1)`, [q2])
  await run(SUPER, `update public.profiles set active = false where id = $1`, [GONE])
})

afterAll(teardownDatabase)

describe('RLS staat aan op elke tabel', () => {
  it('elke tabel in public heeft row level security', async () => {
    const r = await run<{ name: string; rls: boolean }>(SUPER, PUBLIC_TABLES_SQL)
    expect(r.rows.length).toBeGreaterThanOrEqual(16)
    const zonder = r.rows.filter((t) => !t.rls).map((t) => t.name)
    expect(zonder).toEqual([])
  })
})

describe('(a) niet-ingelogde bezoeker (anon)', () => {
  it('kan GEEN enkele tabel in public lezen', async () => {
    const tables = (await run<{ name: string }>(SUPER, PUBLIC_TABLES_SQL)).rows.map((t) => t.name)
    for (const t of tables) {
      const err = await errorOf(ANON, `select * from public.${t} limit 1`)
      // geen tabelrecht -> "permission denied"; zo hoeft geen enkele policy foutloos te zijn
      expect(err, `anon kon ${t} lezen`).toMatch(/permission denied/)
    }
  })

  it('kan geen opslag (afbeeldingen, imports) lezen', async () => {
    await run(SUPER, `insert into storage.objects (bucket_id, name) values ('question-images', $1)`, [`${q1}/1.png`])
    const r = await run(ANON, `select * from storage.objects`)
    expect(r.rows).toHaveLength(0)
  })

  it('kan geen enkele functie (RPC) aanroepen', async () => {
    const calls = [
      `select public.start_attempt('{"kind":"test","mode":"examen","count":5}'::jsonb)`,
      `select public.get_question_detail('${q1}')`,
      `select public.dashboard()`,
      `select public.admin_export()`,
      `select public.count_available('{}'::jsonb)`,
    ]
    for (const sql of calls) {
      expect(await errorOf(ANON, sql), sql).toMatch(/permission denied/)
    }
    // en ALLE functies in public (ook toekomstige): anon heeft nergens uitvoerrecht,
    // ingelogde gebruikers niet op interne _functies
    const fns = (await run<{ sig: string; anon: boolean; auth: boolean; internal: boolean }>(SUPER, `
      select p.oid::regprocedure::text as sig,
             has_function_privilege('anon', p.oid, 'EXECUTE') as anon,
             has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth,
             p.proname like '\\_%' as internal
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public'`)).rows
    expect(fns.length).toBeGreaterThan(30)
    expect(fns.filter((f) => f.anon).map((f) => f.sig)).toEqual([])
    expect(fns.filter((f) => f.internal && f.auth).map((f) => f.sig)).toEqual([])
  })

  it('kan niets schrijven', async () => {
    expect(await errorOf(ANON, `insert into public.flags (user_id, question_id) values ($1, $2)`, [A, q1])).toMatch(/permission denied/)
    expect(await errorOf(ANON, `update public.questions set text = 'x'`)).toMatch(/permission denied/)
  })
})

describe('(b) gebruiker A versus gegevens van gebruiker B', () => {
  const ownTables = ['attempts', 'attempt_questions', 'attempt_answers', 'question_stats', 'flags', 'notes', 'question_reports', 'progress_resets']

  it('B heeft wel gegevens (controle op de testopzet)', async () => {
    for (const t of ownTables) {
      const r = await run(user(B), `select * from public.${t}`)
      expect(r.rows.length, `B ziet eigen ${t}`).toBeGreaterThan(0)
    }
  })

  it('A ziet in geen enkele tabel rijen van B', async () => {
    for (const t of ownTables) {
      const r = await run(user(A), `select * from public.${t}`)
      expect(r.rows, `A zag rijen in ${t}`).toHaveLength(0)
    }
    const p = await run<{ id: string }>(user(A), `select id from public.profiles`)
    expect(p.rows.map((r) => r.id)).toEqual([A])
  })

  it('A kan de notities, vlaggen en meldingen van B niet wijzigen of verwijderen', async () => {
    await run(user(A), `update public.notes set body = 'gehackt' where user_id = $1`, [B])
    await run(user(A), `delete from public.flags where user_id = $1`, [B])
    await run(user(A), `delete from public.notes where user_id = $1`, [B])
    const n = await run<{ body: string }>(SUPER, `select body from public.notes where user_id = $1`, [B])
    expect(n.rows[0].body).toBe('geheime notitie van B')
    const f = await run(SUPER, `select 1 from public.flags where user_id = $1`, [B])
    expect(f.rows).toHaveLength(1)
    expect(await errorOf(user(A), `update public.question_reports set message = 'x' where id = $1`, [reportB])).toBeNull()
    const rep = await run<{ message: string }>(SUPER, `select message from public.question_reports where id = $1`, [reportB])
    expect(rep.rows[0].message).toBe('Typfout in optie')
  })

  it('A kan geen rijen op naam van B aanmaken', async () => {
    expect(await errorOf(user(A), `insert into public.flags (user_id, question_id) values ($1, $2)`, [B, q2])).toMatch(/row-level security/)
    expect(await errorOf(user(A), `insert into public.notes (user_id, question_id, body) values ($1, $2, 'x')`, [B, q2])).toMatch(/row-level security/)
    expect(await errorOf(user(A), `insert into public.question_reports (user_id, question_id, message) values ($1, $2, 'xyz')`, [B, q2])).toMatch(/row-level security/)
  })

  it('A kan de poging van B niet openen, beantwoorden, indienen of verwijderen', async () => {
    for (const sql of [
      `select public.get_attempt($1)`,
      `select public.submit_attempt($1)`,
      `select public.delete_attempt($1)`,
      `select public.attempt_heartbeat($1, 0)`,
    ]) {
      expect(await errorOf(user(A), sql, [attemptB]), sql).toMatch(/Poging niet gevonden/)
    }
    expect(await errorOf(user(A), `select public.answer_question($1, $2, null)`, [attemptB, q2])).toMatch(/Poging niet gevonden/)
    const r = await run<{ status: string }>(SUPER, `select status from public.attempts where id = $1`, [attemptB])
    expect(r.rows[0].status).toBe('bezig')
  })

  it('A kan zijn eigen scores of statistieken niet rechtstreeks schrijven', async () => {
    expect(await errorOf(user(A), `insert into public.question_stats (user_id, question_id, times_correct) values ($1, $2, 99)`, [A, q1])).toMatch(/permission denied/)
    expect(await errorOf(user(A), `update public.attempts set score_pct = 100`)).toMatch(/permission denied/)
    expect(await errorOf(user(A), `insert into public.attempts (user_id, kind, mode) values ($1, 'test', 'examen')`, [A])).toMatch(/permission denied/)
    expect(await errorOf(user(A), `update public.attempt_answers set is_correct = true`)).toMatch(/permission denied/)
  })

  it('A kan zijn eigen rol niet verhogen of het profiel van B wijzigen', async () => {
    await run(user(A), `update public.profiles set role = 'admin' where id = $1`, [A])
    await run(user(A), `update public.profiles set active = false where id = $1`, [B])
    const r = await run<{ id: string; role: string; active: boolean }>(SUPER, `select id, role, active from public.profiles where id in ($1, $2)`, [A, B])
    for (const row of r.rows) {
      expect(row.role).toBe('user')
      expect(row.active).toBe(true)
    }
  })
})

describe('(c) gewone gebruiker kan geen vragen wijzigen', () => {
  it('kan geen vraag aanmaken, wijzigen of verwijderen', async () => {
    expect(await errorOf(user(A), `insert into public.questions (subject_id, text, content_hash) values ($1, 'x', repeat('a', 64))`, [met])).toMatch(/row-level security/)
    await run(user(A), `update public.questions set text = 'gewijzigd' where id = $1`, [q1])
    await run(user(A), `delete from public.questions where id = $1`, [q1])
    const r = await run<{ text: string }>(SUPER, `select text from public.questions where id = $1`, [q1])
    expect(r.rows[0].text).toBe('Wat is het dauwpunt?')
  })

  it('kan geen opties, afbeeldingen, vakken of onderdelen wijzigen', async () => {
    await run(user(A), `update public.question_options set text = 'x' where question_id = $1`, [q1])
    await run(user(A), `delete from public.question_options where question_id = $1`, [q1])
    const o = await run(SUPER, `select 1 from public.question_options where question_id = $1 and text <> 'x'`, [q1])
    expect(o.rows).toHaveLength(4)
    expect(await errorOf(user(A), `insert into public.question_options (question_id, text, position) values ($1, 'x', 7)`, [q1])).toMatch(/row-level security/)
    expect(await errorOf(user(A), `insert into public.question_images (question_id, storage_path) values ($1, $2)`, [q1, `${q1}/x.png`])).toMatch(/row-level security/)
    expect(await errorOf(user(A), `insert into public.subjects (code, name) values (99, 'Nep')`)).toMatch(/row-level security/)
    await run(user(A), `update public.subjects set name = 'Nep'`)
    const s = await run(SUPER, `select 1 from public.subjects where name = 'Nep'`)
    expect(s.rows).toHaveLength(0)
    expect(await errorOf(user(A), `insert into public.sections (subject_id, name) values ($1, 'Nep')`, [met])).toMatch(/row-level security/)
  })

  it('kan de juiste antwoorden (question_keys) niet lezen of wijzigen', async () => {
    const r = await run(user(A), `select * from public.question_keys`)
    expect(r.rows).toHaveLength(0)
    expect(await errorOf(user(A), `insert into public.question_keys (question_id) values ($1)`, [q1])).toMatch(/row-level security/)
    await run(user(A), `update public.question_keys set explanation = 'x'`)
    const k = await run<{ explanation: string }>(SUPER, `select explanation from public.question_keys where question_id = $1`, [q1])
    expect(k.rows[0].explanation).toBe('Afkoelen tot verzadiging.')
  })

  it('kan de beheerfuncties niet gebruiken', async () => {
    for (const sql of [
      `select public.admin_save_question('{}'::jsonb)`,
      `select public.admin_import('{}'::jsonb)`,
      `select public.admin_export()`,
      `select public.admin_get_question('${q1}')`,
      `select public.admin_check_duplicates('${met}', '[]'::jsonb)`,
    ]) {
      expect(await errorOf(user(A), sql), sql).toMatch(/Alleen voor beheerders/)
    }
  })

  it('kan geen afbeeldingen uploaden en geen importbestanden lezen', async () => {
    expect(await errorOf(user(A), `insert into storage.objects (bucket_id, name) values ('question-images', 'x/y.png')`)).toMatch(/row-level security/)
    await run(SUPER, `insert into storage.objects (bucket_id, name) values ('imports', 'geheim.docx')`)
    const r = await run(user(A), `select name from storage.objects where bucket_id = 'imports'`)
    expect(r.rows).toHaveLength(0)
    const img = await run(user(A), `select name from storage.objects where bucket_id = 'question-images'`)
    expect(img.rows.length).toBeGreaterThan(0) // lezen van vraagafbeeldingen mag wel
  })

  it('kan internal functies niet rechtstreeks aanroepen', async () => {
    expect(await errorOf(user(A), `select public._record_test_result($1, $2, true)`, [A, q1])).toMatch(/permission denied/)
    expect(await errorOf(user(A), `select public._pool($1, '{}'::jsonb)`, [A])).toMatch(/permission denied/)
  })

  it('de beheerder kan wel vragen wijzigen (controle)', async () => {
    await run(user(ADMIN), `update public.questions set topic = 'Vocht' where id = $1`, [q1])
    const r = await run<{ topic: string }>(SUPER, `select topic from public.questions where id = $1`, [q1])
    expect(r.rows[0].topic).toBe('Vocht')
  })
})

describe('examenmodus lekt het juiste antwoord niet', () => {
  it('get_attempt en answer_question geven geen antwoord vóór indienen', async () => {
    const r = await run<{ id: string }>(user(A), `select public.start_attempt($1::jsonb) as id`, [
      JSON.stringify({ kind: 'test', mode: 'examen', subject_id: met, count: 2 }),
    ])
    const id = r.rows[0].id
    const before = (await run<{ j: any }>(user(A), `select public.get_attempt($1) as j`, [id])).rows[0].j
    const opt = before.questions[0].options[0].id
    const ans = (await run<{ j: any }>(user(A), `select public.answer_question($1, $2, $3) as j`, [id, before.questions[0].question_id, opt])).rows[0].j
    expect(ans).toEqual({ saved: true })
    const during = (await run<{ j: any }>(user(A), `select public.get_attempt($1) as j`, [id])).rows[0].j
    for (const q of during.questions) {
      expect(q.correct_option_id).toBeNull()
      expect(q.explanation).toBeNull()
      expect(q.is_correct).toBeNull()
    }
    // ook niet via een omweg: vragenbank, oefentest of flashcards
    expect(await errorOf(user(A), `select public.get_question_detail($1)`, [q1])).toMatch(/lopende examentest/)
    expect((await run<{ n: number }>(user(A), `select public.count_available($1::jsonb) as n`, [JSON.stringify({ kind: 'test', mode: 'oefen', subject_id: met })])).rows[0].n).toBe(0)

    await run(user(A), `select public.submit_attempt($1)`, [id])
    const after = (await run<{ j: any }>(user(A), `select public.get_attempt($1) as j`, [id])).rows[0].j
    expect(after.status).toBe('ingediend')
    expect(after.questions.every((q: any) => q.correct_option_id !== null)).toBe(true)
    expect(await errorOf(user(A), `select public.get_question_detail($1)`, [q1])).toBeNull()
  })
})

describe('gedeactiveerde gebruiker', () => {
  it('ziet niets meer, ook niet zijn eigen gegevens, en kan geen test starten', async () => {
    for (const t of ['questions', 'subjects', 'flags', 'profiles']) {
      const r = await run(user(GONE), `select * from public.${t}`)
      if (t === 'profiles') continue // eigen profiel blijft leesbaar zodat de app "gedeactiveerd" kan tonen
      expect(r.rows, t).toHaveLength(0)
    }
    expect(await errorOf(user(GONE), `select public.start_attempt('{"kind":"test","mode":"oefen","count":1}'::jsonb)`)).toMatch(/gedeactiveerd/)
  })
})
