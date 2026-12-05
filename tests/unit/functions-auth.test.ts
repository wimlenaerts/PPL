/**
 * Controle van de toegangsregels in de Netlify Functions, met een
 * nagebootste Supabase (fetch wordt onderschept). Bewijst dat elke function
 * eerst het JWT bij Supabase Auth laat controleren en daarna de rol.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const TOKEN = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.c2lnbmF0dXJl'
type Profile = { role: 'user' | 'admin'; active: boolean } | null
let profile: Profile = { role: 'user', active: true }
let tokenValid = true
let serviceKeyUsed = false

beforeEach(() => {
  process.env.SUPABASE_URL = 'https://test.supabase.co'
  process.env.SUPABASE_ANON_KEY = 'anon-key'
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-key'
  process.env.SITE_URL = 'https://site.test'
  serviceKeyUsed = false
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input)
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined))
    if (headers.get('apikey') === 'service-key') serviceKeyUsed = true
    if (url.includes('/auth/v1/user')) {
      return tokenValid
        ? new Response(JSON.stringify({ id: '11111111-1111-1111-1111-111111111111', email: 'x@y.z', aud: 'authenticated' }), { status: 200 })
        : new Response(JSON.stringify({ msg: 'invalid JWT' }), { status: 401 })
    }
    if (url.includes('/rest/v1/profiles')) {
      return new Response(JSON.stringify(profile), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (url.includes('/auth/v1/invite')) {
      return new Response(JSON.stringify({ id: '22222222-2222-2222-2222-222222222222' }), { status: 200 })
    }
    return new Response('{}', { status: 200 })
  })
})
afterEach(() => vi.unstubAllGlobals())

function req(body: unknown, opts: { token?: string | null; method?: string } = {}) {
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (opts.token !== null) headers.authorization = `Bearer ${opts.token ?? TOKEN}`
  return new Request('https://site.test/.netlify/functions/x', {
    method: opts.method ?? 'POST',
    headers,
    body: opts.method === 'GET' ? undefined : JSON.stringify(body),
  })
}

const fns = {
  'admin-users': () => import('../../netlify/functions/admin-users'),
  'import-parse': () => import('../../netlify/functions/import-parse'),
  'import-commit': () => import('../../netlify/functions/import-commit'),
  'export-xlsx': () => import('../../netlify/functions/export-xlsx'),
}

describe.each(Object.entries(fns))('%s', (_name, load) => {
  it('weigert zonder JWT (401)', async () => {
    const fn = (await load()).default
    expect((await fn(req({}, { token: null }))).status).toBe(401)
  })
  it('weigert een ongeldig JWT (401)', async () => {
    tokenValid = false
    const fn = (await load()).default
    expect((await fn(req({}))).status).toBe(401)
    tokenValid = true
  })
  it('weigert een gewone gebruiker (403) zonder de service_role-sleutel te gebruiken', async () => {
    profile = { role: 'user', active: true }
    const fn = (await load()).default
    expect((await fn(req({ action: 'invite', email: 'n@x.be' }))).status).toBe(403)
    expect(serviceKeyUsed).toBe(false)
  })
  it('weigert een gedeactiveerde beheerder (403)', async () => {
    profile = { role: 'admin', active: false }
    const fn = (await load()).default
    expect((await fn(req({}))).status).toBe(403)
  })
  it('valideert de invoer voor een beheerder (400)', async () => {
    profile = { role: 'admin', active: true }
    const fn = (await load()).default
    expect((await fn(req({ onzin: true }))).status).toBe(400)
  })
})

describe('admin-users', () => {
  it('nodigt uit als beheerder (service_role pas na de controles)', async () => {
    profile = { role: 'admin', active: true }
    const fn = (await import('../../netlify/functions/admin-users')).default
    const res = await fn(req({ action: 'invite', email: 'nieuw@example.be' }))
    expect(res.status).toBe(200)
    expect(serviceKeyUsed).toBe(true)
  })
  it('enkel POST', async () => {
    profile = { role: 'admin', active: true }
    const fn = (await import('../../netlify/functions/admin-users')).default
    expect((await fn(req(null, { method: 'GET' }))).status).toBe(405)
  })
})
