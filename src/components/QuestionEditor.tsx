import { useEffect, useId, useState } from 'react'

export interface EditableQuestion {
  text: string
  options: string[]
  correct_index: number | null
  answer_confirmed: boolean
  explanation: string | null
  topic: string | null
}

/** Formulier om een vraag te bewerken (gebruikt bij import én in het vragenbeheer). */
export default function QuestionEditor({
  value, onChange,
}: { value: EditableQuestion; onChange: (v: EditableQuestion) => void }) {
  const [v, setV] = useState(value)
  const groupName = useId()
  useEffect(() => setV(value), [value])
  const upd = (patch: Partial<EditableQuestion>) => {
    const next = { ...v, ...patch }
    setV(next)
    onChange(next)
  }
  const setOpt = (i: number, t: string) => upd({ options: v.options.map((o, j) => (j === i ? t : o)) })
  const removeOpt = (i: number) => {
    const options = v.options.filter((_, j) => j !== i)
    let ci = v.correct_index
    if (ci === i) ci = null
    else if (ci !== null && ci > i) ci--
    upd({ options, correct_index: ci })
  }

  return (
    <div className="space-y-3">
      <div>
        <label className="label">Vraagtekst</label>
        <textarea className="input min-h-20" maxLength={5000} value={v.text} onChange={(e) => upd({ text: e.target.value })} />
      </div>
      <div className="space-y-2">
        <span className="label">Antwoordopties (2 tot 5) — duid het juiste antwoord aan</span>
        {v.options.map((o, i) => (
          <div key={i} className="flex items-center gap-2">
            <input
              type="radio"
              name={groupName}
              checked={v.correct_index === i}
              onChange={() => upd({ correct_index: i })}
              aria-label={`Optie ${i + 1} is juist`}
            />
            <input className="input" maxLength={2000} value={o} onChange={(e) => setOpt(i, e.target.value)} aria-label={`Optie ${i + 1}`} />
            <button type="button" className="btn btn-sm" onClick={() => removeOpt(i)} aria-label="Optie verwijderen">✕</button>
          </div>
        ))}
        {v.options.length < 5 && (
          <button type="button" className="btn btn-sm" onClick={() => upd({ options: [...v.options, ''] })}>+ Optie</button>
        )}
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={!v.answer_confirmed} onChange={(e) => upd({ answer_confirmed: !e.target.checked })} />
        Antwoord niet bevestigd door de school
      </label>
      <div className="grid gap-3 sm:grid-cols-[1fr_2fr]">
        <div>
          <label className="label">Onderwerp (optioneel)</label>
          <input className="input" maxLength={100} value={v.topic ?? ''} onChange={(e) => upd({ topic: e.target.value || null })} />
        </div>
        <div>
          <label className="label">Uitleg</label>
          <textarea className="input min-h-16" maxLength={5000} value={v.explanation ?? ''} onChange={(e) => upd({ explanation: e.target.value || null })} />
        </div>
      </div>
    </div>
  )
}

export function editableProblems(v: EditableQuestion): string[] {
  const p: string[] = []
  if (!v.text.trim()) p.push('vraagtekst ontbreekt')
  if (v.options.some((o) => !o.trim())) p.push('lege optie')
  if (v.options.length > 5) p.push('meer dan 5 opties')
  return p
}
