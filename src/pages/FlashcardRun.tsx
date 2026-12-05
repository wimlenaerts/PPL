import { useCallback, useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { rpc } from '../lib/api'
import { startAttempt } from '../lib/start'
import type { AttemptDetail } from '../lib/types'
import { ErrorBox, PlainText, Seg, Spinner } from '../components/ui'
import QuestionImages from '../components/QuestionImages'
import QuestionTools from '../components/QuestionTools'
import { SHOW_OPTIONS_KEY } from './Flashcards'

const LETTERS = ['A', 'B', 'C', 'D', 'E']

interface Reveal {
  correct_option_id: string | null
  explanation: string | null
}

function Finished({ attempt }: { attempt: AttemptDetail }) {
  const nav = useNavigate()
  const [error, setError] = useState<unknown>(null)
  const [filter, setFilter] = useState<'alle' | 'niet'>('alle')
  const unknown = attempt.questions.filter((q) => q.is_correct === false)
  const shown = filter === 'niet' ? unknown : attempt.questions

  async function again() {
    try {
      const id = await startAttempt({ kind: 'flashcards', count: unknown.length, question_ids: unknown.map((q) => q.question_id) })
      nav(`/flashcards/${id}`)
    } catch (e) {
      setError(e)
    }
  }

  return (
    <div className="space-y-4">
      <section className="card">
        <h1 className="text-xl font-semibold">Sessie afgerond</h1>
        <p className="text-sm muted">{attempt.subject_name ?? 'Alle vakken'}</p>
        <dl className="mt-4 grid grid-cols-3 gap-3 text-sm">
          <div><dt className="muted">Kaarten</dt><dd className="text-lg font-semibold">{attempt.total}</dd></div>
          <div><dt className="muted">Meteen gekend</dt><dd className="text-lg font-semibold">{attempt.correct}</dd></div>
          <div><dt className="muted">Eerst niet gekend</dt><dd className="text-lg font-semibold">{unknown.length}</dd></div>
        </dl>
        <ErrorBox error={error} />
        <div className="mt-4 flex flex-wrap gap-2">
          {unknown.length > 0 && <button className="btn btn-primary" onClick={again}>Niet-gekende kaarten herhalen</button>}
          <Link className="btn" to="/flashcards">Nieuwe sessie</Link>
        </div>
      </section>
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold">Overzicht</h2>
          <Seg value={filter} onChange={setFilter} label="Filter" options={[{ value: 'alle', label: `Alle (${attempt.questions.length})` }, { value: 'niet', label: `Niet gekend (${unknown.length})` }]} />
        </div>
        {shown.map((q) => (
          <article key={q.question_id} className="card space-y-2 text-sm">
            <div>{q.is_correct ? <span className="chip chip-ok">meteen gekend</span> : <span className="chip chip-bad">eerst niet gekend</span>}</div>
            <p className="text-base"><PlainText text={q.text} /></p>
            <p className="rounded-md bg-emerald-50 px-2 py-1 font-medium text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200">
              <PlainText text={q.options.find((o) => o.id === q.correct_option_id)?.text} />
            </p>
            {q.explanation && <p className="muted"><PlainText text={q.explanation} /></p>}
          </article>
        ))}
      </section>
    </div>
  )
}

export default function FlashcardRun() {
  const { id = '' } = useParams()
  const qc = useQueryClient()
  const [data, setData] = useState<AttemptDetail | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [reveal, setReveal] = useState<Reveal | null>(null)
  const [busy, setBusy] = useState(false)
  const showOptions = localStorage.getItem(SHOW_OPTIONS_KEY) !== 'nee'

  const load = useCallback(async () => {
    try {
      setData(await rpc<AttemptDetail>('get_attempt', { p_attempt: id }))
    } catch (e) {
      setError(e)
    }
  }, [id])
  useEffect(() => { load() }, [load])

  const open = data?.questions.filter((q) => !q.done) ?? []
  const card = open[0]
  const doneCount = (data?.questions.length ?? 0) - open.length

  const flip = useCallback(async () => {
    if (!card || reveal || busy) return
    setBusy(true)
    setError(null)
    try {
      setReveal(await rpc<Reveal>('flashcard_reveal', { p_attempt: id, p_question: card.question_id }))
    } catch (e) {
      setError(e)
    } finally {
      setBusy(false)
    }
  }, [card, reveal, busy, id])

  const grade = useCallback(async (knew: boolean) => {
    if (!card || !reveal || busy) return
    setBusy(true)
    setError(null)
    try {
      const r = await rpc<{ remaining: number; finished: boolean }>('flashcard_grade', { p_attempt: id, p_question: card.question_id, p_knew: knew })
      setReveal(null)
      await load()
      if (r.finished) qc.invalidateQueries()
    } catch (e) {
      setError(e)
    } finally {
      setBusy(false)
    }
  }, [card, reveal, busy, id, load, qc])

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLInputElement) return
      if (!reveal && (e.key === ' ' || e.key === 'Enter')) { e.preventDefault(); flip() }
      else if (reveal && (e.key === '1' || e.key.toLowerCase() === 'j')) grade(true)
      else if (reveal && (e.key === '2' || e.key.toLowerCase() === 'n')) grade(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [reveal, flip, grade])

  if (!data) return error ? <ErrorBox error={error} /> : <Spinner />
  if (data.kind !== 'flashcards') return <ErrorBox error="Dit is geen flashcardsessie." />
  if (data.status === 'ingediend' || !card) return <Finished attempt={data} />

  const correctText = card.options.find((o) => o.id === reveal?.correct_option_id)?.text

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <span className="muted">{data.subject_name ?? 'Alle vakken'} · {doneCount} van {data.questions.length} gekend · {open.length} te gaan</span>
        <Link to="/flashcards" className="btn btn-sm">Pauzeren</Link>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800" aria-hidden>
        <div className="h-full bg-sky-600 transition-all dark:bg-sky-500" style={{ width: `${(doneCount / data.questions.length) * 100}%` }} />
      </div>

      <article className="card space-y-4">
        <div className="flex items-center gap-2 text-xs muted">
          <span>{reveal ? 'Achterkant' : 'Voorkant'}</span>
          {!card.answer_confirmed && <span className="chip chip-warn">antwoord niet bevestigd</span>}
        </div>
        <p className="text-lg"><PlainText text={card.text} /></p>
        <QuestionImages paths={card.images} />
        {(showOptions || reveal) && (
          <ul className="space-y-1">
            {card.options.map((o, j) => {
              const correct = reveal && o.id === reveal.correct_option_id
              if (!showOptions && !correct) return null
              return (
                <li key={o.id} className={`flex gap-2 rounded-md px-2 py-1.5 ${correct ? 'bg-emerald-50 font-medium text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200' : 'bg-slate-50 dark:bg-slate-800/60'}`}>
                  {showOptions && <span className="font-mono">{LETTERS[j]}</span>}
                  <PlainText text={o.text} />
                  {correct && <span className="ml-auto whitespace-nowrap text-xs">✓ juist</span>}
                </li>
              )
            })}
          </ul>
        )}
        {reveal && !correctText && <p className="text-sm muted">Voor deze vraag is nog geen juist antwoord ingevuld.</p>}
        {reveal?.explanation && (
          <p className="rounded-md bg-slate-50 p-2 text-sm dark:bg-slate-800/60"><span className="font-medium">Uitleg: </span><PlainText text={reveal.explanation} /></p>
        )}
        <ErrorBox error={error} />
        {!reveal ? (
          <button className="btn btn-primary w-full py-3" disabled={busy} onClick={flip}>Kaart omdraaien <span className="hidden text-xs opacity-80 sm:inline">(spatie)</span></button>
        ) : (
          <div className="grid grid-cols-2 gap-2">
            <button className="btn py-3 font-semibold" disabled={busy} onClick={() => grade(false)}>✗ Wist ik niet <span className="hidden text-xs muted sm:inline">(2)</span></button>
            <button className="btn btn-primary py-3 font-semibold" disabled={busy} onClick={() => grade(true)}>✓ Wist ik <span className="hidden text-xs opacity-80 sm:inline">(1)</span></button>
          </div>
        )}
      </article>
      {reveal && <QuestionTools questionId={card.question_id} />}
    </div>
  )
}
