import { useState } from 'react'
import { useAuth } from '../lib/auth'
import { rpc } from '../lib/api'
import { getTheme, setTheme, type Theme } from '../lib/theme'
import { ErrorBox, PageHeader, Seg } from '../components/ui'
import SetPassword from './SetPassword'
import { useQueryClient } from '@tanstack/react-query'
import { useLearnSettings, type LearnSettings } from '../components/Explanation'
import { AI_APP_CHOICES, type AiApp } from '../lib/aiPrompt'

function LearnPrefs() {
  const qc = useQueryClient()
  const s = useLearnSettings()
  const [url, setUrl] = useState<string | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [error, setError] = useState<unknown>(null)
  async function save(p: Partial<LearnSettings>) {
    setError(null); setMsg(null)
    try {
      const r = await rpc<LearnSettings>('learn_save_settings', { p })
      qc.setQueryData(['learn-settings'], r)
      qc.invalidateQueries({ queryKey: ['learn'] })
      setMsg('Opgeslagen.')
    } catch (e) { setError(e) }
  }
  if (!s.data) return null
  const app = s.data.ai_app
  return (
    <>
      <section className="card space-y-3">
        <h2 className="font-semibold">Leerpad</h2>
        <p className="text-sm muted">Dagdoel: hoeveel punten wil je per dag halen? Een juist antwoord is 10 punten, een afgeronde les 10 extra.</p>
        <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Dagdoel">
          {[30, 50, 100, 150, 250].map((g) => (
            <button key={g} role="radio" aria-checked={s.data.daily_goal === g} className={`btn ${s.data.daily_goal === g ? 'btn-primary' : ''}`} onClick={() => save({ daily_goal: g })}>
              {g} punten{g === 30 ? ' (rustig)' : g === 100 ? ' (stevig)' : g === 250 ? ' (intensief)' : ''}
            </button>
          ))}
        </div>
      </section>
      <section className="card space-y-3">
        <h2 className="font-semibold">Mijn AI-app</h2>
        <p className="text-sm muted">De knop "Vraag het aan AI" opent deze app met je vraag al ingevuld. De vraag wordt ook altijd gekopieerd, zodat je ze kunt plakken als het invullen niet lukt.</p>
        <div className="space-y-2" role="radiogroup" aria-label="AI-app">
          {AI_APP_CHOICES.map((c) => (
            <label key={c.value} className="flex items-start gap-2 text-sm">
              <input type="radio" name="ai-app" checked={app === c.value} onChange={() => save({ ai_app: c.value as AiApp })} className="mt-1" />
              <span><span className="font-medium">{c.label}</span><br /><span className="text-xs muted">{c.hint}</span></span>
            </label>
          ))}
        </div>
        {app === 'andere' && (
          <div className="flex max-w-xl gap-2">
            <input className="input" type="url" placeholder="https://… (adres van je AI-app)" value={url ?? s.data.ai_url ?? ''} onChange={(e) => setUrl(e.target.value)} aria-label="Adres van je AI-app" />
            <button className="btn" onClick={() => save({ ai_url: (url ?? '').trim() || null })}>Opslaan</button>
          </div>
        )}
        <ErrorBox error={error} />
        {msg && <p className="text-xs muted" role="status">{msg}</p>}
      </section>
    </>
  )
}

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
      <LearnPrefs />
      <section className="card max-w-md space-y-3">
        <h2 className="font-semibold">Wachtwoord wijzigen</h2>
        <SetPassword embedded />
      </section>
    </div>
  )
}
