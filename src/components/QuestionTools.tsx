import { useEffect, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { supabase } from '../lib/supabase'
import { errorMessage } from '../lib/api'

/**
 * Persoonlijke hulpmiddelen bij een vraag: vlag "opnieuw bekijken",
 * notitie en een fout melden aan de beheerder. Alles wordt per gebruiker
 * bewaard (RLS: enkel eigen rijen).
 */
export default function QuestionTools({ questionId, compact = false, noNote = false }: { questionId: string; compact?: boolean; noNote?: boolean }) {
  const qc = useQueryClient()
  const [flagged, setFlagged] = useState(false)
  const [note, setNote] = useState('')
  const [savedNote, setSavedNote] = useState('')
  const [panel, setPanel] = useState<null | 'note' | 'report'>(null)
  const [report, setReport] = useState('')
  const [msg, setMsg] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    setPanel(null)
    setMsg(null)
    Promise.all([
      supabase.from('flags').select('question_id').eq('question_id', questionId).maybeSingle(),
      supabase.from('notes').select('body').eq('question_id', questionId).maybeSingle(),
    ]).then(([f, n]) => {
      if (!alive) return
      setFlagged(!!f.data)
      setNote(n.data?.body ?? '')
      setSavedNote(n.data?.body ?? '')
    })
    return () => { alive = false }
  }, [questionId])

  async function toggleFlag() {
    const next = !flagged
    setFlagged(next)
    const { error } = next
      ? await supabase.from('flags').insert({ question_id: questionId })
      : await supabase.from('flags').delete().eq('question_id', questionId)
    if (error) { setFlagged(!next); setMsg(errorMessage(error)) }
    qc.invalidateQueries({ queryKey: ['mylist'] })
  }

  async function saveNote() {
    const body = note.trim()
    const { error } = body
      ? await supabase.from('notes').upsert({ question_id: questionId, body }, { onConflict: 'user_id,question_id' })
      : await supabase.from('notes').delete().eq('question_id', questionId)
    if (error) return setMsg(errorMessage(error))
    setSavedNote(body)
    setMsg('Notitie bewaard.')
    qc.invalidateQueries({ queryKey: ['mylist'] })
  }

  async function sendReport() {
    const message = report.trim()
    if (message.length < 3) return setMsg('Beschrijf kort wat er fout is.')
    const { error } = await supabase.from('question_reports').insert({ question_id: questionId, message: message.slice(0, 2000) })
    if (error) return setMsg(errorMessage(error))
    setReport('')
    setPanel(null)
    setMsg('Bedankt, de beheerder is verwittigd.')
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        <button type="button" className={`btn btn-sm ${flagged ? 'border-amber-500 bg-amber-100 dark:bg-amber-900/40' : ''}`} onClick={toggleFlag} aria-pressed={flagged}>
          {flagged ? '★ Opnieuw bekijken' : '☆ Opnieuw bekijken'}
        </button>
        {!noNote && (
          <button type="button" className="btn btn-sm" onClick={() => setPanel(panel === 'note' ? null : 'note')} aria-expanded={panel === 'note'}>
            {savedNote ? '✎ Notitie' : '✎ Notitie toevoegen'}
          </button>
        )}
        {!compact && (
          <button type="button" className="btn btn-sm" onClick={() => setPanel(panel === 'report' ? null : 'report')} aria-expanded={panel === 'report'}>
            ⚑ Fout melden
          </button>
        )}
      </div>
      {panel === 'note' && (
        <div className="space-y-2">
          <textarea className="input min-h-20" maxLength={5000} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Persoonlijke notitie (enkel voor jou zichtbaar)" aria-label="Notitie" />
          <button type="button" className="btn btn-sm btn-primary" onClick={saveNote}>Notitie bewaren</button>
        </div>
      )}
      {panel === 'report' && (
        <div className="space-y-2">
          <textarea className="input min-h-20" maxLength={2000} value={report} onChange={(e) => setReport(e.target.value)} placeholder="Wat is er fout aan deze vraag?" aria-label="Foutmelding" />
          <button type="button" className="btn btn-sm btn-primary" onClick={sendReport}>Melding versturen</button>
        </div>
      )}
      {!noNote && savedNote && panel !== 'note' && <p className="plain rounded-md bg-amber-50 p-2 text-sm dark:bg-amber-950/40">{savedNote}</p>}
      {msg && <p className="text-xs muted" role="status">{msg}</p>}
    </div>
  )
}
