import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../../lib/supabase'
import { errorMessage, rpc } from '../../lib/api'
import { useSections, useSubjects } from '../../lib/queries'
import type { QuestionStatus } from '../../lib/types'
import { Empty, ErrorBox, PlainText, Spinner } from '../../components/ui'
import QuestionEditor, { editableProblems, type EditableQuestion } from '../../components/QuestionEditor'
import QuestionImages from '../../components/QuestionImages'
import { codePrefixWarning } from '../../../shared/import/codes'

const PAGE = 25
const STATUS_LABEL: Record<QuestionStatus, string> = { actief: 'actief', onvolledig: 'onvolledig', inactief: 'inactief' }
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']

interface AdminQuestion {
  id: string; subject_id: string; section_id: string | null; topic: string | null; text: string
  status: QuestionStatus; answer_confirmed: boolean
  options: { id: string; text: string }[]; correct_option_id: string | null; explanation: string | null
  images: { id: string; path: string }[]
  question_code: string | null; source: string | null; source_detail: string | null
  fixed_order: boolean; added_on: string | null; match_key: string | null; extra_explanation: string | null
}

interface Meta { question_code: string; source: string; source_detail: string; fixed_order: boolean; added_on: string; extra_explanation: string }
const EMPTY_META: Meta = { question_code: '', source: '', source_detail: '', fixed_order: false, added_on: '', extra_explanation: '' }
const CODE_RE = /^[A-Z0-9][A-Z0-9._-]{0,39}$/

/** Extra gegevens van een vraag: vraagcode, bron, volgorde, datum en extra uitleg. */
function MetaFields({ value, onChange, matchKey }: { value: Meta; onChange: (m: Meta) => void; matchKey: string | null }) {
  const upd = (patch: Partial<Meta>) => onChange({ ...value, ...patch })
  return (
    <fieldset className="space-y-3 rounded-lg border border-slate-200 p-3 dark:border-slate-700">
      <legend className="px-1 text-sm font-semibold">Extra gegevens</legend>
      <div className="grid gap-3 sm:grid-cols-3">
        <div>
          <label className="label" htmlFor="qe-code">Vraagcode</label>
          <input id="qe-code" className="input font-mono" maxLength={40} placeholder="bv. MET-012" value={value.question_code}
            onChange={(e) => upd({ question_code: e.target.value.toUpperCase() })} aria-describedby="qe-code-help" />
          <p id="qe-code-help" className="mt-1 text-xs muted">Vaste code, uniek per vak. Niet meer wijzigen als ze in je Excel staat.</p>
        </div>
        <div>
          <label className="label" htmlFor="qe-bron">Bron</label>
          <input id="qe-bron" className="input" maxLength={100} placeholder="bv. Proefexamen" value={value.source} onChange={(e) => upd({ source: e.target.value })} />
        </div>
        <div>
          <label className="label" htmlFor="qe-toegevoegd">Toegevoegd op</label>
          <input id="qe-toegevoegd" className="input" type="date" value={value.added_on} onChange={(e) => upd({ added_on: e.target.value })} />
        </div>
      </div>
      <div>
        <label className="label" htmlFor="qe-brondetail">Bron (detail)</label>
        <input id="qe-brondetail" className="input" maxLength={300} placeholder="bv. school, maand en vraagnummer" value={value.source_detail} onChange={(e) => upd({ source_detail: e.target.value })} />
      </div>
      <div>
        <label className="label" htmlFor="qe-extra">Extra uitleg</label>
        <textarea id="qe-extra" className="input min-h-28" maxLength={10000} value={value.extra_explanation} onChange={(e) => upd({ extra_explanation: e.target.value })} />
        <p className="mt-1 text-xs muted">Verdieping na het antwoorden. Meerdere alinea's mogen. Een zin die met "Let op:" begint, valt op.</p>
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={value.fixed_order} onChange={(e) => upd({ fixed_order: e.target.checked })} />
        Vaste volgorde: de antwoorden niet door elkaar zetten (bv. bij "Idem als A")
      </label>
      {matchKey && <p className="text-xs muted">match_sleutel: <span className="font-mono">{matchKey}</span> (automatisch berekend)</p>}
    </fieldset>
  )
}

