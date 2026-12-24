/**
 * Kopieert de afbeeldingen van de vragen (bucket question-images) van de
 * echte opslag naar de testopslag. Leest enkel in de echte opslag.
 *
 * Omgevingsvariabelen: PROD_SUPABASE_URL, PROD_SERVICE_ROLE_KEY,
 *                      TEST_SUPABASE_URL, TEST_SERVICE_ROLE_KEY
 */
import { createClient } from '@supabase/supabase-js'

const need = (k) => {
  const v = process.env[k]
  if (!v) throw new Error(`${k} ontbreekt`)
  return v
}
const opts = { auth: { persistSession: false, autoRefreshToken: false } }
const prod = createClient(need('PROD_SUPABASE_URL'), need('PROD_SERVICE_ROLE_KEY'), opts)
const test = createClient(need('TEST_SUPABASE_URL'), need('TEST_SERVICE_ROLE_KEY'), opts)
if (need('PROD_SUPABASE_URL') === need('TEST_SUPABASE_URL')) throw new Error('Echte en testdatabase zijn dezelfde')

const BUCKET = 'question-images'
// Alle bestanden in de bucket: één map per vraag. Via de opslag zelf, zodat
// er geen rechten op de tabellen van de app nodig zijn.
async function list(prefix) {
  const out = []
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await prod.storage.from(BUCKET).list(prefix, { limit: 1000, offset })
    if (error) throw new Error(`Lijst ophalen mislukt: ${error.message}`)
    for (const item of data) {
      const path = prefix ? `${prefix}/${item.name}` : item.name
      if (item.id === null) out.push(...(await list(path))) // map
      else out.push(path)
    }
    if (data.length < 1000) break
  }
  return out
}
const paths = await list('')

let copied = 0
const failed = []
for (const path of paths) {
  const { data, error } = await prod.storage.from(BUCKET).download(path)
  if (error || !data) { failed.push(path); continue }
  const up = await test.storage.from(BUCKET).upload(path, data, { upsert: true, contentType: data.type || undefined })
  if (up.error) { failed.push(path); continue }
  copied++
}
console.log(`Afbeeldingen gekopieerd: ${copied} van ${paths.length}`)
if (failed.length) console.log(`Niet gelukt (${failed.length}): ${failed.join(', ')}`)
