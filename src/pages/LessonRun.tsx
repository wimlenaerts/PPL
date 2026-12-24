import { useCallback, useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { rpc } from '../lib/api'
import { ErrorBox, PlainText, Spinner } from '../components/ui'
import QuestionImages from '../components/QuestionImages'
import QuestionTools from '../components/QuestionTools'
import { ExplanationPanel } from '../components/Explanation'
import { useStartLesson } from './Learn'

const LETTERS = ['A', 'B', 'C', 'D', 'E']

interface LessonState {
  id: string
  kind: 'les' | 'test' | 'herhaling'
  status: 'bezig' | 'klaar'
  subject_id: string | null
  stage_key: string | null
  subject_name: string | null
  total: number
  done: number
  left: number
  points: number
  score_pct: number | null
  passed: boolean | null
  first_try_correct: number
  retry: boolean
  question?: {
    question_id: string; text: string; topic: string | null; answer_confirmed: boolean; subject_name: string
    options: { id: string; text: string }[]; images: string[]; level: number | null
  }
}

interface AnswerResult {
  is_correct: boolean
  correct_option_id: string
  explanation: string | null
  extra_explanation: string | null
  question_code: string | null
  source: string | null
  source_detail: string | null
  level: number
  points: number
  requeued: boolean
  finished: boolean
  score_pct: number | null
  passed: boolean | null
  lesson_points: number
  points_today: number
  daily_goal: number
}

export default function LessonRun() {
  const { lessonId = '' } = useParams()
  const nav = useNavigate()
  const qc = useQueryClient()
  const [l, setL] = useState<LessonState | null>(null)
  const [chosen, setChosen] = useState<string | null>(null)
  const [res, setRes] = useState<AnswerResult | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const next = useStartLesson()

  const load = useCallback(async () => {
    setError(null)
    try {
      setL(await rpc<LessonState>('learn_get', { p_lesson: lessonId }))
      setChosen(null); setRes(null)
    } catch (e) { setError(e) }
  }, [lessonId])
  useEffect(() => { load() }, [load])

  async function choose(optionId: string) {
    if (!l?.question || res || busy) return
    setBusy(true); setChosen(optionId)
    try {
      const r = await rpc<AnswerResult>('learn_answer', { p_lesson: l.id, p_question: l.question.question_id, p_option: optionId })
      setRes(r)
      qc.invalidateQueries({ queryKey: ['learn'] })
    } catch (e) { setError(e); setChosen(null) } finally { setBusy(false) }
  }

  async function goOn() {
    if (!res) return
    if (res.finished) { await load(); return }
    await load()
    window.scrollTo({ top: 0 })
  }

  async function stop() {
    nav(l?.subject_id ? `/leerpad/${l.subject_id}` : '/leerpad')
  }

  // toetsenbord: 1-5 of A-E kiest, Enter gaat verder
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement
      if (t.tagName === 'TEXTAREA' || t.tagName === 'INPUT' || document.querySelector('[role="dialog"]')) return
      if (res && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); goOn(); return }
      if (!l?.question || res) return
      const k = e.key.toUpperCase()
      const i = /^[1-5]$/.test(k) ? Number(k) - 1 : LETTERS.indexOf(k)
      if (i >= 0 && i < l.question.options.length) choose(l.question.options[i].id)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  if (error && !l) return <ErrorBox error={error} />
  if (!l) return <Spinner />

  // ---------------- afgerond ----------------
  if (l.status === 'klaar') {
    const score = Math.round(Number(l.score_pct ?? 0))
    return (
      <div className="mx-auto max-w-lg space-y-4 text-center">
        <section className="card space-y-3 py-8">
          <p className="text-4xl" aria-hidden>{l.kind === 'test' ? (l.passed ? '🏅' : '🧭') : '🛬'}</p>
          <h1 className="text-2xl font-bold">
            {l.kind === 'test' ? (l.passed ? 'Etappe gehaald!' : 'Nog niet gehaald') : l.kind === 'herhaling' ? 'Herhaling klaar' : 'Les klaar'}
          </h1>
          {l.score_pct !== null && <p className="text-lg">{l.first_try_correct} van {l.total} meteen juist ({score}%)</p>}
          {l.kind === 'test' && !l.passed && l.score_pct !== null && <p className="text-sm muted">Je hebt 80% nodig. Oefen nog een les en probeer opnieuw.</p>}
          <p className="text-lg font-semibold text-sky-700 dark:text-sky-300">+{l.points} punten</p>
        </section>
        <ErrorBox error={next.error} />
        <div className="flex flex-col gap-2 sm:flex-row sm:justify-center">
          {l.kind !== 'herhaling' && l.subject_id && l.stage_key && (
            <button className="btn btn-primary py-3" disabled={next.busy} onClick={() => next.start({ kind: 'les', subject_id: l.subject_id, stage_key: l.stage_key })}>Volgende les</button>
          )}
          <Link className="btn py-3" to={l.subject_id ? `/leerpad/${l.subject_id}` : '/leerpad'}>Terug naar de route</Link>
        </div>
      </div>
    )
  }

  const q = l.question
  if (!q) return <Spinner />
  const progress = Math.round((100 * l.done) / Math.max(1, l.total))
  return (
    <div className="mx-auto max-w-2xl space-y-3 pb-28">
      <div className="flex items-center gap-3">
        <button className="btn btn-sm" onClick={stop} aria-label="Stoppen (je vooruitgang is bewaard)" title="Stoppen – je vooruitgang is bewaard">✕</button>
        <div className="h-3 flex-1 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800" role="progressbar" aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100} aria-label="Voortgang van de les">
          <div className="h-full bg-emerald-500 transition-all" style={{ width: `${progress}%` }} />
        </div>
        <span className="text-sm font-semibold tabular-nums text-sky-700 dark:text-sky-300" aria-label="Punten in deze les">{res ? res.lesson_points : l.points} p</span>
      </div>
      <p className="text-xs muted">
        {l.kind === 'test' ? 'Etappetest' : l.kind === 'herhaling' ? 'Herhaling' : 'Les'}{l.stage_key ? <> · <PlainText text={l.stage_key} /></> : null}
        {' · '}{q.subject_name}{q.level !== null ? ` · niveau ${q.level}/5` : ' · nieuwe vraag'}
      </p>
      {l.retry && !res && <p className="rounded-lg bg-amber-50 p-2 text-sm text-amber-900 dark:bg-amber-950/50 dark:text-amber-100">↻ Deze vraag had je eerder in deze les fout. Nog een poging!</p>}

      <section className="card space-y-4">
        <p className="text-lg leading-relaxed"><PlainText text={q.text} /></p>
        {!q.answer_confirmed && <span className="chip chip-warn">antwoord niet bevestigd door de school</span>}
        <QuestionImages paths={q.images} />
        <div className="space-y-2" role="radiogroup" aria-label="Antwoorden">
          {q.options.map((o, i) => {
            const isChosen = chosen === o.id
            const isCorrect = res && res.correct_option_id === o.id
            const isWrong = res && isChosen && !res.is_correct
            const cls = isCorrect
              ? 'border-emerald-600 bg-emerald-50 text-emerald-950 dark:bg-emerald-950 dark:text-emerald-100'
              : isWrong
                ? 'border-red-600 bg-red-50 text-red-950 dark:bg-red-950 dark:text-red-100'
                : isChosen
                  ? 'border-sky-600 bg-sky-50 dark:bg-sky-950'
                  : 'border-slate-300 bg-white hover:border-sky-400 hover:bg-sky-50 active:scale-[0.99] dark:border-slate-700 dark:bg-slate-900 dark:hover:bg-slate-800'
            return (
              <button key={o.id} type="button" role="radio" aria-checked={isChosen} disabled={!!res || busy}
                onClick={() => choose(o.id)}
                className={`flex min-h-14 w-full items-center gap-3 rounded-xl border-2 px-4 py-3 text-left text-base transition disabled:cursor-default ${cls}`}>
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-current font-mono text-sm font-bold">{LETTERS[i]}</span>
                <PlainText text={o.text} />
                {isCorrect && <span className="ml-auto shrink-0 font-semibold">✓ juist</span>}
                {isWrong && <span className="ml-auto shrink-0 font-semibold">✗ fout</span>}
              </button>
            )
          })}
        </div>
        <ErrorBox error={error} />
        {res && (
          <>
            {res.requeued && <p className="text-sm muted">Deze vraag komt later in de les terug.</p>}
            <ExplanationPanel d={{
              question_id: q.question_id, text: q.text, topic: q.topic, subject: q.subject_name, options: q.options, images: q.images,
              correct_option_id: res.correct_option_id, selected_option_id: chosen, is_correct: res.is_correct,
              explanation: res.explanation, extra_explanation: res.extra_explanation, source: res.source,
              source_detail: res.source_detail, question_code: res.question_code,
            }} />
            <QuestionTools questionId={q.question_id} noNote compact />
          </>
        )}
      </section>

      {res && (
        <div className="fixed inset-x-0 bottom-0 z-30 border-t border-slate-200 bg-white/95 p-3 backdrop-blur dark:border-slate-800 dark:bg-slate-950/95">
          <div className="mx-auto flex max-w-2xl items-center justify-between gap-3">
            <span className="text-sm">{res.points ? <strong className="text-sky-700 dark:text-sky-300">+{res.points} punten</strong> : null}
              <span className="muted"> · vandaag {res.points_today}/{res.daily_goal}</span></span>
            <button className="btn btn-primary px-8 py-3 text-base" onClick={goOn} autoFocus>{res.finished ? 'Resultaat' : 'Verder'} →</button>
          </div>
        </div>
      )}
    </div>
  )
}
