import { useState, type FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../../lib/supabase'
import { callFunction, formatDate } from '../../lib/api'
import { useAuth } from '../../lib/auth'
import type { Profile } from '../../lib/types'
import { ErrorBox, Notice, Spinner } from '../../components/ui'

export default function AdminUsers() {
  const { profile: me } = useAuth()
  const qc = useQueryClient()
  const [email, setEmail] = useState('')
  const [name, setName] = useState('')
  const [msg, setMsg] = useState<string | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [busy, setBusy] = useState(false)

  const users = useQuery({
    queryKey: ['admin-users'],
    queryFn: async () => {
      const { data, error } = await supabase.from('profiles').select('*').order('created_at')
      if (error) throw error
      return data as Profile[]
    },
  })

  async function invite(e: FormEvent) {
    e.preventDefault()
    setBusy(true); setError(null); setMsg(null)
    try {
      await callFunction('admin-users', { action: 'invite', email, display_name: name || undefined })
      setMsg(`Uitnodiging verstuurd naar ${email}.`)
      setEmail(''); setName('')
      qc.invalidateQueries({ queryKey: ['admin-users'] })
    } catch (err) {
      setError(err)
    } finally {
      setBusy(false)
    }
  }

  async function toggle(u: Profile) {
    if (u.active && !confirm(`${u.email} deactiveren? Die persoon kan dan niet meer aanmelden.`)) return
    setError(null)
    try {
      await callFunction('admin-users', { action: u.active ? 'deactivate' : 'activate', user_id: u.id })
      qc.invalidateQueries({ queryKey: ['admin-users'] })
    } catch (err) {
      setError(err)
    }
  }

  return (
    <div className="space-y-4">
      <form onSubmit={invite} className="card space-y-3">
        <h2 className="font-semibold">Gebruiker uitnodigen</h2>
        <p className="text-sm muted">De persoon krijgt een e-mail met een link om een wachtwoord (min. 12 tekens) in te stellen. Zelf registreren is uitgeschakeld.</p>
        <ErrorBox error={error} />
        {msg && <Notice tone="ok">{msg}</Notice>}
        <div className="grid gap-2 sm:grid-cols-[2fr_1fr_auto]">
          <input className="input" type="email" required placeholder="e-mailadres" value={email} onChange={(e) => setEmail(e.target.value)} aria-label="E-mailadres" />
          <input className="input" placeholder="naam (optioneel)" maxLength={100} value={name} onChange={(e) => setName(e.target.value)} aria-label="Naam" />
          <button className="btn btn-primary" disabled={busy}>Uitnodigen</button>
        </div>
      </form>
      <div className="card overflow-x-auto">
        <h2 className="mb-2 font-semibold">Gebruikers</h2>
        {users.isLoading ? <Spinner /> : (
          <table className="table">
            <thead><tr><th>E-mail</th><th>Naam</th><th>Rol</th><th>Sinds</th><th>Status</th><th /></tr></thead>
            <tbody>
              {users.data?.map((u) => (
                <tr key={u.id}>
                  <td>{u.email}</td>
                  <td>{u.display_name}</td>
                  <td>{u.role === 'admin' ? 'beheerder' : 'gebruiker'}</td>
                  <td>{formatDate(u.created_at)}</td>
                  <td>{u.active ? <span className="chip chip-ok">actief</span> : <span className="chip chip-bad">gedeactiveerd</span>}</td>
                  <td className="text-right">
                    {u.id !== me?.id && (
                      <button className={`btn btn-sm ${u.active ? '' : 'btn-primary'}`} onClick={() => toggle(u)}>
                        {u.active ? 'Deactiveren' : 'Activeren'}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  )
}
