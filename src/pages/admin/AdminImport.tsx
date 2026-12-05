import { useEffect, useMemo, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { supabase } from '../../lib/supabase'
import { callFunction } from '../../lib/api'
import type { CommitItem, CommitResult, ImportPreview, PreviewQuestion } from '../../../shared/import/preview'
import { ErrorBox, Notice, PlainText, Spinner } from '../../components/ui'
import QuestionEditor, { editableProblems, type EditableQuestion } from '../../components/QuestionEditor'
import { useSubjects } from '../../lib/queries'

const STATUS_LABEL: Record<PreviewQuestion['status'], [string, string]> = {
  actief: ['klaar', 'chip-ok'],
  onvolledig: ['onvolledig', 'chip-warn'],
  overgeslagen: ['overgeslagen', 'chip-neutral'],
  dubbel: ['dubbel', 'chip-info'],
  bestaat_al: ['bestaat al', 'chip-info'],
}

function refLabel(ref: string | null) {
  if (!ref) return ''
  const [p, n] = ref.split('-')
  return `deel ${p} vraag ${n}`
}

function ImportImages({ paths }: { paths: string[] }) {
  const [urls, setUrls] = useState<string[]>([])
  useEffect(() => {
    if (!paths.length) return
    supabase.storage.from('imports').createSignedUrls(paths, 600).then(({ data }) => {
      setUrls((data ?? []).map((d) => d.signedUrl).filter((u): u is string => !!u))
    })
  }, [paths])
  if (!paths.length) return null
  return (
    <div className="flex flex-wrap gap-2">
      {urls.map((u) => <img key={u} src={u} alt="Afbeelding bij de vraag" className="max-h-40 rounded border border-slate-200 dark:border-slate-700" />)}
    </div>
  )
}

export default function AdminImport() {
  const subjects = useSubjects(true)
  const qc = useQueryClient()
  const [subjectId, setSubjectId] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [preview, setPreview] = useState<ImportPreview | null>(null)
  const [edits, setEdits] = useState<Record<string, EditableQuestion>>({})
  const [include, setInclude] = useState<Record<string, boolean>>({})
  const [editing, setEditing] = useState<string | null>(null)
  const [onlyIssues, setOnlyIssues] = useState(false)
  const [result, setResult] = useState<CommitResult | null>(null)

  async function process() {
    if (!file || !subjectId) return
    setError(null); setResult(null); setPreview(null)
    if (!file.name.toLowerCase().endsWith('.docx')) return setError(new Error('Kies een .docx-bestand.'))
    if (file.size > 25 * 1024 * 1024) return setError(new Error('Bestand is te groot (max. 25 MB).'))
    try {
      setBusy('Bestand uploaden…')
      const path = `uploads/${crypto.randomUUID()}.docx`
      const { error: upErr } = await supabase.storage.from('imports').upload(path, file, {
        contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      })
      if (upErr) throw upErr
      setBusy('Bestand verwerken…')
      const p = await callFunction<ImportPreview>('import-parse', { subject_id: subjectId, storage_path: path, file_name: file.name })
      setPreview(p)
      setEdits({})
      setInclude(Object.fromEntries(p.parts.flatMap((pt) => pt.questions.map((q) => [q.ref, q.include]))))
    } catch (e) {
      setError(e)
    } finally {
      setBusy(null)
    }
  }

  const current = (q: PreviewQuestion): EditableQuestion =>
    edits[q.ref] ?? { text: q.text, options: q.options, correct_index: q.correct_index, answer_confirmed: q.answer_confirmed, explanation: q.explanation, topic: q.topic }

  const selected = useMemo(() => {
    if (!preview) return []
    return preview.parts.flatMap((p) =>
      p.questions.filter((q) => include[q.ref] && q.status !== 'overgeslagen' && q.status !== 'bestaat_al').map((q) => ({ part: p, q })),
    )
  }, [preview, include])

  const problems = selected.flatMap(({ q }) => editableProblems(current(q)).map((m) => `${refLabel(q.ref)}: ${m}`))

  async function commit() {
    if (!preview) return
    setError(null)
    const items: CommitItem[] = selected.map(({ part, q }) => {
      const v = current(q)
      const options = v.options.map((o) => o.trim())
      return {
        ref: q.ref,
        section_name: part.name,
        section_order: part.order,
        topic: v.topic?.trim() || null,
        text: v.text.trim(),
        options,
        correct_index: v.correct_index,
        answer_confirmed: v.answer_confirmed,
        explanation: v.explanation?.trim() || null,
        images: q.images,
      }
    })
    try {
      setBusy('Vragen toevoegen…')
      const r = await callFunction<CommitResult>('import-commit', { batch_id: preview.batch_id, items })
      setResult(r)
      setPreview(null)
      qc.invalidateQueries()
    } catch (e) {
      setError(e)
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="space-y-4">
      <section className="card space-y-3">
        <h2 className="font-semibold">Vragen importeren uit Word</h2>
        <p className="text-sm muted">
          Kies het vak en een .docx-bestand. Je krijgt eerst een voorbeeld; er wordt pas iets toegevoegd als je bevestigt.
          Opnieuw hetzelfde bestand importeren geeft geen dubbels en wist geen statistieken.
        </p>
        <div className="grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
          <select className="input" value={subjectId} onChange={(e) => setSubjectId(e.target.value)} aria-label="Vak">
            <option value="">— kies een vak —</option>
            {subjects.data?.map((s) => <option key={s.id} value={s.id}>{s.code} {s.name}</option>)}
          </select>
          <input className="input" type="file" accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document" onChange={(e) => setFile(e.target.files?.[0] ?? null)} aria-label="Word-bestand" />
          <button className="btn btn-primary" disabled={!file || !subjectId || !!busy} onClick={process}>Verwerken</button>
        </div>
        {busy && <Spinner label={busy} />}
        <ErrorBox error={error} />
        {result && (
          <Notice tone="ok">
            Import voltooid: {result.added} vragen toegevoegd
            {result.incomplete ? ` (waarvan ${result.incomplete} onvolledig: vul het antwoord in bij Beheer › Vragen)` : ''}
            {result.existing ? `, ${result.existing} bestonden al` : ''}
            {result.invalid ? `, ${result.invalid} ongeldig` : ''}.
          </Notice>
        )}
      </section>

      {preview && (
        <>
          <section className="card overflow-x-auto">
            <h2 className="mb-1 font-semibold">Voorbeeld: {preview.title ?? preview.file_name}</h2>
            <p className="mb-3 text-sm muted">Herkende opmaak: {preview.format}. Controleer per deel en pas waar nodig aan.</p>
            <table className="table">
              <thead>
                <tr><th>Deel</th><th>Gevonden</th><th>Te importeren</th><th>Zonder antwoord</th><th>Niet bevestigd (*)</th><th>Dubbels</th><th>Mogelijke dubbels</th><th>Bestaat al</th><th>Overgeslagen</th><th>Afb.</th></tr>
              </thead>
              <tbody>
                {preview.parts.map((p) => (
                  <tr key={p.number}>
                    <td><PlainText text={p.name} /></td>
                    <td>{p.report.found}</td>
                    <td>{p.questions.filter((q) => include[q.ref] && q.status !== 'overgeslagen' && q.status !== 'bestaat_al').length}</td>
                    <td>{p.report.withoutAnswer}</td>
                    <td>{p.report.unconfirmed}</td>
                    <td>{p.report.duplicates}</td>
                    <td>{p.report.possibleDuplicates}</td>
                    <td>{p.report.existing}</td>
                    <td>{p.report.skipped}</td>
                    <td>{p.report.images}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {(preview.warnings.length > 0 || preview.removed_sentences.length > 0) && (
              <details className="mt-3 text-sm">
                <summary className="cursor-pointer font-medium">Meldingen ({preview.warnings.length}) en verwijderde zinnen ({preview.removed_sentences.length})</summary>
                <ul className="mt-2 list-disc space-y-1 pl-5">
                  {preview.warnings.map((w, i) => <li key={i}><PlainText text={w} /></li>)}
                  {preview.removed_sentences.map((s, i) => (
                    <li key={`r${i}`} className="muted">Verwijderd ({s.reason}{s.ref ? `, ${refLabel(s.ref.split('/')[0])}` : ''}): <PlainText text={s.sentence} /></li>
                  ))}
                </ul>
              </details>
            )}
          </section>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={onlyIssues} onChange={(e) => setOnlyIssues(e.target.checked)} /> Enkel vragen met opmerkingen tonen
            </label>
            <button className="btn btn-primary" disabled={!selected.length || problems.length > 0 || !!busy} onClick={commit}>
              Bevestigen: {selected.length} vragen importeren
            </button>
          </div>
          {problems.length > 0 && <ErrorBox error={`Eerst oplossen: ${problems.slice(0, 5).join('; ')}${problems.length > 5 ? '…' : ''}`} />}

          {preview.parts.map((p) => (
            <details key={p.number} className="card" open={preview.parts.length === 1}>
              <summary className="cursor-pointer font-semibold"><PlainText text={p.name} /> <span className="font-normal muted">({p.questions.length} vragen)</span></summary>
              <ul className="mt-3 divide-y divide-slate-100 dark:divide-slate-800">
                {p.questions.filter((q) => !onlyIssues || q.issues.length).map((q) => {
                  const v = current(q)
                  const [label, cls] = STATUS_LABEL[q.status]
                  const disabled = q.status === 'overgeslagen' || q.status === 'bestaat_al'
                  return (
                    <li key={q.ref} className="py-3">
                      <div className="flex flex-wrap items-start gap-2">
                        <input type="checkbox" className="mt-1" disabled={disabled} checked={!!include[q.ref] && !disabled} onChange={(e) => setInclude({ ...include, [q.ref]: e.target.checked })} aria-label={`Vraag ${q.number} importeren`} />
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-2 text-sm">
                            <strong>Vraag {q.number}</strong>
                            <span className={`chip ${cls}`}>{label}</span>
                            {!v.answer_confirmed && v.correct_index !== null && <span className="chip chip-warn">niet bevestigd</span>}
                            {q.images.length > 0 && <span className="chip chip-neutral">{q.images.length} afb.</span>}
                          </div>
                          <PlainText text={v.text} className="block text-sm" />
                          <ol className="list-[upper-alpha] pl-6 text-sm">
                            {v.options.map((o, i) => (
                              <li key={i} className={i === v.correct_index ? 'font-semibold text-emerald-700 dark:text-emerald-400' : ''}><PlainText text={o} /></li>
                            ))}
                          </ol>
                          {v.explanation && <p className="text-xs muted">Uitleg: <PlainText text={v.explanation} /></p>}
                          {q.issues.length > 0 && <ul className="text-xs text-amber-700 dark:text-amber-400">{q.issues.map((m, i) => <li key={i}>• <PlainText text={m} /></li>)}</ul>}
                          <ImportImages paths={q.images} />
                          {!disabled && (
                            <button className="btn btn-sm" onClick={() => setEditing(editing === q.ref ? null : q.ref)}>
                              {editing === q.ref ? 'Sluiten' : 'Aanpassen'}
                            </button>
                          )}
                          {editing === q.ref && (
                            <div className="mt-2 rounded-lg border border-slate-200 p-3 dark:border-slate-700">
                              <QuestionEditor value={v} onChange={(nv) => setEdits({ ...edits, [q.ref]: nv })} />
                            </div>
                          )}
                        </div>
                      </div>
                    </li>
                  )
                })}
              </ul>
            </details>
          ))}
        </>
      )}
    </div>
  )
}
