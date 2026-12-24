import JSZip from 'jszip'
import { describe, expect, it } from 'vitest'
import { readXlsx, writeXlsx } from '../../shared/import/xlsx'
import { COLUMNS, cleanImageName, parseQuestionSheet, questionSheets, type ExportQuestion } from '../../shared/import/excelQuestions'
import { readImageZip } from '../../shared/import/imageZip'

const ID = '0b5d2c1e-8f3a-4c2b-9d1e-123456789abc'
const H = ['id', 'vraag', 'A', 'B', 'C', 'D', 'E', 'juist', 'bevestigd', 'uitleg', 'afbeelding', 'status']
const row = (o: Partial<Record<string, string>>) => H.map((h) => o[h] ?? '')

describe('xlsx lezen en schrijven', () => {
  it('export -> lezen -> parsen geeft dezelfde vragen terug (ook speciale tekens)', async () => {
    const q: ExportQuestion = {
      id: ID,
      text: 'Wat betekent "QNH" & <QFE>?\nTweede regel — é ü ✈',
      status: 'actief',
      answer_confirmed: false,
      options: [{ id: 'o1', text: 'een' }, { id: 'o2', text: 'twee & drie' }, { id: 'o3', text: '  ' + '1013' }],
      correct_option_id: 'o2',
      explanation: 'Omdat <dit> zo is.',
      images: [`${ID}/kaart.png`, `${ID}/foto.jpg`],
    }
    const bytes = await writeXlsx(questionSheets([q]))
    const table = await readXlsx(bytes)
    expect(table[0]).toEqual([...COLUMNS])
    const { rows, problems } = parseQuestionSheet(table)
    expect(problems).toEqual([])
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      row: 2, id: ID, text: q.text, options: ['een', 'twee & drie', '1013'], correct_index: 1,
      answer_confirmed: false, explanation: 'Omdat <dit> zo is.', images: ['kaart.png', 'foto.jpg'], status: 'actief', errors: [],
    })
  })

  it('het lege sjabloon heeft enkel de kopregel en een uitlegblad', async () => {
    const sheets = questionSheets([])
    expect(sheets.map((s) => s.name)).toEqual(['Vragen', 'Uitleg'])
    const table = await readXlsx(await writeXlsx(sheets))
    expect(table).toEqual([[...COLUMNS]])
    expect(parseQuestionSheet(table).problems).toContain('Er staan geen vragen in het werkblad.')
  })

  it('leest gedeelde strings, getallen en booleans zoals Excel ze opslaat', async () => {
    const zip = new JSZip()
    zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>')
    zip.file('xl/workbook.xml', '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Blad1" sheetId="1" r:id="rId1"/></sheets></workbook>')
    zip.file('xl/_rels/workbook.xml.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>')
    zip.file('xl/sharedStrings.xml', '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>vraag</t></si><si><r><t>Rijke </t></r><r><t>tekst</t></r></si></sst>')
    zip.file('xl/worksheets/sheet1.xml', '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>'
      + '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="inlineStr"><is><t>B</t></is></c></row>'
      + '<row r="3"><c r="A3" t="s"><v>1</v></c><c r="B3"><v>42</v></c><c r="C3" t="b"><v>1</v></c></row>'
      + '</sheetData></worksheet>')
    const table = await readXlsx(await zip.generateAsync({ type: 'uint8array' }))
    expect(table).toEqual([['vraag', '', 'B'], [], ['Rijke tekst', '42', 'ja']])
  })

  it('weigert iets dat geen Excel-bestand is', async () => {
    await expect(readXlsx(new TextEncoder().encode('geen zip'))).rejects.toThrow()
  })
})

