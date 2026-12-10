/**
 * Sell Inventory API : articles d'inventaire, offres, publication, mises à jour groupées
 * (25 éléments maximum par appel groupé).
 */
import { EbayApiError, EbayRateLimitError } from '../errors.js'
import type { EbayContext } from './context.js'
import { restRequest } from './http.js'

export const INVENTORY_BULK_MAX = 25

export interface InventoryProduct {
  title?: string
  description?: string
  aspects?: Record<string, string[]>
  imageUrls?: string[]
  brand?: string
  mpn?: string
  ean?: string[]
  upc?: string[]
  isbn?: string[]
  [key: string]: unknown
}

export interface InventoryItem {
  sku?: string
  product?: InventoryProduct
  condition?: string
  conditionDescription?: string
  availability?: { shipToLocationAvailability?: { quantity?: number; [key: string]: unknown }; [key: string]: unknown }
  packageWeightAndSize?: unknown
  locale?: string
  groupIds?: string[]
  inventoryItemGroupKeys?: string[]
  [key: string]: unknown
}

export interface Amount {
  value: string
  currency: string
}

export interface ListingPolicies {
  fulfillmentPolicyId?: string
  returnPolicyId?: string
  paymentPolicyId?: string
  [key: string]: unknown
}

export interface Offer {
  offerId?: string
  sku?: string
  marketplaceId?: string
  format?: string
  availableQuantity?: number
  categoryId?: string
  listingDescription?: string
  listingPolicies?: ListingPolicies
  pricingSummary?: { price?: Amount; [key: string]: unknown }
  merchantLocationKey?: string
  tax?: { vatPercentage?: number; applyTax?: boolean; [key: string]: unknown }
  status?: string
  listing?: { listingId?: string; listingStatus?: string; [key: string]: unknown }
  inventoryItemGroupKey?: string
  [key: string]: unknown
}

export interface BulkStatus {
  sku?: string
  offerId?: string
  listingId?: string
  statusCode?: number
  errors?: Array<{ message?: string; longMessage?: string; errorId?: number }>
  warnings?: Array<{ message?: string; longMessage?: string; errorId?: number }>
}

const path = {
  item: (sku: string) => `/sell/inventory/v1/inventory_item/${encodeURIComponent(sku)}`,
  offer: (offerId: string) => `/sell/inventory/v1/offer/${encodeURIComponent(offerId)}`
}

export function describeBulkErrors(errors: BulkStatus['errors']): string {
  return (errors ?? []).map((e) => e.longMessage || e.message || `erreur ${e.errorId ?? ''}`.trim()).join(' | ')
}

function assertBulkSize(name: string, n: number): void {
  if (n > INVENTORY_BULK_MAX) throw new EbayApiError(`${name} : ${INVENTORY_BULK_MAX} éléments maximum par appel.`)
}

/** Copie d'un article d'inventaire sans les champs en lecture seule (pour un PUT). */
export function inventoryItemPayload(item: InventoryItem): InventoryItem {
  const { sku: _sku, groupIds: _g, inventoryItemGroupKeys: _k, ...rest } = item
  const ship = rest.availability?.shipToLocationAvailability
  if (ship && 'allocationByFormat' in ship) {
    // Champ calculé par eBay, renvoyé en lecture seulement.
    const { allocationByFormat: _a, ...shipRest } = ship
    rest.availability = { ...rest.availability, shipToLocationAvailability: shipRest }
  }
  return rest
}

/** Copie d'une offre sans les champs non acceptés par updateOffer. */
export function offerUpdatePayload(offer: Offer): Offer {
  const {
    offerId: _id,
    status: _status,
    listing: _listing,
    sku: _sku,
    marketplaceId: _m,
    format: _f,
    inventoryItemGroupKey: _g,
    ...rest
  } = offer
  return rest
}

export async function getInventoryItem(ctx: EbayContext, sku: string): Promise<InventoryItem | null> {
  return restRequest<InventoryItem>(ctx, 'GET', path.item(sku), { family: 'sell.inventory', notFoundAsNull: true })
}

export async function bulkGetInventoryItems(ctx: EbayContext, skus: string[]): Promise<Map<string, InventoryItem | null>> {
  assertBulkSize('bulk_get_inventory_item', skus.length)
  const out = new Map<string, InventoryItem | null>()
  if (!skus.length) return out
  let data: { responses?: Array<BulkStatus & { inventoryItem?: InventoryItem }> } | null
  try {
    data = await restRequest<{ responses?: Array<BulkStatus & { inventoryItem?: InventoryItem }> }>(
      ctx,
      'POST',
      '/sell/inventory/v1/bulk_get_inventory_item',
      { family: 'sell.inventory', body: { requests: skus.map((sku) => ({ sku })) } }
    )
  } catch (err) {
    // Lecture groupée refusée par eBay sans motif (HTTP 400 sans liste d'erreurs) : lecture une par une.
    if (!(err instanceof EbayApiError) || err instanceof EbayRateLimitError || err.status !== 400 || err.code !== undefined) throw err
    for (const sku of skus) {
      const item = await getInventoryItem(ctx, sku)
      out.set(sku, item ? { ...item, sku } : null)
    }
    return out
  }
  for (const sku of skus) out.set(sku, null)
  for (const r of data?.responses ?? []) {
    if (r.sku && r.statusCode === 200 && r.inventoryItem) out.set(r.sku, { ...r.inventoryItem, sku: r.sku })
  }
  return out
}

