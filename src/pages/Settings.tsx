import { useState } from 'react'
import { useAuth } from '../lib/auth'
import { rpc } from '../lib/api'
import { getTheme, setTheme, type Theme } from '../lib/theme'
import { ErrorBox, PageHeader, Seg } from '../components/ui'
import SetPassword from './SetPassword'

export default function Settings() {
  const { profile, refreshProfile } = useAuth()
  const [theme, setThemeState] = useState<Theme>(getTheme())
  const [name, setName] = useState(profile?.display_name ?? '')
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState<unknown>(null)

  async function saveName() {
    setError(null)
    try {
      await rpc('update_my_profile', { p_display_name: name })
      await refreshProfile()
      setSaved(true)
      setTimeout(() => setSaved(false), 2000)
    } catch (e) {
      setError(e)
    }
  }

  return (
    <div className="space-y-4">
      <PageHeader title="Instellingen" />
      <section className="card space-y-3">
        <h2 className="font-semibold">Weergave</h2>
        <Seg<Theme>
          label="Thema"
          value={theme}
          onChange={(t) => { setThemeState(t); setTheme(t) }}
          options={[{ value: 'licht', label: 'Licht' }, { value: 'donker', label: 'Donker' }, { value: 'systeem', label: 'Zoals toestel' }]}
        />
      </section>
      <section className="card space-y-3">
        <h2 className="font-semibold">Profiel</h2>
        <p className="text-sm muted">E-mail: {profile?.email} · Rol: {profile?.role === 'admin' ? 'beheerder' : 'gebruiker'}</p>
        <ErrorBox error={error} />
        <div className="flex max-w-md gap-2">
          <input className="input" maxLength={100} value={name} onChange={(e) => setName(e.target.value)} placeholder="Weergavenaam" aria-label="Weergavenaam" />
          <button className="btn" onClick={saveName}>{saved ? 'Opgeslagen' : 'Opslaan'}</button>
        </div>
      </section>
      <section className="card max-w-md space-y-3">
        <h2 className="font-semibold">Wachtwoord wijzigen</h2>
        <SetPassword embedded />
      </section>
    </div>
  )
}
