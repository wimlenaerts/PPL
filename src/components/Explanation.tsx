import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../lib/supabase'
import { errorMessage, rpc, signedImageUrls } from '../lib/api'
import { useAuth } from '../lib/auth'
import { AI_APPS, AI_KINDS, buildPrompt, promptUrl, siteUrl, type AiApp, type AiKind } from '../lib/aiPrompt'
import { PlainText } from './ui'

/** Instellingen van de gebruiker (dagdoel, AI-app). */
export interface LearnSettings { daily_goal: number; ai_app: AiApp; ai_url: string | null }
export function useLearnSettings() {
  return useQuery({ queryKey: ['learn-settings'], queryFn: () => rpc<LearnSettings>('learn_get_settings'), staleTime: 300_000 })
}

/** Tekst met alinea's; zinnen die met "Let op:" beginnen vallen op. Altijd als gewone tekst. */
export function RichPlain({ text }: { text: string }) {
  const paras = text.split(/\n{2,}/)
  return (
    <div className="space-y-2">
      {paras.map((p, i) => {
        const parts = p.split(/(?<=[.!?])\s+(?=Let op:)|\n(?=Let op:)/)
        return (
          <p key={i} className="whitespace-pre-wrap">
            {parts.map((s, j) =>
              /^Let op:/.test(s.trim()) ? (
                <span key={j} className="my-1 block rounded border-l-4 border-amber-500 bg-amber-50 px-2 py-1 font-medium text-amber-950 dark:bg-amber-950/50 dark:text-amber-100">
                  ⚠ {s.trim()}
                </span>
              ) : (
                <span key={j}>{s}{j < parts.length - 1 ? ' ' : ''}</span>
              ),
            )}
          </p>
        )
      })}
    </div>
  )
}

export interface ExplainData {
  question_id: string
  text: string
  topic: string | null
  subject: string | null
  options: { id: string; text: string }[]
  images: string[]
  correct_option_id: string | null
  selected_option_id: string | null
  is_correct: boolean | null
  explanation: string | null
  extra_explanation: string | null
  source: string | null
  source_detail: string | null
  question_code: string | null
}

/**
 * Na het antwoord: juist antwoord, uitleg, "Meer uitleg" (bij een fout
 * antwoord meteen open), bron en vraagcode, de AI-knop en de eigen notitie.
 */
export function ExplanationPanel({ d, showResult = true }: { d: ExplainData; showResult?: boolean }) {
  const [more, setMore] = useState(d.is_correct === false)
  const [ai, setAi] = useState(false)
  useEffect(() => { setMore(d.is_correct === false); setAi(false) }, [d.question_id, d.is_correct])
  const correct = d.options.find((o) => o.id === d.correct_option_id)
  return (
    <div className="space-y-3">
      {showResult && d.is_correct !== null && (
        <div role="status" className={`rounded-lg border-2 p-3 ${d.is_correct ? 'border-emerald-500 bg-emerald-50 text-emerald-950 dark:bg-emerald-950 dark:text-emerald-100' : 'border-red-500 bg-red-50 text-red-950 dark:bg-red-950 dark:text-red-100'}`}>
          <p className="text-lg font-bold">{d.is_correct ? '✓ Juist!' : '✗ Niet juist'}</p>
          {!d.is_correct && correct && <p className="mt-1">Het juiste antwoord is: <strong><PlainText text={correct.text} /></strong></p>}
        </div>
      )}
      {d.explanation && <div className="text-sm"><RichPlain text={d.explanation} /></div>}
      {d.extra_explanation && (
        <div>
          <button className="btn btn-sm" onClick={() => setMore(!more)} aria-expanded={more}>{more ? '▾ Minder uitleg' : '▸ Meer uitleg'}</button>
          {more && <div className="mt-2 rounded-lg bg-slate-50 p-3 text-sm dark:bg-slate-900"><RichPlain text={d.extra_explanation} /></div>}
        </div>
      )}
      {(d.source || d.question_code) && (
        <p className="text-xs muted">
          {d.source && <>Bron: <PlainText text={[d.source, d.source_detail].filter(Boolean).join(' – ')} /></>}
          {d.source && d.question_code && ' · '}
          {d.question_code && <span className="font-mono">{d.question_code}</span>}
        </p>
      )}
      <StatsLine questionId={d.question_id} answered={d.selected_option_id} />
      <div className="flex flex-wrap gap-2">
        <button className="btn btn-sm" onClick={() => setAi(true)}>✦ Vraag het aan AI</button>
      </div>
      {ai && <AiDialog d={d} onClose={() => setAi(false)} />}
      <NoteBox questionId={d.question_id} />
    </div>
  )
}

