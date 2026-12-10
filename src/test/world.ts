/**
 * Boutique eBay simulée pour les tests de bout en bout : annonces Trading et Inventory en mémoire,
 * quotas, catégories, frais d'insertion. Aucune requête réseau réelle.
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { buildDeps, type RemoteStorage } from '../app.js'
import type { LoadedConfig } from '../config.js'
import { Redactor } from '../core/redact.js'
import { FileTokenStore, MemoryKeyProvider, type TokenStore } from '../ebay/tokenStore.js'
import type { InventoryItem, Offer } from '../ebay/inventory.js'
import type { Deps } from '../listings/deps.js'
import { createMcpServer } from '../server.js'
import { FakeEbay, itemXml, tradingFailure, tradingOk, type FakeItemOptions } from './fakeEbay.js'
import { getTag, getTags, getTagText, xmlText } from '../ebay/xml.js'

export const ACCESS_TOKEN = 'v^1.1#i^1#ACCESS-TOKEN-DU-VENDEUR-123456'
export const CLIENT_SECRET = 'PRD-secret-du-client-abcdef123456'

export interface World {
  fake: FakeEbay
  deps: Deps
  client: Client
  dir: string
  items: Map<string, FakeItemOptions>
  inventory: Map<string, { item: InventoryItem; offer: Offer }>
  /** Appels Trading restants (quota simulé, par appel). */
  quota: Record<string, number>
  /** Frais d'insertion par SKU (création). */
  fees: Record<string, number>
  /** Échecs forcés : numéro → message (ReviseInventoryStatus). */
  failStatus: Set<string>
  /** Limite eBay atteinte sur ces appels Trading. */
  rateLimited: Set<string>
  call(name: string, args: Record<string, unknown>): Promise<{ text: string; json: Record<string, unknown>; isError: boolean }>
  /** Connecteur en ligne : une autre instance (autre « fonction » Vercel) partageant la même base. */
  instance(): Promise<{ deps: Deps; call: World['call']; close(): Promise<void> }>
  /** Avance l'horloge simulée. */
  advance(ms: number): void
  close(): Promise<void>
}

export interface WorldOptions {
  /** Stockage partagé du connecteur en ligne (sinon : fichiers locaux). */
  remote?: RemoteStorage
  sellerId?: string
  tokenStore?: TokenStore
}

type Call = World['call']

async function connectClient(deps: Deps, redactor: Redactor): Promise<{ client: Client; call: Call }> {
  const { server } = createMcpServer(async () => deps, redactor)
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: 'test', version: '1' })
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])
  const call: Call = async (name, args) => {
    const res = (await client.callTool({ name, arguments: args })) as { content: Array<{ type: string; text: string }>; isError?: boolean }
    const text = res.content.map((c) => c.text).join('\n')
    let json: Record<string, unknown>
    try {
      json = JSON.parse(text) as Record<string, unknown>
    } catch {
      json = {}
    }
    return { text, json, isError: res.isError === true }
  }
  return { client, call }
}

