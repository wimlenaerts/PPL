import { useMemo, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { formatDate, rpc } from '../../lib/api'
import { useSubjects } from '../../lib/queries'
import { findDuplicates, type DupGroup, type DupQuestion } from '../../../shared/import/dedup'
import { Empty, ErrorBox, Notice, PlainText, Spinner } from '../../components/ui'

const LETTERS = ['A', 'B', 'C', 'D', 'E']

function saveJson(data: unknown, name: string) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = name
  a.click()
  URL.revokeObjectURL(a.href)
}

const stamp = () => new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')

function QuestionCard({ q, keep, onKeep, name }: { q: DupQuestion; keep: boolean; onKeep: () => void; name: string }) {
  return (
    <label className={`block cursor-pointer rounded-lg border p-3 text-sm ${keep ? 'border-emerald-400 bg-emerald-50/60 dark:border-emerald-700 dark:bg-emerald-950/40' : 'border-slate-200 dark:border-slate-800'}`}>
      <div className="mb-1 flex flex-wrap items-center gap-2 text-xs">
        <input type="radio" name={name} checked={keep} onChange={onKeep} />
        <span className="font-medium">{keep ? 'blijft' : 'wordt samengevoegd'}</span>
        <span className="muted">aangemaakt {formatDate(q.created_at)}</span>
        <span className={`chip ${q.status === 'actief' ? 'chip-ok' : 'chip-neutral'}`}>{q.status}</span>
        {q.correct_index === null && <span className="chip chip-warn">geen antwoord</span>}
        {q.correct_index !== null && !q.answer_confirmed && <span className="chip chip-warn">niet bevestigd</span>}
        {q.explanation && <span className="chip chip-info">uitleg</span>}
        {q.images > 0 && <span className="chip chip-info">{q.images} afb.</span>}
        <span className="muted">{q.usage ?? 0}× beantwoord</span>
      </div>
      <PlainText text={q.text} className="block" />
      <ul className="mt-1 space-y-0.5">
        {q.options.map((o, i) => (
          <li key={i} className={i === q.correct_index ? 'font-medium text-emerald-800 dark:text-emerald-300' : 'muted'}>
            <span className="font-mono">{LETTERS[i]}</span> <PlainText text={o} />{i === q.correct_index && ' ✓'}
          </li>
        ))}
      </ul>
    </label>
  )
}

