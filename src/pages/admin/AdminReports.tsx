import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../../lib/supabase'
import { formatDate } from '../../lib/api'
import { Empty, ErrorBox, PlainText, Seg, Spinner } from '../../components/ui'
import { QuestionEdit } from './AdminQuestions'

type Status = 'open' | 'afgehandeld' | 'afgewezen'

interface Report {
  id: string; question_id: string; user_id: string; message: string; status: Status
  admin_reply: string | null; created_at: string; resolved_at: string | null
  questions: { text: string; status: string } | null
  profiles: { email: string | null; display_name: string | null } | null
}

function ReportItem({ r, onEdit }: { r: Report; onEdit: (questionId: string) => void }) {
  const qc = useQueryClient()
  const [reply, setReply] = useState(r.admin_reply ?? '')
  const [error, setError] = useState<unknown>(null)

  async function resolve(status: Status) {
    const { data: u } = await supabase.auth.getUser()
    const { error } = await supabase.from('question_reports').update({
      status,
      admin_reply: reply.trim().slice(0, 2000) || null,
      resolved_at: status === 'open' ? null : new Date().toISOString(),
      resolved_by: status === 'open' ? null : u.user?.id ?? null,
    }).eq('id', r.id)
    if (error) return setError(error)
    qc.invalidateQueries({ queryKey: ['admin-reports'] })
  }

  return (
    <li className="card space-y-2 text-sm">
      <div className="flex flex-wrap items-center gap-2 text-xs muted">
        <span>{formatDate(r.created_at)}</span>
        <span>· {r.profiles?.display_name || r.profiles?.email || 'gebruiker'}</span>
        {r.questions && r.questions.status !== 'actief' && <span className="chip chip-neutral">vraag {r.questions.status}</span>}
      </div>
      <p className="rounded-md bg-amber-50 p-2 dark:bg-amber-950/40"><PlainText text={r.message} /></p>
      <p className="muted"><span className="font-medium">Vraag: </span><PlainText text={r.questions?.text ?? '(verwijderd)'} className="line-clamp-3" /></p>
      <textarea className="input min-h-16" maxLength={2000} placeholder="Notitie of antwoord (optioneel)" value={reply} onChange={(e) => setReply(e.target.value)} aria-label="Antwoord van de beheerder" />
      <ErrorBox error={error} />
      <div className="flex flex-wrap gap-2">
        <button className="btn btn-sm" onClick={() => onEdit(r.question_id)}>Vraag bewerken</button>
        {r.status === 'open' ? (
          <>
            <button className="btn btn-sm btn-primary" onClick={() => resolve('afgehandeld')}>Afgehandeld</button>
            <button className="btn btn-sm" onClick={() => resolve('afgewezen')}>Afwijzen</button>
          </>
        ) : (
          <button className="btn btn-sm" onClick={() => resolve('open')}>Opnieuw openen</button>
        )}
      </div>
    </li>
  )
}

export default function AdminReports() {
  const [status, setStatus] = useState<Status>('open')
  const [editing, setEditing] = useState<string | null>(null)
  const reports = useQuery({
    queryKey: ['admin-reports', status],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('question_reports')
        .select('*, questions(text, status), profiles!question_reports_user_id_fkey(email, display_name)')
        .eq('status', status)
        .order('created_at', { ascending: status !== 'open' })
        .limit(200)
      if (error) throw error
      return data as unknown as Report[]
    },
  })

  if (editing) return <QuestionEdit id={editing} onClose={() => setEditing(null)} />
  return (
    <div className="space-y-3">
      <Seg<Status> label="Status" value={status} onChange={setStatus} options={[{ value: 'open', label: 'Open' }, { value: 'afgehandeld', label: 'Afgehandeld' }, { value: 'afgewezen', label: 'Afgewezen' }]} />
      <ErrorBox error={reports.error} />
      {reports.isLoading ? <Spinner /> : !reports.data?.length ? <Empty>Geen meldingen.</Empty> : (
        <ul className="space-y-2">{reports.data.map((r) => <ReportItem key={r.id} r={r} onEdit={setEditing} />)}</ul>
      )}
    </div>
  )
}
