/**
 * Kopieert de afbeeldingen van de vragen (bucket question-images) van de
 * echte database naar de testdatabase. Leest enkel in de echte database.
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
const paths = []
for (let from = 0; ; from += 1000) {
  const { data, error } = await prod.from('question_images').select('storage_path').range(from, from + 999)
  if (error) throw new Error(`Lijst ophalen mislukt: ${error.message}`)
  paths.push(...data.map((r) => r.storage_path))
  if (data.length < 1000) break
}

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