// ---------------------------------------------------------------------
interface StatsSummary { mine: { correct: number; wrong: number }; all: { correct: number; wrong: number; users: number } | null; hard: boolean }
/** Hoe vaak deze vraag juist/fout was: door jou en door alle gebruikers samen (anoniem). */
function StatsLine({ questionId, answered }: { questionId: string; answered: string | null }) {
  const q = useQuery({
    queryKey: ['qstats', questionId, answered],
    queryFn: () => rpc<StatsSummary>('question_stats_summary', { p_question: questionId }),
    staleTime: 60_000,
  })
  if (!q.data) return null
  const { mine, all, hard } = q.data
  const n = all ? all.correct + all.wrong : 0
  return (
    <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs muted">
      <span>Jij: {mine.correct}× juist, {mine.wrong}× fout</span>
      {all && <span>Alle gebruikers: {Math.round((100 * all.correct) / n)}% juist ({n} antwoorden)</span>}
      {hard && <span className="chip chip-warn">moeilijk voor veel gebruikers</span>}
    </p>
  )
}

// ---------------------------------------------------------------------
function AiDialog({ d, onClose }: { d: ExplainData; onClose: () => void }) {
  const settings = useLearnSettings()
  const app: AiApp = settings.data?.ai_app ?? 'claude'
  const [kind, setKind] = useState<AiKind>('eenvoudiger')
  const make = (k: AiKind) => buildPrompt({
    subject: d.subject, topic: d.topic, question: d.text, options: d.options, correctId: d.correct_option_id,
    chosenId: d.selected_option_id, extra: d.extra_explanation, explanation: d.explanation, hasImage: d.images.length > 0, kind: k,
  })
  const [prompt, setPrompt] = useState(() => make('eenvoudiger'))
  const [msg, setMsg] = useState<string | null>(null)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  async function copy(): Promise<boolean> {
    try { await navigator.clipboard.writeText(prompt); return true } catch { return false }
  }
  async function open(target: AiApp) {
    const copied = await copy()
    const direct = promptUrl(target, prompt)
    const url = direct ?? siteUrl(target, settings.data?.ai_url ?? null)
    if (!url) {
      setMsg(copied ? 'De vraag is gekopieerd. Stel bij Instellingen het adres van je AI-app in, of plak de vraag zelf in je app.' : 'Kopiëren lukte niet: selecteer de tekst hierboven en kopieer ze zelf.')
      return
    }
    setMsg(direct
      ? `${AI_APPS[target].label} wordt geopend met de vraag al ingevuld. Staat ze er niet? Ze is ook gekopieerd: plak ze in het tekstvak.`
      : copied ? `De vraag is gekopieerd. ${target === 'andere' ? 'Je AI-app' : AI_APPS[target].label} wordt geopend: plak de vraag in het tekstvak.` : 'Kopiëren lukte niet: selecteer de tekst hierboven en kopieer ze zelf.')
    if (url.startsWith('claude://')) window.location.href = url
    else window.open(url, '_blank', 'noopener,noreferrer')
  }
  async function downloadImages() {
    const urls = await signedImageUrls(d.images)
    for (const p of d.images) {
      const res = await fetch(urls[p])
      const a = document.createElement('a')
      a.href = URL.createObjectURL(await res.blob())
      a.download = p.split('/').pop() ?? 'figuur.png'
      a.click()
      setTimeout(() => URL.revokeObjectURL(a.href), 1000)
    }
  }
  const order: AiApp[] = [app, ...(['claude_app', 'claude', 'chatgpt'] as AiApp[]).filter((x) => x !== app)]
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 sm:items-center" role="dialog" aria-modal="true" aria-label="Vraag het aan AI" onClick={onClose}>
      <div className="max-h-[92vh] w-full max-w-2xl space-y-3 overflow-y-auto rounded-t-2xl bg-white p-4 shadow-xl sm:rounded-2xl dark:bg-slate-900" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between">
          <h2 className="font-semibold">Vraag het aan AI</h2>
          <button className="btn btn-sm" onClick={onClose} aria-label="Sluiten">✕</button>
        </div>
        <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Soort uitleg">
          {AI_KINDS.map((k) => (
            <button key={k.value} role="radio" aria-checked={kind === k.value}
              className={`btn btn-sm ${kind === k.value ? 'border-sky-600 bg-sky-50 dark:bg-sky-950' : ''}`}
              onClick={() => { setKind(k.value); setPrompt(make(k.value)) }}>{k.label}</button>
          ))}
        </div>
        <label className="block text-xs muted" htmlFor="ai-prompt">Je kunt de tekst nog aanpassen. Er staan geen persoonsgegevens in.</label>
        <textarea id="ai-prompt" className="input min-h-56 font-mono text-xs" value={prompt} onChange={(e) => setPrompt(e.target.value)} />
        {d.images.length > 0 && (
          <p className="text-sm">Deze vraag heeft een figuur: voeg die zelf toe in je AI-app. <button className="btn btn-sm" onClick={downloadImages}>Figuur downloaden</button></p>
        )}
        <div className="flex flex-wrap gap-2">
          {order.map((a, i) => (
            <button key={a} className={`btn ${i === 0 ? 'btn-primary' : ''}`} onClick={() => open(a)}>
              {a === 'andere' ? 'Open mijn AI-app' : `Open in ${AI_APPS[a].label}`}
            </button>
          ))}
          <button className="btn" onClick={async () => setMsg((await copy()) ? 'Gekopieerd.' : 'Kopiëren lukte niet: selecteer de tekst en kopieer ze zelf.')}>Kopiëren</button>
        </div>
        {msg && <p className="text-sm" role="status">{msg}</p>}
        <p className="text-xs muted">Je kiest je AI-app bij Instellingen. Een antwoord van AI kan fouten bevatten: controleer het met je cursus.</p>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------
/** Eigen notitie per vraag: enkel voor de gebruiker zelf. */
export function NoteBox({ questionId }: { questionId: string }) {
  const { profile } = useAuth()
  const qc = useQueryClient()
  const [note, setNote] = useState('')
  const [saved, setSaved] = useState('')
  const [open, setOpen] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)
  useEffect(() => {
    let alive = true
    setMsg(null); setOpen(false)
    supabase.from('notes').select('body').eq('question_id', questionId).maybeSingle().then(({ data }) => {
      if (!alive) return
      setNote(data?.body ?? ''); setSaved(data?.body ?? '')
    })
    return () => { alive = false }
  }, [questionId])

  async function save() {
    const body = note.trim()
    const { error } = body
      ? await supabase.from('notes').upsert({ question_id: questionId, body }, { onConflict: 'user_id,question_id' })
      : await supabase.from('notes').delete().eq('question_id', questionId)
    if (error) return setMsg(errorMessage(error))
    setSaved(body); setOpen(false); setMsg('Notitie bewaard.')
    qc.invalidateQueries({ queryKey: ['mylist'] })
  }
  async function toExtra() {
    if (!confirm('Je notitie overnemen als "extra uitleg" bij deze vraag? Alle gebruikers zien ze dan. Een import overschrijft ze niet, tenzij je dat bij de import uitdrukkelijk kiest.')) return
    try {
      await rpc('admin_note_to_extra', { p_question: questionId })
      setMsg('Overgenomen als extra uitleg.')
      qc.invalidateQueries()
    } catch (e) { setMsg(errorMessage(e)) }
  }
  return (
    <div className="space-y-2 border-t border-slate-100 pt-2 dark:border-slate-800">
      {saved && !open && (
        <div className="rounded-md bg-amber-50 p-2 text-sm dark:bg-amber-950/40">
          <p className="mb-1 text-xs font-semibold text-amber-800 dark:text-amber-300">Eigen notitie, niet nagekeken</p>
          <RichPlain text={saved} />
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <button className="btn btn-sm" onClick={() => setOpen(!open)} aria-expanded={open}>{saved ? '✎ Notitie bewerken' : '✎ Eigen notitie'}</button>
        {profile?.role === 'admin' && saved && <button className="btn btn-sm" onClick={toExtra}>Overnemen als extra uitleg</button>}
      </div>
      {open && (
        <div className="space-y-2">
          <textarea className="input min-h-28" maxLength={5000} value={note} onChange={(e) => setNote(e.target.value)}
            placeholder="Bijvoorbeeld het antwoord van de AI. Enkel jij ziet deze notitie." aria-label="Eigen notitie" />
          <button className="btn btn-sm btn-primary" onClick={save}>Notitie bewaren</button>
        </div>
      )}
      {msg && <p className="text-xs muted" role="status">{msg}</p>}
    </div>
  )
}
