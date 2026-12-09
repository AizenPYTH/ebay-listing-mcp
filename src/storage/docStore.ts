/**
 * Stockage de documents JSON rangés par « espace » (scope) et clé.
 *
 *  - FileDocStore : version locale (Claude Desktop) — un fichier par document, même disposition
 *    qu'avant (`<données>/sellers/<vendeur>/operations/<id>.json`…). Aucun changement pour l'outil local.
 *  - MemoryDocStore : en mémoire (jetons de confirmation en local, tests).
 *  - PgDocStore : PostgreSQL (connecteur en ligne) — partagé entre toutes les instances Vercel, avec
 *    expiration, verrous, compteurs et suppression de toutes les données d'un vendeur.
 *
 * Un espace qui commence par `sellers/<vendeur>` appartient à ce vendeur : ses documents sont
 * effacés avec lui (notification eBay de suppression de compte).
 */
import { readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { readJson, withFileLock, writeJsonAtomic } from '../core/jsonFile.js'
import type { Sql } from './sql.js'

export interface PutOptions {
  /** Durée de vie : le document disparaît ensuite (connecteur en ligne uniquement). */
  ttlMs?: number
  /** Vendeur propriétaire (déduit de l'espace `sellers/<vendeur>/…` si absent). */
  owner?: string
}

export interface DocStore {
  get<T>(scope: string, key: string): Promise<T | null>
  put(scope: string, key: string, value: unknown, options?: PutOptions): Promise<void>
  /** Lecture-modification-écriture sans perte de mise à jour concurrente. */
  update<T>(scope: string, key: string, fn: (current: T | null) => T, options?: PutOptions): Promise<T>
  /** Lit puis supprime, en une fois (usage unique : jetons, codes). */
  take<T>(scope: string, key: string): Promise<T | null>
  delete(scope: string, key: string): Promise<void>
  /** Documents d'un espace, clés en ordre décroissant (les plus récents d'abord pour les opérations). */
  list<T>(scope: string, limit: number): Promise<T[]>
}

/** Fonctions réservées au connecteur en ligne (plusieurs instances, plusieurs vendeurs). */
export interface SharedStore extends DocStore {
  /** Verrou avec bail : renvoie true si `holder` le détient (ou le renouvelle). */
  tryLock(name: string, holder: string, ttlMs: number, owner?: string): Promise<boolean>
  unlock(name: string, holder: string): Promise<void>
  lockHolder(name: string): Promise<string | null>
  /** Incrémente un compteur s'il reste sous `limit` ; renvoie la nouvelle valeur, ou null si la limite est atteinte. */
  increment(counter: string, limit: number, ttlMs: number, owner?: string): Promise<number | null>
  readCounter(counter: string): Promise<number>
  /** Annule une unité (appel finalement non émis). */
  refund(counter: string): Promise<void>
  /** Supprime les documents d'un vendeur (tous, ou seulement ceux des espaces cités). */
  deleteOwner(owner: string, scopes?: string[]): Promise<number>
  /** Supprime les documents expirés. */
  purgeExpired(): Promise<number>
  /** Supprime les documents des espaces correspondant à `scopePattern` (expression POSIX) modifiés avant `before`. */
  purgeOlderThan(scopePattern: string, before: number): Promise<number>
  /** Clés d'un espace dont le document n'a pas été modifié depuis `before` (les plus anciennes d'abord). */
  keysOlderThan(scope: string, before: number, limit: number): Promise<string[]>
}

const SCOPE_RE = /^[A-Za-z0-9_-]+(\/[A-Za-z0-9_-]+)*$/
const KEY_RE = /^[A-Za-z0-9_.:@-]{1,200}$/

export function checkScope(scope: string): string {
  if (!SCOPE_RE.test(scope) || scope.length > 200) throw new Error('Espace de stockage invalide.')
  return scope
}

export function checkKey(key: string): string {
  if (!KEY_RE.test(key) || key.startsWith('.')) throw new Error('Clé de stockage invalide.')
  return key
}

/** `sellers/<vendeur>/…` → `<vendeur>`. */
export function ownerFromScope(scope: string): string | null {
  return /^sellers\/([A-Za-z0-9_-]+)(\/|$)/.exec(scope)?.[1] ?? null
}

// --- Mémoire ----------------------------------------------------------------------------------

interface MemoryEntry {
  json: string
  expiresAt: number | null
  owner: string | null
  updatedAt: number
}

export class MemoryDocStore implements SharedStore {
  private readonly data = new Map<string, MemoryEntry>()

  constructor(private readonly now: () => number = Date.now) {}

  private id(scope: string, key: string): string {
    return `${checkScope(scope)}\u0000${checkKey(key)}`
  }

  private live(id: string): MemoryEntry | null {
    const e = this.data.get(id)
    if (!e) return null
    if (e.expiresAt !== null && e.expiresAt <= this.now()) {
      this.data.delete(id)
      return null
    }
    return e
  }

  private write(scope: string, key: string, value: unknown, options: PutOptions = {}): void {
    this.data.set(this.id(scope, key), {
      json: JSON.stringify(value),
      expiresAt: options.ttlMs !== undefined ? this.now() + options.ttlMs : null,
      owner: options.owner ?? ownerFromScope(scope),
      updatedAt: this.now()
    })
  }

  /** Lecture synchrone : aucune autre opération ne peut s'intercaler entre lecture et écriture. */
  private read<T>(scope: string, key: string): T | null {
    const e = this.live(this.id(scope, key))
    return e ? (JSON.parse(e.json) as T) : null
  }

  async get<T>(scope: string, key: string): Promise<T | null> {
    return this.read<T>(scope, key)
  }

  async put(scope: string, key: string, value: unknown, options?: PutOptions): Promise<void> {
    this.write(scope, key, value, options)
  }

  async update<T>(scope: string, key: string, fn: (current: T | null) => T, options?: PutOptions): Promise<T> {
    const next = fn(this.read<T>(scope, key))
    this.write(scope, key, next, options)
    return JSON.parse(JSON.stringify(next)) as T
  }

  async take<T>(scope: string, key: string): Promise<T | null> {
    const value = this.read<T>(scope, key)
    this.data.delete(this.id(scope, key))
    return value
  }

  async delete(scope: string, key: string): Promise<void> {
    this.data.delete(this.id(scope, key))
  }

  async list<T>(scope: string, limit: number): Promise<T[]> {
    const prefix = `${checkScope(scope)}\u0000`
    const ids = [...this.data.keys()].filter((id) => id.startsWith(prefix)).sort().reverse()
    const out: T[] = []
    for (const id of ids) {
      if (out.length >= limit) break
      const e = this.live(id)
      if (e) out.push(JSON.parse(e.json) as T)
    }
    return out
  }

  async tryLock(name: string, holder: string, ttlMs: number, owner?: string): Promise<boolean> {
    const current = this.read<{ holder: string }>('locks', name)
    if (current && current.holder !== holder) return false
    this.write('locks', name, { holder }, { ttlMs, owner })
    return true
  }

  async unlock(name: string, holder: string): Promise<void> {
    const current = await this.get<{ holder: string }>('locks', name)
    if (current?.holder === holder) await this.delete('locks', name)
  }

  async lockHolder(name: string): Promise<string | null> {
    return (await this.get<{ holder: string }>('locks', name))?.holder ?? null
  }

  async increment(counter: string, limit: number, ttlMs: number, owner?: string): Promise<number | null> {
    const id = this.id('counters', counter)
    const e = this.live(id)
    const current = e ? (JSON.parse(e.json) as number) : 0
    if (current >= limit) return null
    if (e) {
      e.json = JSON.stringify(current + 1)
      e.updatedAt = this.now()
    } else this.write('counters', counter, 1, { ttlMs, owner })
    return current + 1
  }

  async readCounter(counter: string): Promise<number> {
    return (await this.get<number>('counters', counter)) ?? 0
  }

  async refund(counter: string): Promise<void> {
    const e = this.live(this.id('counters', counter))
    if (e) e.json = JSON.stringify(Math.max(0, (JSON.parse(e.json) as number) - 1))
  }

  async deleteOwner(owner: string, scopes?: string[]): Promise<number> {
    let n = 0
    for (const [id, e] of this.data) {
      const scope = id.split('\u0000')[0] ?? ''
      if (e.owner === owner && (!scopes || scopes.includes(scope))) {
        this.data.delete(id)
        n++
      }
    }
    return n
  }

  async purgeExpired(): Promise<number> {
    let n = 0
    for (const id of [...this.data.keys()]) if (!this.live(id)) n++
    return n
  }

  async keysOlderThan(scope: string, before: number, limit: number): Promise<string[]> {
    const prefix = `${checkScope(scope)}\u0000`
    return [...this.data.entries()]
      .filter(([id, e]) => id.startsWith(prefix) && e.updatedAt < before && this.live(id))
      .sort(([, a], [, b]) => a.updatedAt - b.updatedAt)
      .slice(0, limit)
      .map(([id]) => id.slice(prefix.length))
  }

  async purgeOlderThan(scopePattern: string, before: number): Promise<number> {
    const re = new RegExp(scopePattern)
    let n = 0
    for (const [id, e] of this.data) {
      if (re.test(id.split('\u0000')[0] ?? '') && e.updatedAt < before) {
        this.data.delete(id)
        n++
      }
    }
    return n
  }
}

// --- Fichiers (version locale) -----------------------------------------------------------------

export class FileDocStore implements DocStore {
  constructor(private readonly root: string) {}

  private dir(scope: string): string {
    return join(this.root, ...checkScope(scope).split('/'))
  }

  private file(scope: string, key: string): string {
    if (!/^[A-Za-z0-9_.-]{1,128}$/.test(checkKey(key))) throw new Error('Clé de stockage invalide.')
    return join(this.dir(scope), `${key}.json`)
  }

  private static noTtl(options?: PutOptions): void {
    if (options?.ttlMs !== undefined) throw new Error('Durée de vie non prise en charge par le stockage local.')
  }

  async get<T>(scope: string, key: string): Promise<T | null> {
    return readJson<T>(this.file(scope, key))
  }

  async put(scope: string, key: string, value: unknown, options?: PutOptions): Promise<void> {
    FileDocStore.noTtl(options)
    const file = this.file(scope, key)
    await withFileLock(file, () => writeJsonAtomic(file, value))
  }

  async update<T>(scope: string, key: string, fn: (current: T | null) => T, options?: PutOptions): Promise<T> {
    FileDocStore.noTtl(options)
    const file = this.file(scope, key)
    return withFileLock(file, async () => {
      const next = fn(await readJson<T>(file))
      await writeJsonAtomic(file, next)
      return next
    })
  }

  async take<T>(scope: string, key: string): Promise<T | null> {
    const file = this.file(scope, key)
    return withFileLock(file, async () => {
      const value = await readJson<T>(file)
      await rm(file, { force: true })
      return value
    })
  }

  async delete(scope: string, key: string): Promise<void> {
    await rm(this.file(scope, key), { force: true })
  }

  async list<T>(scope: string, limit: number): Promise<T[]> {
    const dir = this.dir(scope)
    let files: string[]
    try {
      files = (await readdir(dir)).filter((f) => f.endsWith('.json')).sort().reverse()
    } catch {
      return []
    }
    const out: T[] = []
    for (const f of files.slice(0, limit)) {
      const value = await readJson<T>(join(dir, f)).catch(() => null)
      if (value) out.push(value)
    }
    return out
  }
}

// --- PostgreSQL (connecteur en ligne) -----------------------------------------------------------

const LIVE = '(expires_at IS NULL OR expires_at > $3::timestamptz)'

export class PgDocStore implements SharedStore {
  constructor(
    private readonly sql: Sql,
    private readonly now: () => number = Date.now
  ) {}

  private iso(offsetMs = 0): string {
    return new Date(this.now() + offsetMs).toISOString()
  }

  private expiry(options?: PutOptions): string | null {
    return options?.ttlMs !== undefined ? this.iso(options.ttlMs) : null
  }

  async get<T>(scope: string, key: string): Promise<T | null> {
    const rows = await this.sql.query<{ value: T }>(
      `SELECT value FROM lf_kv WHERE scope = $1 AND key = $2 AND ${LIVE}`,
      [checkScope(scope), checkKey(key), this.iso()]
    )
    return rows[0]?.value ?? null
  }

  async put(scope: string, key: string, value: unknown, options?: PutOptions): Promise<void> {
    await this.sql.query(
      `INSERT INTO lf_kv (scope, key, value, seller_id, expires_at, updated_at)
       VALUES ($1, $2, $3::jsonb, $4, $5::timestamptz, $6::timestamptz)
       ON CONFLICT (scope, key) DO UPDATE SET value = EXCLUDED.value, seller_id = EXCLUDED.seller_id,
         expires_at = EXCLUDED.expires_at, updated_at = EXCLUDED.updated_at, rev = lf_kv.rev + 1`,
      [checkScope(scope), checkKey(key), JSON.stringify(value), options?.owner ?? ownerFromScope(scope), this.expiry(options), this.iso()]
    )
  }

  /** Contrôle de version optimiste : on relit et on recommence si quelqu'un a écrit entre-temps. */
  async update<T>(scope: string, key: string, fn: (current: T | null) => T, options?: PutOptions): Promise<T> {
    checkScope(scope)
    checkKey(key)
    const owner = options?.owner ?? ownerFromScope(scope)
    for (let attempt = 0; attempt < 30; attempt++) {
      if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, Math.random() * 10 * Math.min(attempt, 10)))
      const rows = await this.sql.query<{ value: T; rev: number }>(
        `SELECT value, rev FROM lf_kv WHERE scope = $1 AND key = $2 AND ${LIVE}`,
        [scope, key, this.iso()]
      )
      const current = rows[0]
      const next = fn(current ? current.value : null)
      const params = [scope, key, this.iso(), JSON.stringify(next), owner, this.expiry(options)]
      const written = current
        ? await this.sql.query(
            `UPDATE lf_kv SET value = $4::jsonb, seller_id = $5, expires_at = $6::timestamptz, updated_at = $3::timestamptz, rev = rev + 1
             WHERE scope = $1 AND key = $2 AND rev = $7 RETURNING key`,
            [...params, Number(current.rev)]
          )
        : await this.sql.query(
            `INSERT INTO lf_kv (scope, key, value, seller_id, expires_at, updated_at)
             VALUES ($1, $2, $4::jsonb, $5, $6::timestamptz, $3::timestamptz)
             ON CONFLICT (scope, key) DO UPDATE SET value = EXCLUDED.value, seller_id = EXCLUDED.seller_id,
               expires_at = EXCLUDED.expires_at, updated_at = EXCLUDED.updated_at, rev = lf_kv.rev + 1
             WHERE lf_kv.expires_at IS NOT NULL AND lf_kv.expires_at <= $3::timestamptz
             RETURNING key`,
            params
          )
      if (written.length) return next
    }
    throw new Error('Écriture concurrente répétée sur le même document : réessaie dans un instant.')
  }

  async take<T>(scope: string, key: string): Promise<T | null> {
    const rows = await this.sql.query<{ value: T; live: boolean }>(
      `DELETE FROM lf_kv WHERE scope = $1 AND key = $2 RETURNING value, ${LIVE} AS live`,
      [checkScope(scope), checkKey(key), this.iso()]
    )
    const row = rows[0]
    return row && row.live ? row.value : null
  }

  async delete(scope: string, key: string): Promise<void> {
    await this.sql.query('DELETE FROM lf_kv WHERE scope = $1 AND key = $2', [checkScope(scope), checkKey(key)])
  }

  async list<T>(scope: string, limit: number): Promise<T[]> {
    const rows = await this.sql.query<{ value: T }>(
      `SELECT value FROM lf_kv WHERE scope = $1 AND $2::int > 0 AND ${LIVE} ORDER BY key DESC LIMIT $2`,
      [checkScope(scope), Math.max(0, Math.floor(limit)), this.iso()]
    )
    return rows.map((r) => r.value)
  }

  async tryLock(name: string, holder: string, ttlMs: number, owner?: string): Promise<boolean> {
    const rows = await this.sql.query(
      `INSERT INTO lf_kv (scope, key, value, seller_id, expires_at, updated_at)
       VALUES ('locks', $1, $2::jsonb, $5, $4::timestamptz, $3::timestamptz)
       ON CONFLICT (scope, key) DO UPDATE SET value = EXCLUDED.value, seller_id = EXCLUDED.seller_id,
         expires_at = EXCLUDED.expires_at, updated_at = EXCLUDED.updated_at, rev = lf_kv.rev + 1
       WHERE lf_kv.expires_at <= $3::timestamptz OR lf_kv.value->>'holder' = $6
       RETURNING key`,
      [checkKey(name), JSON.stringify({ holder }), this.iso(), this.iso(ttlMs), owner ?? null, holder]
    )
    return rows.length > 0
  }

  async unlock(name: string, holder: string): Promise<void> {
    await this.sql.query(`DELETE FROM lf_kv WHERE scope = 'locks' AND key = $1 AND value->>'holder' = $2`, [checkKey(name), holder])
  }

  async lockHolder(name: string): Promise<string | null> {
    return (await this.get<{ holder: string }>('locks', name))?.holder ?? null
  }

  async increment(counter: string, limit: number, ttlMs: number, owner?: string): Promise<number | null> {
    if (limit < 1) return null
    const rows = await this.sql.query<{ n: number }>(
      `INSERT INTO lf_kv (scope, key, value, seller_id, expires_at, updated_at)
       VALUES ('counters', $1, '1'::jsonb, $5, $4::timestamptz, $3::timestamptz)
       ON CONFLICT (scope, key) DO UPDATE SET
         value = CASE WHEN lf_kv.expires_at <= $3::timestamptz THEN '1'::jsonb ELSE to_jsonb((lf_kv.value #>> '{}')::int + 1) END,
         expires_at = CASE WHEN lf_kv.expires_at <= $3::timestamptz THEN EXCLUDED.expires_at ELSE lf_kv.expires_at END,
         updated_at = EXCLUDED.updated_at, rev = lf_kv.rev + 1
       WHERE lf_kv.expires_at <= $3::timestamptz OR (lf_kv.value #>> '{}')::int < $2
       RETURNING (value #>> '{}')::int AS n`,
      [checkKey(counter), limit, this.iso(), this.iso(ttlMs), owner ?? null]
    )
    return rows.length ? Number(rows[0]?.n) : null
  }

  async readCounter(counter: string): Promise<number> {
    return Number((await this.get<number>('counters', counter)) ?? 0)
  }

  async refund(counter: string): Promise<void> {
    await this.sql.query(
      `UPDATE lf_kv SET value = to_jsonb(GREATEST((value #>> '{}')::int - 1, 0)), rev = rev + 1 WHERE scope = 'counters' AND key = $1`,
      [checkKey(counter)]
    )
  }

  async deleteOwner(owner: string, scopes?: string[]): Promise<number> {
    const rows = scopes
      ? await this.sql.query('DELETE FROM lf_kv WHERE seller_id = $1 AND scope = ANY($2::text[]) RETURNING key', [owner, scopes])
      : await this.sql.query('DELETE FROM lf_kv WHERE seller_id = $1 RETURNING key', [owner])
    return rows.length
  }

  async purgeExpired(): Promise<number> {
    const rows = await this.sql.query('DELETE FROM lf_kv WHERE expires_at IS NOT NULL AND expires_at <= $1::timestamptz RETURNING key', [this.iso()])
    return rows.length
  }

  async keysOlderThan(scope: string, before: number, limit: number): Promise<string[]> {
    const rows = await this.sql.query<{ key: string }>(
      'SELECT key FROM lf_kv WHERE scope = $1 AND updated_at < $2::timestamptz ORDER BY updated_at LIMIT $3',
      [checkScope(scope), new Date(before).toISOString(), Math.max(0, Math.floor(limit))]
    )
    return rows.map((r) => r.key)
  }

  async purgeOlderThan(scopePattern: string, before: number): Promise<number> {
    const rows = await this.sql.query('DELETE FROM lf_kv WHERE scope ~ $1 AND updated_at < $2::timestamptz RETURNING key', [
      scopePattern,
      new Date(before).toISOString()
    ])
    return rows.length
  }
}
