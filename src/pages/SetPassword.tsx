import { useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useAuth } from '../lib/auth'
import { ErrorBox } from '../components/ui'
import { errorMessage } from '../lib/api'

export const MIN_PASSWORD = 12

export function passwordProblem(pw: string, confirm: string): string | null {
  if (pw.length < MIN_PASSWORD) return `Het wachtwoord moet minstens ${MIN_PASSWORD} tekens lang zijn.`
  if (pw !== confirm) return 'De twee wachtwoorden zijn niet gelijk.'
  return null
}

export default function SetPassword({ embedded = false }: { embedded?: boolean }) {
  const { session, signOut } = useAuth()
  const nav = useNavigate()
  const [pw, setPw] = useState('')
  const [pw2, setPw2] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    const p = passwordProblem(pw, pw2)
    if (p) return setError(p)
    setBusy(true)
    setError(null)
    try {
      // De minimale lengte wordt ook door Supabase Auth zelf afgedwongen.
      const { error } = await supabase.auth.updateUser({ password: pw, data: { password_set: true } })
      if (error) throw new Error(/weak|short|length/i.test(error.message) ? `Wachtwoord te zwak (min. ${MIN_PASSWORD} tekens).` : error.message)
      await supabase.auth.refreshSession()
      setDone(true)
      setPw('')
      setPw2('')
      if (!embedded) window.location.replace('/')
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const form = (
    <form onSubmit={submit} className="space-y-4">
      <ErrorBox error={error} />
      {done && embedded && <p className="text-sm text-emerald-700 dark:text-emerald-400">Wachtwoord gewijzigd.</p>}
      <div>
        <label className="label" htmlFor="npw">Nieuw wachtwoord (min. {MIN_PASSWORD} tekens)</label>
        <input id="npw" className="input" type="password" autoComplete="new-password" minLength={MIN_PASSWORD} required value={pw} onChange={(e) => setPw(e.target.value)} />
      </div>
      <div>
        <label className="label" htmlFor="npw2">Herhaal het wachtwoord</label>
        <input id="npw2" className="input" type="password" autoComplete="new-password" minLength={MIN_PASSWORD} required value={pw2} onChange={(e) => setPw2(e.target.value)} />
      </div>
      <button className="btn btn-primary" disabled={busy}>Wachtwoord opslaan</button>
    </form>
  )
  if (embedded) return form

  if (!session) {
    return (
      <div className="flex min-h-screen items-center justify-center px-4">
        <div className="card max-w-sm space-y-3">
          <p className="text-sm">Deze link is ongeldig of verlopen. Vraag een nieuwe uitnodiging of herstel-link aan.</p>
          <button className="btn" onClick={() => nav('/')}>Naar aanmelden</button>
        </div>
      </div>
    )
  }
  return (
    <div className="flex min-h-screen items-center justify-center px-4">
      <div className="card w-full max-w-sm space-y-4">
        <div>
          <h1 className="text-xl font-semibold">Wachtwoord instellen</h1>
          <p className="text-sm muted">Account: {session.user.email}</p>
        </div>
        {form}
        <button className="text-sm muted hover:underline" onClick={signOut}>Afmelden</button>
      </div>
    </div>
  )
}
