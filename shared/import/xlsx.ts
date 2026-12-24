/**
 * Minimale lezer en schrijver voor .xlsx (Office Open XML), zonder extra
 * afhankelijkheden: enkel jszip en xmldom. Leest het EERSTE werkblad als
 * tabel van tekst; schrijft eenvoudige werkbladen met tekst.
 * Alles is platte tekst: formules worden niet uitgevoerd (enkel de
 * opgeslagen waarde wordt gelezen).
 */
import JSZip from 'jszip'
import { DOMParser } from '@xmldom/xmldom'

const MAX_SHEET_BYTES = 30 * 1024 * 1024
const MAX_ROWS = 5000
const MAX_COLS = 50

interface XEl {
  localName?: string | null
  textContent?: string | null
  childNodes: ArrayLike<XEl>
  nodeType: number
  getAttribute(name: string): string | null
}

function children(el: XEl, name: string): XEl[] {
  const out: XEl[] = []
  for (let i = 0; i < el.childNodes.length; i++) {
    const c = el.childNodes[i]
    if (c.nodeType === 1 && c.localName === name) out.push(c)
  }
  return out
}
function descendants(el: XEl, name: string, out: XEl[] = []): XEl[] {
  for (let i = 0; i < el.childNodes.length; i++) {
    const c = el.childNodes[i]
    if (c.nodeType !== 1) continue
    if (c.localName === name) out.push(c)
    else descendants(c, name, out)
  }
  return out
}
function parseXml(s: string): XEl {
  const doc = new DOMParser().parseFromString(s, 'application/xml') as unknown as { documentElement: XEl | null }
  if (!doc.documentElement) throw new Error('Ongeldig Excel-bestand')
  return doc.documentElement
}
/** tekst van een <si> of <is>: <t> of meerdere runs <r><t> */
function richText(el: XEl): string {
  const direct = children(el, 't')
  if (direct.length) return direct.map((t) => t.textContent ?? '').join('')
  return children(el, 'r').map((r) => children(r, 't').map((t) => t.textContent ?? '').join('')).join('')
}
function colIndex(ref: string): number {
  const m = /^([A-Z]{1,3})\d*$/.exec(ref.toUpperCase())
  if (!m) return -1
  let n = 0
  for (const ch of m[1]) n = n * 26 + (ch.charCodeAt(0) - 64)
  return n - 1
}
function colName(i: number): string {
  let s = ''
  i++
  while (i > 0) {
    const r = (i - 1) % 26
    s = String.fromCharCode(65 + r) + s
    i = Math.floor((i - 1) / 26)
  }
  return s
}

