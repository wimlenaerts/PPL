// Controleert na de build dat er geen geheime sleutel in de JavaScript-bundel zit.
// Faalt de build als dat wel zo is.
import fs from 'node:fs'
import path from 'node:path'

const dir = path.resolve('dist')
const files = []
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).forEach((e) => {
  const p = path.join(d, e.name)
  if (e.isDirectory()) walk(p)
  else if (/\.(js|html|css|map|json)$/.test(e.name)) files.push(p)
})
walk(dir)

const patterns = [
  [/c2VydmljZV9yb2xl/, 'JWT met rol service_role'],
  [/sb_secret_[A-Za-z0-9_-]{10,}/, 'Supabase secret key'],
]
const secret = process.env.SUPABASE_SERVICE_ROLE_KEY
if (secret && secret.length > 20) patterns.push([secret, 'waarde van SUPABASE_SERVICE_ROLE_KEY'])

let bad = 0
for (const f of files) {
  const s = fs.readFileSync(f, 'utf8')
  for (const [re, label] of patterns) {
    if (typeof re === 'string' ? s.includes(re) : re.test(s)) {
      console.error(`GEHEIM IN BUNDEL: ${label} in ${path.relative(dir, f)}`)
      bad++
    }
  }
}
if (bad) process.exit(1)
console.log(`Bundelcontrole: ${files.length} bestanden, geen geheimen gevonden.`)
