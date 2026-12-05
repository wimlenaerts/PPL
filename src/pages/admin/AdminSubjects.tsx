import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { supabase } from '../../lib/supabase'
import { errorMessage } from '../../lib/api'
import { useSections, useSubjects } from '../../lib/queries'
import type { Subject } from '../../lib/types'
import { ErrorBox, Spinner } from '../../components/ui'

function Sections({ subject }: { subject: Subject }) {
  const qc = useQueryClient()
  const sections = useSections(subject.id)
  const [name, setName] = useState('')
  const [msg, setMsg] = useState<string | null>(null)
  const refresh = () => qc.invalidateQueries({ queryKey: ['sections', subject.id] })

  async function add() {
    const n = name.trim()
    if (!n) return
    const { error } = await supabase.from('sections').insert({ subject_id: subject.id, name: n.slice(0, 200), sort_order: (sections.data?.length ?? 0) + 1 })
    if (error) return setMsg(errorMessage(error))
    setName('')
    setMsg(null)
    refresh()
  }
  async function rename(id: string, current: string) {
    const n = prompt('Nieuwe naam voor dit onderdeel:', current)?.trim()
    if (!n || n === current) return
    const { error } = await supabase.from('sections').update({ name: n.slice(0, 200) }).eq('id', id)
    if (error) return setMsg(errorMessage(error))
    refresh()
  }
  async function remove(id: string) {
    if (!confirm('Onderdeel verwijderen? De vragen blijven bestaan, maar horen dan bij geen onderdeel meer.')) return
    const { error } = await supabase.from('sections').delete().eq('id', id)
    if (error) return setMsg(errorMessage(error))
    refresh()
  }

  return (
    <div className="space-y-2 border-t border-slate-100 pt-3 dark:border-slate-800">
      <h3 className="text-sm font-semibold">Onderdelen</h3>
      {sections.isLoading ? <Spinner /> : (
        <ul className="space-y-1 text-sm">
          {sections.data?.map((s) => (
            <li key={s.id} className="flex items-center gap-2">
              <span className="flex-1">{s.name}</span>
              <button className="btn btn-sm" onClick={() => rename(s.id, s.name)}>Hernoemen</button>
              <button className="btn btn-sm" onClick={() => remove(s.id)}>Verwijderen</button>
            </li>
          ))}
          {!sections.data?.length && <li className="muted">Nog geen onderdelen.</li>}
        </ul>
      )}
      <div className="flex gap-2">
        <input className="input" placeholder="Nieuw onderdeel" maxLength={200} value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} aria-label="Naam nieuw onderdeel" />
        <button className="btn" onClick={add}>Toevoegen</button>
      </div>
      {msg && <p className="text-sm text-red-700 dark:text-red-400">{msg}</p>}
    </div>
  )
}

function SubjectCard({ subject }: { subject: Subject }) {
  const qc = useQueryClient()
  const [v, setV] = useState(subject)
  const [open, setOpen] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)
  const dirty = JSON.stringify(v) !== JSON.stringify(subject)

  async function save() {
    const { error } = await supabase.from('subjects').update({
      code: v.code, name: v.name.trim(), pass_mark: v.pass_mark,
      exam_seconds_per_question: v.exam_seconds_per_question, sort_order: v.sort_order, active: v.active,
    }).eq('id', subject.id)
    if (error) return setMsg(errorMessage(error))
    setMsg('Bewaard.')
    qc.invalidateQueries({ queryKey: ['subjects'] })
  }
  async function remove() {
    if (!confirm(`Vak ${subject.code} ${subject.name} verwijderen? Dit kan enkel als er geen vragen meer in zitten. Zet het anders op inactief.`)) return
    const { error } = await supabase.from('subjects').delete().eq('id', subject.id)
    if (error) return setMsg(/foreign key|violates/i.test(error.message) ? 'Dit vak bevat nog vragen. Zet het op inactief in plaats van te verwijderen.' : errorMessage(error))
    qc.invalidateQueries({ queryKey: ['subjects'] })
  }
  const num = (k: keyof Subject) => (e: React.ChangeEvent<HTMLInputElement>) => setV({ ...v, [k]: parseInt(e.target.value, 10) || 0 })

  return (
    <section className="card space-y-3">
      <div className="grid gap-3 sm:grid-cols-[6rem_1fr]">
        <div><label className="label" htmlFor={`c-${subject.id}`}>Code</label><input id={`c-${subject.id}`} className="input" type="number" min={1} max={999} value={v.code} onChange={num('code')} /></div>
        <div><label className="label" htmlFor={`n-${subject.id}`}>Naam</label><input id={`n-${subject.id}`} className="input" maxLength={120} value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} /></div>
      </div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div><label className="label" htmlFor={`p-${subject.id}`}>Slaaggrens (%)</label><input id={`p-${subject.id}`} className="input" type="number" min={1} max={100} value={v.pass_mark} onChange={num('pass_mark')} /></div>
        <div><label className="label" htmlFor={`s-${subject.id}`}>Sec. per vraag (examen)</label><input id={`s-${subject.id}`} className="input" type="number" min={10} max={600} value={v.exam_seconds_per_question} onChange={num('exam_seconds_per_question')} /></div>
        <div><label className="label" htmlFor={`o-${subject.id}`}>Volgorde</label><input id={`o-${subject.id}`} className="input" type="number" value={v.sort_order} onChange={num('sort_order')} /></div>
        <label className="flex items-end gap-2 pb-2 text-sm"><input type="checkbox" checked={v.active} onChange={(e) => setV({ ...v, active: e.target.checked })} /> Actief</label>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button className="btn btn-primary btn-sm" disabled={!dirty} onClick={save}>Bewaren</button>
        <button className="btn btn-sm" onClick={() => setOpen(!open)} aria-expanded={open}>{open ? 'Onderdelen verbergen' : 'Onderdelen beheren'}</button>
        <button className="btn btn-sm btn-danger ml-auto" onClick={remove}>Verwijderen</button>
      </div>
      {msg && <p className="text-sm muted" role="status">{msg}</p>}
      {open && <Sections subject={subject} />}
    </section>
  )
}

export default function AdminSubjects() {
  const qc = useQueryClient()
  const subjects = useSubjects(true)
  const [error, setError] = useState<unknown>(null)

  async function add() {
    const code = parseInt(prompt('Code van het nieuwe vak (bv. 100):') ?? '', 10)
    if (!code) return
    const name = prompt('Naam van het vak:')?.trim()
    if (!name) return
    const { error } = await supabase.from('subjects').insert({ code, name: name.slice(0, 120), sort_order: code })
    if (error) return setError(error)
    qc.invalidateQueries({ queryKey: ['subjects'] })
  }

  if (subjects.isLoading) return <Spinner />
  return (
    <div className="space-y-3">
      <div className="flex justify-end"><button className="btn btn-primary" onClick={add}>+ Vak toevoegen</button></div>
      <ErrorBox error={error ?? subjects.error} />
      <div className="grid gap-3 lg:grid-cols-2">
        {subjects.data?.map((s) => <SubjectCard key={s.id} subject={s} />)}
      </div>
    </div>
  )
}