export async function createWorld(options: WorldOptions = {}): Promise<World> {
  const dir = await mkdtemp(join(tmpdir(), 'ebay-mcp-world-'))
  const fake = new FakeEbay()
  const items = new Map<string, FakeItemOptions>()
  const inventory = new Map<string, { item: InventoryItem; offer: Offer }>()
  const quota: Record<string, number> = {}
  const fees: Record<string, number> = {}
  const failStatus = new Set<string>()
  const rateLimited = new Set<string>()
  let nextOffer = 1
  let nextListing = 300000000001

  fake.on('POST', '/identity/v1/oauth2/token', { body: { access_token: ACCESS_TOKEN, expires_in: 7200 } })
  fake.on('GET', '/developer/analytics/v1_beta/rate_limit/', () => ({
    body: {
      rateLimits: [
        {
          apiContext: 'TradingAPI',
          apiName: 'TradingAPI',
          resources: Object.entries(quota).map(([name, remaining]) => ({
            name,
            rates: [{ count: 5000 - remaining, limit: 5000, remaining, reset: '2026-12-10T08:00:00.000Z', timeWindow: 86400 }]
          }))
        }
      ]
    }
  }))
  fake.on('GET', '/developer/analytics/v1_beta/user_rate_limit/', { body: { rateLimits: [] } })

  // --- Trading ---------------------------------------------------------------------------------
  const limited = (call: string) => (rateLimited.has(call) ? tradingFailure(call, [{ code: '518', message: 'Call usage limit has been reached' }]) : null)
  fake.trading('GetItem', (req) => {
    const id = getTagText(req.body, 'ItemID') ?? ''
    const item = items.get(id)
    if (!item) return { text: tradingFailure('GetItem', [{ code: '17', message: `Objet ${id} introuvable` }]) }
    return { text: tradingOk('GetItem', itemXml(item)) }
  })
  fake.trading('ReviseFixedPriceItem', (req) => {
    const hit = limited('ReviseFixedPriceItem')
    if (hit) return { text: hit }
    const block = getTag(req.body, 'Item') ?? ''
    const id = getTagText(block, 'ItemID') ?? ''
    const item = items.get(id)
    if (!item) return { text: tradingFailure('ReviseFixedPriceItem', [{ code: '17', message: 'introuvable' }]) }
    const title = getTagText(block, 'Title')
    if (title !== null) item.title = title
    const desc = getTag(block, 'Description')
    if (desc !== null) item.description = xmlText(desc)
    const specifics = getTag(block, 'ItemSpecifics')
    if (specifics !== null) {
      item.specifics = {}
      for (const nvl of getTags(specifics, 'NameValueList')) {
        item.specifics[getTagText(nvl, 'Name') ?? ''] = getTags(nvl, 'Value').map((v) => xmlText(v))
      }
    }
    const pictures = getTag(block, 'PictureDetails')
    if (pictures !== null) item.pictures = getTags(pictures, 'PictureURL').map((v) => xmlText(v))
    return { text: tradingOk('ReviseFixedPriceItem', `<ItemID>${id}</ItemID>`) }
  })
  fake.trading('ReviseInventoryStatus', (req) => {
    const hit = limited('ReviseInventoryStatus')
    if (hit) return { text: hit }
    let ok = ''
    let errors = ''
    for (const block of getTags(req.body, 'InventoryStatus')) {
      const id = getTagText(block, 'ItemID') ?? ''
      const item = items.get(id)
      if (!item || failStatus.has(id)) {
        errors += `<Errors><ShortMessage>Refus</ShortMessage><LongMessage>Annonce ${id} refusée</LongMessage><ErrorCode>21916750</ErrorCode><SeverityCode>Error</SeverityCode><ErrorParameters ParamID="0"><Value>${id}</Value></ErrorParameters></Errors>`
        continue
      }
      const price = getTagText(block, 'StartPrice')
      const qty = getTagText(block, 'Quantity')
      if (price !== null) item.price = Number(price)
      if (qty !== null) {
        item.quantity = Number(qty) + (item.sold ?? 0)
      }
      ok += `<InventoryStatus><ItemID>${id}</ItemID></InventoryStatus>`
    }
    return { text: `<?xml version="1.0"?><ReviseInventoryStatusResponse><Ack>${errors ? (ok ? 'PartialFailure' : 'Failure') : 'Success'}</Ack>${errors}${ok}</ReviseInventoryStatusResponse>` }
  })
  fake.trading('GetMyeBaySelling', () => {
    const list = [...items.values()]
      .map(
        (i) =>
          `<Item><ItemID>${i.itemId}</ItemID>${i.sku ? `<SKU>${i.sku}</SKU>` : ''}<Title>${i.title ?? ''}</Title><Quantity>${i.quantity ?? 5}</Quantity><QuantityAvailable>${(i.quantity ?? 5) - (i.sold ?? 0)}</QuantityAvailable><SellingStatus><CurrentPrice currencyID="EUR">${(i.price ?? 19.9).toFixed(2)}</CurrentPrice></SellingStatus>${i.variations ? '<Variations><Variation><SKU>v</SKU></Variation></Variations>' : ''}</Item>`
      )
      .join('')
    return {
      text: tradingOk(
        'GetMyeBaySelling',
        `<ActiveList><ItemArray>${list}</ItemArray><PaginationResult><TotalNumberOfPages>1</TotalNumberOfPages><TotalNumberOfEntries>${items.size}</TotalNumberOfEntries></PaginationResult></ActiveList>`
      )
    }
  })
  // --- Media API (photos) -------------------------------------------------------------------------
  for (const method of ['create_image_from_file', 'create_image_from_url']) {
    fake.on('POST', `/commerce/media/v1_beta/image/${method}`, { status: 201, body: { imageUrl: 'https://i.ebayimg.com/00/s/z/uploaded/$_1.JPG' } })
  }

  // --- Inventory ---------------------------------------------------------------------------------
  fake.on('GET', '/sell/inventory/v1/offer', (req) => {
    const sku = req.url.searchParams.get('sku') ?? ''
    const entry = inventory.get(sku)
    if (!entry) return { status: 400, body: { errors: [{ errorId: 25713, message: 'This Offer is not available.' }] } }
    return { body: { offers: [entry.offer] } }
  })
  fake.on('GET', /^\/sell\/inventory\/v1\/inventory_item\//, (req) => {
    const sku = decodeURIComponent(req.path.split('/').pop() ?? '')
    const entry = inventory.get(sku)
    return entry ? { body: { ...entry.item, sku } } : { status: 404, body: { errors: [{ errorId: 25710, message: 'not found' }] } }
  })
  fake.on('POST', '/sell/inventory/v1/bulk_get_inventory_item', (req) => {
    const { requests } = req.json<{ requests: Array<{ sku: string }> }>()
    return {
      body: {
        responses: requests.map(({ sku }) => {
          const entry = inventory.get(sku)
          return entry ? { sku, statusCode: 200, inventoryItem: entry.item } : { sku, statusCode: 404 }
        })
      }
    }
  })
  fake.on('POST', '/sell/inventory/v1/bulk_create_or_replace_inventory_item', (req) => {
    const { requests } = req.json<{ requests: Array<InventoryItem & { sku: string }> }>()
    return {
      body: {
        responses: requests.map((r) => {
          const { sku, ...item } = r
          const existing = inventory.get(sku)
          inventory.set(sku, { item, offer: existing?.offer ?? { sku } })
          return { sku, statusCode: 200 }
        })
      }
    }
  })
  fake.on('POST', '/sell/inventory/v1/bulk_create_offer', (req) => {
    const { requests } = req.json<{ requests: Offer[] }>()
    return {
      body: {
        responses: requests.map((o) => {
          const offerId = `O${nextOffer++}`
          const entry = inventory.get(o.sku ?? '')
          if (entry) entry.offer = { ...o, offerId, status: 'UNPUBLISHED' }
          return { sku: o.sku, offerId, statusCode: 200 }
        })
      }
    }
  })
  fake.on('POST', '/sell/inventory/v1/offer/get_listing_fees', (req) => {
    const { offers } = req.json<{ offers: Array<{ offerId: string }> }>()
    let total = 0
    for (const { offerId } of offers) {
      for (const [sku, entry] of inventory) if (entry.offer.offerId === offerId) total += fees[sku] ?? 0
    }
    return {
      body: { feeSummaries: [{ marketplaceId: 'EBAY_FR', fees: [{ feeType: 'InsertionFee', amount: { value: total.toFixed(2), currency: 'EUR' } }] }] }
    }
  })
  fake.on('POST', '/sell/inventory/v1/bulk_publish_offer', (req) => {
    const { requests } = req.json<{ requests: Array<{ offerId: string }> }>()
    return {
      body: {
        responses: requests.map(({ offerId }) => {
          for (const [sku, entry] of inventory) {
            if (entry.offer.offerId !== offerId) continue
            const listingId = String(nextListing++)
            entry.offer = { ...entry.offer, status: 'PUBLISHED', listing: { listingId, listingStatus: 'ACTIVE' } }
            const p = entry.item.product ?? {}
            items.set(listingId, {
              itemId: listingId,
              sku,
              title: p.title,
              description: entry.offer.listingDescription,
              categoryId: entry.offer.categoryId,
              price: Number(entry.offer.pricingSummary?.price?.value ?? 0),
              quantity: entry.offer.availableQuantity,
              specifics: p.aspects,
              pictures: p.imageUrls
            })
            return { offerId, listingId, statusCode: 200 }
          }
          return { offerId, statusCode: 404, errors: [{ message: 'offre inconnue' }] }
        })
      }
    }
  })
  fake.on('PUT', /^\/sell\/inventory\/v1\/offer\//, (req) => {
    const offerId = decodeURIComponent(req.path.split('/').pop() ?? '')
    for (const entry of inventory.values()) {
      if (entry.offer.offerId === offerId) entry.offer = { ...entry.offer, ...req.json<Offer>() }
    }
    return { status: 204 }
  })
  fake.on('POST', '/sell/inventory/v1/bulk_update_price_quantity', (req) => {
    const { requests } = req.json<{ requests: Array<{ sku: string; offers: Array<{ offerId: string; price?: { value: string }; availableQuantity?: number }> }> }>()
    return {
      body: {
        responses: requests.map((r) => {
          const entry = inventory.get(r.sku)
          const o = r.offers[0]
          if (entry && o) {
            if (o.price) entry.offer.pricingSummary = { price: { value: o.price.value, currency: 'EUR' } }
            if (o.availableQuantity !== undefined) entry.offer.availableQuantity = o.availableQuantity
          }
          return { sku: r.sku, offerId: o?.offerId, statusCode: entry ? 200 : 404 }
        })
      }
    }
  })
  fake.on('GET', '/sell/inventory/v1/location', {
    body: { locations: [{ merchantLocationKey: 'entrepot', name: 'Entrepôt', merchantLocationStatus: 'ENABLED', location: { address: { city: 'Lyon', country: 'FR' } } }] }
  })

  // --- Catégories, états, politiques ---------------------------------------------------------------
  fake.on('GET', '/commerce/taxonomy/v1/get_default_category_tree_id', { body: { categoryTreeId: '71' } })
  fake.on('GET', /get_item_aspects_for_category$/, {
    body: {
      aspects: [
        { localizedAspectName: 'Marque', aspectConstraint: { aspectRequired: true, aspectMode: 'FREE_TEXT' }, aspectValues: [{ localizedValue: 'Apple' }] },
        { localizedAspectName: 'Couleur', aspectConstraint: { aspectUsage: 'RECOMMENDED', itemToAspectCardinality: 'MULTI' } }
      ]
    }
  })
  fake.on('GET', /get_category_suggestions$/, {
    body: { categorySuggestions: [{ category: { categoryId: '9355', categoryName: 'Téléphones' }, categoryTreeNodeAncestors: [{ categoryName: 'Téléphonie', categoryTreeNodeLevel: 1 }] }] }
  })
  fake.on('GET', /get_item_condition_policies$/, {
    body: { itemConditionPolicies: [{ categoryId: '9355', itemConditions: [{ conditionId: '1000', conditionDescription: 'Neuf' }, { conditionId: '3000', conditionDescription: 'Occasion' }] }] }
  })
  fake.on('GET', '/sell/account/v1/fulfillment_policy', { body: { fulfillmentPolicies: [{ fulfillmentPolicyId: 'SHIP1', name: 'Colissimo' }] } })
  fake.on('GET', '/sell/account/v1/return_policy', { body: { returnPolicies: [{ returnPolicyId: 'RET1', name: '30 jours', returnsAccepted: true }] } })
  fake.on('GET', '/sell/account/v1/payment_policy', { body: { paymentPolicies: [{ paymentPolicyId: 'PAY1', name: 'Immédiat' }] } })

  const loaded: LoadedConfig = {
    app: { clientId: 'client-id', clientSecret: CLIENT_SECRET, ruName: 'ru-name' },
    missing: [],
    configFilePath: join(dir, 'config.json'),
    server: {
      environment: 'production',
      marketplaceId: 'EBAY_FR',
      siteId: '71',
      currency: 'EUR',
      contentLanguage: 'fr-FR',
      defaults: { fulfillmentPolicyId: 'SHIP1', returnPolicyId: 'RET1', paymentPolicyId: 'PAY1' },
      callsPerMinute: 600,
      maxListingsPerCall: 500,
      previewLiveCount: 10,
      dataDir: dir
    }
  }
  const sellerId = options.sellerId ?? 'default'
  const tokenStore = options.tokenStore ?? new FileTokenStore(dir, new MemoryKeyProvider())
  await tokenStore.save(sellerId, {
    environment: 'production',
    refreshToken: 'v^1.1#REFRESH-TOKEN-DU-VENDEUR-987654',
    refreshTokenExpiresAt: null,
    scopes: [],
    username: 'snowolfstore',
    savedAt: new Date(0).toISOString()
  })
  let clock = Date.parse('2026-12-09T10:00:00Z')
  const redactor = new Redactor()
  const build = () =>
    buildDeps(loaded, {
      sellerId,
      fetchImpl: fake.fetch,
      tokenStore,
      redactor,
      waitMs: 10_000,
      remote: options.remote,
      clock: {
        now: () => clock,
        sleep: async (ms) => {
          clock += ms
        }
      }
    })
  const deps = build()
  const { client, call } = await connectClient(deps, redactor)

  return {
    fake,
    deps,
    client,
    dir,
    items,
    inventory,
    quota,
    fees,
    failStatus,
    rateLimited,
    call,
    async instance() {
      const other = build()
      const connected = await connectClient(other, redactor)
      return { deps: other, call: connected.call, close: () => connected.client.close() }
    },
    advance(ms) {
      clock += ms
    },
    async close() {
      await client.close()
      await rm(dir, { recursive: true, force: true })
    }
  }
}
