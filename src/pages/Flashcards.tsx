import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { rpc } from '../lib/api'
import { useSections, useSubjects } from '../lib/queries'
import { startAttempt } from '../lib/start'
import type { Selection } from '../lib/types'
import { ErrorBox, PageHeader, Seg, Spinner } from '../components/ui'
import { SavedAttempts } from './TestSetup'

export const SHOW_OPTIONS_KEY = 'ppl-flashcards-opties'

const SELECTIONS: { value: Selection; label: string }[] = [
  { value: 'alle', label: 'Alle vragen' },
  { value: 'nieuw', label: 'Nog niet gezien' },
  { value: 'fout', label: 'Fout beantwoord' },
  { value: 'moeilijk', label: 'Moeilijk voor mij' },
  { value: 'gemarkeerd', label: 'Gemarkeerd' },
]

export default function Flashcards() {
  const nav = useNavigate()
  const subjects = useSubjects()
  const [subjectId, setSubjectId] = useState('')
  const [sectionIds, setSectionIds] = useState<string[]>([])
  const [selection, setSelection] = useState<Selection>('alle')
  const [count, setCount] = useState(20)
  const [showOptions, setShowOptions] = useState(() => localStorage.getItem(SHOW_OPTIONS_KEY) !== 'nee')
  const [error, setError] = useState<unknown>(null)
  const [busy, setBusy] = useState(false)
  const sections = useSections(subjectId || null)

  useEffect(() => setSectionIds([]), [subjectId])
  useEffect(() => localStorage.setItem(SHOW_OPTIONS_KEY, showOptions ? 'ja' : 'nee'), [showOptions])

  const settings = useMemo(() => {
    const p: Record<string, unknown> = { kind: 'flashcards', selection, section_ids: sectionIds }
    if (subjectId) p.subject_id = subjectId
    return p
  }, [subjectId, sectionIds, selection])
  const available = useQuery({ queryKey: ['available', settings], queryFn: () => rpc<number>('count_available', { p: settings }) })
  const n = Math.min(count, available.data ?? count)

  async function start() {
    setBusy(true)
    setError(null)
    try {
      const id = await startAttempt({ kind: 'flashcards', subject_id: subjectId || null, section_ids: sectionIds, selection, count: n })
      nav(`/flashcards/${id}`)
    } catch (e) {
      setError(e)
      setBusy(false)
    }
  }

  return (
    <div className="space-y-4">
      <PageHeader title="Flashcards" />
      <section className="card space-y-4">
        <p className="text-sm muted">
          Bekijk de vraag, denk na en draai de kaart om. Geef daarna eerlijk aan of je het wist. Kaarten die je niet wist, komen later in de sessie terug.
        </p>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="label" htmlFor="fc-vak">Vak</label>
            {subjects.isLoading ? <Spinner /> : (
              <select id="fc-vak" className="input" value={subjectId} onChange={(e) => setSubjectId(e.target.value)}>
                <option value="">Alle vakken</option>
                {subjects.data?.map((s) => <option key={s.id} value={s.id}>{s.code} {s.name}</option>)}
              </select>
            )}
          </div>
          {subjectId && (
            <div>
              <label className="label" htmlFor="fc-deel">Onderdeel</label>
              <select
                id="fc-deel"
                className="input"
                value={sectionIds[0] ?? ''}
                onChange={(e) => setSectionIds(e.target.value ? [e.target.value] : [])}
                disabled={!sections.data?.length}
              >
                <option value="">Alle onderdelen</option>
                {sections.data?.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </div>
          )}
        </div>
        <div>
          <h2 className="mb-2 font-semibold">Selectie</h2>
          <Seg label="Selectie" value={selection} onChange={setSelection} options={SELECTIONS} />
        </div>
        <div>
          <h2 className="mb-2 font-semibold">Aantal kaarten</h2>
          <div className="flex flex-wrap items-center gap-2">
            {[10, 20, 50].map((c) => (
              <button key={c} type="button" className={`btn ${count === c ? 'btn-primary' : ''}`} onClick={() => setCount(c)}>{c}</button>
            ))}
            <span className="text-sm muted">{available.isLoading ? 'tellen…' : `${available.data ?? 0} kaarten beschikbaar`}</span>
          </div>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={showOptions} onChange={(e) => setShowOptions(e.target.checked)} />
          Antwoordmogelijkheden tonen op de voorkant van de kaart
        </label>
        <ErrorBox error={error} />
        <div className="flex justify-end">
          <button className="btn btn-primary" disabled={busy || !available.data} onClick={start}>
            Start met {n} {n === 1 ? 'kaart' : 'kaarten'}
          </button>
        </div>
      </section>
      <SavedAttempts kind="flashcards" />
    </div>
  )
}
