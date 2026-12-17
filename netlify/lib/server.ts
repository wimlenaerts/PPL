/**
 * Gedeelde servercode voor Netlify Functions.
 *
 * Elke function:
 *  1. aanvaardt enkel POST met JSON (max. grootte);
 *  2. controleert het JWT bij Supabase Auth (getUser) — niet enkel lokaal decoderen;
 *  3. controleert in de database of het account actief is en (indien nodig) admin;
 *  4. werkt standaard met een client OP NAAM VAN DE GEBRUIKER (anon-sleutel + JWT),
 *     zodat RLS en de rolcontroles in de database ook hier gelden.
 * De service_role-sleutel wordt enkel gebruikt waar het echt moet
 * (gebruikersbeheer, NA de controles hierboven) en in de geplande
 * functie keep-alive (leest één rij, niet via een URL aan te roepen).
 */
import { createClient, type SupabaseClient } from '@supabase/supabase-js'

export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message)
  }
}

export function env(name: string): string {
  const v = process.env[name]
  if (!v) throw new HttpError(500, `Serverconfiguratie onvolledig (${name})`)
  return v
}

const SECURITY_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
}

export function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: SECURITY_HEADERS })
}

export interface Caller {
  userId: string
  email: string | null
  role: 'user' | 'admin'
  /** Supabase-client met het JWT van de aanroeper: RLS is van toepassing. */
  db: SupabaseClient
}

export async function requireCaller(req: Request, opts: { admin?: boolean } = {}): Promise<Caller> {
  const auth = req.headers.get('authorization') ?? ''
  const m = /^Bearer\s+([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/.exec(auth)
  if (!m) throw new HttpError(401, 'Niet aangemeld')
  const token = m[1]
  const db = createClient(env('SUPABASE_URL'), env('SUPABASE_ANON_KEY'), {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  })
  // Handtekening + geldigheid laten controleren door Supabase Auth
  const { data, error } = await db.auth.getUser(token)
  if (error || !data.user) throw new HttpError(401, 'Sessie ongeldig of verlopen')
  const { data: profile, error: pErr } = await db
    .from('profiles')
    .select('role, active')
    .eq('id', data.user.id)
    .maybeSingle()
  if (pErr || !profile || !profile.active) throw new HttpError(403, 'Account niet actief')
  if (opts.admin && profile.role !== 'admin') throw new HttpError(403, 'Alleen voor beheerders')
  return { userId: data.user.id, email: data.user.email ?? null, role: profile.role, db }
}

/** Enkel gebruiken NA requireCaller({ admin: true }). */
export function serviceClient(): SupabaseClient {
  return createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  })
}

/** Leest en begrenst de JSON-body. */
export async function readJson(req: Request, maxBytes = 1_000_000): Promise<unknown> {
  if (req.method !== 'POST') throw new HttpError(405, 'Enkel POST')
  const ct = req.headers.get('content-type') ?? ''
  if (!ct.includes('application/json')) throw new HttpError(415, 'Verwacht JSON')
  const len = Number(req.headers.get('content-length') ?? '0')
  if (len > maxBytes) throw new HttpError(413, 'Verzoek te groot')
  const text = await req.text()
  if (text.length > maxBytes) throw new HttpError(413, 'Verzoek te groot')
  try {
    return JSON.parse(text)
  } catch {
    throw new HttpError(400, 'Ongeldige JSON')
  }
}

export function handler(fn: (req: Request) => Promise<Response>) {
  return async (req: Request): Promise<Response> => {
    try {
      return await fn(req)
    } catch (e) {
      if (e instanceof HttpError) return json(e.status, { error: e.message })
      if (e && typeof e === 'object' && 'issues' in e) {
        return json(400, { error: 'Ongeldige invoer', details: (e as { issues: unknown }).issues })
      }
      console.error(e)
      return json(500, { error: 'Interne serverfout' })
    }
  }
}
