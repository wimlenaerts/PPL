import { useState, type FormEvent } from 'react'
import { supabase } from '../lib/supabase'
import { ErrorBox, Notice } from '../components/ui'
import { errorMessage } from '../lib/api'

export default function Login() {
  const [mode, setMode] = useState<'login' | 'reset'>('login')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [sent, setSent] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      if (mode === 'login') {
        const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password })
        if (error) throw new Error(/invalid/i.test(error.message) ? 'E-mailadres of wachtwoord is onjuist.' : error.message)
      } else {
        const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), {
          redirectTo: `${window.location.origin}/wachtwoord-instellen`,
        })
        if (error) throw error
        setSent(true)
      }
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center px-4">
      <form onSubmit={submit} className="card w-full max-w-sm space-y-4">
        <div>
          <h1 className="text-xl font-semibold">PPL-oefentool</h1>
          <p className="text-sm muted">
            {mode === 'login' ? 'Meld je aan met je persoonlijke account.' : 'Vraag een link aan om een nieuw wachtwoord in te stellen.'}
          </p>
        </div>
        <ErrorBox error={error} />
        {sent && <Notice tone="ok">Als dit adres een account heeft, ontvang je zo een e-mail met een link.</Notice>}
        <div>
          <label className="label" htmlFor="email">E-mailadres</label>
          <input id="email" className="input" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </div>
        {mode === 'login' && (
          <div>
            <label className="label" htmlFor="pw">Wachtwoord</label>
            <input id="pw" className="input" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
          </div>
        )}
        <button className="btn btn-primary w-full" disabled={busy}>
          {mode === 'login' ? 'Aanmelden' : 'Link versturen'}
        </button>
        <button type="button" className="w-full text-center text-sm text-sky-700 hover:underline dark:text-sky-400" onClick={() => { setMode(mode === 'login' ? 'reset' : 'login'); setError(null); setSent(false) }}>
          {mode === 'login' ? 'Wachtwoord vergeten?' : 'Terug naar aanmelden'}
        </button>
        <p className="text-xs muted">Toegang enkel op uitnodiging van de beheerder.</p>
      </form>
    </div>
  )
}
