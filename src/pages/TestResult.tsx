import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { formatDate, formatDuration } from '../lib/api'
import { startAttempt } from '../lib/start'
import type { AttemptDetail } from '../lib/types'
import { ErrorBox, PlainText, Seg } from '../components/ui'
import QuestionImages from '../components/QuestionImages'
import QuestionTools from '../components/QuestionTools'
import { ExplanationPanel } from '../components/Explanation'

const LETTERS = ['A', 'B', 'C', 'D', 'E']

export default function TestResult({ attempt }: { attempt: AttemptDetail }) {
  const nav = useNavigate()
  const [filter, setFilter] = useState<'alle' | 'fout'>('alle')
  const [error, setError] = useState<unknown>(null)
  const [busy, setBusy] = useState(false)
  const wrong = attempt.questions.filter((q) => q.is_correct !== true)
  const score = Number(attempt.score_pct ?? 0)
  const pass = attempt.pass_mark ?? 75
  const shown = filter === 'fout' ? wrong : attempt.questions

  async function retryWrong() {
    setBusy(true)
    setError(null)
    try {
      const id = await startAttempt({
        kind: 'test', mode: 'oefen', count: wrong.length, question_ids: wrong.map((q) => q.question_id),
      })
      nav(`/test/${id}`)
    } catch (e) {
      setError(e)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-4">
      <section className="card">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-xl font-semibold">Resultaat</h1>
            <p className="text-sm muted">
              {attempt.subject_name ?? 'Alle vakken'} · {attempt.mode === 'examen' ? 'Examenmodus' : 'Oefenmodus'} · {formatDate(attempt.submitted_at)}
            </p>
          </div>
          <div className={`rounded-xl px-4 py-2 text-center ${attempt.passed ? 'bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200' : 'bg-red-100 text-red-900 dark:bg-red-950 dark:text-red-200'}`}>
            <div className="text-3xl font-bold">{score.toFixed(0)}%</div>
            <div className="text-sm font-semibold">{attempt.passed ? 'Geslaagd' : 'Niet geslaagd'}</div>
          </div>
        </div>
        <dl className="mt-4 grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
          <div><dt className="muted">Juist</dt><dd className="text-lg font-semibold">{attempt.correct}/{attempt.total}</dd></div>
          <div><dt className="muted">Bestede tijd</dt><dd className="text-lg font-semibold">{formatDuration(attempt.time_used_s)}</dd></div>
          <div><dt className="muted">Slaaggrens</dt><dd className="text-lg font-semibold">{pass}%</dd></div>
          <div><dt className="muted">Fout of open</dt><dd className="text-lg font-semibold">{wrong.length}</dd></div>
        </dl>
        <ErrorBox error={error} />
        <div className="mt-4 flex flex-wrap gap-2">
          {wrong.length > 0 && <button className="btn btn-primary" disabled={busy} onClick={retryWrong}>Oefen de foute vragen opnieuw</button>}
          <button className="btn" onClick={() => nav('/test')}>Nieuwe test</button>
        </div>
      </section>

      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold">Nakijken</h2>
          <Seg value={filter} onChange={setFilter} label="Filter" options={[{ value: 'alle', label: `Alle (${attempt.questions.length})` }, { value: 'fout', label: `Fout (${wrong.length})` }]} />
        </div>
        {shown.map((q) => {
          const i = attempt.questions.indexOf(q)
          return (
            <article key={q.question_id} className="card space-y-3">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <strong>Vraag {i + 1}</strong>
                {q.is_correct === true ? <span className="chip chip-ok">juist</span> : q.answered ? <span className="chip chip-bad">fout</span> : <span className="chip chip-neutral">niet beantwoord</span>}
                {!q.answer_confirmed && <span className="chip chip-warn">antwoord niet bevestigd</span>}
              </div>
              <p><PlainText text={q.text} /></p>
              <QuestionImages paths={q.images} />
              <ul className="space-y-1 text-sm">
                {q.options.map((o, j) => {
                  const correct = o.id === q.correct_option_id
                  const mine = o.id === q.selected_option_id
                  return (
                    <li key={o.id} className={`flex gap-2 rounded-md px-2 py-1 ${correct ? 'bg-emerald-50 font-medium text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200' : mine ? 'bg-red-50 text-red-900 dark:bg-red-950 dark:text-red-200' : ''}`}>
                      <span className="font-mono">{LETTERS[j]}</span>
                      <PlainText text={o.text} />
                      <span className="ml-auto whitespace-nowrap text-xs">{correct ? 'juist antwoord' : ''}{mine ? (correct ? ' · jouw antwoord' : 'jouw antwoord') : ''}</span>
                    </li>
                  )
                })}
              </ul>
              <ExplanationPanel showResult={false} d={{
                question_id: q.question_id, text: q.text, topic: q.topic, subject: attempt.subject_name ?? null, options: q.options, images: q.images,
                correct_option_id: q.correct_option_id, selected_option_id: q.selected_option_id, is_correct: q.is_correct,
                explanation: q.explanation, extra_explanation: q.extra_explanation ?? null, source: q.source ?? null,
                source_detail: q.source_detail ?? null, question_code: q.question_code ?? null,
              }} />
              <QuestionTools questionId={q.question_id} noNote />
            </article>
          )
        })}
      </section>
    </div>
  )
}