/** Vraag bewerken of nieuw aanmaken (id = null). */
export function QuestionEdit({ id, defaultSubject, onClose }: { id: string | null; defaultSubject?: string; onClose: (savedId?: string) => void }) {
  const qc = useQueryClient()
  const subjects = useSubjects(true)
  const [qid, setQid] = useState(id)
  const [subjectId, setSubjectId] = useState(defaultSubject ?? '')
  const [sectionId, setSectionId] = useState('')
  const [status, setStatus] = useState<QuestionStatus>('actief')
  const [edit, setEdit] = useState<EditableQuestion>({ text: '', options: ['', '', '', ''], correct_index: null, answer_confirmed: true, explanation: null, topic: null })
  const [optionIds, setOptionIds] = useState<(string | null)[]>([])
  const [images, setImages] = useState<{ id: string; path: string }[]>([])
  const [meta, setMeta] = useState<Meta>(EMPTY_META)
  const [matchKey, setMatchKey] = useState<string | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const sections = useSections(subjectId || null)

  async function load(questionId: string) {
    try {
      const q = await rpc<AdminQuestion>('admin_get_question', { p_question: questionId })
      setSubjectId(q.subject_id)
      setSectionId(q.section_id ?? '')
      setStatus(q.status)
      setOptionIds(q.options.map((o) => o.id))
      setImages(q.images)
      setMeta({
        question_code: q.question_code ?? '', source: q.source ?? '', source_detail: q.source_detail ?? '',
        fixed_order: q.fixed_order, added_on: q.added_on?.slice(0, 10) ?? '', extra_explanation: q.extra_explanation ?? '',
      })
      setMatchKey(q.match_key)
      setEdit({
        text: q.text, options: q.options.map((o) => o.text),
        correct_index: q.correct_option_id ? q.options.findIndex((o) => o.id === q.correct_option_id) : null,
        answer_confirmed: q.answer_confirmed, explanation: q.explanation, topic: q.topic,
      })
    } catch (e) {
      setError(e)
    }
  }
  useEffect(() => { if (id) load(id) }, [id])

  // De editor kent geen optie-ids. Zolang het aantal gelijk blijft, koppelen we op positie
  // (tekst aangepast). Bij toevoegen of verwijderen koppelen we op ongewijzigde tekst, zodat
  // bestaande opties (en de antwoorden die ernaar verwijzen) behouden blijven.
  function onEdit(v: EditableQuestion) {
    if (v.options.length !== edit.options.length) {
      const used = new Set<number>()
      setOptionIds(v.options.map((t) => {
        const j = edit.options.findIndex((o, k) => o === t && !used.has(k) && optionIds[k])
        if (j < 0) return null
        used.add(j)
        return optionIds[j]
      }))
    }
    setEdit(v)
  }

  async function save() {
    const problems = editableProblems(edit)
    if (!subjectId) problems.push('kies een vak')
    const code = meta.question_code.trim()
    if (code && !CODE_RE.test(code)) problems.push('vraagcode: enkel letters, cijfers, punt, - en _ (max. 40 tekens)')
    if (problems.length) return setError(problems.join(', '))
    const subj = subjects.data?.find((s) => s.id === subjectId)
    const warn = codePrefixWarning(code, subj?.code, subj?.name)
    if (warn && !confirm(`${warn}\n\nToch opslaan?`)) return
    setBusy(true)
    setError(null)
    setMsg(null)
    try {
      const savedId = await rpc<string>('admin_save_question', {
        p: {
          id: qid, subject_id: subjectId, section_id: sectionId || null, topic: edit.topic, text: edit.text, status,
          answer_confirmed: edit.answer_confirmed, explanation: edit.explanation, correct_index: edit.correct_index,
          options: edit.options.map((t, i) => ({ id: optionIds[i] ?? null, text: t })),
          question_code: code, source: meta.source, source_detail: meta.source_detail,
          fixed_order: meta.fixed_order, added_on: meta.added_on, extra_explanation: meta.extra_explanation,
        },
      })
      qc.invalidateQueries({ queryKey: ['admin-questions'] })
      setQid(savedId)
      await load(savedId)
      setMsg('Bewaard.')
    } catch (e) {
      setError(e)
    } finally {
      setBusy(false)
    }
  }

  async function addImage(file: File) {
    if (!qid) return
    if (!IMAGE_TYPES.includes(file.type)) return setError('Enkel PNG, JPEG, GIF of WebP.')
    if (file.size > 10 * 1024 * 1024) return setError('Afbeelding is groter dan 10 MB.')
    const ext = file.type.split('/')[1].replace('jpeg', 'jpg')
    const path = `${qid}/${crypto.randomUUID()}.${ext}`
    const up = await supabase.storage.from('question-images').upload(path, file, { contentType: file.type })
    if (up.error) return setError(up.error)
    const ins = await supabase.from('question_images').insert({ question_id: qid, storage_path: path, sort_order: images.length })
    if (ins.error) {
      await supabase.storage.from('question-images').remove([path])
      return setError(ins.error)
    }
    load(qid)
  }
  async function removeImage(img: { id: string; path: string }) {
    if (!qid || !confirm('Afbeelding verwijderen?')) return
    const del = await supabase.from('question_images').delete().eq('id', img.id)
    if (del.error) return setError(del.error)
    // een gedeelde afbeelding (bv. een kaart bij meerdere vragen) heeft per vraag een eigen bestand
    await supabase.storage.from('question-images').remove([img.path])
    load(qid)
  }

  return (
    <section className="card space-y-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-semibold">{qid ? 'Vraag bewerken' : 'Nieuwe vraag'}</h2>
        <button className="btn btn-sm" onClick={() => onClose(qid ?? undefined)}>Sluiten</button>
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <div>
          <label className="label" htmlFor="qe-vak">Vak</label>
          <select id="qe-vak" className="input" value={subjectId} onChange={(e) => { setSubjectId(e.target.value); setSectionId('') }}>
            <option value="">Kies…</option>
            {subjects.data?.map((s) => <option key={s.id} value={s.id}>{s.code} {s.name}</option>)}
          </select>
        </div>
        <div>
          <label className="label" htmlFor="qe-deel">Onderdeel</label>
          <select id="qe-deel" className="input" value={sectionId} onChange={(e) => setSectionId(e.target.value)} disabled={!subjectId}>
            <option value="">Geen</option>
            {sections.data?.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </div>
        <div>
          <label className="label" htmlFor="qe-status">Status</label>
          <select id="qe-status" className="input" value={status} onChange={(e) => setStatus(e.target.value as QuestionStatus)}>
            <option value="actief">Actief (zichtbaar voor gebruikers)</option>
            <option value="onvolledig">Onvolledig (verborgen)</option>
            <option value="inactief">Inactief (verborgen)</option>
          </select>
        </div>
      </div>
      <QuestionEditor value={edit} onChange={onEdit} />
      <MetaFields value={meta} onChange={setMeta} matchKey={matchKey} />
      <div className="space-y-2">
        <span className="label">Afbeeldingen</span>
        {!qid ? <p className="text-sm muted">Bewaar de vraag eerst om afbeeldingen toe te voegen.</p> : (
          <>
            <QuestionImages paths={images.map((i) => i.path)} />
            <div className="flex flex-wrap gap-2">
              {images.map((img, i) => <button key={img.id} className="btn btn-sm" onClick={() => removeImage(img)}>Afbeelding {i + 1} verwijderen</button>)}
              <label className="btn btn-sm cursor-pointer">
                + Afbeelding
                <input type="file" accept={IMAGE_TYPES.join(',')} className="sr-only" onChange={(e) => { const f = e.target.files?.[0]; if (f) addImage(f); e.target.value = '' }} />
              </label>
            </div>
          </>
        )}
      </div>
      <ErrorBox error={error} />
      {msg && <p className="text-sm text-emerald-700 dark:text-emerald-400" role="status">{msg}</p>}
      <div className="flex justify-end"><button className="btn btn-primary" disabled={busy} onClick={save}>Bewaren</button></div>
    </section>
  )
}

export default function AdminQuestions() {
  const subjects = useSubjects(true)
  const [subjectId, setSubjectId] = useState('')
  const [status, setStatus] = useState<'' | QuestionStatus>('')
  const [input, setInput] = useState('')
  const [q, setQ] = useState('')
  const [page, setPage] = useState(0)
  const [editing, setEditing] = useState<string | null | undefined>(undefined)
  const [exporting, setExporting] = useState(false)
  const [error, setError] = useState<unknown>(null)

  useEffect(() => {
    const t = setTimeout(() => { setQ(input.trim()); setPage(0) }, 300)
    return () => clearTimeout(t)
  }, [input])

  const list = useQuery({
    queryKey: ['admin-questions', subjectId, status, q, page],
    placeholderData: (prev) => prev,
    queryFn: async () => {
      let query = supabase
        .from('questions')
        .select('id, text, status, subject_id, answer_confirmed, created_at, question_code, topic', { count: 'exact' })
        .order('created_at', { ascending: false })
        .order('id')
        .range(page * PAGE, page * PAGE + PAGE - 1)
      if (subjectId) query = query.eq('subject_id', subjectId)
      if (status) query = query.eq('status', status)
      if (q) {
        const like = `%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`
        query = /[,()"]/.test(q) ? query.ilike('text', like) : query.or(`text.ilike.${like},question_code.ilike.${like}`)
      }
      const { data, error, count } = await query
      if (error) throw error
      return { rows: data as { id: string; text: string; status: QuestionStatus; subject_id: string; answer_confirmed: boolean; question_code: string | null; topic: string | null }[], count: count ?? 0 }
    },
  })
  const pages = Math.max(1, Math.ceil((list.data?.count ?? 0) / PAGE))

  async function exportAll() {
    setExporting(true)
    setError(null)
    try {
      const data = await rpc<unknown>('admin_export')
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
      const a = document.createElement('a')
      a.href = URL.createObjectURL(blob)
      a.download = `vragenbank-${new Date().toISOString().slice(0, 10)}.json`
      a.click()
      URL.revokeObjectURL(a.href)
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setExporting(false)
    }
  }

  if (editing !== undefined) {
    return <QuestionEdit id={editing} defaultSubject={subjectId || undefined} onClose={() => setEditing(undefined)} />
  }

  return (
    <div className="space-y-3">
      <section className="card space-y-3">
        <div className="grid gap-3 sm:grid-cols-3">
          <div>
            <label className="label" htmlFor="aq-vak">Vak</label>
            <select id="aq-vak" className="input" value={subjectId} onChange={(e) => { setSubjectId(e.target.value); setPage(0) }}>
              <option value="">Alle vakken</option>
              {subjects.data?.map((s) => <option key={s.id} value={s.id}>{s.code} {s.name}</option>)}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="aq-status">Status</label>
            <select id="aq-status" className="input" value={status} onChange={(e) => { setStatus(e.target.value as typeof status); setPage(0) }}>
              <option value="">Alle</option><option value="actief">Actief</option><option value="onvolledig">Onvolledig</option><option value="inactief">Inactief</option>
            </select>
          </div>
          <div>
            <label className="label" htmlFor="aq-zoek">Zoeken in vraagtekst of vraagcode</label>
            <input id="aq-zoek" className="input" type="search" maxLength={200} value={input} onChange={(e) => setInput(e.target.value)} />
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm muted">{list.data?.count ?? 0} vragen</span>
          <button className="btn btn-sm btn-primary ml-auto" onClick={() => setEditing(null)}>+ Nieuwe vraag</button>
          <button className="btn btn-sm" disabled={exporting} onClick={exportAll}>{exporting ? 'Exporteren…' : 'Volledige bank exporteren (JSON)'}</button>
        </div>
        <ErrorBox error={error ?? list.error} />
      </section>
      {list.isLoading ? <Spinner /> : !list.data?.rows.length ? <Empty>Geen vragen gevonden.</Empty> : (
        <ul className="space-y-2">
          {list.data.rows.map((r) => (
            <li key={r.id} className="card flex items-start gap-3">
              <div className="min-w-0 flex-1">
                <PlainText text={r.text} className="line-clamp-2" />
                <div className="mt-1 flex flex-wrap gap-2 text-xs">
                  <span className="muted">{subjects.data?.find((s) => s.id === r.subject_id)?.name ?? 'onbekend vak'}</span>
                  {r.question_code && <span className="chip chip-neutral font-mono">{r.question_code}</span>}
                  {r.topic && <span className="muted"><PlainText text={r.topic} /></span>}
                  <span className={`chip ${r.status === 'actief' ? 'chip-ok' : r.status === 'onvolledig' ? 'chip-warn' : 'chip-neutral'}`}>{STATUS_LABEL[r.status]}</span>
                  {!r.answer_confirmed && <span className="chip chip-warn">niet bevestigd</span>}
                </div>
              </div>
              <button className="btn btn-sm shrink-0" onClick={() => setEditing(r.id)}>Bewerken</button>
            </li>
          ))}
        </ul>
      )}
      {pages > 1 && (
        <div className="flex items-center justify-between text-sm">
          <button className="btn btn-sm" disabled={page === 0} onClick={() => setPage(page - 1)}>← Vorige</button>
          <span className="muted">Pagina {page + 1} van {pages}</span>
          <button className="btn btn-sm" disabled={page + 1 >= pages} onClick={() => setPage(page + 1)}>Volgende →</button>
        </div>
      )}
    </div>
  )
}
