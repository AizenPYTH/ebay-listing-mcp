import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { FakeEbay, testContext } from '../test/fakeEbay.js'
import { argsHash, canonicalJson, ConfirmationRegistry } from './confirmation.js'
import { OperationManager } from './operations.js'
import { FileDocStore, MemoryDocStore } from '../storage/docStore.js'
import { QuotaService, quotaRefusal } from './quota.js'
import { RateLimiter } from './rateLimiter.js'
import { Redactor } from './redact.js'
import { buildUndoRequest } from '../listings/undo.js'
import type { BackupEntry } from './backups.js'
import type { ListingState } from '../listings/model.js'

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ebay-mcp-core-'))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('jeton de confirmation', () => {
  it('ignore l’ordre des clés et les champs de contrôle', () => {
    expect(canonicalJson({ b: 1, a: [{ d: 2, c: undefined }] })).toBe('{"a":[{"d":2}],"b":1}')
    expect(argsHash('t', { a: 1, b: 2, confirm: true, jetonConfirmation: 'x' })).toBe(argsHash('t', { b: 2, a: 1 }))
    expect(argsHash('t', { a: 1 })).not.toBe(argsHash('u', { a: 1 }))
  })

  it('expire après 10 minutes', async () => {
    let now = 0
    const reg = new ConfirmationRegistry(() => now)
    const { token } = await reg.issue('modifier_annonces', { a: 1 })
    now = 10 * 60_000 + 1
    await expect(reg.consume('modifier_annonces', { a: 1 }, token)).rejects.toThrow(/expiré|inconnu/)
  })

  it('usage unique, lié à l’outil et aux arguments, renvoie les données figées', async () => {
    const reg = new ConfirmationRegistry(() => 0)
    const a = await reg.issue('creer_annonces', { x: 1 }, { skus: ['S1'] })
    expect(await reg.consume<{ skus: string[] }>('creer_annonces', { x: 1, confirm: true }, a.token)).toEqual({ skus: ['S1'] })
    await expect(reg.consume('creer_annonces', { x: 1 }, a.token)).rejects.toThrow(/déjà utilisé/)
    const b = await reg.issue('creer_annonces', { x: 1 })
    await expect(reg.consume('modifier_annonces', { x: 1 }, b.token)).rejects.toThrow(/arguments/)
    await expect(reg.consume('creer_annonces', { x: 1 }, b.token)).rejects.toThrow(/déjà utilisé/)
  })

  it('un vendeur ne peut pas utiliser le jeton d’un autre', async () => {
    const shared = new MemoryDocStore(() => 0)
    const a = new ConfirmationRegistry(() => 0, 600_000, shared, 'sellers/a/confirmations')
    const b = new ConfirmationRegistry(() => 0, 600_000, shared, 'sellers/b/confirmations')
    const t = await a.issue('modifier_annonces', { x: 1 })
    await expect(b.consume('modifier_annonces', { x: 1 }, t.token)).rejects.toThrow(/inconnu/)
    expect(await a.consume('modifier_annonces', { x: 1 }, t.token)).toBeNull()
    await expect(a.consume('modifier_annonces', { x: 1 }, '../../etc')).rejects.toThrow(/inconnu/)
  })
})

describe('quota', () => {
  function analytics(resources: Array<{ name: string; remaining: number }>, apiName = 'TradingAPI') {
    return {
      body: {
        rateLimits: [
          {
            apiContext: apiName,
            apiName,
            resources: resources.map((r) => ({ name: r.name, rates: [{ count: 0, limit: 5000, remaining: r.remaining, reset: '2026-12-10T08:00:00Z', timeWindow: 86400 }] }))
          }
        ]
      }
    }
  }

  it('compare le besoin au restant, déduit les appels émis depuis la lecture, propose un découpage', async () => {
    const fake = new FakeEbay()
      .on('GET', '/developer/analytics/v1_beta/rate_limit/', analytics([{ name: 'ReviseInventoryStatus', remaining: 30 }]))
      .on('GET', '/developer/analytics/v1_beta/user_rate_limit/', { body: {} })
    const limiter = new RateLimiter(6000, { now: () => 0, sleep: async () => undefined })
    const quota = new QuotaService(testContext(fake), limiter, () => 0)
    expect((await quota.check({ 'trading:ReviseInventoryStatus': 25 })).ok).toBe(true)
    for (let i = 0; i < 10; i++) await limiter.acquire({ api: 'trading', call: 'ReviseInventoryStatus' })
    const check = await quota.check({ 'trading:ReviseInventoryStatus': 25 })
    expect(check.ok).toBe(false)
    expect(check.lignes[0]).toMatchObject({ necessaires: 25, restants: 20 })
    expect(quotaRefusal(check, 100)).toMatch(/lots de 80 annonces maximum/)
    expect(fake.requests.filter((r) => r.path.includes('rate_limit'))).toHaveLength(2)
  })

  it('quota Trading global partagé entre les appels', async () => {
    const fake = new FakeEbay()
      .on('GET', '/developer/analytics/v1_beta/rate_limit/', analytics([{ name: 'TradingAPI', remaining: 5 }]))
      .on('GET', '/developer/analytics/v1_beta/user_rate_limit/', { status: 403, body: { errors: [{ message: 'Insufficient permissions' }] } })
    const quota = new QuotaService(testContext(fake), new RateLimiter(6000), () => 0)
    const check = await quota.check({ 'trading:GetItem': 3, 'trading:ReviseFixedPriceItem': 3 })
    expect(check.ok).toBe(false)
    expect(check.lignes[0]?.necessaires).toBe(6)
    expect(check.avertissements.join()).toMatch(/vendeur illisible/)
  })
})