export default function AdminDuplicates() {
  const subjects = useSubjects(true)
  const qc = useQueryClient()
  const [groups, setGroups] = useState<DupGroup[] | null>(null)
  const [keepOf, setKeepOf] = useState<Record<number, string>>({})
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const subjectName = (id: string) => {
    const s = subjects.data?.find((x) => x.id === id)
    return s ? `${s.code} ${s.name}` : ''
  }

  async function search() {
    setBusy('Zoeken…'); setError(null); setMsg(null)
    try {
      const all = await rpc<DupQuestion[]>('admin_duplicate_candidates')
      const g = findDuplicates(all)
      setGroups(g)
      setKeepOf(Object.fromEntries(g.map((x, i) => [i, x.keep])))
    } catch (e) {
      setError(e)
    } finally {
      setBusy(null)
    }
  }

  const exact = useMemo(() => (groups ?? []).map((g, i) => ({ g, i })).filter((x) => x.g.kind === 'dubbel'), [groups])
  const near = useMemo(() => (groups ?? []).map((g, i) => ({ g, i })).filter((x) => x.g.kind === 'bijna'), [groups])

  /** Back-up (download) en daarna samenvoegen. De database bewaart elke verwijderde vraag ook zelf. */
  async function merge(items: { g: DupGroup; i: number }[], label: string) {
    const n = items.reduce((a, x) => a + x.g.questions.length - 1, 0)
    if (!confirm(`${label}: ${n} ${n === 1 ? 'vraag wordt' : 'vragen worden'} samengevoegd met de vraag die blijft.\n\n` +
      'Eerst wordt een back-up van de volledige vragenbank gedownload. Antwoordgeschiedenis, statistieken, vlaggen, notities en meldingen gaan naar de vraag die blijft.\n\nDoorgaan?')) return
    setError(null); setMsg(null)
    try {
      setBusy('Back-up maken…')
      saveJson(await rpc<unknown>('admin_export'), `vragenbank-voor-samenvoegen-${stamp()}.json`)
      let done = 0
      for (const { g, i } of items) {
        const keep = keepOf[i] ?? g.keep
        setBusy(`Samenvoegen… (${done + 1}/${items.length})`)
        await rpc('admin_merge_questions', { p_keep: keep, p_remove: g.questions.map((q) => q.id).filter((id) => id !== keep) })
        done++
      }
      setMsg(`${done} ${done === 1 ? 'groep' : 'groepen'} samengevoegd.`)
      qc.invalidateQueries()
      await search()
    } catch (e) {
      setError(e)
    } finally {
      setBusy(null)
    }
  }

  function Group({ g, i }: { g: DupGroup; i: number }) {
    return (
      <li className="space-y-2 py-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs muted">{subjectName(g.subject_id)} · {g.reason}</div>
          <button className="btn btn-sm" disabled={!!busy} onClick={() => merge([{ g, i }], 'Deze groep samenvoegen')}>Samenvoegen</button>
        </div>
        <div className="grid gap-2 md:grid-cols-2">
          {g.questions.map((q) => (
            <QuestionCard key={q.id} q={q} name={`keep-${i}`} keep={(keepOf[i] ?? g.keep) === q.id} onKeep={() => setKeepOf({ ...keepOf, [i]: q.id })} />
          ))}
        </div>
      </li>
    )
  }

  return (
    <div className="space-y-4">
      <section className="card space-y-3">
        <h2 className="font-semibold">Dubbels zoeken</h2>
        <p className="text-sm muted">
          Twee vragen zijn dubbel als ze in hetzelfde vak staan en dezelfde vraagtekst en antwoordmogelijkheden hebben
          (los van hoofdletters, accenten, leestekens, de volgorde van de antwoorden en een nummer vooraan zoals "(nr.12)").
          Voorgesteld blijft de vraag met de meeste informatie (juist antwoord, bevestigd, uitleg, afbeelding), bij gelijkstand de oudste. Je kunt dat per groep wijzigen.
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <button className="btn btn-primary" disabled={!!busy} onClick={search}>Dubbels zoeken</button>
          {exact.length > 0 && <button className="btn" disabled={!!busy} onClick={() => merge(exact, 'Alle echte dubbels samenvoegen')}>Alle {exact.length} echte dubbels samenvoegen</button>}
          {busy && <Spinner label={busy} />}
        </div>
        <ErrorBox error={error} />
        {msg && <Notice tone="ok">{msg}</Notice>}
      </section>

      {groups && (
        <>
          <section className="card">
            <h2 className="font-semibold">Echte dubbels ({exact.length})</h2>
            {exact.length === 0 ? <Empty>Geen dubbels gevonden.</Empty> : (
              <ul className="divide-y divide-slate-100 dark:divide-slate-800">{exact.map((x) => <Group key={x.i} {...x} />)}</ul>
            )}
          </section>
          <section className="card">
            <h2 className="font-semibold">Bijna-dubbels ({near.length})</h2>
            <p className="text-sm muted">Zelfde vraagtekst met licht andere antwoorden of een ander juist antwoord. Beslis zelf: samenvoegen, of de vraag aanpassen in Beheer › Vragen.</p>
            {near.length === 0 ? <Empty>Geen bijna-dubbels gevonden.</Empty> : (
              <ul className="divide-y divide-slate-100 dark:divide-slate-800">{near.map((x) => <Group key={x.i} {...x} />)}</ul>
            )}
          </section>
        </>
      )}
    </div>
  )
}
