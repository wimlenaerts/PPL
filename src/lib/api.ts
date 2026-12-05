import { supabase } from './supabase'

/** Vertaalt technische fouten naar een leesbare Nederlandse melding. */
export function errorMessage(e: unknown): string {
  if (!e) return 'Onbekende fout'
  const msg = typeof e === 'string' ? e : (e as { message?: string }).message ?? String(e)
  if (/JWT|not authenticated|Niet aangemeld/i.test(msg)) return 'Je bent niet (meer) aangemeld. Meld je opnieuw aan.'
  if (/Failed to fetch|NetworkError/i.test(msg)) return 'Geen verbinding met de server. Controleer je internet.'
  if (/permission denied/i.test(msg)) return 'Hiervoor heb je geen toegang.'
  return msg
}

export async function rpc<T>(fn: string, args?: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args)
  if (error) throw new Error(errorMessage(error))
  return data as T
}

/** Aanroep van een Netlify Function met het JWT van de ingelogde gebruiker. */
export async function callFunction<T>(name: string, body: unknown): Promise<T> {
  const { data } = await supabase.auth.getSession()
  const token = data.session?.access_token
  if (!token) throw new Error('Je bent niet aangemeld.')
  const res = await fetch(`/.netlify/functions/${name}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  })
  let json: unknown = null
  try {
    json = await res.json()
  } catch {
    /* geen json */
  }
  if (!res.ok) {
    const err = (json as { error?: string } | null)?.error
    throw new Error(err ?? `Serverfout (${res.status})`)
  }
  return json as T
}

/** Netlify Function die een bestand teruggeeft: meteen downloaden. */
export async function downloadFromFunction(name: string, body: unknown, fallbackName: string): Promise<void> {
  const { data } = await supabase.auth.getSession()
  const token = data.session?.access_token
  if (!token) throw new Error('Je bent niet aangemeld.')
  const res = await fetch(`/.netlify/functions/${name}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  })
  if (!res.ok) {
    let msg = `Serverfout (${res.status})`
    try { msg = ((await res.json()) as { error?: string }).error ?? msg } catch { /* geen json */ }
    throw new Error(msg)
  }
  const disp = res.headers.get('content-disposition') ?? ''
  const fileName = /filename="([^"]+)"/.exec(disp)?.[1] ?? fallbackName
  const a = document.createElement('a')
  a.href = URL.createObjectURL(await res.blob())
  a.download = fileName
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}

const urlCache = new Map<string, { url: string; exp: number }>()

/** Tijdelijk ondertekende links voor afbeeldingen uit de privébucket. */
export async function signedImageUrls(paths: string[]): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  const now = Date.now()
  const need = paths.filter((p) => {
    const c = urlCache.get(p)
    if (c && c.exp > now + 60_000) {
      out[p] = c.url
      return false
    }
    return true
  })
  if (need.length) {
    const { data, error } = await supabase.storage.from('question-images').createSignedUrls(need, 3600)
    if (error) throw new Error(errorMessage(error))
    for (const d of data ?? []) {
      if (d.signedUrl && d.path) {
        out[d.path] = d.signedUrl
        urlCache.set(d.path, { url: d.signedUrl, exp: now + 3600_000 })
      }
    }
  }
  return out
}

export function formatDuration(s: number | null | undefined): string {
  const v = Math.max(0, Math.round(s ?? 0))
  const h = Math.floor(v / 3600)
  const m = Math.floor((v % 3600) / 60)
  const sec = v % 60
  if (h) return `${h}u ${String(m).padStart(2, '0')}m`
  return `${m}:${String(sec).padStart(2, '0')}`
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return '–'
  return new Date(iso).toLocaleString('nl-BE', { dateStyle: 'short', timeStyle: 'short' })
}
