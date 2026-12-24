import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { rpc } from '../lib/api'
import { useSubjects } from '../lib/queries'
import { startAttempt, type StartOptions } from '../lib/start'
import { Empty, ErrorBox, Notice, PageHeader, PlainText, Spinner } from '../components/ui'

interface DashboardData {
  week: { day: string; tests: number; questions: number }[]
  overall: { avg_score: number | null; tests: number }
  subjects: { id: string; code: number; name: string; pass_mark: number; avg_score: number | null; tests: number }[]
  problem_questions: { question_id: string; text: string; subject_code: number; times_correct: number; attempts: number }[]
  weak_sections: { section_id: string; name: string; subject_code: number; subject_name: string; answered: number; score_pct: number }[]
  saved: number
}

export interface ListCount {
  subject_id: string
  code: number
  name: string
  fout: number
  moeilijk: number
  gemarkeerd: number
  notities: number
}

export function useListCounts() {
  return useQuery({ queryKey: ['mylist', 'counts'], queryFn: () => rpc<ListCount[]>('my_list_counts'), refetchOnMount: 'always' })
}

const DAY = new Intl.DateTimeFormat('nl-BE', { weekday: 'short' })
const DAY_LONG = new Intl.DateTimeFormat('nl-BE', { weekday: 'long', day: 'numeric', month: 'long' })

function useStarter() {
  const nav = useNavigate()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  async function go(o: StartOptions) {
    setBusy(true)
    setError(null)
    try {
      const id = await startAttempt(o)
      nav(o.kind === 'flashcards' ? `/flashcards/${id}` : `/test/${id}`)
    } catch (e) {
      setError(e)
      setBusy(false)
    }
  }
  return { busy, error, go }
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="card">
      <div className="text-sm muted">{label}</div>
      <div className="mt-1 text-2xl font-semibold tabular-nums">{value}</div>
      {sub && <div className="text-xs muted">{sub}</div>}
    </div>
  )
}

/** Beantwoorde vragen per dag (7 dagen), één reeks, tooltip bij aanwijzen. */
function WeekChart({ week }: { week: DashboardData['week'] }) {
  const [hover, setHover] = useState<number | null>(null)
  const max = Math.max(1, ...week.map((d) => d.questions))
  const total = week.reduce((a, d) => a + d.questions, 0)
  return (
    <section className="card">
      <div className="mb-3 flex items-baseline justify-between gap-2">
        <h2 className="font-semibold">Beantwoorde vragen, laatste 7 dagen</h2>
        <span className="text-sm muted tabular-nums">{total} in totaal</span>
      </div>
      <div className="relative">
        <div className="flex h-36 items-end gap-2 border-b border-slate-200 dark:border-slate-700" role="img" aria-label={`Beantwoorde vragen per dag: ${week.map((d) => `${DAY.format(new Date(`${d.day}T12:00:00`))} ${d.questions}`).join(', ')}`}>
          {week.map((d, i) => (
            <div
              key={d.day}
              className="group flex h-full flex-1 cursor-default items-end justify-center"
              onMouseEnter={() => setHover(i)}
              onMouseLeave={() => setHover(null)}
              onFocus={() => setHover(i)}
              onBlur={() => setHover(null)}
              tabIndex={0}
            >
              <div
                className={`w-full max-w-10 rounded-t-[4px] bg-sky-600 transition-opacity dark:bg-sky-500 ${hover !== null && hover !== i ? 'opacity-50' : ''}`}
                style={{ height: d.questions ? `${Math.max(3, (d.questions / max) * 100)}%` : '0' }}
              />
            </div>
          ))}
        </div>
        {hover !== null && (
          <div
            className="pointer-events-none absolute -top-2 z-10 -translate-x-1/2 -translate-y-full rounded-md border border-slate-200 bg-white px-2 py-1 text-xs shadow-md dark:border-slate-700 dark:bg-slate-800"
            style={{ left: `${((hover + 0.5) / week.length) * 100}%` }}
          >
            <div className="font-medium">{DAY_LONG.format(new Date(`${week[hover].day}T12:00:00`))}</div>
            <div className="tabular-nums">{week[hover].questions} vragen · {week[hover].tests} tests</div>
          </div>
        )}
        <div className="mt-1 flex gap-2 text-xs muted">
          {week.map((d, i) => (
            <div key={d.day} className={`flex-1 text-center ${i === week.length - 1 ? 'font-semibold text-slate-700 dark:text-slate-200' : ''}`}>
              {i === week.length - 1 ? 'vandaag' : DAY.format(new Date(`${d.day}T12:00:00`))}
            </div>
          ))}
        </div>
      </div>
      <details className="mt-3 text-sm">
        <summary className="cursor-pointer muted">Als tabel tonen</summary>
        <table className="table mt-2">
          <thead><tr><th>Dag</th><th className="text-right">Vragen</th><th className="text-right">Tests</th></tr></thead>
          <tbody>
            {week.map((d) => (
              <tr key={d.day}><td>{DAY_LONG.format(new Date(`${d.day}T12:00:00`))}</td><td className="text-right tabular-nums">{d.questions}</td><td className="text-right tabular-nums">{d.tests}</td></tr>
            ))}
          </tbody>
        </table>
      </details>
    </section>
  )
}

