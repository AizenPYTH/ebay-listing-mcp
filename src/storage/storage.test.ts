import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { MemoryKeyProvider, type SellerTokens } from '../ebay/tokenStore.js'
import { memoryPostgres } from '../test/pglite.js'
import { MemoryDocStore, PgDocStore, type SharedStore } from './docStore.js'
import { PgTokenStore } from './pgTokenStore.js'
import { migrate, MIGRATIONS, type Sql } from './sql.js'

let pg: Awaited<ReturnType<typeof memoryPostgres>>
let clock = 1_800_000_000_000
const now = () => clock

beforeAll(async () => {
  pg = await memoryPostgres()
})
afterAll(async () => {
  await pg.close()
})

describe('migrations', () => {
  it('appliquées une seule fois, rejouables sans effet', async () => {
    expect(await migrate(pg.sql)).toEqual([])
    const rows = await pg.sql.query<{ id: number }>('SELECT id FROM lf_migrations ORDER BY id')
    expect(rows.map((r) => Number(r.id))).toEqual(MIGRATIONS.map((m) => m.id))
  })
})

function storeContract(name: string, make: () => SharedStore) {
  describe(`stockage partagé (${name})`, () => {
    let store: SharedStore
    beforeAll(() => {
      store = make()
    })

    it('lecture, écriture, liste décroissante, suppression', async () => {
      await store.put('sellers/u1/operations', 'op-1', { n: 1 })
      await store.put('sellers/u1/operations', 'op-2', { n: 2 })
      await store.put('sellers/u2/operations', 'op-9', { n: 9 })
      expect(await store.get('sellers/u1/operations', 'op-1')).toEqual({ n: 1 })
      expect(await store.list('sellers/u1/operations', 10)).toEqual([{ n: 2 }, { n: 1 }])
      expect(await store.list('sellers/u1/operations', 1)).toEqual([{ n: 2 }])
      await store.delete('sellers/u1/operations', 'op-1')
      expect(await store.get('sellers/u1/operations', 'op-1')).toBeNull()
    })

    it('refuse les espaces et clés dangereux', async () => {
      await expect(store.get('../etc', 'x')).rejects.toThrow(/invalide/)
      await expect(store.get('a', '../x')).rejects.toThrow(/invalide/)
      await expect(store.put("a'; DROP TABLE lf_kv; --", 'x', 1)).rejects.toThrow(/invalide/)
    })

    it('expiration et usage unique', async () => {
      await store.put('oauth/codes', 'c1', { v: 1 }, { ttlMs: 1000, owner: 'u1' })
      await store.put('oauth/codes', 'c2', { v: 2 }, { ttlMs: 1000, owner: 'u1' })
      expect(await store.take('oauth/codes', 'c1')).toEqual({ v: 1 })
      expect(await store.take('oauth/codes', 'c1')).toBeNull()
      clock += 1001
      expect(await store.get('oauth/codes', 'c2')).toBeNull()
      expect(await store.take('oauth/codes', 'c2')).toBeNull()
    })

    it('mise à jour sans perte', async () => {
      await Promise.all(
        Array.from({ length: 10 }, (_, i) =>
          store.update<{ items: number[] }>('sellers/u1', 'sources', (cur) => ({ items: [...(cur?.items ?? []), i] }))
        )
      )
      const final = await store.get<{ items: number[] }>('sellers/u1', 'sources')
      expect(final?.items.sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9])
    })

    it('verrou avec bail', async () => {
      expect(await store.tryLock('write:u1', 'op-a', 10_000, 'u1')).toBe(true)
      expect(await store.tryLock('write:u1', 'op-b', 10_000, 'u1')).toBe(false)
      expect(await store.lockHolder('write:u1')).toBe('op-a')
      expect(await store.tryLock('write:u2', 'op-b', 10_000, 'u2')).toBe(true)
      clock += 10_001 // bail expiré : un autre peut prendre la main
      expect(await store.tryLock('write:u1', 'op-c', 10_000, 'u1')).toBe(true)
      await store.unlock('write:u1', 'op-a') // pas le détenteur : sans effet
      expect(await store.lockHolder('write:u1')).toBe('op-c')
      await store.unlock('write:u1', 'op-c')
      expect(await store.lockHolder('write:u1')).toBeNull()
    })

    it('compteurs plafonnés, remis à zéro à expiration', async () => {
      const results = await Promise.all(Array.from({ length: 5 }, () => store.increment('day:u1', 3, 1000)))
      expect(results.filter((n) => n !== null)).toHaveLength(3)
      expect(await store.readCounter('day:u1')).toBe(3)
      clock += 1001
      expect(await store.increment('day:u1', 3, 1000)).toBe(1)
      expect(await store.increment('zero', 0, 1000)).toBeNull()
    })

    it('effacement des données d’un vendeur et purge', async () => {
      await store.put('sellers/u3', 'profile', { p: 1 })
      await store.put('sellers/u3/backups', 'op-1', { b: 1 })
      await store.put('oauth/refresh', 'h1', { r: 1 }, { owner: 'u3', ttlMs: 60_000 })
      await store.put('oauth/refresh', 'h2', { r: 2 }, { owner: 'u4', ttlMs: 60_000 })
      expect(await store.deleteOwner('u3', ['oauth/refresh'])).toBe(1)
      expect(await store.get('sellers/u3', 'profile')).toEqual({ p: 1 })
      expect(await store.deleteOwner('u3')).toBe(2)
      expect(await store.get('sellers/u3/backups', 'op-1')).toBeNull()
      expect(await store.get('oauth/refresh', 'h2')).toEqual({ r: 2 })

      await store.put('sellers/u5/backups', 'op-old', { o: 1 })
      clock += 31 * 86_400_000
      await store.put('sellers/u5/backups', 'op-new', { o: 2 })
      expect(await store.purgeOlderThan('^sellers/[^/]+/(backups|operations)$', clock - 30 * 86_400_000)).toBeGreaterThanOrEqual(1)
      expect(await store.get('sellers/u5/backups', 'op-old')).toBeNull()
      expect(await store.get('sellers/u5/backups', 'op-new')).toEqual({ o: 2 })
      expect(await store.purgeExpired()).toBeGreaterThanOrEqual(1) // h2 a expiré
    })

    it('documents non modifiés depuis une date', async () => {
      await store.put('activity', 'vieux', { a: 1 })
      clock += 1000
      const cut = clock
      clock += 1000
      await store.put('activity', 'recent', { a: 2 })
      expect(await store.keysOlderThan('activity', cut, 10)).toEqual(['vieux'])
      expect(await store.keysOlderThan('activity', clock + 1, 1)).toEqual(['vieux'])
    })
  })
}

