/**
 * Hulpcode voor de databasetests.
 *
 * De tests draaien tegen een PostgreSQL-database (TEST_DATABASE_URL):
 *  - lokaal zonder Docker:  npm run db:local  (start PostgreSQL 16 op poort 54329)
 *  - of tegen `supabase start` (dan TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres
 *    en TEST_SKIP_STUB=1, omdat Supabase de rollen en schema's al heeft).
 *
 * Elke test-run maakt een verse database aan, past alle migraties toe en
 * voert de queries uit ALS de rollen `anon` of `authenticated` met een
 * nagebootst JWT (request.jwt.claims), net zoals PostgREST dat doet.
 */
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import pg from 'pg'

const BASE_URL = process.env.TEST_DATABASE_URL ?? 'postgresql://postgres@127.0.0.1:54329/postgres'
const DB_NAME = process.env.TEST_DATABASE_NAME ?? 'ppl_test'
const SKIP_STUB = process.env.TEST_SKIP_STUB === '1'

function withDb(url: string, db: string): string {
  const u = new URL(url)
  u.pathname = '/' + db
  return u.toString()
}

let pool: pg.Pool | null = null

export async function setupDatabase(): Promise<pg.Pool> {
  if (SKIP_STUB) {
    // Bestaande Supabase-database: migraties zijn al toegepast door de CLI.
    pool = new pg.Pool({ connectionString: BASE_URL, max: 4 })
    return pool
  }
  const admin = new pg.Client({ connectionString: BASE_URL })
  try {
    await admin.connect()
  } catch (e) {
    throw new Error(
      `Kan geen verbinding maken met ${BASE_URL}. Start eerst een database met "npm run db:local" ` +
        `of zet TEST_DATABASE_URL. (${(e as Error).message})`,
    )
  }
  await admin.query(`drop database if exists ${DB_NAME} with (force)`)
  await admin.query(`create database ${DB_NAME}`)
  await admin.end()

  pool = new pg.Pool({ connectionString: withDb(BASE_URL, DB_NAME), max: 4 })
  const root = join(import.meta.dirname, '..', '..')
  await pool.query(readFileSync(join(root, 'tests/db/supabase-stub.sql'), 'utf8'))
  const migDir = join(root, 'supabase/migrations')
  for (const f of readdirSync(migDir).filter((f) => f.endsWith('.sql')).sort()) {
    await pool.query(readFileSync(join(migDir, f), 'utf8'))
  }
  return pool
}

export async function teardownDatabase(): Promise<void> {
  await pool?.end()
  pool = null
}

export type Who = { role: 'anon' } | { role: 'authenticated'; uid: string } | { role: 'postgres' }
export const ANON: Who = { role: 'anon' }
export const SUPER: Who = { role: 'postgres' }
export const user = (uid: string): Who => ({ role: 'authenticated', uid })

/** Voert één query uit in een eigen transactie, als de opgegeven rol. */
export async function run<T extends pg.QueryResultRow = pg.QueryResultRow>(
  who: Who,
  sql: string,
  params: unknown[] = [],
): Promise<pg.QueryResult<T>> {
  if (!pool) throw new Error('database niet opgezet')
  const c = await pool.connect()
  try {
    await c.query('begin')
    if (who.role !== 'postgres') {
      const claims = who.role === 'anon' ? { role: 'anon' } : { role: 'authenticated', sub: who.uid }
      await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(claims)])
      await c.query(`set local role ${who.role}`)
    }
    const res = await c.query<T>(sql, params)
    await c.query('commit')
    return res
  } catch (e) {
    await c.query('rollback').catch(() => {})
    throw e
  } finally {
    c.release()
  }
}

/** Geeft de foutmelding terug, of null als de query lukte. */
export async function errorOf(who: Who, sql: string, params: unknown[] = []): Promise<string | null> {
  try {
    await run(who, sql, params)
    return null
  } catch (e) {
    return (e as Error).message
  }
}

/** Maakt een gebruiker aan in auth.users (de trigger maakt het profiel). */
export async function createUser(email: string, opts: { admin?: boolean; active?: boolean } = {}): Promise<string> {
  const r = await run<{ id: string }>(SUPER, `insert into auth.users (email) values ($1) returning id`, [email])
  const id = r.rows[0].id
  if (opts.admin) await run(SUPER, `update public.profiles set role = 'admin' where id = $1`, [id])
  if (opts.active === false) await run(SUPER, `update public.profiles set active = false where id = $1`, [id])
  return id
}

export async function subjectId(code: number): Promise<string> {
  const r = await run<{ id: string }>(SUPER, `select id from public.subjects where code = $1`, [code])
  return r.rows[0].id
}

/** Maakt een actieve vraag aan via de beheerfunctie (als admin). */
export async function createQuestion(
  adminId: string,
  subject: string,
  text: string,
  options: string[],
  correctIndex: number,
  extra: Record<string, unknown> = {},
): Promise<string> {
  const r = await run<{ id: string }>(user(adminId), `select public.admin_save_question($1::jsonb) as id`, [
    JSON.stringify({ subject_id: subject, text, options: options.map((t) => ({ text: t })), correct_index: correctIndex, status: 'actief', ...extra }),
  ])
  return r.rows[0].id
}