describe('controles per rij', () => {
  const parse = (...rows: string[][]) => parseQuestionSheet([H, ...rows])

  it('meldt ontbrekende verplichte kolommen', () => {
    const r = parseQuestionSheet([['vraag', 'A'], ['x', 'y']])
    expect(r.rows).toEqual([])
    expect(r.problems[0]).toMatch(/B, juist/)
  })

  it('accepteert kolommen in een andere volgorde en hoofdletters', () => {
    const r = parseQuestionSheet([['JUIST', 'b', 'Vraag', 'a'], ['b', 'twee', 'Vraag?', 'een']])
    expect(r.rows[0]).toMatchObject({ text: 'Vraag?', options: ['een', 'twee'], correct_index: 1, errors: [] })
  })

  it('juist: letter, C* (niet bevestigd), ? of leeg (waarschuwing)', () => {
    const { rows } = parse(
      row({ vraag: 'q1', A: 'a', B: 'b', juist: 'b' }),
      row({ vraag: 'q2', A: 'a', B: 'b', juist: 'A*' }),
      row({ vraag: 'q3', A: 'a', B: 'b', juist: '?' }),
      row({ vraag: 'q4', A: 'a', B: 'b', juist: 'C' }),
      row({ vraag: 'q5', A: 'a', B: 'b', juist: 'ja' }),
    )
    expect(rows[0]).toMatchObject({ correct_index: 1, answer_confirmed: true, errors: [] })
    expect(rows[1]).toMatchObject({ correct_index: 0, answer_confirmed: false, errors: [] })
    expect(rows[2]).toMatchObject({ correct_index: null, errors: [] })
    expect(rows[2].warnings).toHaveLength(1)
    expect(rows[3].errors[0]).toMatch(/C is leeg/)
    expect(rows[4].errors[0]).toMatch(/geen geldige letter/)
  })

  it('opties: geen gaten, minstens twee', () => {
    const { rows } = parse(
      row({ vraag: 'q1', A: 'a', B: 'b', D: 'd', juist: 'A' }),
      row({ vraag: 'q2', A: 'a', juist: 'A' }),
    )
    expect(rows[0].errors[0]).toMatch(/lege antwoordmogelijkheid/)
    expect(rows[1].errors.join()).toMatch(/Minstens 2/)
  })

  it('id: ongeldig of dubbel in het bestand', () => {
    const { rows } = parse(
      row({ id: 'abc', vraag: 'q1', A: 'a', B: 'b', juist: 'A' }),
      row({ id: ID, vraag: 'q2', A: 'a', B: 'b', juist: 'A' }),
      row({ id: ID.toUpperCase(), vraag: 'q3', A: 'a', B: 'b', juist: 'A' }),
    )
    expect(rows[0].errors[0]).toMatch(/id is ongeldig/)
    expect(rows[1].errors).toEqual([])
    expect(rows[2].errors[0]).toMatch(/rij 3/)
  })

  it('bevestigd, status en afbeeldingen', () => {
    const { rows } = parse(
      row({ vraag: 'q1', A: 'a', B: 'b', juist: 'A', bevestigd: 'nee', status: 'inactief', afbeelding: 'Kaart 1.PNG; map/foto.jpg\nkaart-1.PNG' }),
      row({ vraag: 'q2', A: 'a', B: 'b', juist: 'A', bevestigd: 'misschien', status: 'weg', afbeelding: 'tekst.pdf' }),
    )
    expect(rows[0]).toMatchObject({ answer_confirmed: false, status: 'inactief', images: ['Kaart-1.PNG', 'foto.jpg', 'kaart-1.PNG'], errors: [] })
    expect(rows[1].errors).toHaveLength(3)
  })

  it('slaat lege rijen over en houdt het Excel-rijnummer bij', () => {
    const { rows } = parse(row({}), row({ vraag: 'q', A: 'a', B: 'b', juist: 'A' }))
    expect(rows.map((r) => r.row)).toEqual([3])
  })

  it('cleanImageName maakt veilige bestandsnamen', () => {
    expect(cleanImageName('C:\\map\\Één foto (1).png')).toBe('Een-foto-1.png')
    expect(cleanImageName('../../etc/passwd')).toBe('passwd')
    expect(cleanImageName('.verborgen.png')).toBe('verborgen.png')
  })
})

describe('zip met afbeeldingen', () => {
  it('leest afbeeldingen, slaat systeembestanden over en meldt andere bestanden', async () => {
    const zip = new JSZip()
    zip.file('map/Kaart 1.png', new Uint8Array([137, 80, 78, 71]))
    zip.file('foto.JPG', new Uint8Array([255, 216, 255]))
    zip.file('__MACOSX/._foto.JPG', 'x')
    zip.file('.DS_Store', 'x')
    zip.file('leesmij.txt', 'x')
    const { images, problems } = await readImageZip(await zip.generateAsync({ type: 'uint8array' }))
    expect([...images.keys()].sort()).toEqual(['Kaart-1.png', 'foto.JPG'])
    expect(images.get('foto.JPG')!.contentType).toBe('image/jpeg')
    expect(Array.from(await images.get('Kaart-1.png')!.load())).toEqual([137, 80, 78, 71])
    expect(problems.join()).toMatch(/leesmij.txt/)
  })
})
