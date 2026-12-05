import { describe, expect, it } from 'vitest'
import { parseDocx, parseAnswerTable, questionKey, similarity } from '../../shared/import/parseQuestions'
import { buildDocx, PNG_1PX } from './docx-builder'

describe('antwoordtabellen', () => {
  it('kolomparen "Vraag | Antwoord"', () => {
    const { answers } = parseAnswerTable([
      ['Vraag', 'Antwoord', 'Vraag', 'Antwoord'],
      ['1', 'D', '3', 'b*'],
      ['2', '?', '', ''],
    ])
    expect(answers.get(1)).toEqual({ kind: 'letter', letter: 'd', confirmed: true })
    expect(answers.get(3)).toEqual({ kind: 'letter', letter: 'b', confirmed: false })
    expect(answers.get(2)).toEqual({ kind: 'unknown' })
  })
  it('afwisselend rij nummers / rij letters', () => {
    const { answers } = parseAnswerTable([
      ['1', '2', '3'],
      ['a', 'C', 'open'],
      ['4', '', ''],
      ['d*', '', ''],
    ])
    expect(answers.get(2)).toEqual({ kind: 'letter', letter: 'c', confirmed: true })
    expect(answers.get(3)).toEqual({ kind: 'open' })
    expect(answers.get(4)).toEqual({ kind: 'letter', letter: 'd', confirmed: false })
  })
})

describe('normalisatie', () => {
  it('dezelfde vraag met andere opmaak en optievolgorde geeft dezelfde sleutel', () => {
    expect(questionKey('Wat is  “QNH”?', ['B', 'A'])).toBe(questionKey('wat is QNH', ['a', 'b']))
    expect(similarity('een twee drie', 'een twee vier')).toBeCloseTo(2 / 3)
  })
})

describe('opmaak A (koppen) met tabel achteraan', () => {
  it('leest delen, vragen, opties, afbeeldingen en antwoorden', async () => {
    const doc = await buildDocx([
      { p: 'Testvak', style: 'Title' },
      { h: 1, text: 'Deel 1 – Reeks' },
      { p: 'Inleiding die genegeerd wordt.' },
      { h: 2, text: 'Vraag 1' },
      { p: 'Eerste vraag?', bold: true },
      { img: 'kaart.png' },
      { p: 'a.\tJa' },
      { p: 'b.\tNee' },
      { p: 'c.\t(niet zichtbaar op screenshot)' },
      { h: 2, text: 'Vraag 2' },
      { p: 'Open vraag zonder opties', bold: true },
      { h: 2, text: 'Vraag 3' },
      { p: 'Vijf opties?', bold: true },
      { p: 'a.\t1' }, { p: 'b.\t2' }, { p: 'c.\t3' }, { p: 'd.\t4' }, { p: 'e.\t5' },
      { h: 1, text: 'Deel 2 – Tweede' },
      { h: 2, text: 'Vraag 1' },
      { p: 'Eerste vraag?', bold: true },
      { p: 'a.\tNee' },
      { p: 'b.\tJa' },
      { h: 1, text: 'Overzicht juiste antwoorden' },
      { p: 'Deel 1 – Reeks', bold: true },
      { table: [['1', '2', '3'], ['A', 'open', 'e']] },
      { p: 'Deel 2 – Tweede', bold: true },
      { table: [['1'], ['b']] },
    ], { 'kaart.png': PNG_1PX })
    const r = await parseDocx(doc)
    expect(r.title).toBe('Testvak')
    expect(r.format).toBe('A')
    const [p1, p2] = r.parts
    expect(p1.name).toBe('Deel 1 – Reeks')
    expect(p1.questions[0].options.map((o) => o.text)).toEqual(['Ja', 'Nee'])
    expect(p1.questions[0].correctIndex).toBe(0)
    expect(p1.questions[0].images).toEqual(['word/media/kaart.png'])
    expect(r.images.get('word/media/kaart.png')?.contentType).toBe('image/png')
    expect(p1.questions[1].status).toBe('overgeslagen')
    expect(p1.questions[2].options).toHaveLength(5)
    expect(p1.questions[2].correctIndex).toBe(4)
    // zelfde vraag+opties in deel 2 (andere volgorde) = dubbel
    expect(p2.questions[0].duplicateOf).toBe('1-1')
    expect(p1.report).toMatchObject({ found: 3, importable: 2, skipped: 1 })
  })
})

describe('opmaak B (vette "Vraag N") met tabel per deel en aandachtspunten', () => {
  it('koppelt uitleg en verwijdert persoonlijke zinnen', async () => {
    const doc = await buildDocx([
      { h: 1, text: 'Deel 1 – Reeks' },
      { p: 'Vraag 1', bold: true },
      { p: 'Wat betekent ROGER?' },
      { p: 'A.\tOntvangen' },
      { p: 'B.\tBegrepen' },
      { p: 'Vraag 2', bold: true },
      { p: 'Wat betekent WILCO?' },
      { p: 'A.\tOntvangen' },
      { p: 'B.\tZal uitvoeren' },
      { p: 'C.\tNiets' },
      { h: 2, text: 'Antwoordtabel deel 1' },
      { table: [['Vraag', 'Antwoord', 'Vraag', 'Antwoord'], ['1', 'A', '2', '?']] },
      { h: 2, text: 'Aandachtspunten deel 1' },
      { p: 'Vraag 1: ROGER betekent enkel ontvangen. Hier koos je B; het juiste antwoord is A. Antwoord B is fout.', style: 'ListParagraph' },
      { p: 'Vraag 1 en vraag 2 komen ook elders voor.', style: 'ListParagraph' },
    ])
    const r = await parseDocx(doc)
    expect(r.format).toBe('B')
    const [q1, q2] = r.parts[0].questions
    expect(q1.correctIndex).toBe(0)
    expect(q1.explanation).toBe('ROGER betekent enkel ontvangen. Antwoord “Begrepen” is fout.')
    expect(r.removedSentences.map((s) => s.sentence)).toContain('Hier koos je B; het juiste antwoord is A.')
    expect(q2.status).toBe('onvolledig')
    expect(r.warnings.some((w) => /verwijzing zonder uitleg/.test(w))).toBe(true)
  })

  it('weigert een bestand dat geen docx is', async () => {
    await expect(parseDocx(new TextEncoder().encode('geen zip'))).rejects.toThrow(/geen geldig/)
  })
})
