/**
 * Laag-niveau lezen van een .docx: alinea's (met stijl, vet, tabs,
 * afbeeldingen) en tabellen, in documentvolgorde.
 * Werkt in Node (Netlify Function, tests) en in de browser.
 */
import JSZip from 'jszip'
import { DOMParser } from '@xmldom/xmldom'

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main'
const V = 'urn:schemas-microsoft-com:vml'

// Minimale DOM-typen (xmldom levert geen volledige lib.dom-typen)
interface XNode {
  nodeType: number
  childNodes: ArrayLike<XNode>
  localName?: string | null
  namespaceURI?: string | null
  textContent?: string | null
  getAttributeNS?(ns: string, name: string): string | null
  getAttribute?(name: string): string | null
}

export interface DocImage {
  /** pad binnen het zip-bestand, bv. word/media/abc.png */
  zipPath: string
  contentType: string
  data: Uint8Array
}

export interface DocParagraph {
  type: 'p'
  styleName: string
  headingLevel: number | null
  /** tekst met \t voor tabs en \n voor regeleindes */
  text: string
  /** alle tekst (zonder witruimte) is vet */
  bold: boolean
  /** afbeeldingen (zip-paden) in deze alinea */
  images: string[]
  isList: boolean
}

export interface DocTable {
  type: 'table'
  rows: string[][]
}

export type DocBlock = DocParagraph | DocTable

export interface DocContent {
  blocks: DocBlock[]
  images: Map<string, DocImage>
}

function children(n: XNode): XNode[] {
  const out: XNode[] = []
  for (let i = 0; i < n.childNodes.length; i++) {
    const c = n.childNodes[i]
    if (c.nodeType === 1) out.push(c)
  }
  return out
}

function isW(n: XNode, name: string): boolean {
  return n.namespaceURI === W && n.localName === name
}

function wAttr(n: XNode, name: string): string | null {
  return n.getAttributeNS?.(W, name) ?? n.getAttribute?.(`w:${name}`) ?? null
}

function firstChild(n: XNode, name: string): XNode | undefined {
  return children(n).find((c) => isW(c, name))
}

function isOn(el: XNode | undefined): boolean {
  if (!el) return false
  const v = wAttr(el, 'val')
  return v === null || !['0', 'false', 'off', 'none'].includes(v.toLowerCase())
}

const CONTENT_TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
}

interface StyleInfo {
  name: string
  outline: number | null
  bold: boolean
  basedOn: string | null
}

function parseStyles(xml: string | null): Map<string, StyleInfo> {
  const map = new Map<string, StyleInfo>()
  if (!xml) return map
  const doc = new DOMParser().parseFromString(xml, 'text/xml') as unknown as XNode
  const walk = (n: XNode) => {
    for (const c of children(n)) {
      if (isW(c, 'style')) {
        const id = wAttr(c, 'styleId') ?? ''
        const nameEl = firstChild(c, 'name')
        const pPr = firstChild(c, 'pPr')
        const rPr = firstChild(c, 'rPr')
        const outlineEl = pPr ? firstChild(pPr, 'outlineLvl') : undefined
        const basedEl = firstChild(c, 'basedOn')
        map.set(id, {
          name: (nameEl && wAttr(nameEl, 'val')) || id,
          outline: outlineEl ? Number(wAttr(outlineEl, 'val')) : null,
          bold: rPr ? isOn(firstChild(rPr, 'b')) : false,
          basedOn: basedEl ? wAttr(basedEl, 'val') : null,
        })
      } else {
        walk(c)
      }
    }
  }
  walk(doc)
  return map
}

function headingLevelOf(styleId: string, styles: Map<string, StyleInfo>, pOutline: number | null): number | null {
  let id: string | null = styleId
  for (let depth = 0; id && depth < 5; depth++) {
    const s = styles.get(id)
    const name = (s?.name ?? id).toLowerCase().replace(/\s+/g, ' ').trim()
    const m = /^(?:heading|kop)\s?(\d)$/.exec(name) ?? /^(?:heading|kop)(\d)$/i.exec(id)
    if (m) return Number(m[1])
    if (s?.outline !== null && s?.outline !== undefined && !Number.isNaN(s.outline) && s.outline < 9) return s.outline + 1
    id = s?.basedOn ?? null
  }
  if (pOutline !== null && pOutline < 9) return pOutline + 1
  return null
}

function styleBold(styleId: string, styles: Map<string, StyleInfo>): boolean {
  let id: string | null = styleId
  for (let depth = 0; id && depth < 5; depth++) {
    const s = styles.get(id)
    if (!s) return false
    if (s.bold) return true
    id = s.basedOn
  }
  return false
}