describe('opérations', () => {
  it('une seule écriture à la fois, état enregistré, reprise après arrêt', async () => {
    const ops = new OperationManager(new FileDocStore(dir), 'ops')
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const started = await ops.start({ outil: 'modifier_annonces', total: 1, annulable: true, waitMs: 20 }, async (op) => {
      await op.record([{ annonce: '1', statut: 'reussie' }])
      await gate
    })
    expect(started.finished).toBe(false)
    await expect(ops.assertIdle()).rejects.toThrow(/déjà en cours/)
    release()
    await new Promise((resolve) => setTimeout(resolve, 20))
    const record = await ops.get(started.record.operationId)
    expect(record).toMatchObject({ statut: 'terminee', reussies: 1 })

    // Un fichier resté « en_cours » (serveur coupé) devient « interrompue ».
    await mkdir(join(dir, 'ops2'), { recursive: true })
    const file = join(dir, 'ops2', 'op-20261209-100000-abcdef.json')
    await writeFile(file, JSON.stringify({ ...record, operationId: 'op-20261209-100000-abcdef', statut: 'en_cours' }))
    expect(await new OperationManager(new FileDocStore(dir), 'ops2').markInterrupted()).toEqual(['op-20261209-100000-abcdef'])
    expect(JSON.parse(await readFile(file, 'utf-8')).statut).toBe('interrompue')
  })
})

describe('annulation', () => {
  const state = (over: Partial<ListingState>): ListingState => ({
    itemId: '1',
    sku: null,
    source: 'trading',
    offerId: null,
    title: 'Titre écrit',
    descriptionHtml: '<p>Écrite</p>',
    categoryId: '9355',
    categoryName: null,
    specifics: { Marque: ['Apple'], Couleur: ['Rouge'] },
    pictures: [],
    price: 12,
    currency: 'EUR',
    quantity: 3,
    quantitySold: 0,
    condition: { id: null, label: null, description: null },
    policies: { shipping: 'S2', returns: null, payment: null },
    locationKey: null,
    status: 'Active',
    url: null,
    hasVariations: false,
    variations: [],
    ...over
  })
  const entry: BackupEntry = {
    itemId: '1',
    sku: null,
    source: 'trading',
    offerId: null,
    avant: { title: 'Ancien titre', descriptionHtml: '<p>Ancienne</p>', price: 10, specifics: { Couleur: ['Noir'], Taille: [] }, policies: { shipping: 'S1' } },
    prevu: {},
    ecrit: { title: 'Titre écrit', descriptionHtml: '<div><p>Écrite</p></div>', price: 11, specifics: { Couleur: ['Rouge'], Taille: ['M'] }, policies: { shipping: 'S2' } },
    statut: 'appliquee',
    date: ''
  }

  it('ne restaure que ce qui n’a pas bougé depuis, caractéristique par caractéristique', () => {
    const { request, conflicts } = buildUndoRequest(entry, state({}))
    expect(request.title).toBe('Ancien titre')
    expect(request.descriptionHtml).toBe('<p>Ancienne</p>') // même texte, mise en forme différente
    expect(request.price).toBeUndefined() // 12 ≠ 11 écrit
    expect(request.specifics).toEqual({ Couleur: ['Noir'] })
    expect(request.policies).toEqual({ shipping: 'S1' })
    expect(conflicts.join(' ')).toMatch(/prix/)
    expect(conflicts.join(' ')).toMatch(/Taille/)
  })
})

describe('masquage', () => {
  it('masque jetons, en-têtes et secrets connus', () => {
    const r = new Redactor()
    r.add('mon-secret-client')
    const text = r.redact(
      'Authorization: Bearer abcdefghijklmnop X-EBAY-API-IAF-TOKEN: v^1.1#i^1#zzz refresh_token=abc123&x=1 "access_token":"tok" mon-secret-client'
    )
    expect(text).not.toMatch(/abcdefghijklmnop|v\^1\.1|abc123|"tok"|mon-secret-client/)
    expect(r.redactDeep({ a: ['Bearer abcdefghijklmnop'] })).toEqual({ a: ['Bearer [masqué]'] })
  })
})
