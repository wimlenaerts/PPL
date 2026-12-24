import { useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../../lib/supabase'
import { callFunction, downloadFromFunction, formatDate, rpc } from '../../lib/api'
import type { CommitResult, CommitRow, ImportPreview, PreviewRow, RowAction } from '../../../shared/import/preview'
import { Empty, ErrorBox, Notice, PlainText, Seg, Spinner } from '../../components/ui'
import { useSubjects } from '../../lib/queries'

const LETTERS = ['A', 'B', 'C', 'D', 'E']
const ACTION: Record<RowAction, [string, string]> = {
  nieuw: ['nieuw', 'chip-ok'],
  bijwerken: ['bijwerken', 'chip-info'],
  aanvullen: ['bestaat al – aanvullen', 'chip-info'],
  ongewijzigd: ['ongewijzigd', 'chip-neutral'],
  bestaat_al: ['bestaat al – overgeslagen', 'chip-neutral'],
  dubbel_in_bestand: ['dubbel in bestand – overgeslagen', 'chip-neutral'],
  fout: ['fout', 'chip-bad'],
}
/** rijen die iets wegschrijven */
const importable = (a: RowAction) => a === 'nieuw' || a === 'bijwerken' || a === 'aanvullen'
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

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

function RowDetail({ r }: { r: PreviewRow }) {
  return (
    <div className="space-y-2 text-sm">
      <p><PlainText text={r.text} /></p>
      <ul className="space-y-0.5">
        {r.options.map((o, i) => (
          <li key={i} className={`flex gap-2 rounded px-2 py-0.5 ${i === r.correct_index ? 'bg-emerald-50 font-medium text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200' : ''}`}>
            <span className="font-mono">{LETTERS[i]}</span><PlainText text={o} />{i === r.correct_index && <span className="ml-auto text-xs">✓ juist</span>}
          </li>
        ))}
      </ul>
      {r.explanation && <p className="muted"><span className="font-medium">Uitleg: </span><PlainText text={r.explanation} /></p>}
      {r.images.length > 0 && <p className="text-xs muted">Afbeeldingen: {r.images.join(', ')}</p>}
      {!r.answer_confirmed && <span className="chip chip-warn">niet bevestigd</span>}
      {r.status === 'inactief' && <span className="chip chip-neutral ml-1">inactief</span>}
    </div>
  )
}

export default function AdminImport() {
  const subjects = useSubjects(true)
  const qc = useQueryClient()
  const [subjectId, setSubjectId] = useState('')
  const [xlsx, setXlsx] = useState<File | null>(null)
  const [zip, setZip] = useState<File | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [preview, setPreview] = useState<ImportPreview | null>(null)
  const [include, setInclude] = useState<Record<number, boolean>>({})
  const [open, setOpen] = useState<number | null>(null)
  const [filter, setFilter] = useState<'alle' | 'import' | 'dubbel' | 'fout'>('alle')
  const [result, setResult] = useState<CommitResult | null>(null)
  const [inputKey, setInputKey] = useState(0)
  const subject = subjects.data?.find((s) => s.id === subjectId)

  async function download(template: boolean) {
    setError(null)
    try {
      setBusy(template ? 'Sjabloon maken…' : 'Exporteren…')
      await downloadFromFunction('export-xlsx', { subject_id: template ? null : subjectId }, 'vragen.xlsx')
    } catch (e) {
      setError(e)
    } finally {
      setBusy(null)
    }
  }

  async function upload(file: File, ext: 'xlsx' | 'zip') {
    const path = `uploads/${crypto.randomUUID()}.${ext}`
    const { error: upErr } = await supabase.storage.from('imports').upload(path, file, { contentType: ext === 'xlsx' ? XLSX : 'application/zip' })
    if (upErr) throw upErr
    return path
  }

  async function process() {
    if (!xlsx || !subjectId) return
    setError(null); setResult(null); setPreview(null)
    if (!xlsx.name.toLowerCase().endsWith('.xlsx')) return setError('Kies een Excel-bestand (.xlsx).')
    if (zip && !zip.name.toLowerCase().endsWith('.zip')) return setError('Afbeeldingen moeten in een .zip-bestand.')
    if (xlsx.size > 50 * 1024 * 1024 || (zip && zip.size > 50 * 1024 * 1024)) return setError('Een bestand is groter dan 50 MB.')
    try {
      setBusy('Bestanden uploaden…')
      const xlsxPath = await upload(xlsx, 'xlsx')
      const zipPath = zip ? await upload(zip, 'zip') : null
      setBusy('Controleren…')
      const p = await callFunction<ImportPreview>('import-parse', { subject_id: subjectId, xlsx_path: xlsxPath, zip_path: zipPath, file_name: xlsx.name })
      setPreview(p)
      setInclude(Object.fromEntries(p.rows.map((r) => [r.row, importable(r.action)])))
      setFilter(p.counts.fout ? 'fout' : 'alle')
    } catch (e) {
      setError(e)
    } finally {
      setBusy(null)
    }
  }

  const selected = useMemo(() => preview?.rows.filter((r) => include[r.row] && importable(r.action)) ?? [], [preview, include])
  const shown = preview?.rows.filter((r) => filter === 'alle' || (filter === 'fout' ? r.action === 'fout' : filter === 'dubbel' ? r.action === 'bestaat_al' || r.action === 'dubbel_in_bestand' || r.action === 'aanvullen' : importable(r.action))) ?? []

  async function commit() {
    if (!preview || !selected.length) return
    const n = selected.filter((r) => r.action === 'nieuw').length
    const u = selected.length - n
    if (!confirm(`${n} nieuwe vragen toevoegen en ${u} bestaande bijwerken of aanvullen in ${subject?.code} ${subject?.name}?`)) return
    setError(null)
    try {
      setBusy('Opslaan…')
      const rows: CommitRow[] = selected.map((r) => ({
        row: r.row, id: r.action === 'nieuw' ? null : r.id, text: r.text, options: r.options, correct_index: r.correct_index,
        answer_confirmed: r.answer_confirmed, explanation: r.explanation, images: r.images, status: r.status, meta: r.meta,
      }))
      setResult(await callFunction<CommitResult>('import-commit', { batch_id: preview.batch_id, rows }))
      setPreview(null)
      setXlsx(null)
      setZip(null)
      setInputKey((k) => k + 1)
      setInputKey((k) => k + 1)
      qc.invalidateQueries()
    } catch (e) {
      setError(e)
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="space-y-4">
      <section className="card space-y-4">
        <div>
          <h2 className="font-semibold">Vragen importeren of bijwerken met Excel</h2>
          <p className="text-sm muted">
            Eén Excel-bestand per vak, één rij per vraag. Download het lege sjabloon, of exporteer de bestaande vragen van een vak om ze aan te passen en terug te uploaden.
            Het tabblad "Uitleg" in het bestand beschrijft elke kolom.
          </p>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label className="label" htmlFor="imp-vak">Vak</label>
            <select id="imp-vak" className="input" value={subjectId} onChange={(e) => { setSubjectId(e.target.value); setPreview(null) }}>
              <option value="">Kies een vak…</option>
              {subjects.data?.map((s) => <option key={s.id} value={s.id}>{s.code} {s.name}</option>)}
            </select>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <button className="btn" disabled={!!busy} onClick={() => download(true)}>Leeg sjabloon downloaden</button>
            <button className="btn" disabled={!!busy || !subjectId} onClick={() => download(false)}>Vragen van dit vak exporteren</button>
          </div>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label className="label" htmlFor="imp-xlsx">Excel-bestand (.xlsx)</label>
            <input key={`x${inputKey}`} id="imp-xlsx" className="input" type="file" accept=".xlsx" onChange={(e) => setXlsx(e.target.files?.[0] ?? null)} />
          </div>
          <div>
            <label className="label" htmlFor="imp-zip">Afbeeldingen (.zip, optioneel)</label>
            <input key={`z${inputKey}`} id="imp-zip" className="input" type="file" accept=".zip" onChange={(e) => setZip(e.target.files?.[0] ?? null)} />
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <button className="btn btn-primary" disabled={!xlsx || !subjectId || !!busy} onClick={process}>Controleren</button>
          {busy && <Spinner label={busy} />}
        </div>
        <ErrorBox error={error} />
        {result && (
          <Notice tone={result.failed ? 'warn' : 'ok'}>
            Klaar: {result.added} toegevoegd, {result.updated} bijgewerkt
            {result.unchanged ? `, ${result.unchanged} ongewijzigd` : ''}{result.existing ? `, ${result.existing} bestonden al` : ''}
            {result.failed ? `, ${result.failed} mislukt (${result.results.filter((r) => r.result === 'fout').map((r) => `rij ${r.row}: ${r.message}`).join('; ')})` : ''}.
            {result.incomplete ? ` ${result.incomplete} vragen zonder juist antwoord blijven verborgen tot je het antwoord invult.` : ''}
          </Notice>
        )}
      </section>

      {preview && (
        <section className="card space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-semibold">Voorbeeld: {preview.file_name}</h2>
            <div className="flex flex-wrap gap-1 text-xs">
              {(Object.keys(ACTION) as RowAction[]).filter((a) => preview.counts[a]).map((a) => (
                <span key={a} className={`chip ${ACTION[a][1]}`}>{preview.counts[a]} {ACTION[a][0]}</span>
              ))}
            </div>
          </div>
          <p className="text-sm" aria-live="polite">
            <strong>{preview.counts.nieuw}</strong> nieuw · <strong>{preview.counts.bijwerken + preview.counts.aanvullen}</strong> bijgewerkt
            {preview.counts.aanvullen ? <span className="muted"> (waarvan {preview.counts.aanvullen} aangevuld)</span> : null}
            {' '}· <strong>{preview.counts.bestaat_al + preview.counts.dubbel_in_bestand}</strong> overgeslagen als dubbel
            {preview.counts.ongewijzigd ? <> · <strong>{preview.counts.ongewijzigd}</strong> ongewijzigd</> : null}
            {' '}· <strong>{preview.counts.fout}</strong> fout
          </p>
          {preview.problems.length > 0 && (
            <Notice tone="warn"><ul className="list-disc pl-4">{preview.problems.map((p, i) => <li key={i}>{p}</li>)}</ul></Notice>
          )}
          {preview.counts.fout > 0 && <p className="text-sm text-red-700 dark:text-red-400">Rijen met een fout worden niet geïmporteerd. Verbeter ze in Excel en upload opnieuw, of importeer eerst de rest.</p>}
          <Seg value={filter} onChange={setFilter} label="Filter" options={[
            { value: 'alle', label: `Alle (${preview.rows.length})` },
            { value: 'import', label: `Te importeren (${preview.counts.nieuw + preview.counts.bijwerken + preview.counts.aanvullen})` },
            { value: 'dubbel', label: `Bestaat al (${preview.counts.bestaat_al + preview.counts.dubbel_in_bestand + preview.counts.aanvullen})` },
            { value: 'fout', label: `Fouten (${preview.counts.fout})` },
          ]} />
          {shown.length === 0 ? <Empty>Geen rijen.</Empty> : (
            <ul className="divide-y divide-slate-100 dark:divide-slate-800">
              {shown.map((r) => {
                const canImport = importable(r.action)
                return (
                  <li key={r.row} className="py-2">
                    <div className="flex items-start gap-3">
                      <input type="checkbox" className="mt-1" disabled={!canImport} checked={!!include[r.row] && canImport}
                        onChange={(e) => setInclude({ ...include, [r.row]: e.target.checked })} aria-label={`Rij ${r.row} importeren`} />
                      <button className="min-w-0 flex-1 text-left" onClick={() => setOpen(open === r.row ? null : r.row)} aria-expanded={open === r.row}>
                        <div className="flex flex-wrap items-center gap-2 text-xs">
                          <span className="font-mono muted">rij {r.row}</span>
                          <span className={`chip ${ACTION[r.action][1]}`}>{ACTION[r.action][0]}</span>
                          {r.correct_index !== null ? <span className="muted">juist: {LETTERS[r.correct_index]}</span> : <span className="chip chip-warn">geen antwoord</span>}
                          {r.changes.length > 0 && <span className="muted">wijzigt: {r.changes.join(', ')}</span>}
                        </div>
                        {open !== r.row && <PlainText text={r.text} className="line-clamp-2 text-sm" />}
                        {r.errors.map((m, i) => <p key={i} className="text-xs text-red-700 dark:text-red-400">✗ {m}</p>)}
                        {r.warnings.map((m, i) => <p key={i} className="text-xs text-amber-700 dark:text-amber-400">! {m}</p>)}
                      </button>
                    </div>
                    {open === r.row && <div className="ml-7 mt-2"><RowDetail r={r} /></div>}
                  </li>
                )
              })}
            </ul>
          )}
          <div className="flex flex-wrap items-center justify-end gap-3">
            <span className="text-sm muted">{selected.length} rijen geselecteerd</span>
            <button className="btn btn-primary" disabled={!selected.length || !!busy} onClick={commit}>Bevestigen en opslaan</button>
          </div>
        </section>
      )}

      <Batches />
    </div>
  )
}