export async function readDocx(input: ArrayBuffer | Uint8Array): Promise<DocContent> {
  let zip: JSZip
  try {
    zip = await JSZip.loadAsync(input)
  } catch {
    throw new Error('Dit is geen geldig .docx-bestand.')
  }
  const docXml = await zip.file('word/document.xml')?.async('string')
  if (!docXml) throw new Error('Dit .docx-bestand bevat geen document.')
  const styles = parseStyles((await zip.file('word/styles.xml')?.async('string')) ?? null)

  // Relaties (rId -> media)
  const rels = new Map<string, string>()
  const relXml = await zip.file('word/_rels/document.xml.rels')?.async('string')
  if (relXml) {
    const rdoc = new DOMParser().parseFromString(relXml, 'text/xml') as unknown as XNode
    const walk = (n: XNode) => {
      for (const c of children(n)) {
        if (c.localName === 'Relationship') {
          const id = c.getAttribute?.('Id')
          const target = c.getAttribute?.('Target')
          const mode = c.getAttribute?.('TargetMode')
          if (id && target && mode !== 'External') {
            rels.set(id, target.startsWith('/') ? target.slice(1) : `word/${target.replace(/^\.\//, '')}`)
          }
        }
        walk(c)
      }
    }
    walk(rdoc)
  }

  const images = new Map<string, DocImage>()
  async function registerImage(rid: string | null): Promise<string | null> {
    if (!rid) return null
    const path = rels.get(rid)
    if (!path) return null
    const ext = path.split('.').pop()?.toLowerCase() ?? ''
    const contentType = CONTENT_TYPES[ext]
    if (!contentType) return null // bv. emf/wmf: niet ondersteund
    if (!images.has(path)) {
      const data = await zip.file(path)?.async('uint8array')
      if (!data) return null
      images.set(path, { zipPath: path, contentType, data })
    }
    return path
  }

  const doc = new DOMParser().parseFromString(docXml, 'text/xml') as unknown as XNode
  const body = children(doc).flatMap((d) => children(d)).find((n) => isW(n, 'body'))
  if (!body) throw new Error('Document heeft geen inhoud.')

  async function paragraph(p: XNode): Promise<DocParagraph> {
    const pPr = firstChild(p, 'pPr')
    const pStyleEl = pPr ? firstChild(pPr, 'pStyle') : undefined
    const styleId = pStyleEl ? (wAttr(pStyleEl, 'val') ?? '') : ''
    const outlineEl = pPr ? firstChild(pPr, 'outlineLvl') : undefined
    const pOutline = outlineEl ? Number(wAttr(outlineEl, 'val')) : null
    const sBold = styleBold(styleId, styles)
    let text = ''
    let anyText = false
    let allBold = true
    const imgs: string[] = []

    async function visit(n: XNode, runBold: boolean | null): Promise<void> {
      for (const c of children(n)) {
        if (c.namespaceURI === W) {
          switch (c.localName) {
            case 'r': {
              const rPr = firstChild(c, 'rPr')
              const bEl = rPr ? firstChild(rPr, 'b') : undefined
              const b = bEl ? isOn(bEl) : sBold
              await visit(c, b)
              break
            }
            case 't': {
              const t = c.textContent ?? ''
              text += t
              if (t.trim()) {
                anyText = true
                if (!runBold) allBold = false
              }
              break
            }
            case 'tab':
              text += '\t'
              break
            case 'br':
            case 'cr':
              if (wAttr(c, 'type') !== 'page') text += '\n'
              break
            case 'noBreakHyphen':
              text += '-'
              break
            case 'delText':
            case 'pPr':
            case 'rPr':
            case 'instrText':
              break
            default:
              await visit(c, runBold)
          }
        } else if (c.namespaceURI === A && c.localName === 'blip') {
          const p2 = await registerImage(c.getAttributeNS?.(R, 'embed') ?? null)
          if (p2) imgs.push(p2)
        } else if (c.namespaceURI === V && c.localName === 'imagedata') {
          const p2 = await registerImage(c.getAttributeNS?.(R, 'id') ?? null)
          if (p2) imgs.push(p2)
        } else {
          await visit(c, runBold)
        }
      }
    }
    await visit(p, null)

    const styleName = styles.get(styleId)?.name ?? styleId
    return {
      type: 'p',
      styleName,
      headingLevel: headingLevelOf(styleId, styles, pOutline),
      text,
      bold: anyText && allBold,
      images: imgs,
      isList: !!(pPr && firstChild(pPr, 'numPr')) || /list/i.test(styleName),
    }
  }

  async function table(t: XNode): Promise<DocTable> {
    const rows: string[][] = []
    for (const tr of children(t).filter((c) => isW(c, 'tr'))) {
      const row: string[] = []
      for (const tc of children(tr).filter((c) => isW(c, 'tc'))) {
        const parts: string[] = []
        for (const p of children(tc).filter((c) => isW(c, 'p'))) parts.push((await paragraph(p)).text)
        row.push(parts.join(' ').replace(/\s+/g, ' ').trim())
      }
      rows.push(row)
    }
    return { type: 'table', rows }
  }

  const blocks: DocBlock[] = []
  async function walkBody(n: XNode): Promise<void> {
    for (const c of children(n)) {
      if (isW(c, 'p')) blocks.push(await paragraph(c))
      else if (isW(c, 'tbl')) blocks.push(await table(c))
      else if (isW(c, 'sdt') || isW(c, 'sdtContent') || isW(c, 'customXml')) await walkBody(c)
    }
  }
  await walkBody(body)
  return { blocks, images }
}
