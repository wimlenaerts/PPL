import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { rpc } from '../lib/api'
import { Empty, ErrorBox, PlainText, Spinner } from '../components/ui'

export interface LearnOverview {
  today: string
  daily_goal: number
  points_today: number
  streak: number
  week: { day: string; points: number }[]
  due_total: number
  open_lessons: { id: string; kind: string; subject_id: string | null; stage_key: string | null; left: number; total: number }[]
  subjects?: { id: string; code: number; name: string; total: number; seen: number; mastered: number; due: number }[]
  subject?: { id: string; code: number; name: string }
  stages?: {
    key: string; name: string; total: number; lessons: number; seen: number; mastered: number; due: number; avg_level: number
    passed: { score_pct: number; passed_at: string } | null; topics: string[]
  }[]
}

const pct = (a: number, b: number) => (b ? Math.round((100 * a) / b) : 0)
const DAYS = ['zo', 'ma', 'di', 'wo', 'do', 'vr', 'za']

export function useStartLesson() {
  const nav = useNavigate()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  async function start(p: { kind: 'les' | 'test' | 'herhaling'; subject_id?: string | null; stage_key?: string | null }) {
    setBusy(true); setError(null)
    try {
      const id = await rpc<string>('learn_start', { p })
      nav(`/leerpad/les/${id}`)
    } catch (e) { setError(e) } finally { setBusy(false) }
  }
  return { start, busy, error }
}

/** Dagdoel, reeks en de afgelopen week. */
function TodayCard({ o }: { o: LearnOverview }) {
  const done = Math.min(100, pct(o.points_today, o.daily_goal))
  const max = Math.max(o.daily_goal, ...o.week.map((d) => d.points))
  return (
    <section className="card grid gap-4 sm:grid-cols-3">
      <div>
        <p className="text-xs uppercase muted">Vandaag</p>
        <p className="text-2xl font-bold tabular-nums">{o.points_today} <span className="text-base font-normal muted">/ {o.daily_goal} punten</span></p>
        <div className="mt-2 h-3 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800" role="progressbar" aria-valuenow={done} aria-valuemin={0} aria-valuemax={100} aria-label="Dagdoel">
          <div className={`h-full ${done >= 100 ? 'bg-emerald-500' : 'bg-sky-500'}`} style={{ width: `${done}%` }} />
        </div>
        <p className="mt-1 text-xs muted">{done >= 100 ? 'Dagdoel gehaald ✓' : `Nog ${o.daily_goal - o.points_today} punten voor je dagdoel`}</p>
      </div>
      <div>
        <p className="text-xs uppercase muted">Reeks</p>
        <p className="text-2xl font-bold tabular-nums">{o.streak} <span className="text-base font-normal muted">{o.streak === 1 ? 'dag' : 'dagen'}</span></p>
        <p className="text-xs muted">Dagen met je dagdoel gehaald. Eén gemiste dag per week mag.</p>
      </div>
      <div>
        <p className="text-xs uppercase muted">Afgelopen 7 dagen</p>
        <div className="mt-1 flex h-16 items-end gap-1" aria-label="Punten per dag">
          {o.week.map((d) => (
            <div key={d.day} className="flex flex-1 flex-col items-center gap-0.5">
              <div className={`w-full rounded-t ${d.points >= o.daily_goal ? 'bg-emerald-500' : d.points ? 'bg-sky-400' : 'bg-slate-200 dark:bg-slate-800'}`}
                style={{ height: `${Math.max(4, (48 * d.points) / max)}px` }} title={`${d.day}: ${d.points} punten`} />
              <span className="text-[10px] muted">{DAYS[new Date(d.day + 'T12:00:00').getDay()]}</span>
            </div>
          ))}
        </div>
      </div>
    </section>
  )
}

function ReviewButton({ o, subjectId }: { o: LearnOverview; subjectId?: string }) {
  const { start, busy, error } = useStartLesson()
  const due = subjectId ? (o.stages ?? []).reduce((a, s) => a + s.due, 0) : o.due_total
  return (
    <div>
      <button className="btn btn-primary w-full py-3 text-base sm:w-auto" disabled={busy || !due} onClick={() => start({ kind: 'herhaling', subject_id: subjectId ?? null })}>
        ↻ Herhalen{due ? ` (${due} ${due === 1 ? 'vraag' : 'vragen'} aan de beurt)` : ' – niets aan de beurt'}
      </button>
      <ErrorBox error={error} />
    </div>
  )
}