/** Gemiddelde testscore per vak met de slaaggrens als markering. */
function SubjectScores({ subjects }: { subjects: DashboardData['subjects'] }) {
  return (
    <section className="card">
      <h2 className="mb-1 font-semibold">Gemiddelde score per vak</h2>
      <p className="mb-3 text-xs muted">De verticale streep is de slaaggrens van het vak. Tests van vóór een reset tellen niet mee.</p>
      <ul className="space-y-3">
        {subjects.map((s) => {
          const score = s.avg_score === null ? null : Number(s.avg_score)
          const ok = score !== null && score >= s.pass_mark
          return (
            <li key={s.id} title={`${s.code} ${s.name}: ${score === null ? 'nog geen tests' : `${score}% gemiddeld over ${s.tests} test(s)`}, slaaggrens ${s.pass_mark}%`}>
              <div className="mb-1 flex flex-wrap items-baseline justify-between gap-x-2 text-sm">
                <span><span className="mr-1 font-mono muted">{s.code}</span>{s.name}</span>
                <span className="tabular-nums">
                  {score === null ? <span className="muted">nog geen tests</span> : (
                    <>
                      <strong>{score.toFixed(0)}%</strong>
                      <span className={`ml-2 text-xs ${ok ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'}`}>
                        {ok ? '✓ boven de grens' : '✗ onder de grens'}
                      </span>
                    </>
                  )}
                </span>
              </div>
              <div className="relative h-2.5 rounded-full bg-slate-100 dark:bg-slate-800">
                {score !== null && score > 0 && (
                  <div className="h-full rounded-full bg-sky-600 dark:bg-sky-500" style={{ width: `${Math.min(100, score)}%` }} />
                )}
                <div className="absolute -top-1 h-[18px] w-0.5 bg-slate-700 dark:bg-slate-200" style={{ left: `calc(${s.pass_mark}% - 1px)` }} aria-hidden />
              </div>
            </li>
          )
        })}
      </ul>
    </section>
  )
}

interface SubjectCount { id: string; code: number; name: string; actief: number; onvolledig: number | null; inactief: number | null }

/** Hoeveel vragen er per vak in de vragenbank staan (beheerder ziet ook verborgen vragen). */
function QuestionCounts() {
  const counts = useQuery({ queryKey: ['subject-question-counts'], queryFn: () => rpc<SubjectCount[]>('subject_question_counts'), refetchOnMount: 'always' })
  if (counts.isLoading) return <section className="card"><Spinner /></section>
  if (counts.error) return <section className="card"><ErrorBox error={counts.error} /></section>
  const rows = counts.data ?? []
  const admin = rows.some((r) => r.inactief !== null)
  const total = rows.reduce((a, r) => a + r.actief, 0)
  return (
    <section className="card overflow-x-auto">
      <h2 className="mb-1 font-semibold">Vragen per vak</h2>
      <p className="mb-3 text-xs muted">{total} vragen beschikbaar om te oefenen.{admin ? ' Onvolledig = nog geen juist antwoord; inactief = verborgen. Die zie je enkel als beheerder.' : ''}</p>
      <table className="table">
        <thead>
          <tr><th>Vak</th><th className="text-right">Beschikbaar</th>{admin && <><th className="text-right">Onvolledig</th><th className="text-right">Inactief</th></>}</tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td><span className="mr-1 font-mono muted">{r.code}</span>{r.name}</td>
              <td className="text-right tabular-nums">{r.actief || <span className="muted">0</span>}</td>
              {admin && <><td className="text-right tabular-nums">{r.onvolledig || <span className="muted">0</span>}</td><td className="text-right tabular-nums">{r.inactief || <span className="muted">0</span>}</td></>}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  )
}

