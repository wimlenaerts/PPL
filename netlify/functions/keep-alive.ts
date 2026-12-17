/**
 * Houdt het gratis Supabase-project wakker.
 *
 * Supabase pauzeert een gratis project na 7 dagen met weinig activiteit op
 * de database ("een paar aanvragen per dag" volstaat). Netlify voert deze
 * functie automatisch om de 6 uur uit (Scheduled Function); ze leest één
 * rij uit de tabel subjects. Een geplande functie is niet via een gewone
 * URL aan te roepen, en ze stuurt geen gegevens terug.
 */
import { createClient } from '@supabase/supabase-js'

export default async (): Promise<Response> => {
  const url = process.env.SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) {
    console.error('keep-alive: SUPABASE_URL of SUPABASE_SERVICE_ROLE_KEY ontbreekt')
    return new Response(null, { status: 500 })
  }
  const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } })
  const { error } = await db.from('subjects').select('id').limit(1)
  if (error) {
    console.error(`keep-alive: database niet bereikbaar: ${error.message}`)
    return new Response(null, { status: 502 })
  }
  console.log('keep-alive: database bereikt')
  return new Response(null, { status: 204 })
}

export const config = { schedule: '0 */6 * * *' }
