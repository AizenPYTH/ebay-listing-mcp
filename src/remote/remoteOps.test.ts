/**
 * Connecteur en ligne : comportement sur plusieurs instances (Vercel) partageant une même base
 * (PGlite ici) — confirmations, verrou d'écriture, bail des opérations, budget de temps, plafonds
 * d'appels, séparation des vendeurs. Faux eBay, aucun réseau.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { RemoteStorage } from '../app.js'
import { SharedCallBudget } from '../core/callBudget.js'
import { ConfirmationRegistry } from '../core/confirmation.js'
import { OperationManager, packetPacer, TIME_STOP_MESSAGE, type OperationRecord } from '../core/operations.js'
import { EbayRateLimitError } from '../errors.js'
import { MemoryKeyProvider } from '../ebay/tokenStore.js'
import { PgDocStore } from '../storage/docStore.js'
import { PgTokenStore } from '../storage/pgTokenStore.js'
import { memoryPostgres } from '../test/pglite.js'
import { createWorld, type World } from '../test/world.js'

let pg: Awaited<ReturnType<typeof memoryPostgres>>
beforeAll(async () => {
  pg = await memoryPostgres()
})
afterAll(async () => {
  await pg.close()
})

describe('outils sur plusieurs instances', () => {
  let w: World
  let remote: RemoteStorage
  beforeEach(async () => {
    const store = new PgDocStore(pg.sql)
    remote = { store, limits: { perSellerDaily: 1000, tradingGlobalDaily: 4500 }, operationTimeBudgetMs: 240_000, operationLeaseMs: 360_000 }
    w = await createWorld({ remote, sellerId: 'u-vendeur-a', tokenStore: new PgTokenStore(pg.sql, new MemoryKeyProvider()) })
    w.items.set('110000000001', { itemId: '110000000001', sku: 'TR-1', title: 'Coque iPhone 12 noire', price: 9.9, quantity: 4, specifics: { Marque: ['Apple'] } })
    Object.assign(w.quota, { GetItem: 4000, ReviseFixedPriceItem: 4000, ReviseInventoryStatus: 4000, GetMyeBaySelling: 4000 })
  })
  afterEach(async () => {
    await w.close()
  })

  it('aperçu sur une instance, confirmation sur une autre ; jeton à usage unique partout', async () => {
    const args = { modifications: [{ numero: '110000000001', prix: 12 }] }
    const preview = await w.call('modifier_annonces', args)
    const token = preview.json.jetonConfirmation
    expect(typeof token).toBe('string')

    const other = await w.instance()
    const done = await other.call('modifier_annonces', { ...args, confirm: true, jetonConfirmation: token })
    expect(done.json).toMatchObject({ statut: 'terminee', reussies: 1 })
    expect(w.items.get('110000000001')?.price).toBe(12)

    // L'opération et sa sauvegarde sont visibles depuis la première instance.
    const state = await w.call('etat_operation', { operationId: done.json.operationId })
    expect(state.json).toMatchObject({ statut: 'terminee' })
    expect(await w.deps.backups.load(String(done.json.operationId))).not.toBeNull()
    // Rejeu du même jeton sur la première instance : refusé.
    expect((await w.call('modifier_annonces', { ...args, confirm: true, jetonConfirmation: token })).text).toMatch(/déjà utilisé/)

    // Sauvegarde rangée annonce par annonce en base ; annulation possible depuis l'autre instance.
    const rows = await pg.sql.query<{ scope: string; key: string }>(`SELECT scope, key FROM lf_kv WHERE scope LIKE 'sellers/u-vendeur-a/backups/%'`)
    expect(rows).toEqual([{ scope: `sellers/u-vendeur-a/backups/${String(done.json.operationId)}`, key: '110000000001' }])
    const undoArgs = { operationId: done.json.operationId }
    const undoPreview = await w.call('annuler_modification', undoArgs)
    expect(typeof undoPreview.json.jetonConfirmation).toBe('string')
    const undone = await other.call('annuler_modification', { ...undoArgs, confirm: true, jetonConfirmation: undoPreview.json.jetonConfirmation })
    expect(undone.json).toMatchObject({ statut: 'terminee', reussies: 1 })
    expect(w.items.get('110000000001')?.price).toBe(9.9)
    await other.close()
  })

  it('une seule écriture à la fois pour un vendeur, toutes instances confondues', async () => {
    const other = await w.instance()
    const holder = 'op-20261209-100000-aaaaaa'
    expect(await remote.store.tryLock('write:u-vendeur-a', holder, 60_000, 'u-vendeur-a')).toBe(true)
    const refused = await other.call('modifier_annonces', { modifications: [{ numero: '110000000001', prix: 13 }] })
    expect(refused.isError).toBe(true)
    expect(refused.text).toMatch(/déjà en cours/)
    await remote.store.unlock('write:u-vendeur-a', holder)
    expect((await other.call('modifier_annonces', { modifications: [{ numero: '110000000001', prix: 13 }] })).isError).toBe(false)
    await other.close()
  })

  it('plafond quotidien par vendeur appliqué avant tout appel eBay', async () => {
    const store = new PgDocStore(pg.sql)
    const limited: RemoteStorage = { ...remote, store, limits: { perSellerDaily: 2, tradingGlobalDaily: 4500 } }
    const tight = await createWorld({ remote: limited, sellerId: 'u-vendeur-plafond', tokenStore: new PgTokenStore(pg.sql, new MemoryKeyProvider()) })
    tight.items.set('110000000001', { itemId: '110000000001', title: 'Coque', price: 9.9, quantity: 4 })
    const before = tight.fake.requests.length
    const results = [] as Array<{ isError: boolean; text: string }>
    for (let i = 0; i < 4; i++) results.push(await tight.call('lire_annonce', { numero: '110000000001' }))
    const refused = results.filter((r) => r.isError)
    expect(refused.length).toBeGreaterThan(0)
    expect(refused[0]?.text).toMatch(/Limite quotidienne du service atteinte pour ce compte/)
    const ebayCalls = tight.fake.requests.slice(before).filter((r) => !r.path.includes('oauth2'))
    expect(ebayCalls.length).toBeLessThanOrEqual(2)
    await tight.close()
  })
})

describe('plafonds d’appels partagés', () => {
  it('par vendeur et global Trading, comptés dans la base', async () => {
    const store = new PgDocStore(pg.sql)
    const limits = { perSellerDaily: 3, tradingGlobalDaily: 4 }
    const day = Date.parse('2027-01-15T08:00:00Z')
    const a = new SharedCallBudget(store, 'u-a', limits, () => day)
    const a2 = new SharedCallBudget(store, 'u-a', limits, () => day) // autre instance, même vendeur
    const b = new SharedCallBudget(store, 'u-b', limits, () => day)
    const trading = { api: 'trading', call: 'GetItem' } as const
    await a.consume(trading)
    await a2.consume(trading)
    await a.consume({ api: 'oauth' } as never) // jamais compté
    await a.consume({ api: 'rest', family: 'sell.inventory' } as never)
    await expect(a2.consume(trading)).rejects.toThrow(EbayRateLimitError)
    await expect(a.consume(trading)).rejects.toThrow(/pour ce compte/)
    // Le vendeur B a son propre plafond, mais le plafond Trading global (4) est commun.
    await b.consume(trading)
    await b.consume(trading)
    await expect(b.consume(trading)).rejects.toThrow(/limite quotidienne commune/)
    await b.consume({ api: 'rest', family: 'sell.inventory' } as never) // REST : hors plafond Trading
    // Lendemain : remise à zéro.
    const next = new SharedCallBudget(store, 'u-a', limits, () => day + 86_400_000)
    await next.consume(trading)
  })
})

describe('opérations en ligne', () => {
  let clock = Date.parse('2027-02-01T10:00:00Z')
  const now = () => clock

  it('budget de temps : arrêt propre entre deux paquets, reste « non_traitee »', async () => {
    const store = new PgDocStore(pg.sql, now)
    const ops = new OperationManager(store, 'sellers/u-temps/operations', now, {
      lock: { store, name: 'write:u-temps', owner: 'u-temps' },
      timeBudgetMs: 100_000,
      leaseMs: 400_000
    })
    const packets = [['a', 'b'], ['c', 'd'], ['e', 'f'], ['g', 'h']]
    const started = await ops.start({ outil: 'modifier_annonces', total: 8, annulable: true, waitMs: 5_000 }, async (op) => {
      await op.record(packets.flat().map((annonce) => ({ annonce, statut: 'non_traitee' })))
      const pacer = packetPacer(op, now)
      for (const [i, packet] of packets.entries()) {
        if (!pacer.next()) {
          await op.record(packets.slice(i).flat().map((annonce) => ({ annonce, statut: 'non_traitee', detail: 'non commencée (durée maximale atteinte)' })))
          op.stopOnTime(TIME_STOP_MESSAGE)
          return
        }
        clock += 40_000 // chaque paquet prend 40 s
        await op.record(packet.map((annonce) => ({ annonce, statut: 'reussie' })))
      }
    })
    expect(started.finished).toBe(true)
    const record = (await ops.get(started.record.operationId)) as OperationRecord
    expect(record.statut).toBe('arretee_limite_duree')
    expect(record.message).toBe(TIME_STOP_MESSAGE)
    expect(record.reussies).toBe(4)
    expect(record.nonTraitees).toBe(4)
    expect(await store.lockHolder('write:u-temps')).toBeNull() // verrou libéré
  })

  it('bail expiré : une opération coupée par l’hébergeur devient « interrompue », le verrou se libère', async () => {
    const store = new PgDocStore(pg.sql, now)
    const options = { lock: { store, name: 'write:u-bail', owner: 'u-bail' }, timeBudgetMs: 100_000, leaseMs: 360_000 }
    const instanceA = new OperationManager(store, 'sellers/u-bail/operations', now, options)
    const instanceB = new OperationManager(store, 'sellers/u-bail/operations', now, options)
    let release: () => void = () => undefined
    const never = new Promise<void>((resolve) => {
      release = resolve
    })
    const started = await instanceA.start({ outil: 'modifier_annonces', total: 1, annulable: true, waitMs: 10 }, async (op) => {
      await op.record([{ annonce: 'x', statut: 'non_traitee' }])
      await never // instance « gelée »
    })
    const id = started.record.operationId
    await expect(instanceB.assertIdle()).rejects.toThrow(/déjà en cours/)
    expect((await instanceB.get(id))?.statut).toBe('en_cours') // bail encore valide

    clock += 361_000
    const seen = await instanceB.get(id)
    expect(seen?.statut).toBe('interrompue')
    expect(seen?.message).toMatch(/coupée par l'hébergeur/)
    await instanceB.assertIdle() // verrou expiré avec le bail
    release()
  })

  it('séparation des vendeurs : opérations, sauvegardes et confirmations', async () => {
    const store = new PgDocStore(pg.sql, now)
    const opsA = new OperationManager(store, 'sellers/u-sep-a/operations', now)
    const opsB = new OperationManager(store, 'sellers/u-sep-b/operations', now)
    const { record } = await opsA.start({ outil: 'modifier_annonces', total: 0, annulable: false, waitMs: 1000 }, async () => undefined)
    expect(await opsA.get(record.operationId)).not.toBeNull()
    expect(await opsB.get(record.operationId)).toBeNull()
    expect(await opsB.list(10)).toEqual([])

    const confA = new ConfirmationRegistry(now, 600_000, store, 'sellers/u-sep-a/confirmations')
    const confB = new ConfirmationRegistry(now, 600_000, store, 'sellers/u-sep-b/confirmations')
    const t = await confA.issue('modifier_annonces', { x: 1 })
    await expect(confB.consume('modifier_annonces', { x: 1 }, t.token)).rejects.toThrow(/inconnu/)

    expect(await store.deleteOwner('u-sep-a')).toBeGreaterThan(0)
    expect(await opsA.get(record.operationId)).toBeNull()
  })
})
