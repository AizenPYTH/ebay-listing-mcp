/**
 * Accès PostgreSQL du connecteur en ligne. Une seule petite interface (`Sql`) pour deux pilotes :
 *  - Neon (production, Vercel) : requêtes HTTP sans connexion permanente, adaptées au serverless ;
 *  - PGlite (tests) : PostgreSQL en mémoire, sans réseau.
 * Toutes les requêtes sont paramétrées ($1, $2…) : aucune valeur n'est collée dans le SQL.
 */
import { neon } from '@neondatabase/serverless'
import { ConfigError } from '../errors.js'

export interface Sql {
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<T[]>
  /** Plusieurs requêtes dans une seule transaction (non interactive). */
  transaction(statements: Array<{ text: string; params?: unknown[] }>): Promise<void>
}

export function neonSql(databaseUrl: string): Sql {
  if (!/^postgres(ql)?:\/\//.test(databaseUrl)) {
    throw new ConfigError('DATABASE_URL invalide : attendu une adresse postgresql://… (fournie par Neon).')
  }
  const sql = neon(databaseUrl)
  return {
    query: async <T>(text: string, params: unknown[] = []) => (await sql.query(text, params)) as T[],
    transaction: async (statements) => {
      await sql.transaction(statements.map((s) => sql.query(s.text, s.params ?? [])))
    }
  }
}

/**
 * Migrations : chaque étape est appliquée une seule fois, dans l'ordre, sous verrou (plusieurs
 * instances Vercel peuvent démarrer en même temps). Ne jamais modifier une étape déjà publiée :
 * en ajouter une nouvelle.
 */
export const MIGRATIONS: Array<{ id: number; name: string; statements: string[] }> = [
  {
    id: 1,
    name: 'stockage initial',
    statements: [
      `CREATE TABLE IF NOT EXISTS lf_kv (
        scope      text        NOT NULL,
        key        text        NOT NULL,
        value      jsonb       NOT NULL,
        seller_id  text,
        rev        integer     NOT NULL DEFAULT 0,
        expires_at timestamptz,
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (scope, key)
      )`,
      `CREATE INDEX IF NOT EXISTS lf_kv_expires ON lf_kv (expires_at) WHERE expires_at IS NOT NULL`,
      `CREATE INDEX IF NOT EXISTS lf_kv_seller ON lf_kv (seller_id) WHERE seller_id IS NOT NULL`,
      `CREATE INDEX IF NOT EXISTS lf_kv_updated ON lf_kv (scope, updated_at)`,
      `CREATE TABLE IF NOT EXISTS lf_seller_tokens (
        seller_id   text        PRIMARY KEY,
        environment text        NOT NULL,
        ciphertext  jsonb       NOT NULL,
        updated_at  timestamptz NOT NULL DEFAULT now()
      )`
    ]
  }
]

const LOCK_ID = 727_001

export async function migrate(sql: Sql): Promise<number[]> {
  await sql.query(`CREATE TABLE IF NOT EXISTS lf_migrations (id integer PRIMARY KEY, name text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`)
  const done = new Set((await sql.query<{ id: number }>('SELECT id FROM lf_migrations')).map((r) => Number(r.id)))
  const applied: number[] = []
  for (const m of MIGRATIONS) {
    if (done.has(m.id)) continue
    await sql.transaction([
      { text: 'SELECT pg_advisory_xact_lock($1)', params: [LOCK_ID] },
      ...m.statements.map((text) => ({ text })),
      { text: 'INSERT INTO lf_migrations (id, name) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING', params: [m.id, m.name] }
    ])
    applied.push(m.id)
  }
  return applied
}
