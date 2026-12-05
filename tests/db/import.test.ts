/**
 * Import end-to-end op databaseniveau: parser -> admin_check_duplicates ->
 * admin_import, met dezelfde stappen als de Netlify Functions.
 * Bewijst: geen dubbels bij opnieuw importeren, statistieken blijven,
 * onvolledige vragen zitten niet in tests.
 */
import { existsSync, readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { parseDocx, type ParseResult } from '../../shared/import/parseQuestions'
import { SUPER, createUser, errorOf, run, setupDatabase, subjectId, teardownDatabase, user } from './helpers'
import { buildDocx } from '../unit/docx-builder'

let ADMIN: string, A: string

beforeAll(async () => {
  await setupDatabase()
  ADMIN = await createUser('admin@example.test', { admin: true })
  A = await createUser('a@example.test')
})
afterAll(teardownDatabase)

function itemsFrom(r: ParseResult) {
  return r.parts.flatMap((p) =>
    p.questions
      .filter((q) => q.include)
      .map((q) => ({
        id: randomUUID(),
        section_name: p.name,
        section_order: p.order,
        text: q.text,
        options: q.options.map((o) => o.text),
        correct_index: q.correctIndex,
        answer_confirmed: q.answerConfirmed,
        explanation: q.explanation,
        images: [] as string[],
        source_ref: q.ref,
      })),
  )
}

async function importAs(subject: string, items: unknown[]) {
  const r = await run<{ j: { result: string; status?: string }[] }>(user(ADMIN), `select public.admin_import($1::jsonb) as j`, [
    JSON.stringify({ subject_id: subject, items }),
  ])
  return r.rows[0].j
}

describe('import van een Word-bestand', () => {
  it('voegt vragen toe, en opnieuw importeren geeft geen dubbels en wist geen statistieken', async () => {
    const subject = await subjectId(40)
    const doc = existsSync('voorbeelden/Communicatie_oefenvragen_Nov2026.docx')
      ? readFileSync('voorbeelden/Communicatie_oefenvragen_Nov2026.docx')
      : await buildDocx([
          { h: 1, text: 'Deel 1' },
          { p: 'Vraag 1', bold: true }, { p: 'Eén?' }, { p: 'A.\tx' }, { p: 'B.\ty' },
          { p: 'Vraag 2', bold: true }, { p: 'Twee?' }, { p: 'A.\tx' }, { p: 'B.\ty' },
          { h: 2, text: 'Antwoordtabel deel 1' },
          { table: [['Vraag', 'Antwoord', 'Vraag', 'Antwoord'], ['1', 'A', '2', '?']] },
        ])
    const parsed = await parseDocx(doc)
    const items = itemsFrom(parsed)

    const first = await importAs(subject, items)
    const added = first.filter((x) => x.result === 'toegevoegd').length
    expect(added).toBe(items.length) // sleutels van de parser en hashes in SQL komen overeen
    const sections = await run(SUPER, `select name from public.sections where subject_id = $1 order by sort_order`, [subject])
    expect(sections.rows.map((r) => r.name)).toEqual(parsed.parts.filter((p) => p.questions.some((q) => q.include)).map((p) => p.name))

    // gebruiker beantwoordt een vraag -> statistiek
    const att = await run<{ id: string }>(user(A), `select public.start_attempt('{"kind":"test","mode":"oefen","count":1}'::jsonb || jsonb_build_object('subject_id', $1::text)) as id`, [subject])
    const det = (await run<{ j: any }>(user(A), `select public.get_attempt($1) as j`, [att.rows[0].id])).rows[0].j
    await run(user(A), `select public.answer_question($1, $2, $3)`, [att.rows[0].id, det.questions[0].question_id, det.questions[0].options[0].id])
    const statsBefore = await run(SUPER, `select * from public.question_stats where user_id = $1`, [A])
    expect(statsBefore.rows).toHaveLength(1)

    // dubbelcontrole zoals import-parse die doet
    const check = await run<{ j: { question_id: string | null }[] }>(user(ADMIN), `select public.admin_check_duplicates($1, $2::jsonb) as j`, [
      subject, JSON.stringify(items.map((i) => ({ text: i.text, options: i.options }))),
    ])
    expect(check.rows[0].j.every((x) => x.question_id !== null)).toBe(true)

    // hetzelfde bestand opnieuw importeren
    const second = await importAs(subject, itemsFrom(await parseDocx(doc)))
    expect(second.every((x) => x.result === 'bestaat_al')).toBe(true)
    const count = await run<{ n: string }>(SUPER, `select count(*) as n from public.questions where subject_id = $1`, [subject])
    expect(Number(count.rows[0].n)).toBe(items.length)
    const statsAfter = await run(SUPER, `select * from public.question_stats where user_id = $1`, [A])
    expect(statsAfter.rows).toEqual(statsBefore.rows)
  })

  it('onvolledige vragen ("?") komen niet in tests tot de beheerder het antwoord invult', async () => {
    const subject = await subjectId(30)
    const res = await importAs(subject, [
      { id: randomUUID(), section_name: 'Deel 1', section_order: 0, text: 'Onbekend antwoord?', options: ['a', 'b'], correct_index: null, answer_confirmed: true, explanation: null, images: [] },
    ])
    expect(res[0]).toMatchObject({ result: 'toegevoegd', status: 'onvolledig' })
    const n = await run<{ n: number }>(user(A), `select public.count_available(jsonb_build_object('kind','test','mode','oefen','subject_id',$1::text)) as n`, [subject])
    expect(n.rows[0].n).toBe(0)
    const seen = await run(user(A), `select id from public.questions where subject_id = $1`, [subject])
    expect(seen.rows).toHaveLength(0)

    // beheerder vult het antwoord in
    const qid = (res[0] as unknown as { question_id: string }).question_id
    await run(user(ADMIN), `select public.admin_save_question($1::jsonb)`, [JSON.stringify({ id: qid, subject_id: subject, text: 'Onbekend antwoord?', options: [{ text: 'a' }, { text: 'b' }], correct_index: 1, status: 'actief' })])
    const n2 = await run<{ n: number }>(user(A), `select public.count_available(jsonb_build_object('kind','test','mode','oefen','subject_id',$1::text)) as n`, [subject])
    expect(n2.rows[0].n).toBe(1)
  })

  it('weigert ongeldige invoer en afbeeldingen van een andere vraag', async () => {
    const subject = await subjectId(30)
    const id = randomUUID()
    expect(await errorOf(user(ADMIN), `select public.admin_import($1::jsonb)`, [JSON.stringify({
      subject_id: subject,
      items: [{ id, section_name: 'X', section_order: 0, text: 'Vraag met vreemde afbeelding', options: ['a', 'b'], correct_index: 0, images: [`${randomUUID()}/1.png`] }],
    })])).toMatch(/Afbeeldingspad/)
    const res = await importAs(subject, [
      { id: randomUUID(), section_name: 'X', section_order: 0, text: '', options: ['a', 'b'], correct_index: 0 },
      { id: randomUUID(), section_name: 'X', section_order: 0, text: 'Zes opties', options: ['1', '2', '3', '4', '5', '6'], correct_index: 0 },
      { id: randomUUID(), section_name: 'X', section_order: 0, text: 'Index buiten bereik', options: ['1', '2'], correct_index: 7 },
    ])
    expect(res.map((r) => r.result)).toEqual(['ongeldig', 'ongeldig', 'ongeldig'])
  })
})
