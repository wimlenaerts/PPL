/**
 * Import in de browser: Excel en zip lezen (ook grote bestanden, zonder
 * uploadlimiet van Netlify), vergelijken met de vragenbank en de
 * wijzigingen per vak in één keer naar de database sturen.
 */
import { supabase } from './supabase'
import { rpc } from './api'
import { readImageZip, type ZipImage } from '../../shared/import/imageZip'
import { parseQuestionSheet, type ExcelRow } from '../../shared/import/excelQuestions'
import { readNamedSheet, readXlsx, sheetNames } from '../../shared/import/xlsx'
import { buildOps, planSubject, type Decisions, type DbQuestion, type Plan } from '../../shared/import/plan'
import { fromSnapshot, toPayload, type SnapshotJson } from '../../shared/import/payload'

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>)
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export interface ZipRead { images: Map<string, ZipImage & { sha256: string; bytes: Uint8Array }>; problems: string[] }

export async function readZipFile(file: File): Promise<ZipRead> {
  const { images, problems } = await readImageZip(await file.arrayBuffer())
  const out: ZipRead['images'] = new Map()
  for (const [name, img] of images) {
    const bytes = await img.load()
    out.set(name, { ...img, bytes, sha256: await sha256Hex(bytes) })
  }
  return { images: out, problems }
}

export interface ExcelRead {
  rows: ExcelRow[]
  problems: string[]
  /** vragen in het blad Onvolledig (worden niet geïmporteerd) */
  incomplete: number
}

const SKIP = ['uitleg', 'nakijken', 'afbeeldingen', 'onvolledig', 'vragen']

export async function readExcelFile(file: File): Promise<ExcelRead> {
  const data = new Uint8Array(await file.arrayBuffer())
  const names = await sheetNames(data)
  if (!names.some((n) => n.toLowerCase() === 'vragen')) throw new Error(`${file.name}: het blad "Vragen" ontbreekt.`)
  const sheet = parseQuestionSheet(await readXlsx(data, names.find((n) => n.toLowerCase() === 'vragen')))
  const onv = names.find((n) => n.toLowerCase() === 'onvolledig')
  let incomplete = 0
  if (onv) {
    const t = await readNamedSheet(data, onv)
    incomplete = Math.max(0, (t ?? []).filter((r) => r.some((c) => c.trim() !== '')).length - 1)
  }
  const other = names.filter((n) => !SKIP.includes(n.toLowerCase()))
  const problems = [...sheet.problems]
  if (other.length) problems.push(`Bladen die overgeslagen worden: ${other.join(', ')}.`)
  return { rows: sheet.rows, problems, incomplete }
}

export interface SubjectPlan {
  subjectId: string
  db: DbQuestion[]
  plan: Plan
  counts: Record<string, number>
}

/** Vergelijkt een Excel-bestand met de vragen van het vak. */
export async function planFile(subjectId: string, excel: ExcelRead, zip: ZipRead | null): Promise<SubjectPlan> {
  const snap = await rpc<SnapshotJson>('admin_import_snapshot', { p_subject: subjectId })
  const db = fromSnapshot(snap)
  // bestaande afbeeldingen zonder vingerafdruk: inhoud vergelijken met de zip
  if (zip) {
    for (const q of db) {
      for (const img of q.images) {
        if (img.sha256 || !zip.images.has(img.name)) continue
        const { data } = await supabase.storage.from('question-images').download(img.path)
        if (data) img.sha256 = await sha256Hex(new Uint8Array(await data.arrayBuffer()))
      }
    }
  }
  const plan = await planSubject({
    subjectId, rows: excel.rows, db,
    zip: zip ? [...zip.images.values()].map((i) => ({ name: i.name, sha256: i.sha256 })) : [],
    hasZip: !!zip,
  })
  return { subjectId, db, plan, counts: snap.counts }
}

export interface ApplyResult {
  batch_id: string
  inserted: number
  updated: number
  counts_before: Record<string, number>
  counts_after: Record<string, number>
}

/** Voert de import van één vak uit (alles of niets). */
export async function applyFile(
  sp: SubjectPlan, excel: ExcelRead, zip: ZipRead | null, fileName: string, d: Decisions,
): Promise<ApplyResult | null> {
  const ops = buildOps(sp.plan, excel.rows, sp.db, d)
  if (!ops.length) return null
  const zipSha = new Map([...(zip?.images.values() ?? [])].map((i) => [i.name, i.sha256]))
  const { payload, uploads } = toPayload(sp.subjectId, fileName, ops, sp.db, zipSha, { ...sp.plan.counts, notInExcel: sp.plan.notInExcel, onvolledig: excel.incomplete })
  const done: string[] = []
  try {
    for (const u of uploads) {
      const img = zip?.images.get(u.name)
      if (!img) throw new Error(`Afbeelding ${u.name} ontbreekt in het zip-bestand.`)
      const { error } = await supabase.storage.from('question-images').upload(u.path, img.bytes, { contentType: img.contentType, upsert: false })
      if (error && !/exists|duplicate/i.test(error.message)) throw error
      if (!error) done.push(u.path)
    }
    return await rpc<ApplyResult>('admin_import_apply', { p: payload })
  } catch (e) {
    // niets bewaard in de database: ook de nieuwe afbeeldingen weer weg
    if (done.length) await supabase.storage.from('question-images').remove(done)
    throw e
  }
}
