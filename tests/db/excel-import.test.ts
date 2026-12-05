/**
 * Excel-import op databaseniveau: admin_import_rows, admin_list_batches en
 * admin_batch_set_active, met dezelfde payload als import-commit stuurt.
 */
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { SUPER, createUser, errorOf, run, setupDatabase, subjectId, teardownDatabase, user } from './helpers'

let ADMIN: string, A: string, SUBJECT: string

beforeAll(async () => {
  await setupDatabase()
  ADMIN = await createUser('admin@example.test', { admin: true })
  A = await createUser('a@example.test')
  SUBJECT = await subjectId(50)
})
afterAll(teardownDatabase)

type Item = { id: string; text: string; options: string[]; correct_index: number | null; answer_confirmed: boolean; explanation: string | null; status: string; images: string[] }
type Res = { results: { index: number; result: string; question_id: string; message?: string; status?: string }[]; removed_images: string[] }

const item = (o: Partial<Item> = {}): Item => ({
  id: randomUUID(), text: 'Vraag?', options: ['een', 'twee', 'drie'], correct_index: 1,
  answer_confirmed: true, explanation: null, status: 'actief', images: [], ...o,
})

async function newBatch(name = 'vragen.xlsx') {
  const r = await run<{ id: string }>(SUPER, `insert into public.import_batches (subject_id, file_name, created_by, report) values ($1, $2, $3, '{}') returning id`, [SUBJECT, name, ADMIN])
  return r.rows[0].id
}

async function importRows(items: Item[], batch?: string): Promise<Res> {
  const b = batch ?? (await newBatch())
  const r = await run<{ j: Res }>(user(ADMIN), `select public.admin_import_rows($1::jsonb) as j`, [JSON.stringify({ subject_id: SUBJECT, batch_id: b, items })])
  return r.rows[0].j
}

async function questionState(id: string) {
  const r = await run<{ j: any }>(SUPER, `
    select jsonb_build_object(
      'text', q.text, 'status', q.status, 'batch', q.import_batch_id, 'source_ref', q.source_ref, 'section', q.section_id,
      'options', (select jsonb_agg(jsonb_build_object('id', o.id, 'text', o.text) order by o.position) from public.question_options o where o.question_id = q.id),
      'key', (select k.correct_option_id from public.question_keys k where k.question_id = q.id),
      'images', (select coalesce(jsonb_agg(i.storage_path order by i.sort_order), '[]') from public.question_images i where i.question_id = q.id)
    ) as j from public.questions q where q.id = $1`, [id])
  return r.rows[0]?.j
}

