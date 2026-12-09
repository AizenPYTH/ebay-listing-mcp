/** PostgreSQL en mémoire pour les tests (PGlite) : mêmes requêtes que Neon, sans réseau. */
import { PGlite } from '@electric-sql/pglite'
import { migrate, type Sql } from '../storage/sql.js'

export async function memoryPostgres(): Promise<{ sql: Sql; db: PGlite; close(): Promise<void> }> {
  const db = new PGlite()
  const sql: Sql = {
    query: async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows,
    transaction: async (statements) => {
      await db.transaction(async (tx) => {
        for (const s of statements) await tx.query(s.text, s.params ?? [])
      })
    }
  }
  await migrate(sql)
  return { sql, db, close: () => db.close() }
}
