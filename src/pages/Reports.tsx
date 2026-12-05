import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../lib/supabase'
import { formatDate, formatDuration, rpc } from '../lib/api'
import { subjectLabel, useSubjects } from '../lib/queries'
import type { AttemptRow } from '../lib/types'
import { Empty, ErrorBox, PageHeader, ScoreChip, Seg, Spinner } from '../components/ui'

interface Totals { tests: number; unique_seen: number; answers_total: number; avg_score: number | null; time_s: number }
interface Progress {
  id: string; code: number; name: string; pass_mark: number
  total: number; seen: number; answer_score: number | null; test_score: number | null; last_reset: string | null
  weak_sections: { section_id: string; name: string; score_pct: number; answered: number }[]
}

const PAGE = 25

function TestResults() {
  const subjects = useSubjects()
  const [subjectId, setSubjectId] = useState('')
  const [mode, setMode] = useState<'' | 'oefen' | 'examen'>('')
  const [result, setResult] = useState<'' | 'geslaagd' | 'niet'>('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [page, setPage] = useState(0)
  const totals = useQuery({ queryKey: ['report_totals'], queryFn: () => rpc<Totals>('report_totals'), refetchOnMount: 'always' })
  const list = useQuery({
    queryKey: ['report_attempts', subjectId, mode, result, from, to, page],
    refetchOnMount: 'always',
    queryFn: async () => {
      let q = supabase
        .from('attempts')
        .select('*', { count: 'exact' })
        .eq('kind', 'test')
        .eq('status', 'ingediend')
        .order('submitted_at', { ascending: false })
        .range(page * PAGE, page * PAGE + PAGE - 1)
      if (subjectId === 'alle') q = q.is('subject_id', null)
      else if (subjectId) q = q.eq('subject_id', subjectId)
      if (mode) q = q.eq('mode', mode)
      if (result) q = q.eq('passed', result === 'geslaagd')
      if (from) q = q.gte('submitted_at', new Date(`${from}T00:00:00`).toISOString())
      if (to) q = q.lt('submitted_at', new Date(new Date(`${to}T00:00:00`).getTime() + 86_400_000).toISOString())
      const { data, error, count } = await q
      if (error) throw error
      return { rows: data as AttemptRow[], count: count ?? 0 }
    },
  })
  const t = totals.data
  const reset = (f: () => void) => { f(); setPage(0) }
  const pages = Math.max(1, Math.ceil((list.data?.count ?? 0) / PAGE))

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {[
          ['Ingediende tests', t ? String(t.tests) : '…'],
          ['Gemiddelde score', t ? (t.avg_score === null ? '–' : `${Number(t.avg_score).toFixed(0)}%`) : '…'],
          ['Verschillende vragen gezien', t ? String(t.unique_seen) : '…'],
          ['Antwoorden gegeven', t ? String(t.answers_total) : '…'],
          ['Totale oefentijd', t ? formatDuration(t.time_s) : '…'],
        ].map(([l, v]) => (
          <div key={l} className="card"><div className="text-sm muted">{l}</div><div className="mt-1 text-xl font-semibold tabular-nums">{v}</div></div>
        ))}
      </div>

      <section className="card space-y-3">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <div>
            <label className="label" htmlFor="r-vak">Vak</label>
            <select id="r-vak" className="input" value={subjectId} onChange={(e) => reset(() => setSubjectId(e.target.value))}>
              <option value="">Alle tests</option>
              <option value="alle">Gemengd (alle vakken)</option>
              {subjects.data?.map((s) => <option key={s.id} value={s.id}>{s.code} {s.name}</option>)}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="r-modus">Modus</label>
            <select id="r-modus" className="input" value={mode} onChange={(e) => reset(() => setMode(e.target.value as typeof mode))}>
              <option value="">Beide</option><option value="oefen">Oefenmodus</option><option value="examen">Examenmodus</option>
            </select>
          </div>
          <div>
            <label className="label" htmlFor="r-res">Resultaat</label>
            <select id="r-res" className="input" value={result} onChange={(e) => reset(() => setResult(e.target.value as typeof result))}>
              <option value="">Alle</option><option value="geslaagd">Geslaagd</option><option value="niet">Niet geslaagd</option>
            </select>
          </div>
          <div>
            <label className="label" htmlFor="r-van">Van</label>
            <input id="r-van" type="date" className="input" value={from} onChange={(e) => reset(() => setFrom(e.target.value))} />
          </div>
          <div>
            <label className="label" htmlFor="r-tot">Tot en met</label>
            <input id="r-tot" type="date" className="input" value={to} onChange={(e) => reset(() => setTo(e.target.value))} />
          </div>
        </div>

        <ErrorBox error={list.error ?? totals.error} />
        {list.isLoading ? <Spinner /> : !list.data?.rows.length ? <Empty>Geen tests gevonden.</Empty> : (
          <div className="overflow-x-auto">
            <table className="table">
              <thead>
                <tr><th>Datum</th><th>Vak</th><th>Modus</th><th className="text-right">Juist</th><th className="text-right">Score</th><th className="text-right">Tijd</th><th /></tr>
              </thead>
              <tbody>
                {list.data.rows.map((a) => (
                  <tr key={a.id}>
                    <td className="whitespace-nowrap">{formatDate(a.submitted_at)}</td>
                    <td>{subjectLabel(subjects.data, a.subject_id)}</td>
                    <td>{a.mode === 'examen' ? 'examen' : 'oefenen'}</td>
                    <td className="text-right tabular-nums">{a.correct}/{a.total}</td>
                    <td className="text-right"><ScoreChip score={a.score_pct} pass={a.pass_mark ?? 75} /></td>
                    <td className="text-right tabular-nums">{formatDuration(a.time_used_s)}</td>
                    <td className="text-right"><Link className="btn btn-sm" to={`/test/${a.id}`}>Nakijken</Link></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {pages > 1 && (
          <div className="flex items-center justify-between text-sm">
            <button className="btn btn-sm" disabled={page === 0} onClick={() => setPage(page - 1)}>← Vorige</button>
            <span className="muted">Pagina {page + 1} van {pages} · {list.data?.count} tests</span>
            <button className="btn btn-sm" disabled={page + 1 >= pages} onClick={() => setPage(page + 1)}>Volgende →</button>
          </div>
        )}
      </section>
    </div>
  )
}

function SubjectProgress() {
  const qc = useQueryClient()
  const [error, setError] = useState<unknown>(null)
  const progress = useQuery({ queryKey: ['report_progress'], queryFn: () => rpc<Progress[]>('report_progress'), refetchOnMount: 'always' })

  async function reset(p: Progress) {
    if (!confirm(`Voortgang van ${p.code} ${p.name} resetten?\n\nJe statistieken voor dit vak (gezien, fout, moeilijk) worden gewist. Je testgeschiedenis blijft bewaard, maar telt niet meer mee in de gemiddelden.`)) return
    setError(null)
    try {
      await rpc('reset_progress', { p_subject: p.id })
      qc.invalidateQueries()
    } catch (e) {
      setError(e)
    }
  }

  if (progress.isLoading) return <Spinner />
  return (
    <div className="space-y-3">
      <ErrorBox error={error ?? progress.error} />
      <div className="grid gap-3 md:grid-cols-2">
        {progress.data?.map((p) => {
          const pct = p.total ? Math.round((p.seen / p.total) * 100) : 0
          return (
            <section key={p.id} className="card space-y-3">
              <div className="flex items-start justify-between gap-2">
                <h2 className="font-semibold"><span className="mr-1 font-mono muted">{p.code}</span>{p.name}</h2>
                <button className="btn btn-sm shrink-0" onClick={() => reset(p)} disabled={!p.seen && !p.test_score}>Reset</button>
              </div>
              <div>
                <div className="mb-1 flex justify-between text-sm"><span className="muted">Gezien</span><span className="tabular-nums">{p.seen} van {p.total} ({pct}%)</span></div>
                <div className="h-2 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                  <div className="h-full rounded-full bg-sky-600 dark:bg-sky-500" style={{ width: `${pct}%` }} />
                </div>
              </div>
              <dl className="grid grid-cols-2 gap-2 text-sm">
                <div><dt className="muted">Juist in tests</dt><dd>{p.answer_score === null ? '–' : `${Number(p.answer_score).toFixed(0)}%`}</dd></div>
                <div><dt className="muted">Gemiddelde testscore</dt><dd><ScoreChip score={p.test_score} pass={p.pass_mark} /></dd></div>
              </dl>
              {p.weak_sections.length > 0 && (
                <div className="text-sm">
                  <div className="muted">Zwakste onderdelen</div>
                  <ul>{p.weak_sections.map((w) => <li key={w.section_id} className="flex justify-between gap-2"><span className="truncate">{w.name}</span><span className="tabular-nums">{Number(w.score_pct).toFixed(0)}%</span></li>)}</ul>
                </div>
              )}
              {p.last_reset && <p className="text-xs muted">Laatste reset: {formatDate(p.last_reset)}</p>}
            </section>
          )
        })}
      </div>
    </div>
  )
}

export default function Reports() {
  const [tab, setTab] = useState<'tests' | 'voortgang'>('tests')
  return (
    <div className="space-y-4">
      <PageHeader title="Rapporten">
        <Seg label="Rapport" value={tab} onChange={setTab} options={[{ value: 'tests', label: 'Testresultaten' }, { value: 'voortgang', label: 'Voortgang per vak' }]} />
      </PageHeader>
      {tab === 'tests' ? <TestResults /> : <SubjectProgress />}
    </div>
  )
}