describe('admin_import_rows', () => {
  it('voegt nieuwe vragen toe met de opgegeven id, zonder herkomst', async () => {
    const it1 = item({ text: 'Nieuwe vraag 1?', images: [] })
    const it2 = item({ text: 'Zonder antwoord?', correct_index: null })
    const batch = await newBatch()
    const res = await importRows([it1, it2], batch)
    expect(res.results.map((r) => [r.result, r.status])).toEqual([['toegevoegd', 'actief'], ['toegevoegd', 'onvolledig']])
    const q = await questionState(it1.id)
    expect(q).toMatchObject({ text: 'Nieuwe vraag 1?', status: 'actief', batch, source_ref: null, section: null })
    expect(q.options.map((o: any) => o.text)).toEqual(['een', 'twee', 'drie'])
    expect(q.key).toBe(q.options[1].id)
    const b = await run(SUPER, `select status, report -> 'commit' as c from public.import_batches where id = $1`, [batch])
    expect(b.rows[0].status).toBe('bevestigd')
    expect(b.rows[0].c).toHaveLength(2)
  })

  it('herkent een bestaande vraag (zelfde tekst en opties) als bestaat_al', async () => {
    await importRows([item({ text: 'Dubbel?' })])
    const res = await importRows([item({ text: '  dubbel? ', options: ['drie', 'een', 'twee'] })])
    expect(res.results[0].result).toBe('bestaat_al')
  })

  it('werkt bij en behoudt optie-ids, statistieken en de oorspronkelijke upload', async () => {
    const base = item({ text: 'Bij te werken?', options: ['alfa', 'beta', 'gamma'], correct_index: 0 })
    const batch = await newBatch('eerste.xlsx')
    await importRows([base], batch)
    const before = await questionState(base.id)

    // gebruiker beantwoordt de vraag -> statistiek
    const att = await run<{ id: string }>(user(A), `select public.start_attempt('{"kind":"test","mode":"oefen","count":50}'::jsonb || jsonb_build_object('subject_id', $1::text)) as id`, [SUBJECT])
    await run(user(A), `select public.answer_question($1, $2, $3)`, [att.rows[0].id, base.id, before.options[0].id])
    const statsBefore = await run(SUPER, `select * from public.question_stats where question_id = $1`, [base.id])
    expect(statsBefore.rows).toHaveLength(1)

    // volgorde gewijzigd, één optie herschreven, juist antwoord verschoven
    const res = await importRows([{ ...base, text: 'Bijgewerkt?', options: ['gamma', 'alfa', 'beta nieuw'], correct_index: 1, explanation: 'Omdat.' }])
    expect(res.results[0].result).toBe('bijgewerkt')
    const after = await questionState(base.id)
    expect(after.text).toBe('Bijgewerkt?')
    expect(after.batch).toBe(batch) // blijft bij de upload die de vraag toevoegde
    const id = (t: string, s: any) => s.options.find((o: any) => o.text === t)?.id
    expect(id('gamma', after)).toBe(id('gamma', before))
    expect(id('alfa', after)).toBe(id('alfa', before))
    expect(after.key).toBe(id('alfa', before))
    const statsAfter = await run(SUPER, `select * from public.question_stats where question_id = $1`, [base.id])
    expect(statsAfter.rows).toEqual(statsBefore.rows)
  })

  it('meldt ongewijzigde rijen en zet een vraag op inactief via de status-kolom', async () => {
    const base = item({ text: 'Ongewijzigd?' })
    await importRows([base])
    expect((await importRows([base])).results[0].result).toBe('ongewijzigd')
    const res = await importRows([{ ...base, status: 'inactief' }])
    expect(res.results[0]).toMatchObject({ result: 'bijgewerkt', status: 'inactief' })
  })

  it('synchroniseert afbeeldingen en geeft verwijderde paden terug', async () => {
    const base = item({ text: 'Met afbeelding?' })
    base.images = [`${base.id}/kaart.png`, `${base.id}/foto.jpg`]
    await importRows([base])
    expect((await questionState(base.id)).images).toEqual(base.images)
    const res = await importRows([{ ...base, images: [`${base.id}/foto.jpg`] }])
    expect(res.removed_images).toEqual([`${base.id}/kaart.png`])
    expect((await questionState(base.id)).images).toEqual([`${base.id}/foto.jpg`])
  })

  it('een foute rij laat de andere rijen door', async () => {
    const ok = item({ text: 'Goede rij?' })
    const bad = item({ text: 'Foute rij?', correct_index: 7 })
    const res = await importRows([bad, ok])
    expect(res.results[0].result).toBe('fout')
    expect(res.results[1].result).toBe('toegevoegd')
    expect(await questionState(bad.id)).toBeUndefined()
  })

  it('weigert een gewone gebruiker', async () => {
    const b = await newBatch()
    expect(await errorOf(user(A), `select public.admin_import_rows($1::jsonb)`, [JSON.stringify({ subject_id: SUBJECT, batch_id: b, items: [item()] })])).toMatch(/beheerder|admin|permission/i)
  })
})

describe('uploads ongedaan maken', () => {
  it('zet alle vragen van een upload op inactief en terug actief', async () => {
    const batch = await newBatch('terugdraaien.xlsx')
    const q1 = item({ text: 'Upload vraag 1?' })
    const q2 = item({ text: 'Upload vraag 2?', correct_index: null })
    await importRows([q1, q2], batch)

    const list = async () => (await run<{ j: any[] }>(user(ADMIN), `select public.admin_list_batches() as j`)).rows[0].j.find((b) => b.id === batch)
    expect(await list()).toMatchObject({ file_name: 'terugdraaien.xlsx', subject_code: 50, questions: 2, active: 1, incomplete: 1, inactive: 0 })

    const off = await run<{ n: number }>(user(ADMIN), `select public.admin_batch_set_active($1, false) as n`, [batch])
    expect(off.rows[0].n).toBe(2)
    expect(await list()).toMatchObject({ active: 0, incomplete: 0, inactive: 2 })
    // inactieve vragen komen niet meer in een test
    const att = await run<{ id: string }>(user(A), `select public.start_attempt('{"kind":"test","mode":"oefen","count":100}'::jsonb || jsonb_build_object('subject_id', $1::text)) as id`, [SUBJECT])
    const det = (await run<{ j: any }>(user(A), `select public.get_attempt($1) as j`, [att.rows[0].id])).rows[0].j
    expect(det.questions.map((q: any) => q.question_id)).not.toContain(q1.id)

    await run(user(ADMIN), `select public.admin_batch_set_active($1, true)`, [batch])
    expect(await list()).toMatchObject({ active: 1, incomplete: 1, inactive: 0 })
  })

  it('weigert een gewone gebruiker', async () => {
    const batch = await newBatch()
    expect(await errorOf(user(A), `select public.admin_list_batches()`)).not.toBeNull()
    expect(await errorOf(user(A), `select public.admin_batch_set_active($1, false)`, [batch])).not.toBeNull()
  })
})