export async function bulkPutInventoryItems(
  ctx: EbayContext,
  items: Array<{ sku: string; item: InventoryItem }>
): Promise<BulkStatus[]> {
  assertBulkSize('bulk_create_or_replace_inventory_item', items.length)
  if (!items.length) return []
  const data = await restRequest<{ responses?: BulkStatus[] }>(
    ctx,
    'POST',
    '/sell/inventory/v1/bulk_create_or_replace_inventory_item',
    {
      family: 'sell.inventory',
      body: {
        requests: items.map(({ sku, item }) => ({ sku, locale: item.locale ?? ctx.contentLanguage.replace('-', '_'), ...inventoryItemPayload(item) }))
      }
    }
  )
  return data?.responses ?? []
}

/**
 * Offres d'un SKU sur la marketplace. Un SKU inconnu de l'Inventory API (annonce créée hors
 * Inventory API) fait répondre 400/404 à eBay : on renvoie alors une liste vide.
 */
export async function getOffersBySku(ctx: EbayContext, sku: string): Promise<Offer[]> {
  try {
    const data = await restRequest<{ offers?: Offer[] }>(ctx, 'GET', '/sell/inventory/v1/offer', {
      family: 'sell.inventory',
      query: { sku, marketplace_id: ctx.marketplaceId },
      notFoundAsNull: true
    })
    return data?.offers ?? []
  } catch (err) {
    if (err instanceof EbayApiError && !(err instanceof EbayRateLimitError) && err.status === 400) return []
    throw err
  }
}

export async function updateOffer(ctx: EbayContext, offerId: string, offer: Offer): Promise<void> {
  await restRequest(ctx, 'PUT', path.offer(offerId), { family: 'sell.inventory', body: offerUpdatePayload(offer) })
}

export async function bulkCreateOffers(ctx: EbayContext, offers: Offer[]): Promise<BulkStatus[]> {
  assertBulkSize('bulk_create_offer', offers.length)
  if (!offers.length) return []
  const data = await restRequest<{ responses?: BulkStatus[] }>(ctx, 'POST', '/sell/inventory/v1/bulk_create_offer', {
    family: 'sell.inventory',
    body: { requests: offers }
  })
  return data?.responses ?? []
}

export async function bulkPublishOffers(ctx: EbayContext, offerIds: string[]): Promise<BulkStatus[]> {
  assertBulkSize('bulk_publish_offer', offerIds.length)
  if (!offerIds.length) return []
  const data = await restRequest<{ responses?: BulkStatus[] }>(ctx, 'POST', '/sell/inventory/v1/bulk_publish_offer', {
    family: 'sell.inventory',
    body: { requests: offerIds.map((offerId) => ({ offerId })) }
  })
  return data?.responses ?? []
}

export interface PriceQuantityUpdate {
  sku: string
  offerId: string
  price?: number
  quantity?: number
}

export async function bulkUpdatePriceQuantity(ctx: EbayContext, updates: PriceQuantityUpdate[]): Promise<BulkStatus[]> {
  assertBulkSize('bulk_update_price_quantity', updates.length)
  if (!updates.length) return []
  const requests = updates.map((u) => {
    const offer: Record<string, unknown> = { offerId: u.offerId }
    if (u.quantity !== undefined) offer.availableQuantity = Math.max(0, Math.floor(u.quantity))
    if (u.price !== undefined) offer.price = { value: u.price.toFixed(2), currency: ctx.currency }
    const request: Record<string, unknown> = { sku: u.sku, offers: [offer] }
    if (u.quantity !== undefined) {
      request.shipToLocationAvailability = { quantity: Math.max(0, Math.floor(u.quantity)) }
    }
    return request
  })
  const data = await restRequest<{ responses?: BulkStatus[] }>(ctx, 'POST', '/sell/inventory/v1/bulk_update_price_quantity', {
    family: 'sell.inventory',
    body: { requests }
  })
  return data?.responses ?? []
}

export interface ListingFee {
  type: string
  montant: number
  devise: string
}

/**
 * Frais d'insertion (et options payantes) que publierait eBay pour ces offres non publiées.
 * eBay renvoie un total par marketplace pour l'ensemble des offres demandées.
 */
export async function getListingFees(ctx: EbayContext, offerIds: string[]): Promise<{ total: number; currency: string; fees: ListingFee[] }> {
  if (!offerIds.length) return { total: 0, currency: ctx.currency, fees: [] }
  const data = await restRequest<{
    feeSummaries?: Array<{
      marketplaceId?: string
      fees?: Array<{ feeType?: string; amount?: { value?: string; currency?: string }; promotionalDiscount?: { value?: string } }>
    }>
  }>(ctx, 'POST', '/sell/inventory/v1/offer/get_listing_fees', {
    family: 'sell.inventory',
    body: { offers: offerIds.map((offerId) => ({ offerId })) }
  })
  const fees: ListingFee[] = []
  for (const summary of data?.feeSummaries ?? []) {
    for (const f of summary.fees ?? []) {
      const net = Number(f.amount?.value ?? 0) - Number(f.promotionalDiscount?.value ?? 0)
      if (Number.isFinite(net) && net > 0.0001) {
        fees.push({ type: f.feeType ?? 'frais', montant: Math.round(net * 100) / 100, devise: f.amount?.currency ?? ctx.currency })
      }
    }
  }
  return { total: Math.round(fees.reduce((sum, f) => sum + f.montant, 0) * 100) / 100, currency: fees[0]?.devise ?? ctx.currency, fees }
}
