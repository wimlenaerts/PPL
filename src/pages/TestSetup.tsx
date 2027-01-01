import { useEffect, useMemo, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../lib/supabase'
import { formatDate, formatDuration, rpc } from '../lib/api'
import { subjectLabel, useSections, useSubjects } from '../lib/queries'
import { startAttempt } from '../lib/start'
import type { AttemptMode, AttemptRow, ImageFilter, Selection } from '../lib/types'
import { ErrorBox, PageHeader, Seg, Spinner } from '../components/ui'

const SELECTIONS: { value: Selection; label: string }[] = [
  { value: 'alle', label: 'Alle vragen' },
  { value: 'nieuw', label: 'Nog niet gezien' },
  { value: 'fout', label: 'Fout beantwoord' },
  { value: 'gemarkeerd', label: 'Gemarkeerd' },
  { value: 'moeilijk', label: 'Moeilijk voor mij' },
  { value: 'moeilijk_iedereen', label: 'Moeilijk voor iedereen' },
]

export function SavedAttempts({ kind }: { kind: 'test' | 'flashcards' }) {
  const nav = useNavigate()
  const qc = useQueryClient()
  const subjects = useSubjects()
  const saved = useQuery({
    queryKey: ['saved', kind],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('attempts')
        .select('*')
        .eq('status', 'bezig')
        .eq('kind', kind)
        .order('last_active_at', { ascending: false })
      if (error) throw error
      return data as AttemptRow[]
    },
  })
  if (!saved.data?.length) return null
  return (
    <section className="card">
      <h2 className="mb-2 font-semibold">{kind === 'test' ? 'Bewaarde tests' : 'Bewaarde sessies'}</h2>
      <ul className="divide-y divide-slate-100 dark:divide-slate-800">
        {saved.data.map((a) => (
          <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
            <span>
              {subjectLabel(subjects.data, a.subject_id)} · {a.mode === 'examen' ? 'examen' : a.mode === 'oefen' ? 'oefenen' : 'flashcards'} · {a.total} vragen · gestart {formatDate(a.started_at)}
              {a.time_limit_s ? ` · nog ${formatDuration(a.time_limit_s - a.time_used_s)}` : ''}
            </span>
            <span className="flex gap-2">
              <button className="btn btn-sm btn-primary" onClick={() => nav(`/${kind === 'test' ? 'test' : 'flashcards'}/${a.id}`)}>Hervatten</button>
              <button
                className="btn btn-sm"
                onClick={async () => {
                  if (!confirm('Deze onafgewerkte poging verwijderen?')) return
                  await rpc('delete_attempt', { p_attempt: a.id })
                  qc.invalidateQueries({ queryKey: ['saved'] })
                }}
              >
                Verwijderen
              </button>
            </span>
          </li>
        ))}
      </ul>
    </section>
  )
}

