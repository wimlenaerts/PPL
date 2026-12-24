import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { formatDuration, rpc } from '../lib/api'
import type { AttemptDetail, AttemptQuestion } from '../lib/types'
import { ErrorBox, PlainText, Spinner } from '../components/ui'
import QuestionImages from '../components/QuestionImages'
import QuestionTools from '../components/QuestionTools'
import { ExplanationPanel } from '../components/Explanation'
import TestResult from './TestResult'

const LETTERS = ['A', 'B', 'C', 'D', 'E']

interface Feedback {
  is_correct: boolean
  correct_option_id: string | null
  explanation: string | null
}

export default function TestRun() {
  const { id = '' } = useParams()
  const nav = useNavigate()
  const qc = useQueryClient()
  const [data, setData] = useState<AttemptDetail | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [index, setIndex] = useState(0)
  const [busy, setBusy] = useState(false)
  const [timeLeft, setTimeLeft] = useState<number | null>(null)
  const [elapsed, setElapsed] = useState(0)
  const syncRef = useRef<{ at: number; used: number }>({ at: Date.now(), used: 0 })
  const submittingRef = useRef(false)

  const load = useCallback(async () => {
    try {
      const d = await rpc<AttemptDetail>('get_attempt', { p_attempt: id })
      setData(d)
      setIndex((i) => (d.status === 'bezig' ? Math.min(d.current_index ?? 0, d.questions.length - 1) : i))
      syncRef.current = { at: Date.now(), used: d.time_used_s }
    } catch (e) {
      setError(e)
    }
  }, [id])

  useEffect(() => { load() }, [load])

  const running = data?.status === 'bezig'
  const exam = data?.mode === 'examen'

  const submit = useCallback(async (auto = false) => {
    if (!data || submittingRef.current) return
    if (!auto) {
      const open = data.questions.filter((q) => !q.answered).length
      const msg = open ? `Je hebt nog ${open} onbeantwoorde vraag/vragen. Toch indienen?` : 'Test indienen?'
      if (!confirm(msg)) return
    }
    submittingRef.current = true
    setBusy(true)
    try {
      await rpc('submit_attempt', { p_attempt: id })
      await load()
      qc.invalidateQueries()
    } catch (e) {
      setError(e)
    } finally {
      setBusy(false)
      submittingRef.current = false
    }
  }, [data, id, load, qc])

  // Hartslag: tijd op de server bijhouden (de server is de klok)
  useEffect(() => {
    if (!running) return
    const beat = async () => {
      if (document.visibilityState !== 'visible') return
      try {
        const r = await rpc<{ status: string; time_used_s: number; time_left_s: number | null }>('attempt_heartbeat', { p_attempt: id, p_index: index })
        syncRef.current = { at: Date.now(), used: r.time_used_s }
        if (r.status !== 'bezig') load()
      } catch { /* volgende keer opnieuw */ }
    }
    beat()
    const t = setInterval(beat, 10_000)
    const vis = () => document.visibilityState === 'visible' && beat()
    document.addEventListener('visibilitychange', vis)
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', vis) }
  }, [running, id, index, load])

  // Klok in de browser tussen twee hartslagen
  useEffect(() => {
    if (!running || !data) return
    const tick = () => {
      const local = document.visibilityState === 'visible' ? Math.min((Date.now() - syncRef.current.at) / 1000, 30) : 0
      const used = syncRef.current.used + local
      setElapsed(used)
      if (data.time_limit_s) {
        const left = Math.max(0, data.time_limit_s - used)
        setTimeLeft(left)
        if (left <= 0) submit(true)
      }
    }
    tick()
    const t = setInterval(tick, 1000)
    return () => clearInterval(t)
  }, [running, data, submit])

  const q: AttemptQuestion | undefined = data?.questions[index]

  async function choose(optionId: string) {
    if (!data || !q || !running || busy) return
    if (!exam && q.answered) return
    setBusy(true)
    try {
      const r = await rpc<Feedback & { saved: boolean; selected_option_id?: string }>('answer_question', { p_attempt: id, p_question: q.question_id, p_option: optionId })
      setData({
        ...data,
        questions: data.questions.map((x) =>
          x.question_id === q.question_id
            ? exam
              ? { ...x, answered: true, selected_option_id: optionId }
              : { ...x, answered: true, selected_option_id: r.selected_option_id ?? optionId, is_correct: r.is_correct, correct_option_id: r.correct_option_id, explanation: r.explanation }
            : x,
        ),
      })
      if (!exam) {
        // extra uitleg, bron en vraagcode ophalen (de volgorde en je plaats blijven gelijk)
        const fresh = await rpc<AttemptDetail>('get_attempt', { p_attempt: id })
        const fq = fresh.questions.find((x) => x.question_id === q.question_id)
        if (fq) setData((cur) => cur && { ...cur, questions: cur.questions.map((x) => (x.question_id === fq.question_id ? { ...x, ...fq } : x)) })
      }
    } catch (e) {
      setError(e)
    } finally {
      setBusy(false)
    }
  }

  async function clearAnswer() {
    if (!data || !q || !exam) return
    await rpc('answer_question', { p_attempt: id, p_question: q.question_id, p_option: null })
    setData({ ...data, questions: data.questions.map((x) => (x.question_id === q.question_id ? { ...x, answered: false, selected_option_id: null } : x)) })
  }

  async function toggleMark() {
    if (!data || !q) return
    const marked = !q.marked
    setData({ ...data, questions: data.questions.map((x) => (x.question_id === q.question_id ? { ...x, marked } : x)) })
    await rpc('set_marked', { p_attempt: id, p_question: q.question_id, p_marked: marked })
  }

  // Sneltoetsen: 1-5 / A-E om te antwoorden, pijltjes om te navigeren
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!data || !q || !running) return
      const t = e.target as HTMLElement
      if (t.tagName === 'TEXTAREA' || t.tagName === 'INPUT') return
      if (e.key === 'ArrowRight') setIndex((i) => Math.min(i + 1, data.questions.length - 1))
      else if (e.key === 'ArrowLeft') setIndex((i) => Math.max(i - 1, 0))
      else {
        const k = e.key.toUpperCase()
        const i = /^[1-5]$/.test(k) ? Number(k) - 1 : LETTERS.indexOf(k)
        if (i >= 0 && i < q.options.length) choose(q.options[i].id)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  if (error && !data) return <ErrorBox error={error} />
  if (!data) return <Spinner />
  if (data.status === 'ingediend') return <TestResult attempt={data} />
  if (!q) return <ErrorBox error="Deze test bevat geen vragen." />

  const answeredCount = data.questions.filter((x) => x.answered).length
  const showFeedback = !exam && q.answered

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm">
          <span className="font-semibold">{data.subject_name ?? 'Alle vakken'}</span>
          <span className="muted"> · {exam ? 'Examenmodus' : 'Oefenmodus'} · beantwoord {answeredCount}/{data.questions.length}</span>
        </div>
        <div className="flex items-center gap-2">
          {exam && timeLeft !== null ? (
            <span className={`rounded-lg px-3 py-1 font-mono text-lg ${timeLeft < 60 ? 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-200' : 'bg-slate-200 dark:bg-slate-800'}`} aria-live="polite" aria-label="Resterende tijd">
              ⏱ {formatDuration(timeLeft)}
            </span>
          ) : (
            <span className="font-mono text-sm muted">{formatDuration(elapsed)}</span>
          )}
          <button className="btn btn-sm" onClick={() => nav('/test')} title="Je antwoorden zijn bewaard; hervat later via Bewaarde tests">Bewaren en stoppen</button>
          <button className="btn btn-sm btn-primary" disabled={busy} onClick={() => submit(false)}>{exam ? 'Indienen' : 'Afronden'}</button>
        </div>
      </div>

      <ErrorBox error={error} />

      <div className="grid gap-4 lg:grid-cols-[1fr_16rem]">
        <section className="card space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h1 className="font-semibold">Vraag {index + 1} van {data.questions.length}</h1>
            <div className="flex flex-wrap gap-2">
              {!q.answer_confirmed && <span className="chip chip-warn" title="Beredeneerd antwoord, niet bevestigd door de school">antwoord niet bevestigd</span>}
              {q.topic && <span className="chip chip-neutral"><PlainText text={q.topic} /></span>}
              <button className={`btn btn-sm ${q.marked ? 'border-amber-500 bg-amber-100 dark:bg-amber-900/40' : ''}`} onClick={toggleMark} aria-pressed={q.marked}>
                {q.marked ? '⚑ Gemarkeerd' : '⚐ Markeer voor later'}
              </button>
            </div>
          </div>
          <p className="text-base leading-relaxed"><PlainText text={q.text} /></p>
          <QuestionImages paths={q.images} />
          <div className="space-y-2" role="radiogroup" aria-label="Antwoorden">
            {q.options.map((o, i) => {
              const selected = q.selected_option_id === o.id
              const isCorrect = showFeedback && q.correct_option_id === o.id
              const isWrong = showFeedback && selected && q.correct_option_id !== o.id
              const cls = isCorrect
                ? 'border-emerald-500 bg-emerald-50 dark:bg-emerald-950'
                : isWrong
                  ? 'border-red-500 bg-red-50 dark:bg-red-950'
                  : selected
                    ? 'border-sky-600 bg-sky-50 ring-1 ring-sky-600 dark:bg-sky-950'
                    : 'border-slate-200 hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800'
              return (
                <button
                  key={o.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  disabled={busy || (!exam && q.answered)}
                  onClick={() => choose(o.id)}
                  className={`flex w-full items-start gap-3 rounded-lg border p-3 text-left text-sm disabled:cursor-default ${cls}`}
                >
                  <span className="font-mono font-semibold">{LETTERS[i]}</span>
                  <PlainText text={o.text} />
                  {isCorrect && <span className="ml-auto text-emerald-700 dark:text-emerald-400">✓</span>}
                  {isWrong && <span className="ml-auto text-red-700 dark:text-red-400">✗</span>}
                </button>
              )
            })}
          </div>
          {exam && q.answered && <button className="text-sm muted hover:underline" onClick={clearAnswer}>Antwoord wissen</button>}
          {showFeedback && (
            <ExplanationPanel d={{
              question_id: q.question_id, text: q.text, topic: q.topic, subject: data.subject_name ?? null, options: q.options, images: q.images,
              correct_option_id: q.correct_option_id, selected_option_id: q.selected_option_id, is_correct: q.is_correct,
              explanation: q.explanation, extra_explanation: q.extra_explanation ?? null, source: q.source ?? null,
              source_detail: q.source_detail ?? null, question_code: q.question_code ?? null,
            }} />
          )}
          <div className="flex justify-between">
            <button className="btn" disabled={index === 0} onClick={() => setIndex(index - 1)}>← Vorige</button>
            {index < data.questions.length - 1 ? (
              <button className="btn btn-primary" onClick={() => setIndex(index + 1)}>Volgende →</button>
            ) : (
              <button className="btn btn-primary" disabled={busy} onClick={() => submit(false)}>{exam ? 'Indienen' : 'Afronden'}</button>
            )}
          </div>
          {!exam && <div className="border-t border-slate-100 pt-3 dark:border-slate-800"><QuestionTools questionId={q.question_id} noNote={showFeedback} /></div>}
        </section>

        <aside className="card h-fit">
          <h2 className="mb-2 text-sm font-semibold">Vragen</h2>
          <div className="grid grid-cols-8 gap-1 lg:grid-cols-5" role="navigation" aria-label="Vraagnavigator">
            {data.questions.map((x, i) => {
              const base = x.answered
                ? !exam && x.is_correct === true
                  ? 'bg-emerald-600 text-white'
                  : !exam && x.is_correct === false
                    ? 'bg-red-600 text-white'
                    : 'bg-sky-700 text-white'
                : 'bg-slate-100 dark:bg-slate-800'
              return (
                <button
                  key={x.question_id}
                  onClick={() => setIndex(i)}
                  className={`relative h-8 rounded text-xs font-medium ${base} ${i === index ? 'ring-2 ring-offset-1 ring-sky-500 dark:ring-offset-slate-900' : ''}`}
                  aria-label={`Vraag ${i + 1}${x.answered ? ', beantwoord' : ''}${x.marked ? ', gemarkeerd' : ''}`}
                  aria-current={i === index ? 'true' : undefined}
                >
                  {i + 1}
                  {x.marked && <span className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-amber-500" />}
                </button>
              )
            })}
          </div>
          <ul className="mt-3 space-y-1 text-xs muted">
            <li><span className="mr-1 inline-block h-2 w-2 rounded bg-sky-700" />beantwoord</li>
            {!exam && <li><span className="mr-1 inline-block h-2 w-2 rounded bg-emerald-600" />juist · <span className="mr-1 inline-block h-2 w-2 rounded bg-red-600" />fout</li>}
            <li><span className="mr-1 inline-block h-2 w-2 rounded-full bg-amber-500" />gemarkeerd</li>
          </ul>
        </aside>
      </div>
    </div>
  )
}
