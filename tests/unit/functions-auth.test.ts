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
let inviteFails = false
let deleted: string[] = []
let restCalls: string[] = []

beforeEach(() => {
  process.env.SUPABASE_URL = 'https://test.supabase.co'
  process.env.SUPABASE_ANON_KEY = 'anon-key'
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-key'
  process.env.SITE_URL = 'https://site.test'
  serviceKeyUsed = false
  inviteFails = false
  deleted = []
  restCalls = []
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input)
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined))
    if (headers.get('apikey') === 'service-key') serviceKeyUsed = true
    if (url.includes('/auth/v1/user')) {
      return tokenValid
        ? new Response(JSON.stringify({ id: '11111111-1111-4111-8111-111111111111', email: 'x@y.z', aud: 'authenticated' }), { status: 200 })
        : new Response(JSON.stringify({ msg: 'invalid JWT' }), { status: 401 })
    }
    if (url.includes('/rest/v1/profiles')) {
      return new Response(JSON.stringify(profile), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (url.includes('/auth/v1/invite')) {
      if (inviteFails) return new Response(JSON.stringify({ code: 'email_address_not_authorized', msg: 'Email address "nieuw@example.be" cannot be used as it is not authorized' }), { status: 400 })
      return new Response(JSON.stringify({ id: '22222222-2222-2222-2222-222222222222' }), { status: 200 })
    }
    if (url.includes('/auth/v1/admin/generate_link')) {
      return new Response(JSON.stringify({ id: '22222222-2222-2222-2222-222222222222', email: 'nieuw@example.be', action_link: 'https://test.supabase.co/auth/v1/verify?token=abc&type=invite' }), { status: 200 })
    }
    if (url.includes('/auth/v1/admin/users/') && (init?.method ?? (input instanceof Request ? input.method : 'GET')) === 'DELETE') {
      deleted.push(url.split('/').pop()!)
      return new Response('{}', { status: 200 })
    }
    if (url.includes('/rest/v1/subjects')) {
      restCalls.push(url)
      return new Response(JSON.stringify([{ id: 'x' }]), { status: 200, headers: { 'content-type': 'application/json' } })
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

describe('admin-users: extra acties', () => {
  const load = async () => (await import('../../netlify/functions/admin-users')).default

  it('legt een geweigerde uitnodiging uit in gewoon Nederlands, met de originele tekst', async () => {
    profile = { role: 'admin', active: true }
    inviteFails = true
    const res = await (await load())(req({ action: 'invite', email: 'nieuw@example.be' }))
    expect(res.status).toBe(400)
    const body = (await res.json()) as { error: string }
    expect(body.error).toMatch(/alleen naar leden van je Supabase-team/)
    expect(body.error).toMatch(/not authorized/)
  })

  it('maakt een uitnodigingslink zonder mail', async () => {
    profile = { role: 'admin', active: true }
    const res = await (await load())(req({ action: 'link', email: 'nieuw@example.be' }))
    expect(res.status).toBe(200)
    expect(((await res.json()) as { link: string }).link).toMatch(/^https:\/\/test\.supabase\.co\/auth\/v1\/verify/)
  })

  it('verwijdert een gebruiker, maar niet het eigen account', async () => {
    profile = { role: 'admin', active: true }
    const other = '33333333-3333-4333-8333-333333333333'
    const delRes = await (await load())(req({ action: 'delete', user_id: other }))
    expect(delRes.status).toBe(200)
    expect(deleted).toEqual([other])
    const self = await (await load())(req({ action: 'delete', user_id: '11111111-1111-4111-8111-111111111111' }))
    expect(self.status).toBe(400)
    expect(deleted).toEqual([other])
  })

  it('een gewone gebruiker kan niemand verwijderen', async () => {
    profile = { role: 'user', active: true }
    expect((await (await load())(req({ action: 'delete', user_id: '33333333-3333-4333-8333-333333333333' }))).status).toBe(403)
    expect(deleted).toEqual([])
  })
})

describe('keep-alive', () => {
  it('leest één rij uit de database en staat om de 6 uur ingepland', async () => {
    const mod = await import('../../netlify/functions/keep-alive')
    const res = await mod.default()
    expect(res.status).toBe(204)
    expect(restCalls).toHaveLength(1)
    expect(restCalls[0]).toMatch(/\/rest\/v1\/subjects\?select=id&limit=1/)
    expect(mod.config.schedule).toBe('0 */6 * * *')
  })
})
