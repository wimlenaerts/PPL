/**
 * Van plan naar de lijst wijzigingen voor admin_import_apply, en van het
 * antwoord van admin_import_snapshot naar DbQuestion. Gedeeld door de
 * browser en de tests.
 */
import type { DbQuestion, ImportOp, OpImage } from './plan'
import { emptyMeta } from './excelQuestions'

export interface SnapshotJson {
  counts: Record<string, number>
  questions: (Omit<DbQuestion, 'images' | 'meta'> & {
    extra_locked?: boolean
    meta: DbQuestion['meta']
    images: { name: string; path: string; sha256: string | null }[]
  })[]
  last_batch: { id: string; file_name: string; committed_at: string } | null
}

export function fromSnapshot(s: SnapshotJson): DbQuestion[] {
  return s.questions.map((q) => ({
    ...q,
    meta: { ...emptyMeta(), ...q.meta, fixed_order: q.meta.fixed_order ?? false },
    extra_locked: !!q.extra_locked,
    images: q.images ?? [],
  }))
}

/** Afbeelding die nog naar de opslag moet. */
export interface UploadNeed { qid: string; name: string; path: string }

export interface ApplyPayload {
  subject_id: string
  file_name: string
  summary: Record<string, unknown>
  ops: Record<string, unknown>[]
}

/**
 * Kent id's toe aan nieuwe vragen en opslagpaden aan afbeeldingen.
 * `uuid` en `sha` worden doorgegeven zodat de tests voorspelbaar blijven.
 */
export function toPayload(
  subjectId: string,
  fileName: string,
  ops: ImportOp[],
  db: DbQuestion[],
  zipSha: Map<string, string>,
  summary: Record<string, unknown>,
  uuid: () => string = () => globalThis.crypto.randomUUID(),
): { payload: ApplyPayload; uploads: UploadNeed[] } {
  const uploads: UploadNeed[] = []
  const byId = new Map(db.map((q) => [q.id, q]))
  const imgs = (qid: string, list: OpImage[]) =>
    list.map((i) => {
      if (i.from === 'db') {
        const cur = byId.get(qid)?.images.find((x) => x.path === i.path)
        return { storage_path: i.path, file_name: i.name, sha256: cur?.sha256 ?? zipSha.get(i.name) ?? null }
      }
      const sha = zipSha.get(i.name) ?? ''
      const taken = new Set((byId.get(qid)?.images ?? []).map((x) => x.path))
      let path = `${qid}/${i.name}`
      if (taken.has(path)) path = `${qid}/${sha.slice(0, 8)}-${i.name}`.slice(0, 137)
      uploads.push({ qid, name: i.name, path })
      return { storage_path: path, file_name: i.name, sha256: sha || null }
    })
  const out = ops.map((o) => {
    if (o.op === 'insert') {
      const id = uuid()
      return { ...o, id, images: imgs(id, o.images) }
    }
    const { images, ...rest } = o
    return images ? { ...rest, images: imgs(o.id, images) } : rest
  })
  return { payload: { subject_id: subjectId, file_name: fileName, summary, ops: out }, uploads }
}
