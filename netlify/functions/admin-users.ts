/**
 * Gebruikersbeheer (enkel admin): uitnodigen, deactiveren, heractiveren.
 * Dit is de ENIGE plek waar de service_role-sleutel gebruikt wordt.
 */
import { z } from 'zod'
import { HttpError, handler, json, readJson, requireCaller, serviceClient, env } from '../lib/server'

const Body = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('invite'),
    email: z.string().trim().toLowerCase().email().max(254),
    display_name: z.string().trim().max(100).optional(),
  }),
  z.object({ action: z.literal('deactivate'), user_id: z.string().uuid() }),
  z.object({ action: z.literal('activate'), user_id: z.string().uuid() }),
])

export default handler(async (req) => {
  const caller = await requireCaller(req, { admin: true })
  const body = Body.parse(await readJson(req, 10_000))
  const admin = serviceClient()

  if (body.action === 'invite') {
    const { data, error } = await admin.auth.admin.inviteUserByEmail(body.email, {
      redirectTo: `${env('SITE_URL').replace(/\/$/, '')}/wachtwoord-instellen`,
      data: body.display_name ? { display_name: body.display_name } : {},
    })
    if (error) {
      if (/already/i.test(error.message)) throw new HttpError(409, 'Dit e-mailadres heeft al een account.')
      throw new HttpError(400, `Uitnodigen mislukt: ${error.message}`)
    }
    return json(200, { ok: true, user_id: data.user?.id })
  }

  if (body.user_id === caller.userId) throw new HttpError(400, 'Je kunt je eigen account niet (de)activeren.')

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
