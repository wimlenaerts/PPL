/** Bouwt minimale .docx-bestanden in het geheugen voor parsertests. */
import JSZip from 'jszip'

export type Para =
  | { h: 1 | 2; text: string }
  | { p: string; bold?: boolean; style?: string }
  | { img: string }
  | { table: string[][] }

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

function run(text: string, bold: boolean): string {
  const parts = text.split('\t')
  const rpr = bold ? '<w:rPr><w:b/></w:rPr>' : ''
  return parts.map((t, i) => `${i ? `<w:r>${rpr}<w:tab/></w:r>` : ''}<w:r>${rpr}<w:t xml:space="preserve">${esc(t)}</w:t></w:r>`).join('')
}

export async function buildDocx(paras: Para[], images: Record<string, Uint8Array> = {}): Promise<Uint8Array> {
  const rels: string[] = []
  let body = ''
  for (const x of paras) {
    if ('h' in x) body += `<w:p><w:pPr><w:pStyle w:val="Heading${x.h}"/></w:pPr>${run(x.text, false)}</w:p>`
    else if ('p' in x) body += `<w:p>${x.style ? `<w:pPr><w:pStyle w:val="${x.style}"/></w:pPr>` : ''}${run(x.p, !!x.bold)}</w:p>`
    else if ('img' in x) {
      const id = `rIdImg${rels.length + 1}`
      rels.push(`<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${x.img}"/>`)
      body += `<w:p><w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:blipFill><a:blip r:embed="${id}"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`
    } else {
      body += `<w:tbl>${x.table.map((r) => `<w:tr>${r.map((c) => `<w:tc><w:p>${run(c, false)}</w:p></w:tc>`).join('')}</w:tr>`).join('')}</w:tbl>`
    }
  }
  const zip = new JSZip()
  zip.file('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="png" ContentType="image/png"/></Types>')
  zip.file('word/document.xml', `<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${body}</w:body></w:document>`)
  zip.file('word/styles.xml', `<?xml version="1.0"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
    <w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/></w:style>
    <w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/></w:style>
    <w:style w:type="paragraph" w:styleId="Kop1"><w:name w:val="Kop 1"/></w:style>
    <w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/></w:style></w:styles>`)
  zip.file('word/_rels/document.xml.rels', `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels.join('')}</Relationships>`)
  for (const [name, data] of Object.entries(images)) zip.file(`word/media/${name}`, data)
  return zip.generateAsync({ type: 'uint8array' })
}

export const PNG_1PX = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAwS2OUAAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0))