storeContract('PostgreSQL', () => new PgDocStore(pg.sql, now))
storeContract('mémoire', () => new MemoryDocStore(now))

describe('jetons eBay en base', () => {
  const tokens: SellerTokens = {
    environment: 'sandbox',
    refreshToken: 'v^1.1#REFRESH-SECRET-VALUE',
    refreshTokenExpiresAt: null,
    scopes: ['s'],
    username: 'vendeur',
    savedAt: '2026-12-09T00:00:00.000Z'
  }

  it('chiffrés en base, lisibles avec la clé, liés au vendeur', async () => {
    const keys = new MemoryKeyProvider()
    const store = new PgTokenStore(pg.sql, keys, now)
    await store.save('u1', tokens)
    expect(await store.load('u1')).toEqual(tokens)
    const raw = JSON.stringify(await pg.sql.query('SELECT * FROM lf_seller_tokens'))
    expect(raw).not.toContain('REFRESH-SECRET-VALUE')
    expect(raw).not.toContain('vendeur')

    // Un chiffré recopié sur un autre vendeur est refusé (donnée liée).
    await pg.sql.query(`INSERT INTO lf_seller_tokens (seller_id, environment, ciphertext) SELECT 'u2', environment, ciphertext FROM lf_seller_tokens WHERE seller_id = 'u1'`)
    await expect(store.load('u2')).rejects.toThrow(/indéchiffrables/)
    // Autre clé : illisible.
    await expect(new PgTokenStore(pg.sql, new MemoryKeyProvider(), now).load('u1')).rejects.toThrow(/indéchiffrables/)
    expect(await store.count()).toBe(2)
    await store.remove('u2')
    await store.remove('u1')
    expect(await store.load('u1')).toBeNull()
    await expect(store.load('../x')).rejects.toThrow(/invalide/)
  })
})

describe('accès SQL', () => {
  it('paramètres jamais collés dans la requête', async () => {
    const evil = "x'); DROP TABLE lf_kv; --"
    const store = new PgDocStore(pg.sql, now)
    await store.put('t', 'k', { evil })
    expect(await store.get('t', 'k')).toEqual({ evil })
    const tables = await (pg.sql as Sql).query<{ n: number }>(`SELECT count(*)::int AS n FROM pg_tables WHERE tablename = 'lf_kv'`)
    expect(Number(tables[0]?.n)).toBe(1)
  })
})
