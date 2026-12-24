import { useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { downloadFromFunction, errorMessage, formatDate, rpc } from '../../lib/api'
import { Empty, ErrorBox, Notice, PlainText, Spinner } from '../../components/ui'
import { useSubjects } from '../../lib/queries'
import { applyFile, planFile, readExcelFile, readZipFile, type ApplyResult, type ExcelRead, type SubjectPlan, type ZipRead } from '../../lib/importFiles'
import { guessSubject, pairZip } from '../../../shared/import/subjectFiles'
import { FIELD_LABELS, NO_DECISIONS, type Decisions, type FieldKey, type PlanKind, type PlanRow } from '../../../shared/import/plan'

const LETTERS = ['A', 'B', 'C', 'D', 'E']
const KIND: Record<PlanKind, [string, string]> = {
  nieuw: ['nieuw', 'chip-ok'],
  aangevuld: ['aangevuld', 'chip-info'],
  tekst: ['tekst verbeterd', 'chip-info'],
  ongewijzigd: ['ongewijzigd', 'chip-neutral'],
  twijfel: ['twijfel', 'chip-warn'],
  conflict: ['conflict', 'chip-bad'],
  dubbel: ['dubbel in bestand', 'chip-neutral'],
  fout: ['fout', 'chip-bad'],
}
const COUNT_LABELS: Record<string, string> = {
  gebruikers: 'gebruikers', sessies: 'oefensessies en examens', vragen_in_sessies: 'vragen in sessies', antwoorden: 'gegeven antwoorden',
  antwoorden_met_keuze: 'antwoorden met keuze', statistieken: 'statistieken', vlaggen: 'vlaggen', notities: 'notities', meldingen: 'meldingen',
  leerpad_items: 'leerpad: niveaus per vraag', leerpad_antwoorden: 'leerpad: antwoorden', leerpad_dagen: 'leerpad: dagen',
}

interface FileEntry {
  key: string
  file: File
  subjectId: string
  zipName: string
  excel?: ExcelRead
  zip?: ZipRead | null
  plan?: SubjectPlan
  decisions: Decisions
  result?: ApplyResult | null
  error?: string
  filter?: PlanKind | 'figuren' | null
}

interface Batch {
  id: string; file_name: string; created_at: string; committed_at: string | null
  subject_code: number; subject_name: string
  questions: number; active: number; incomplete: number; inactive: number; updated: number
}

function Batches() {
  const qc = useQueryClient()
  const [error, setError] = useState<unknown>(null)
  const batches = useQuery({ queryKey: ['admin-batches'], queryFn: () => rpc<Batch[]>('admin_list_batches') })

  async function setActive(b: Batch, active: boolean) {
    const msg = active
      ? `De vragen van "${b.file_name}" terug actief maken?\n(Vragen zonder juist antwoord blijven verborgen.)`
      : `Alle ${b.questions} vragen die met "${b.file_name}" toegevoegd werden op inactief zetten?\nGebruikers zien ze dan niet meer. Statistieken en oude testresultaten blijven bewaard; je kunt ze later terug activeren.`
    if (!confirm(msg)) return
    setError(null)
    try {
      await rpc('admin_batch_set_active', { p_batch: b.id, p_active: active })
      qc.invalidateQueries()
    } catch (e) {
      setError(e)
    }
  }

  return (
    <section className="card space-y-3">
      <h2 className="font-semibold">Eerdere uploads</h2>
      <p className="text-xs muted">Een upload op inactief zetten verbergt alle vragen die met dat bestand <em>toegevoegd</em> werden. Vragen die er enkel mee bijgewerkt werden, blijven zoals ze zijn.</p>
      <ErrorBox error={error ?? batches.error} />
      {batches.isLoading ? <Spinner /> : !batches.data?.length ? <Empty>Nog geen uploads.</Empty> : (
        <div className="overflow-x-auto">
          <table className="table">
            <thead><tr><th>Datum</th><th>Bestand</th><th>Vak</th><th className="text-right">Toegevoegd</th><th className="text-right">Actief</th><th className="text-right">Inactief</th><th /></tr></thead>
            <tbody>
              {batches.data.map((b) => (
                <tr key={b.id}>
                  <td className="whitespace-nowrap">{formatDate(b.committed_at ?? b.created_at)}</td>
                  <td className="max-w-56 truncate" title={b.file_name}>{b.file_name}</td>
                  <td>{b.subject_code}</td>
                  <td className="text-right tabular-nums">{b.questions}{b.updated ? <span className="muted"> (+{b.updated} bijgewerkt)</span> : null}</td>
                  <td className="text-right tabular-nums">{b.active}{b.incomplete ? <span className="muted"> (+{b.incomplete} onvolledig)</span> : null}</td>
                  <td className="text-right tabular-nums">{b.inactive}</td>
                  <td className="whitespace-nowrap text-right">
                    {b.active + b.incomplete > 0 && <button className="btn btn-sm btn-danger" onClick={() => setActive(b, false)}>Op inactief</button>}
                    {b.inactive > 0 && <button className="btn btn-sm ml-2" onClick={() => setActive(b, true)}>Terug activeren</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}


// ---------------------------------------------------------------------
function CountsTable({ before, after }: { before: Record<string, number>; after: Record<string, number> }) {
  const same = JSON.stringify(before) === JSON.stringify(after)
  return (
    <div className="space-y-1">
      <p className={`text-sm font-medium ${same ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'}`}>
        {same ? '✓ Antwoorden, resultaten en gebruikers: vóór en na gelijk' : '✗ Tellingen verschillen'}
      </p>
      <table className="table text-xs">
        <thead><tr><th /><th className="text-right">vóór</th><th className="text-right">na</th></tr></thead>
        <tbody>
          {Object.keys(before).map((k) => (
            <tr key={k}><td>{COUNT_LABELS[k] ?? k}</td><td className="text-right tabular-nums">{before[k]}</td>
              <td className={`text-right tabular-nums ${before[k] !== after[k] ? 'font-bold text-red-700' : ''}`}>{after[k]}</td></tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function Options({ options, correct }: { options: string[]; correct?: number | null }) {
  return (
    <ul className="space-y-0.5">
      {options.map((o, i) => (
        <li key={i} className={`flex gap-2 rounded px-1 ${i === correct ? 'bg-emerald-50 font-medium text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200' : ''}`}>
          <span className="font-mono">{LETTERS[i]}</span><PlainText text={o} />{i === correct && <span className="ml-auto text-xs">✓ juist</span>}
        </li>
      ))}
    </ul>
  )
}

function RowView({ r, e, set }: { r: PlanRow; e: FileEntry; set: (d: Decisions) => void }) {
  const [open, setOpen] = useState(false)
  const d = e.decisions
  const excel = e.excel!.rows.find((x) => x.row === r.row)!
  const toggle = (list: number[], v: number, on: boolean) => (on ? [...list.filter((x) => x !== v), v] : list.filter((x) => x !== v))
  return (
    <li className="py-2">
      <button className="w-full text-left" onClick={() => setOpen(!open)} aria-expanded={open}>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="font-mono muted">rij {r.row}</span>
          <span className={`chip ${KIND[r.kind][1]}`}>{KIND[r.kind][0]}</span>
          {excel.meta.question_code && <span className="font-mono muted">{excel.meta.question_code}</span>}
          {r.via && r.via !== 'twijfel' && <span className="muted">herkend via {r.via === 'inhoud' ? 'vraag en antwoorden' : r.via === 'tekst' ? 'vraagtekst' : r.via === 'sleutel' ? 'match_sleutel' : r.via === 'code' ? 'vraag_code' : 'id'}</span>}
          {r.fills.length > 0 && <span className="muted">vult aan: {r.fills.map((f) => f.label).join(', ')}</span>}
          {r.correctFill !== null && <span className="muted">juist antwoord: {LETTERS[r.correctFill]}</span>}
          {r.diffs.length > 0 && <span className="text-amber-700 dark:text-amber-400">verschilt: {r.diffs.map((f) => f.label).join(', ')}</span>}
        </div>
        <PlainText text={r.text} className={open ? 'text-sm' : 'line-clamp-2 text-sm'} />
      </button>
      {r.errors.map((m, i) => <p key={i} className="text-xs text-red-700 dark:text-red-400">✗ {m}</p>)}
      {r.conflicts.map((m, i) => <p key={i} className="text-xs text-red-700 dark:text-red-400">⚠ {m}</p>)}
      {r.warnings.map((m, i) => <p key={i} className="text-xs text-amber-700 dark:text-amber-400">! {m}</p>)}

      {r.kind === 'tekst' && r.textChange && (
        <div className="mt-2 grid gap-2 rounded border border-slate-200 p-2 text-sm sm:grid-cols-2 dark:border-slate-700">
          <div><p className="text-xs font-semibold muted">Nu in de vragenbank</p><PlainText text={r.textChange.oldText} /><Options options={r.textChange.oldOptions} /></div>
          <div><p className="text-xs font-semibold muted">Uit Excel</p><PlainText text={r.text} /><Options options={r.options} correct={excel.correct_index} /></div>
          <label className="flex items-center gap-2 text-sm sm:col-span-2">
            <input type="checkbox" checked={!d.skipText.includes(r.row)} onChange={(ev) => set({ ...d, skipText: toggle(d.skipText, r.row, !ev.target.checked) })} />
            Tekstverbetering doorvoeren (de antwoorden behouden hun interne code, bewaarde antwoorden blijven kloppen)
          </label>
        </div>
      )}

      {r.kind === 'twijfel' && (
        <fieldset className="mt-2 space-y-1 rounded border border-amber-300 p-2 text-sm dark:border-amber-700">
          <legend className="px-1 text-xs font-semibold">Is dit dezelfde vraag?</legend>
          <div className="text-xs"><span className="font-semibold">Excel: </span><PlainText text={r.text} /><Options options={r.options} correct={excel.correct_index} /></div>
          {r.candidates.map((c) => (
            <label key={c.id} className="flex items-start gap-2">
              <input type="radio" name={`tw-${e.key}-${r.row}`} checked={d.doubt[String(r.row)] === c.id} onChange={() => set({ ...d, doubt: { ...d.doubt, [r.row]: c.id } })} />
              <span>Ja, dezelfde als {c.code ? <span className="font-mono">{c.code}</span> : 'de bestaande vraag'} ({Math.round(c.score * 100)}% gelijk): <PlainText text={c.text} /></span>
            </label>
          ))}
          <label className="flex items-center gap-2"><input type="radio" name={`tw-${e.key}-${r.row}`} checked={d.doubt[String(r.row)] === 'nieuw'} onChange={() => set({ ...d, doubt: { ...d.doubt, [r.row]: 'nieuw' } })} /> Nee, als nieuwe vraag toevoegen</label>
          <label className="flex items-center gap-2"><input type="radio" name={`tw-${e.key}-${r.row}`} checked={!d.doubt[String(r.row)] || d.doubt[String(r.row)] === 'overslaan'} onChange={() => set({ ...d, doubt: { ...d.doubt, [r.row]: 'overslaan' } })} /> Overslaan</label>
        </fieldset>
      )}

      {open && r.kind !== 'tekst' && r.kind !== 'twijfel' && (
        <div className="mt-2 text-sm"><Options options={r.options} correct={excel.correct_index} /></div>
      )}
      {open && (r.fills.length > 0 || r.diffs.length > 0) && (
        <table className="table mt-2 text-xs">
          <thead><tr><th>Veld</th><th>Nu</th><th>Excel</th><th /></tr></thead>
          <tbody>
            {[...r.fills.map((f) => ({ ...f, fill: true })), ...r.diffs.map((f) => ({ ...f, fill: false }))].map((f) => (
              <tr key={f.field}><td>{f.label}</td><td className="max-w-xs whitespace-pre-wrap"><PlainText text={f.old ?? '—'} /></td>
                <td className="max-w-xs whitespace-pre-wrap"><PlainText text={f.new ?? '—'} /></td>
                <td>{f.fill ? 'wordt aangevuld' : d.takeExcel.includes(f.field) ? 'Excel wordt genomen' : 'huidige blijft'}</td></tr>
            ))}
          </tbody>
        </table>
      )}
      {r.images.some((i) => i.state === 'anders') && (
        <label className="mt-1 flex items-center gap-2 text-xs">
          <input type="checkbox" checked={d.replaceImages.includes(r.row)} onChange={(ev) => set({ ...d, replaceImages: toggle(d.replaceImages, r.row, ev.target.checked) })} />
          Afbeelding met andere inhoud vervangen door die uit het zip-bestand (de oude blijft bewaard voor terugdraaien)
        </label>
      )}
    </li>
  )
}

function FilePlan({ e, update, onApply, busy }: { e: FileEntry; update: (p: Partial<FileEntry>) => void; onApply: () => void; busy: boolean }) {
  const p = e.plan!.plan
  const diffFields = useMemo(() => [...new Set(p.rows.flatMap((r) => r.diffs.map((d) => d.field)))] as FieldKey[], [p])
  const rows = p.rows.filter((r) => !e.filter || (e.filter === 'figuren' ? r.images.some((i) => i.state === 'ontbreekt') : r.kind === e.filter))
  const chips: [PlanKind | 'figuren', string, number][] = [
    ['nieuw', 'nieuw', p.counts.nieuw], ['aangevuld', 'aangevuld', p.counts.aangevuld], ['tekst', 'tekst verbeterd', p.counts.tekst],
    ['ongewijzigd', 'ongewijzigd', p.counts.ongewijzigd], ['twijfel', 'twijfel', p.counts.twijfel], ['conflict', 'conflict', p.counts.conflict],
    ['dubbel', 'dubbel in bestand', p.counts.dubbel], ['fout', 'fout', p.counts.fout], ['figuren', 'figuren ontbreken', p.counts.figuren_ontbreken],
  ]
  const todo = p.counts.nieuw + p.counts.aangevuld + p.counts.tekst
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-1">
        {chips.map(([k, label, n]) => (
          <button key={k} className={`chip ${k === 'figuren' ? (n ? 'chip-warn' : 'chip-neutral') : KIND[k as PlanKind][1]} ${e.filter === k ? 'ring-2 ring-sky-500' : ''}`}
            onClick={() => update({ filter: e.filter === k ? null : k })} aria-pressed={e.filter === k} disabled={!n}>
            {n} {label}
          </button>
        ))}
      </div>
      <p className="text-xs muted">
        {p.notInExcel} vragen van dit vak staan in de vragenbank maar niet in dit bestand (er gebeurt niets mee).
        {e.excel!.incomplete > 0 && ` ${e.excel!.incomplete} vragen in het blad Onvolledig worden niet geïmporteerd.`}
        {p.unusedZip.length > 0 && ` Niet gebruikte afbeeldingen in de zip: ${p.unusedZip.join(', ')}.`}
      </p>
      {e.excel!.problems.length > 0 && <Notice tone="warn"><ul className="list-disc pl-4">{e.excel!.problems.map((x, i) => <li key={i}>{x}</li>)}</ul></Notice>}
      {e.zip?.problems.length ? <Notice tone="warn"><ul className="list-disc pl-4">{e.zip.problems.map((x, i) => <li key={i}>{x}</li>)}</ul></Notice> : null}
      {diffFields.length > 0 && (
        <div className="rounded border border-slate-200 p-2 text-sm dark:border-slate-700">
          <p className="text-xs font-semibold">Verschillen in ingevulde velden: standaard blijft de huidige waarde. Per veld alles uit Excel nemen:</p>
          <div className="mt-1 flex flex-wrap gap-3">
            {diffFields.map((f) => (
              <label key={f} className="flex items-center gap-1 text-xs">
                <input type="checkbox" checked={e.decisions.takeExcel.includes(f)}
                  onChange={(ev) => update({ decisions: { ...e.decisions, takeExcel: ev.target.checked ? [...e.decisions.takeExcel, f] : e.decisions.takeExcel.filter((x) => x !== f) } })} />
                {FIELD_LABELS[f]} ({p.rows.filter((r) => r.diffs.some((d) => d.field === f)).length})
              </label>
            ))}
          </div>
          {p.rows.some((r) => r.diffs.some((d) => d.label.includes('vergrendeld'))) && e.decisions.takeExcel.includes('extra_explanation') && (
            <label className="mt-2 flex items-center gap-1 text-xs">
              <input type="checkbox" checked={!!e.decisions.unlockExtra} onChange={(ev) => update({ decisions: { ...e.decisions, unlockExtra: ev.target.checked } })} />
              Ook extra uitleg vervangen die je zelf overnam uit een notitie (vergrendeld)
            </label>
          )}
        </div>
      )}
      {rows.length === 0 ? <Empty>Geen rijen.</Empty> : (
        <ul className="max-h-[32rem] divide-y divide-slate-100 overflow-y-auto dark:divide-slate-800">
          {rows.slice(0, 300).map((r) => <RowView key={r.row} r={r} e={e} set={(decisions) => update({ decisions })} />)}
        </ul>
      )}
      <div className="flex flex-wrap items-center justify-end gap-3">
        <span className="text-sm muted">{todo} vragen worden toegevoegd of bijgewerkt{p.counts.twijfel ? ', plus de twijfelgevallen die je koppelt' : ''}</span>
        <button className="btn btn-primary" disabled={busy} onClick={onApply}>Dit vak importeren</button>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------
interface LogEntry {
  id: string; subject: string; file_name: string; committed_at: string; undone_at: string | null
  inserted: number | null; updated: number | null; summary: Record<string, number> | null
  counts_before: Record<string, number> | null; counts_after: Record<string, number> | null
  undo: Record<string, number> | null; undoable: boolean
}

function ImportLog() {
  const qc = useQueryClient()
  const [error, setError] = useState<unknown>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const log = useQuery({ queryKey: ['admin-import-log'], queryFn: () => rpc<LogEntry[]>('admin_import_log') })
  async function undo(b: LogEntry) {
    if (!confirm(`De import van "${b.file_name}" (${b.subject}, ${formatDate(b.committed_at)}) terugdraaien?\n\nAangevulde vragen krijgen hun vorige inhoud terug. Nieuwe vragen worden verwijderd, of verborgen als er intussen al antwoorden aan hangen. Antwoorden en resultaten van gebruikers blijven altijd bewaard.\nWijzigingen die je ná deze import met de hand deed aan dezelfde vragen, gaan ook terug.`)) return
    setError(null); setMsg(null)
    try {
      const r = await rpc<Record<string, number>>('admin_import_undo', { p_batch: b.id })
      setMsg(`Teruggedraaid: ${r.restored} vragen hersteld, ${r.deleted} verwijderd, ${r.hidden} verborgen (al beantwoord).`)
      qc.invalidateQueries()
    } catch (e) { setError(e) }
  }
  const rows = (log.data ?? []).filter((b) => b.counts_before)
  return (
    <section className="card space-y-3">
      <h2 className="font-semibold">Importlogboek</h2>
      <ErrorBox error={error ?? log.error} />
      {msg && <Notice tone="ok">{msg}</Notice>}
      {log.isLoading ? <Spinner /> : !rows.length ? <Empty>Nog geen imports met de nieuwe werkwijze.</Empty> : (
        <ul className="divide-y divide-slate-100 text-sm dark:divide-slate-800">
          {rows.map((b) => (
            <li key={b.id} className="flex flex-wrap items-center gap-2 py-2">
              <span className="whitespace-nowrap">{formatDate(b.committed_at)}</span>
              <span className="font-medium">{b.subject}</span>
              <span className="muted max-w-56 truncate" title={b.file_name}>{b.file_name}</span>
              <span className="muted">{b.inserted ?? 0} nieuw, {b.updated ?? 0} bijgewerkt</span>
              {b.counts_before && b.counts_after && JSON.stringify(b.counts_before) === JSON.stringify(b.counts_after) && <span className="chip chip-ok">resultaten gelijk</span>}
              {b.undone_at && <span className="chip chip-neutral">teruggedraaid {formatDate(b.undone_at)}</span>}
              {b.undoable && <button className="btn btn-sm ml-auto" onClick={() => undo(b)}>Terugdraaien</button>}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

// ---------------------------------------------------------------------
export default function AdminImport() {
  const subjects = useSubjects(true)
  const qc = useQueryClient()
  const [entries, setEntries] = useState<FileEntry[]>([])
  const [zips, setZips] = useState<File[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [exportSubject, setExportSubject] = useState('')
  const [drag, setDrag] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  const update = (key: string, p: Partial<FileEntry>) => setEntries((es) => es.map((e) => (e.key === key ? { ...e, ...p } : e)))

  function addFiles(list: FileList | File[]) {
    setError(null)
    const files = [...list]
    const bad = files.filter((f) => !/\.(xlsx|zip)$/i.test(f.name))
    if (bad.length) setError(`Enkel .xlsx- en .zip-bestanden: ${bad.map((f) => f.name).join(', ')} genegeerd.`)
    const newZips = [...zips, ...files.filter((f) => /\.zip$/i.test(f.name) && !zips.some((z) => z.name === f.name))]
    setZips(newZips)
    const zipNames = newZips.map((z) => z.name)
    setEntries((es) => {
      const all = [...es, ...files.filter((f) => /\.xlsx$/i.test(f.name) && !es.some((e) => e.file.name === f.name)).map((f) => ({
        key: crypto.randomUUID(), file: f, subjectId: guessSubject(f.name, subjects.data ?? [])?.id ?? '', zipName: '', decisions: NO_DECISIONS,
      }))]
      return all.map((e) => ({ ...e, zipName: e.zipName || pairZip(e.file.name, zipNames) || '' }))
    })
  }

  async function check() {
    setError(null)
    const dup = entries.map((e) => e.subjectId).filter((s, i, a) => s && a.indexOf(s) !== i)
    if (entries.some((e) => !e.subjectId)) return setError('Kies bij elk Excel-bestand het vak.')
    if (dup.length) return setError('Twee bestanden hebben hetzelfde vak. Eén bestand per vak.')
    for (const e of entries) {
      try {
        setBusy(`${e.file.name} lezen…`)
        const excel = await readExcelFile(e.file)
        const zf = zips.find((z) => z.name === e.zipName)
        const zip = zf ? await readZipFile(zf) : null
        setBusy(`${e.file.name} vergelijken met de vragenbank…`)
        const plan = await planFile(e.subjectId, excel, zip)
        update(e.key, { excel, zip, plan, error: undefined, result: undefined, decisions: NO_DECISIONS, filter: plan.plan.counts.conflict ? 'conflict' : null })
      } catch (err) {
        update(e.key, { error: errorMessage(err), plan: undefined })
      }
    }
    setBusy(null)
  }

  async function apply(e: FileEntry) {
    const s = subjects.data?.find((x) => x.id === e.subjectId)
    const p = e.plan!.plan.counts
    if (!confirm(`${s?.name}: ${p.nieuw} nieuw, ${p.aangevuld} aanvullen, ${p.tekst} tekstverbeteringen${p.twijfel ? `, ${Object.values(e.decisions.doubt).filter((v) => v !== 'overslaan').length} twijfelgevallen volgens je keuze` : ''}.\n\nAlles van dit vak wordt in één keer bewaard, of niets. Doorgaan?`)) return
    setError(null)
    try {
      setBusy(`${e.file.name} importeren…`)
      const result = await applyFile(e.plan!, e.excel!, e.zip ?? null, e.file.name, e.decisions)
      update(e.key, { result: result ?? null, plan: undefined })
      qc.invalidateQueries()
    } catch (err) {
      update(e.key, { error: `Niets bewaard: ${errorMessage(err)}` })
    } finally { setBusy(null) }
  }

  async function download(template: boolean) {
    setError(null)
    try {
      setBusy(template ? 'Sjabloon maken…' : 'Exporteren…')
      await downloadFromFunction('export-xlsx', { subject_id: template ? null : exportSubject }, 'vragen.xlsx')
    } catch (e) { setError(e) } finally { setBusy(null) }
  }

  return (
    <div className="space-y-4">
      <section className="card space-y-4">
        <div>
          <h2 className="font-semibold">Vragen importeren of aanvullen met Excel</h2>
          <p className="text-sm muted">
            Kies of sleep één of meer Excel-bestanden (één per vak) en de bijbehorende zip-bestanden met afbeeldingen (<span className="font-mono">Vak.xlsx</span> + <span className="font-mono">Vak-afbeeldingen.zip</span>).
            De app vult aan: een lege cel wist nooit iets, bestaande vragen houden hun interne code, en antwoorden en resultaten van gebruikers blijven onaangeroerd.
          </p>
        </div>
        <div
          className={`flex flex-col items-center gap-2 rounded-lg border-2 border-dashed p-6 text-center ${drag ? 'border-sky-500 bg-sky-50 dark:bg-sky-950' : 'border-slate-300 dark:border-slate-700'}`}
          onDragOver={(ev) => { ev.preventDefault(); setDrag(true) }} onDragLeave={() => setDrag(false)}
          onDrop={(ev) => { ev.preventDefault(); setDrag(false); addFiles(ev.dataTransfer.files) }}>
          <p className="text-sm">Sleep de bestanden hierheen, of</p>
          <button className="btn" onClick={() => inputRef.current?.click()}>Bestanden kiezen</button>
          <input ref={inputRef} type="file" multiple accept=".xlsx,.zip" className="sr-only" onChange={(ev) => { if (ev.target.files) addFiles(ev.target.files); ev.target.value = '' }} />
        </div>

        {entries.length > 0 && (
          <ul className="space-y-2">
            {entries.map((e) => (
              <li key={e.key} className="grid items-end gap-2 rounded border border-slate-200 p-2 sm:grid-cols-[1fr_1fr_1fr_auto] dark:border-slate-700">
                <div className="min-w-0"><p className="truncate text-sm font-medium" title={e.file.name}>{e.file.name}</p>
                  <p className="text-xs muted">{(e.file.size / 1024 / 1024).toFixed(1)} MB</p></div>
                <label className="text-xs">Vak
                  <select className="input" value={e.subjectId} onChange={(ev) => update(e.key, { subjectId: ev.target.value, plan: undefined })}>
                    <option value="">Kies een vak…</option>
                    {subjects.data?.map((s) => <option key={s.id} value={s.id}>{s.code} {s.name}</option>)}
                  </select></label>
                <label className="text-xs">Afbeeldingen
                  <select className="input" value={e.zipName} onChange={(ev) => update(e.key, { zipName: ev.target.value, plan: undefined })}>
                    <option value="">Geen zip-bestand</option>
                    {zips.map((z) => <option key={z.name} value={z.name}>{z.name}</option>)}
                  </select></label>
                <button className="btn btn-sm" onClick={() => setEntries((es) => es.filter((x) => x.key !== e.key))} aria-label={`${e.file.name} verwijderen`}>✕</button>
              </li>
            ))}
          </ul>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <button className="btn btn-primary" disabled={!entries.length || !!busy} onClick={check}>Controleren</button>
          {busy && <Spinner label={busy} />}
        </div>
        <ErrorBox error={error} />
      </section>

      {entries.filter((e) => e.plan || e.result !== undefined || e.error).map((e) => {
        const s = subjects.data?.find((x) => x.id === e.subjectId)
        return (
          <section key={e.key} className="card space-y-3">
            <h2 className="font-semibold">{s ? `${s.code} ${s.name}` : ''} <span className="font-normal muted">– {e.file.name}{e.zipName ? ` + ${e.zipName}` : ''}</span></h2>
            {e.error && <Notice tone="warn">{e.error}</Notice>}
            {e.result === null && <Notice tone="ok">Niets te doen: alles is al up-to-date.</Notice>}
            {e.result && (
              <>
                <Notice tone="ok">Klaar: {e.result.inserted} nieuwe vragen, {e.result.updated} bijgewerkt.</Notice>
                <CountsTable before={e.result.counts_before} after={e.result.counts_after} />
              </>
            )}
            {e.plan && <FilePlan e={e} update={(p) => update(e.key, p)} onApply={() => apply(e)} busy={!!busy} />}
          </section>
        )
      })}

      <ImportLog />

      <section className="card space-y-2">
        <h2 className="font-semibold">Sjabloon en export</h2>
        <div className="flex flex-wrap items-end gap-2">
          <button className="btn" disabled={!!busy} onClick={() => download(true)}>Leeg sjabloon downloaden</button>
          <select className="input w-auto" value={exportSubject} onChange={(ev) => setExportSubject(ev.target.value)} aria-label="Vak om te exporteren">
            <option value="">Kies een vak…</option>
            {subjects.data?.map((s) => <option key={s.id} value={s.id}>{s.code} {s.name}</option>)}
          </select>
          <button className="btn" disabled={!!busy || !exportSubject} onClick={() => download(false)}>Vragen van dit vak exporteren</button>
        </div>
      </section>

      <Batches />
    </div>
  )
}
