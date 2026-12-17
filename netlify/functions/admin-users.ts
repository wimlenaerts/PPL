/**
 * Gebruikersbeheer (enkel admin): uitnodigen, uitnodiging opnieuw sturen,
 * uitnodigingslink maken (zonder mail), deactiveren, heractiveren,
 * verwijderen, en de inlogstatus opvragen.
 * Dit is de ENIGE plek waar de service_role-sleutel voor gebruikers gebruikt wordt.
 */
import { z } from 'zod'
import { HttpError, handler, json, readJson, requireCaller, serviceClient, env } from '../lib/server'
import { inviteError } from '../lib/authErrors'

const Email = z.string().trim().toLowerCase().email().max(254)
const Body = z.discriminatedUnion('action', [
  z.object({ action: z.literal('invite'), email: Email, display_name: z.string().trim().max(100).optional() }),
  z.object({ action: z.literal('link'), email: Email, display_name: z.string().trim().max(100).optional() }),
  z.object({ action: z.literal('resend'), user_id: z.string().uuid() }),
  z.object({ action: z.literal('deactivate'), user_id: z.string().uuid() }),
  z.object({ action: z.literal('activate'), user_id: z.string().uuid() }),
  z.object({ action: z.literal('delete'), user_id: z.string().uuid() }),
  z.object({ action: z.literal('status') }),
])

export default handler(async (req) => {
  const caller = await requireCaller(req, { admin: true })
  const body = Body.parse(await readJson(req, 10_000))
  const admin = serviceClient()
  const redirectTo = `${env('SITE_URL').replace(/\/$/, '')}/wachtwoord-instellen`

  if (body.action === 'invite') {
    const { data, error } = await admin.auth.admin.inviteUserByEmail(body.email, {
      redirectTo,
      data: body.display_name ? { display_name: body.display_name } : {},
    })
    if (error) throw inviteError(error.message, (error as { code?: string }).code)
    return json(200, { ok: true, user_id: data.user?.id })
  }

  if (body.action === 'link') {
    // Uitnodigingslink zonder mail. Bestaat het account al, dan een link om een (nieuw) wachtwoord in te stellen.
    let { data, error } = await admin.auth.admin.generateLink({
      type: 'invite', email: body.email,
      options: { redirectTo, data: body.display_name ? { display_name: body.display_name } : {} },
    })
    if (error && /already|registered|exists/i.test(`${(error as { code?: string }).code ?? ''} ${error.message}`)) {
      ;({ data, error } = await admin.auth.admin.generateLink({ type: 'recovery', email: body.email, options: { redirectTo } }))
    }
    if (error || !data?.properties?.action_link) throw new HttpError(400, `Link maken mislukt: ${error?.message ?? 'geen link ontvangen'}`)
    return json(200, { ok: true, user_id: data.user?.id, link: data.properties.action_link })
  }

  if (body.action === 'status') {
    // Wie heeft zijn uitnodiging al aanvaard en wanneer meldde iemand zich laatst aan?
    const out: { id: string; invited_at: string | null; confirmed_at: string | null; last_sign_in_at: string | null }[] = []
    for (let page = 1; page <= 20; page++) {
      const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 200 })
      if (error) throw new HttpError(500, `Gebruikers ophalen mislukt: ${error.message}`)
      for (const u of data.users) {
        out.push({ id: u.id, invited_at: u.invited_at ?? null, confirmed_at: u.email_confirmed_at ?? u.confirmed_at ?? null, last_sign_in_at: u.last_sign_in_at ?? null })
      }
      if (data.users.length < 200) break
    }
    return json(200, { users: out })
  }

  if (body.user_id === caller.userId) throw new HttpError(400, 'Dit kan niet voor je eigen account.')

  if (body.action === 'resend') {
    const { data: u, error: gErr } = await admin.auth.admin.getUserById(body.user_id)
    if (gErr || !u.user?.email) throw new HttpError(404, 'Gebruiker niet gevonden')
    if (u.user.email_confirmed_at || u.user.last_sign_in_at) {
      throw new HttpError(409, 'Deze persoon heeft de uitnodiging al aanvaard. Wachtwoord vergeten? Gebruik dan "Wachtwoord vergeten" op het aanmeldscherm, of "Link kopiëren".')
    }
    const { error } = await admin.auth.admin.inviteUserByEmail(u.user.email, { redirectTo })
    if (error) throw inviteError(error.message, (error as { code?: string }).code)
    return json(200, { ok: true })
  }

  if (body.action === 'delete') {
    // Verwijdert het account; het profiel en alle oefengegevens van die persoon verdwijnen mee.
    const { error } = await admin.auth.admin.deleteUser(body.user_id)
    if (error) throw new HttpError(400, `Verwijderen mislukt: ${error.message}`)
    return json(200, { ok: true })
  }

  const deactivate = body.action === 'deactivate'
  const { error: banErr } = await admin.auth.admin.updateUserById(body.user_id, {
    ban_duration: deactivate ? '876000h' : 'none',
  })
  if (banErr) throw new HttpError(400, `Wijzigen mislukt: ${banErr.message}`)
  // Via de client van de beheerder: RLS controleert opnieuw dat dit een admin is.
  const { error } = await caller.db.from('profiles').update({ active: !deactivate }).eq('id', body.user_id)
  if (error) throw new HttpError(400, `Profiel bijwerken mislukt: ${error.message}`)
  return json(200, { ok: true })
})