/** Overzicht van alle vakken (routes). */
export default function Learn() {
  const q = useQuery({ queryKey: ['learn', 'all'], queryFn: () => rpc<LearnOverview>('learn_overview', { p_subject: null }) })
  if (q.error) return <ErrorBox error={q.error} />
  if (!q.data) return <Spinner />
  const o = q.data
  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-semibold">Leerpad</h1>
        <p className="text-sm muted">Korte lessen per thema. Wat je fout hebt, komt terug tot het zit; wat je kent, herhaal je na 1, 3, 7, 14 en 30 dagen. Telt niet mee voor je examenscores.</p>
      </div>
      <TodayCard o={o} />
      <ReviewButton o={o} />
      {o.open_lessons.length > 0 && (
        <section className="card space-y-2">
          <h2 className="font-semibold">Verdergaan</h2>
          {o.open_lessons.map((l) => (
            <Link key={l.id} to={`/leerpad/les/${l.id}`} className="flex items-center justify-between rounded-lg border border-slate-200 p-3 hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800">
              <span>{l.kind === 'herhaling' ? 'Herhaling' : l.kind === 'test' ? 'Etappetest' : 'Les'}{l.stage_key ? <> · <PlainText text={l.stage_key} /></> : null}</span>
              <span className="text-sm muted">nog {l.left} van {l.total} →</span>
            </Link>
          ))}
        </section>
      )}
      {!o.subjects?.length ? <Empty>Er zijn nog geen vragen beschikbaar.</Empty> : (
        <div className="grid gap-3 sm:grid-cols-2">
          {o.subjects.map((s) => (
            <Link key={s.id} to={`/leerpad/${s.id}`} className="card block space-y-2 hover:ring-2 hover:ring-sky-400">
              <div className="flex items-center justify-between gap-2">
                <h2 className="font-semibold">{s.name}</h2>
                {s.due > 0 && <span className="chip chip-info">{s.due} herhalen</span>}
              </div>
              <div className="h-2 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
                <div className="h-full bg-emerald-500" style={{ width: `${pct(s.mastered, s.total)}%` }} />
              </div>
              <p className="text-xs muted">{pct(s.mastered, s.total)}% beheerst · {s.seen} van {s.total} vragen gezien</p>
            </Link>
          ))}
        </div>
      )}
    </div>
  )
}

/** Eén vak: de route met de etappes. */
export function LearnRoute() {
  const { subjectId = '' } = useParams()
  const q = useQuery({ queryKey: ['learn', subjectId], queryFn: () => rpc<LearnOverview>('learn_overview', { p_subject: subjectId }) })
  const { start, busy, error } = useStartLesson()
  if (q.error) return <ErrorBox error={q.error} />
  if (!q.data) return <Spinner />
  const o = q.data
  const stages = o.stages ?? []
  const total = stages.reduce((a, s) => a + s.total, 0)
  const mastered = stages.reduce((a, s) => a + s.mastered, 0)
  const seenStages = stages.filter((s) => s.seen > 0)
  const weakest = seenStages.length > 1 ? [...seenStages].sort((a, b) => a.avg_level - b.avg_level)[0] : null
  const open = (key: string, kind: string) => o.open_lessons.find((l) => l.subject_id === subjectId && l.stage_key === key && l.kind === kind)
  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <div>
        <Link to="/leerpad" className="text-sm muted hover:underline">← Alle vakken</Link>
        <h1 className="text-xl font-semibold">{o.subject?.name}</h1>
        <p className="text-sm muted">{pct(mastered, total)}% beheerst (niveau 4 of 5) · {stages.reduce((a, s) => a + s.seen, 0)} van {total} vragen gezien</p>
        {weakest && <p className="mt-1 text-sm">Zwakste thema: <strong><PlainText text={weakest.name} /></strong></p>}
      </div>
      <ReviewButton o={o} subjectId={subjectId} />
      <ErrorBox error={error} />
      <ol className="relative space-y-4 border-l-2 border-dashed border-sky-300 pl-6 dark:border-sky-800" aria-label="Route">
        {stages.map((s, i) => {
          const m = pct(s.mastered, s.total)
          const seen = pct(s.seen, s.total)
          const ol = open(s.key, 'les')
          const ot = open(s.key, 'test')
          return (
            <li key={s.key} className="relative">
              <span className={`absolute -left-[2.15rem] top-3 flex h-7 w-7 items-center justify-center rounded-full border-2 text-xs font-bold ${s.passed ? 'border-emerald-600 bg-emerald-500 text-white' : seen ? 'border-sky-600 bg-white text-sky-700 dark:bg-slate-900' : 'border-slate-300 bg-white text-slate-500 dark:bg-slate-900'}`} aria-hidden>
                {s.passed ? '✓' : i + 1}
              </span>
              <div className="card space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="font-semibold"><PlainText text={s.name} /></h2>
                  {s.passed ? <span className="chip chip-ok">✓ test gehaald ({Math.round(s.passed.score_pct)}%)</span> : null}
                </div>
                {s.key === 'Gemengd' && <p className="text-xs muted">Kleine thema's samen: <PlainText text={s.topics.join(', ')} /></p>}
                <div className="h-2 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800" aria-label={`${m}% beheerst`}>
                  <div className="h-full bg-sky-300 dark:bg-sky-800" style={{ width: `${seen}%` }}>
                    <div className="h-full bg-emerald-500" style={{ width: seen ? `${(100 * m) / seen}%` : 0 }} />
                  </div>
                </div>
                <p className="text-xs muted">{s.total} vragen · {s.lessons} {s.lessons === 1 ? 'les' : 'lessen'} · {s.seen} gezien · {m}% beheerst{s.due ? ` · ${s.due} te herhalen` : ''}</p>
                <div className="flex flex-wrap gap-2">
                  <button className="btn btn-primary py-2" disabled={busy} onClick={() => start({ kind: 'les', subject_id: subjectId, stage_key: s.key })}>
                    {ol ? `Les verdergaan (nog ${ol.left})` : s.seen >= s.total ? 'Les (oefenen)' : s.seen ? 'Volgende les' : 'Eerste les'}
                  </button>
                  <button className="btn py-2" disabled={busy} onClick={() => start({ kind: 'test', subject_id: subjectId, stage_key: s.key })}>
                    {ot ? 'Test verdergaan' : 'Etappetest'}
                  </button>
                </div>
              </div>
            </li>
          )
        })}
      </ol>
      {!stages.length && <Empty>Dit vak heeft nog geen actieve vragen.</Empty>}
    </div>
  )
}