function WrongQuestions({ counts, starter }: { counts: ListCount[]; starter: ReturnType<typeof useStarter> }) {
  const withWrong = counts.filter((c) => c.fout > 0)
  const total = withWrong.reduce((a, c) => a + c.fout, 0)
  const buttons = (subject_id: string | null, n: number) => (
    <span className="flex gap-2">
      <button className="btn btn-sm btn-primary" disabled={starter.busy} onClick={() => starter.go({ kind: 'test', mode: 'oefen', subject_id, selection: 'fout', count: n })}>Als test</button>
      <button className="btn btn-sm" disabled={starter.busy} onClick={() => starter.go({ kind: 'flashcards', subject_id, selection: 'fout', count: n })}>Als flashcards</button>
    </span>
  )
  return (
    <section className="card">
      <h2 className="mb-1 font-semibold">Foute vragen</h2>
      <p className="mb-3 text-xs muted">Een vraag blijft in deze lijst tot je ze twee keer na elkaar juist beantwoordt.</p>
      {total === 0 ? <Empty>Geen foute vragen. Goed bezig!</Empty> : (
        <ul className="divide-y divide-slate-100 text-sm dark:divide-slate-800">
          <li className="flex flex-wrap items-center justify-between gap-2 py-2">
            <span className="font-medium">Alle vakken <span className="muted tabular-nums">({total})</span></span>
            {buttons(null, total)}
          </li>
          {withWrong.map((c) => (
            <li key={c.subject_id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span><span className="mr-1 font-mono muted">{c.code}</span>{c.name} <span className="muted tabular-nums">({c.fout})</span></span>
              {buttons(c.subject_id, c.fout)}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

export default function Dashboard() {
  const subjects = useSubjects()
  const starter = useStarter()
  const data = useQuery({ queryKey: ['dashboard'], queryFn: () => rpc<DashboardData>('dashboard'), refetchOnMount: 'always' })
  const counts = useListCounts()

  if (data.isLoading || counts.isLoading) return <Spinner />
  if (data.error || counts.error) return <ErrorBox error={data.error ?? counts.error} />
  const d = data.data!
  const weekQuestions = d.week.reduce((a, x) => a + x.questions, 0)
  const wrongTotal = (counts.data ?? []).reduce((a, c) => a + c.fout, 0)
  const avg = d.overall.avg_score === null ? null : Number(d.overall.avg_score)
  const problems = d.problem_questions
  const subjectIdByCode = (code: number) => subjects.data?.find((s) => s.code === code)?.id ?? null

  return (
    <div className="space-y-4">
      <PageHeader title="Dashboard">
        <Link to="/leerpad" className="btn">Leerpad</Link>
        <Link to="/test" className="btn btn-primary">Nieuwe test</Link>
      </PageHeader>

      {d.saved > 0 && (
        <Notice>
          Je hebt {d.saved} onafgewerkte {d.saved === 1 ? 'poging' : 'pogingen'}. <Link to="/test" className="underline">Hervatten bij Test</Link> of <Link to="/flashcards" className="underline">Flashcards</Link>.
        </Notice>
      )}
      <ErrorBox error={starter.error} />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Gemiddelde score" value={avg === null ? '–' : `${avg.toFixed(0)}%`} sub="slaaggrens 75%" />
        <Stat label="Ingediende tests" value={String(d.overall.tests)} />
        <Stat label="Vragen deze week" value={String(weekQuestions)} />
        <Stat label="Foute vragen" value={String(wrongTotal)} sub="nog te herhalen" />
      </div>

      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2 [&>*]:min-w-0">
        <WeekChart week={d.week} />
        <SubjectScores subjects={d.subjects} />
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 [&>*]:min-w-0">
        <section className="card">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-semibold">Probleemvragen</h2>
            {problems.length > 0 && (
              <button className="btn btn-sm btn-primary" disabled={starter.busy} onClick={() => starter.go({ kind: 'test', mode: 'oefen', count: problems.length, question_ids: problems.map((p) => p.question_id) })}>
                Alle {problems.length} hertesten
              </button>
            )}
          </div>
          {problems.length === 0 ? <Empty>Nog geen vragen fout beantwoord.</Empty> : (
            <ul className="divide-y divide-slate-100 text-sm dark:divide-slate-800">
              {problems.map((p) => (
                <li key={p.question_id} className="flex items-start gap-3 py-2">
                  <div className="min-w-0 flex-1">
                    <PlainText text={p.text} className="line-clamp-2" />
                    <div className="text-xs muted">vak {p.subject_code} · {p.times_correct}/{p.attempts} juist</div>
                  </div>
                  <button className="btn btn-sm shrink-0" disabled={starter.busy} onClick={() => starter.go({ kind: 'test', mode: 'oefen', count: 1, question_ids: [p.question_id] })}>Hertest</button>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="card">
          <h2 className="mb-3 font-semibold">Zwakste onderdelen</h2>
          {d.weak_sections.length === 0 ? <Empty>Nog niet genoeg gegevens per onderdeel.</Empty> : (
            <ul className="divide-y divide-slate-100 text-sm dark:divide-slate-800">
              {d.weak_sections.map((s) => (
                <li key={s.section_id} className="flex items-center gap-3 py-2">
                  <div className="min-w-0 flex-1">
                    <div className="truncate">{s.name}</div>
                    <div className="text-xs muted">{s.subject_code} {s.subject_name} · {s.answered} keer beantwoord</div>
                  </div>
                  <strong className="tabular-nums">{Number(s.score_pct).toFixed(0)}%</strong>
                  <button
                    className="btn btn-sm shrink-0"
                    disabled={starter.busy}
                    onClick={() => starter.go({ kind: 'test', mode: 'oefen', subject_id: subjectIdByCode(s.subject_code), section_ids: [s.section_id], count: 25 })}
                  >
                    Oefenen
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <WrongQuestions counts={counts.data ?? []} starter={starter} />

      <QuestionCounts />
    </div>
  )
}
