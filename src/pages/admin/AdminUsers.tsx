import { useState, type FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../../lib/supabase'
import { callFunction, formatDate } from '../../lib/api'
import { useAuth } from '../../lib/auth'
import type { Profile } from '../../lib/types'
import { ErrorBox, Notice, Spinner } from '../../components/ui'

interface AuthStatus { id: string; invited_at: string | null; confirmed_at: string | null; last_sign_in_at: string | null }

export default function AdminUsers() {
  const { profile: me } = useAuth()
  const qc = useQueryClient()
  const [email, setEmail] = useState('')
  const [name, setName] = useState('')
  const [msg, setMsg] = useState<string | null>(null)
  const [link, setLink] = useState<{ email: string; url: string } | null>(null)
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
  const status = useQuery({
    queryKey: ['admin-users', 'status'],
    queryFn: async () => new Map((await callFunction<{ users: AuthStatus[] }>('admin-users', { action: 'status' })).users.map((u) => [u.id, u])),
  })

  async function act(fn: () => Promise<void>) {
    setBusy(true); setError(null); setMsg(null)
    try {
      await fn()
      qc.invalidateQueries({ queryKey: ['admin-users'] })
    } catch (err) {
      setError(err)
    } finally {
      setBusy(false)
    }
  }

  function invite(e: FormEvent) {
    e.preventDefault()
    act(async () => {
      await callFunction('admin-users', { action: 'invite', email, display_name: name || undefined })
      setMsg(`Uitnodiging verstuurd naar ${email}.`)
      setEmail(''); setName(''); setLink(null)
    })
  }

  function makeLink(target: string, displayName?: string) {
    act(async () => {
      const r = await callFunction<{ link: string }>('admin-users', { action: 'link', email: target, display_name: displayName || undefined })
      setLink({ email: target, url: r.link })
      try {
        await navigator.clipboard.writeText(r.link)
        setMsg(`Link voor ${target} gekopieerd. Plak hem in een bericht aan die persoon.`)
      } catch {
        setMsg(`Link voor ${target} gemaakt. Kopieer hem hieronder.`)
      }
      if (target === email) { setEmail(''); setName('') }
    })
  }

  function resend(u: Profile) {
    act(async () => {
      await callFunction('admin-users', { action: 'resend', user_id: u.id })
      setMsg(`Uitnodiging opnieuw verstuurd naar ${u.email}.`)
    })
  }

  function toggle(u: Profile) {
    if (u.active && !confirm(`${u.email} deactiveren? Die persoon kan dan niet meer aanmelden. Je kunt later terug activeren.`)) return
    act(async () => { await callFunction('admin-users', { action: u.active ? 'deactivate' : 'activate', user_id: u.id }) })
  }

  function remove(u: Profile) {
    if (!confirm(`${u.email} definitief verwijderen?\n\nHet account en ALLE oefengegevens van deze persoon (tests, statistieken, notities) worden gewist. Dit kan niet ongedaan gemaakt worden.\n\nWil je enkel de toegang afnemen, kies dan "Deactiveren".`)) return
    if (prompt(`Typ het e-mailadres om te bevestigen:`)?.trim().toLowerCase() !== (u.email ?? '').toLowerCase()) return setError('Niet verwijderd: het e-mailadres kwam niet overeen.')
    act(async () => {
      await callFunction('admin-users', { action: 'delete', user_id: u.id })
      setMsg(`${u.email} is verwijderd.`)
    })
  }

  function state(u: Profile) {
    const s = status.data?.get(u.id)
    if (!u.active) return <span className="chip chip-bad">gedeactiveerd</span>
    if (!s) return <span className="chip chip-neutral">actief</span>
    if (!s.confirmed_at && !s.last_sign_in_at) return <span className="chip chip-warn" title={s.invited_at ? `uitgenodigd ${formatDate(s.invited_at)}` : undefined}>uitnodiging nog niet aanvaard</span>
    return <span className="chip chip-ok" title={s.last_sign_in_at ? `laatst aangemeld ${formatDate(s.last_sign_in_at)}` : undefined}>actief</span>
  }

  return (
    <div className="space-y-4">
      <form onSubmit={invite} className="card space-y-3">
        <h2 className="font-semibold">Gebruiker toevoegen</h2>
        <p className="text-sm muted">
          <strong>Uitnodigen</strong> stuurt een e-mail met een link om een wachtwoord (min. 12 tekens) in te stellen.
          Lukt mailen niet, kies dan <strong>Link kopiëren</strong>: je krijgt dezelfde link om zelf door te sturen (bv. via WhatsApp). Zelf registreren is uitgeschakeld.
        </p>
        <ErrorBox error={error ?? status.error} />
        {msg && <Notice tone="ok">{msg}</Notice>}
        {link && (
          <div className="space-y-1">
            <label className="label" htmlFor="invite-link">Link voor {link.email} (eenmalig te gebruiken, beperkt geldig)</label>
            <input id="invite-link" className="input font-mono text-xs" readOnly value={link.url} onFocus={(e) => e.currentTarget.select()} />
          </div>
        )}
        <div className="grid gap-2 sm:grid-cols-[2fr_1fr_auto_auto]">
          <input className="input" type="email" required placeholder="e-mailadres" value={email} onChange={(e) => setEmail(e.target.value)} aria-label="E-mailadres" />
          <input className="input" placeholder="naam (optioneel)" maxLength={100} value={name} onChange={(e) => setName(e.target.value)} aria-label="Naam" />
          <button className="btn btn-primary" disabled={busy}>Uitnodigen</button>
          <button type="button" className="btn" disabled={busy || !/\S+@\S+\.\S+/.test(email)} onClick={() => makeLink(email.trim().toLowerCase(), name)}>Link kopiëren</button>
        </div>
      </form>
      <div className="card overflow-x-auto">
        <h2 className="mb-2 font-semibold">Gebruikers ({users.data?.length ?? 0})</h2>
        {users.isLoading ? <Spinner /> : (
          <table className="table">
            <thead><tr><th>E-mail</th><th>Naam</th><th>Rol</th><th>Sinds</th><th>Status</th><th /></tr></thead>
            <tbody>
              {users.data?.map((u) => {
                const s = status.data?.get(u.id)
                const pending = !!s && !s.confirmed_at && !s.last_sign_in_at
                return (
                  <tr key={u.id}>
                    <td>{u.email}</td>
                    <td>{u.display_name}</td>
                    <td>{u.role === 'admin' ? 'beheerder' : 'gebruiker'}</td>
                    <td>{formatDate(u.created_at)}</td>
                    <td>{state(u)}</td>
                    <td className="whitespace-nowrap text-right">
                      {u.id !== me?.id && (
                        <div className="flex flex-wrap justify-end gap-1">
                          {pending && u.active && <button className="btn btn-sm" disabled={busy} onClick={() => resend(u)}>Opnieuw uitnodigen</button>}
                          {u.active && u.email && <button className="btn btn-sm" disabled={busy} onClick={() => makeLink(u.email!)}>Link kopiëren</button>}
                          <button className={`btn btn-sm ${u.active ? '' : 'btn-primary'}`} disabled={busy} onClick={() => toggle(u)}>
                            {u.active ? 'Deactiveren' : 'Activeren'}
                          </button>
                          <button className="btn btn-sm btn-danger" disabled={busy} onClick={() => remove(u)}>Verwijderen</button>
                        </div>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  )
}