async function entryText(zip: JSZip, path: string): Promise<string | null> {
  const f = zip.file(path)
  if (!f) return null
  const size = (f as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize
  if (size && size > MAX_SHEET_BYTES) throw new Error('Het Excel-bestand is te groot')
  const s = await f.async('string')
  if (s.length > MAX_SHEET_BYTES) throw new Error('Het Excel-bestand is te groot')
  return s
}

/**
 * Leest één werkblad als rijen met tekst (lege cellen = '').
 * Standaard het blad "Vragen"; bestaat dat niet, dan het eerste blad.
 */
export async function readXlsx(data: ArrayBuffer | Uint8Array, sheetName = 'Vragen'): Promise<string[][]> {
  const book = await openWorkbook(data)
  const wanted = book.sheets.find((s) => s.name.trim().toLowerCase() === sheetName.toLowerCase()) ?? book.sheets[0]
  return readSheet(book, wanted)
}

/** Namen van de werkbladen, in volgorde. */
export async function sheetNames(data: ArrayBuffer | Uint8Array): Promise<string[]> {
  return (await openWorkbook(data)).sheets.map((s) => s.name)
}

/** Leest een benoemd werkblad; null als het niet bestaat. */
export async function readNamedSheet(data: ArrayBuffer | Uint8Array, sheetName: string): Promise<string[][] | null> {
  const book = await openWorkbook(data)
  const wanted = book.sheets.find((s) => s.name.trim().toLowerCase() === sheetName.toLowerCase())
  return wanted ? readSheet(book, wanted) : null
}

interface Workbook { zip: JSZip; sheets: { name: string; path: string }[] }

async function openWorkbook(data: ArrayBuffer | Uint8Array): Promise<Workbook> {
  let zip: JSZip
  try {
    zip = await JSZip.loadAsync(data)
  } catch {
    throw new Error('Dit is geen geldig Excel-bestand (.xlsx)')
  }
  const wb = await entryText(zip, 'xl/workbook.xml')
  if (!wb) throw new Error('Dit is geen geldig Excel-bestand (.xlsx)')
  const relsText = await entryText(zip, 'xl/_rels/workbook.xml.rels')
  const rels = relsText ? descendants(parseXml(relsText), 'Relationship') : []
  const sheets = descendants(parseXml(wb), 'sheet').map((el, i) => {
    const rid = el.getAttribute('r:id') ?? ''
    const target = rels.find((r) => r.getAttribute('Id') === rid)?.getAttribute('Target')
    const path = target ? (target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`) : `xl/worksheets/sheet${i + 1}.xml`
    return { name: el.getAttribute('name') ?? `Blad${i + 1}`, path }
  })
  if (!sheets.length) throw new Error('Het Excel-bestand bevat geen werkblad')
  return { zip, sheets }
}

async function readSheet({ zip }: Workbook, { path: sheetPath }: { path: string }): Promise<string[][]> {
  const shared: string[] = []
  const sst = await entryText(zip, 'xl/sharedStrings.xml')
  if (sst) for (const si of children(parseXml(sst), 'si')) shared.push(richText(si))

  const sheet = await entryText(zip, sheetPath)
  if (!sheet) throw new Error('Het werkblad kon niet gelezen worden')
  const rows: string[][] = []
  const sheetData = descendants(parseXml(sheet), 'sheetData')[0]
  if (!sheetData) return rows
  let nextRow = 0
  for (const r of children(sheetData, 'row')) {
    const rn = Number(r.getAttribute('r')) || nextRow + 1
    nextRow = rn
    if (rn > MAX_ROWS + 1) throw new Error(`Maximaal ${MAX_ROWS} rijen per bestand`)
    const row: string[] = []
    let nextCol = 0
    for (const c of children(r, 'c')) {
      const ref = c.getAttribute('r')
      const ci = ref ? colIndex(ref) : nextCol
      nextCol = ci + 1
      if (ci < 0 || ci >= MAX_COLS) continue
      const t = c.getAttribute('t')
      let v = ''
      if (t === 'inlineStr') {
        const is = children(c, 'is')[0]
        v = is ? richText(is) : ''
      } else {
        const raw = children(c, 'v')[0]?.textContent ?? ''
        if (t === 's') v = shared[Number(raw)] ?? ''
        else if (t === 'b') v = raw === '1' ? 'ja' : 'nee'
        else v = raw
      }
      while (row.length < ci) row.push('')
      row[ci] = v
    }
    while (rows.length < rn - 1) rows.push([])
    rows[rn - 1] = row
  }
  return rows
}

// ---------------------------------------------------------------------
// Schrijven
// ---------------------------------------------------------------------
export interface SheetSpec {
  name: string
  rows: string[][]
  /** kolombreedtes in tekens */
  widths?: number[]
  /** kolommen (0-based) die verborgen worden */
  hidden?: number[]
  /** eerste rij vet en vastgezet */
  header?: boolean
}

const esc = (s: string) =>
  s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

function sheetXml(s: SheetSpec): string {
  const cols = (s.widths ?? []).map((w, i) =>
    `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"${s.hidden?.includes(i) ? ' hidden="1"' : ''}/>`).join('')
  const rows = s.rows.map((r, ri) => {
    const cells = r.map((v, ci) => {
      if (v === '') return ''
      const style = s.header && ri === 0 ? 1 : 2
      return `<c r="${colName(ci)}${ri + 1}" t="inlineStr" s="${style}"><is><t xml:space="preserve">${esc(v)}</t></is></c>`
    }).join('')
    return `<row r="${ri + 1}">${cells}</row>`
  }).join('')
  const pane = s.header
    ? '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>'
    : ''
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${pane}${cols ? `<cols>${cols}</cols>` : ''}<sheetData>${rows}</sheetData></worksheet>`
}

/** Maakt een .xlsx met de gegeven werkbladen (enkel tekst). */
export async function writeXlsx(sheets: SheetSpec[]): Promise<Uint8Array> {
  const zip = new JSZip()
  zip.file('[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`)
  zip.file('_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`)
  zip.file('xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets.map((s, i) => `<sheet name="${esc(s.name.slice(0, 31))}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`)
  zip.file('xl/_rels/workbook.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`)
  // stijl 0 = standaard, 1 = vet met grijze achtergrond (kop), 2 = tekstterugloop
  zip.file('xl/styles.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE2E8F0"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="49" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyNumberFormat="1"/><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf></cellXfs></styleSheet>`)
  sheets.forEach((s, i) => zip.file(`xl/worksheets/sheet${i + 1}.xml`, sheetXml(s)))
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' })
}