export default function TestSetup() {
  const nav = useNavigate()
  const location = useLocation()
  const preset = (location.state ?? {}) as { subject_id?: string; selection?: Selection; mode?: AttemptMode }
  const subjects = useSubjects()
  const [step, setStep] = useState(1)
  const [subjectId, setSubjectId] = useState<string>(preset.subject_id ?? '')
  const [mode, setMode] = useState<AttemptMode>(preset.mode ?? 'oefen')
  const [selection, setSelection] = useState<Selection>(preset.selection ?? 'alle')
  const [images, setImages] = useState<ImageFilter>('alle')
  const [sectionIds, setSectionIds] = useState<string[]>([])
  const [count, setCount] = useState<number>(25)
  const [custom, setCustom] = useState('')
  const [error, setError] = useState<unknown>(null)
  const [busy, setBusy] = useState(false)
  const sections = useSections(subjectId || null)

  useEffect(() => setSectionIds([]), [subjectId])

  const settings = useMemo(
    () => ({ kind: 'test', mode, subject_id: subjectId || null, section_ids: sectionIds, selection, images }),
    [mode, subjectId, sectionIds, selection, images],
  )
  const available = useQuery({
    queryKey: ['available', settings],
    queryFn: () => {
      const p: Record<string, unknown> = { ...settings }
      if (!p.subject_id) delete p.subject_id
      return rpc<number>('count_available', { p })
    },
  })
  const subject = subjects.data?.find((s) => s.id === subjectId)
  const n = Math.min(count, available.data ?? count)

  async function start() {
    setBusy(true)
    setError(null)
    try {
      const id = await startAttempt({ kind: 'test', mode, subject_id: subjectId || null, section_ids: sectionIds, selection, images, count: n })
      nav(`/test/${id}`)
    } catch (e) {
      setError(e)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-4">
      <PageHeader title="Nieuwe test" />
      <ol className="flex gap-2 text-sm" aria-label="Stappen">
        {['Vak en modus', 'Instellingen', 'Starten'].map((t, i) => (
          <li key={t}>
            <button
              className={`rounded-full px-3 py-1 ${step === i + 1 ? 'bg-sky-700 text-white' : 'bg-slate-200 dark:bg-slate-800'}`}
              onClick={() => setStep(i + 1)}
              aria-current={step === i + 1 ? 'step' : undefined}
            >
              {i + 1}. {t}
            </button>
          </li>
        ))}
      </ol>

      {step === 1 && (
        <section className="card space-y-4">
          <div>
            <h2 className="mb-2 font-semibold">Vak</h2>
            {subjects.isLoading ? <Spinner /> : (
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {[{ id: '', code: 0, name: 'Alle vakken' }, ...(subjects.data ?? [])].map((s) => (
                  <button
                    key={s.id || 'alle'}
                    type="button"
                    onClick={() => setSubjectId(s.id)}
                    aria-pressed={subjectId === s.id}
                    className={`rounded-lg border p-3 text-left text-sm ${subjectId === s.id ? 'border-sky-600 bg-sky-50 ring-1 ring-sky-600 dark:bg-sky-950' : 'border-slate-200 hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800'}`}
                  >
                    {s.code ? <span className="mr-1 font-mono muted">{s.code}</span> : null}
                    {s.name}
                  </button>
                ))}
              </div>
            )}
          </div>
          <div>
            <h2 className="mb-2 font-semibold">Modus</h2>
            <div className="grid gap-2 sm:grid-cols-2">
              {([
                ['oefen', 'Oefenmodus', 'Na elk antwoord meteen juist/fout, het juiste antwoord en de uitleg. Geen tijdslimiet.'],
                ['examen', 'Examenmodus', `Met tijdslimiet${subject ? ` (${subject.exam_seconds_per_question} s per vraag)` : ''}, geen feedback tijdens de test. Resultaat pas na indienen.`],
              ] as [AttemptMode, string, string][]).map(([v, t, d]) => (
                <button
                  key={v}
                  type="button"
                  aria-pressed={mode === v}
                  onClick={() => setMode(v)}
                  className={`rounded-lg border p-3 text-left ${mode === v ? 'border-sky-600 bg-sky-50 ring-1 ring-sky-600 dark:bg-sky-950' : 'border-slate-200 hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800'}`}
                >
                  <div className="font-medium">{t}</div>
                  <div className="text-sm muted">{d}</div>
                </button>
              ))}
            </div>
          </div>
          <div className="flex justify-end"><button className="btn btn-primary" onClick={() => setStep(2)}>Volgende</button></div>
        </section>
      )}

      {step === 2 && (
        <section className="card space-y-4">
          <div>
            <h2 className="mb-2 font-semibold">Selectie</h2>
            <Seg label="Selectie" value={selection} onChange={setSelection} options={SELECTIONS} />
          </div>
          <div>
            <h2 className="mb-2 font-semibold">Afbeeldingen</h2>
            <Seg<ImageFilter> label="Afbeeldingen" value={images} onChange={setImages} options={[{ value: 'alle', label: 'Met en zonder' }, { value: 'met', label: 'Enkel met afbeelding' }, { value: 'zonder', label: 'Zonder afbeelding' }]} />
          </div>
          {subjectId && (
            <div>
              <h2 className="mb-2 font-semibold">Onderdelen</h2>
              {sections.data?.length ? (
                <div className="space-y-1">
                  <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={sectionIds.length === 0} onChange={() => setSectionIds([])} /> Alle onderdelen
                  </label>
                  {sections.data.map((s) => (
                    <label key={s.id} className="flex items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        checked={sectionIds.includes(s.id)}
                        onChange={(e) => setSectionIds(e.target.checked ? [...sectionIds, s.id] : sectionIds.filter((x) => x !== s.id))}
                      />
                      {s.name}
                    </label>
                  ))}
                </div>
              ) : <p className="text-sm muted">Dit vak heeft (nog) geen onderdelen.</p>}
            </div>
          )}
          <div>
            <h2 className="mb-2 font-semibold">Aantal vragen</h2>
            <div className="flex flex-wrap items-center gap-2">
              {[10, 25, 50].map((c) => (
                <button key={c} type="button" className={`btn ${count === c && !custom ? 'btn-primary' : ''}`} onClick={() => { setCount(c); setCustom('') }}>{c}</button>
              ))}
              <input
                className="input w-28"
                type="number"
                min={1}
                max={500}
                placeholder="eigen"
                value={custom}
                onChange={(e) => { setCustom(e.target.value); const v = parseInt(e.target.value, 10); if (v > 0) setCount(Math.min(v, 500)) }}
                aria-label="Eigen aantal"
              />
              <span className="text-sm muted">
                {available.isLoading ? 'tellen…' : `${available.data ?? 0} vragen beschikbaar`}
              </span>
            </div>
          </div>
          <div className="flex justify-between">
            <button className="btn" onClick={() => setStep(1)}>Vorige</button>
            <button className="btn btn-primary" onClick={() => setStep(3)}>Volgende</button>
          </div>
        </section>
      )}

      {step === 3 && (
        <section className="card space-y-3">
          <h2 className="font-semibold">Samenvatting</h2>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
            <dt className="muted">Vak</dt><dd>{subjectLabel(subjects.data, subjectId)}</dd>
            <dt className="muted">Modus</dt><dd>{mode === 'oefen' ? 'Oefenmodus' : 'Examenmodus'}</dd>
            <dt className="muted">Selectie</dt><dd>{SELECTIONS.find((s) => s.value === selection)?.label}</dd>
            <dt className="muted">Onderdelen</dt><dd>{sectionIds.length ? sections.data?.filter((s) => sectionIds.includes(s.id)).map((s) => s.name).join(', ') : 'alle'}</dd>
            <dt className="muted">Vragen</dt><dd>{n} {available.data !== undefined && count > available.data ? `(slechts ${available.data} beschikbaar)` : ''}</dd>
            {mode === 'examen' && subject && <><dt className="muted">Tijd</dt><dd>{formatDuration(n * subject.exam_seconds_per_question)}</dd></>}
            {mode === 'examen' && <><dt className="muted">Geslaagd vanaf</dt><dd>{subject?.pass_mark ?? 75}%</dd></>}
          </dl>
          <ErrorBox error={error} />
          <div className="flex justify-between">
            <button className="btn" onClick={() => setStep(2)}>Vorige</button>
            <button className="btn btn-primary" disabled={busy || !available.data} onClick={start}>Test starten</button>
          </div>
        </section>
      )}

      <SavedAttempts kind="test" />
    </div>
  )
}
