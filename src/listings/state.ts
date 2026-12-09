/** Lecture de l'état actuel d'une annonce, ramené au modèle commun `ListingState`. */
import { UserInputError } from '../errors.js'
import { conditionFromEnum } from '../ebay/condition.js'
import { listingUrl } from '../ebay/context.js'
import { getInventoryItem, getOffersBySku, type InventoryItem, type Offer } from '../ebay/inventory.js'
import { getItem, type ActiveListing, type TradingItem } from '../ebay/trading.js'
import { ActiveListingIndex } from './activeIndex.js'
import type { Deps } from './deps.js'
import type { ListingState } from './model.js'

function num(value: string | number | undefined | null): number | null {
  if (value === undefined || value === null || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

export function stateFromTrading(deps: Deps, t: TradingItem): ListingState {
  return {
    itemId: t.itemId,
    sku: t.sku,
    source: 'trading',
    offerId: null,
    title: t.title,
    descriptionHtml: t.descriptionHtml,
    categoryId: t.categoryId,
    categoryName: t.categoryName,
    specifics: t.specifics,
    pictures: t.pictures,
    price: t.price,
    currency: t.currency,
    quantity: t.quantityAvailable,
    quantitySold: t.quantitySold,
    condition: { id: t.conditionId, label: t.conditionName, description: t.conditionDescription },
    policies: { shipping: t.profiles.shippingProfileId, returns: t.profiles.returnProfileId, payment: t.profiles.paymentProfileId },
    locationKey: null,
    status: t.listingStatus,
    url: t.viewItemUrl ?? listingUrl(deps.ctx.environment, t.itemId, deps.ctx.marketplaceId),
    hasVariations: t.hasVariations,
    variations: t.variations
  }
}

/** Fusionne la lecture Trading (état en ligne) avec l'article et l'offre Inventory. */
export function stateFromInventory(base: ListingState, item: InventoryItem | null, offer: Offer): ListingState {
  const product = item?.product ?? {}
  const condition = conditionFromEnum(item?.condition)
  const offerPrice = num(offer.pricingSummary?.price?.value)
  return {
    ...base,
    source: 'inventory',
    sku: base.sku ?? offer.sku ?? null,
    offerId: offer.offerId ?? null,
    title: product.title ?? base.title,
    descriptionHtml: offer.listingDescription ?? product.description ?? base.descriptionHtml,
    categoryId: offer.categoryId ?? base.categoryId,
    specifics: product.aspects ?? base.specifics,
    pictures: product.imageUrls ?? base.pictures,
    price: offerPrice ?? base.price,
    currency: offer.pricingSummary?.price?.currency ?? base.currency,
    condition: condition ? { id: condition.id, label: condition.label, description: item?.conditionDescription ?? null } : base.condition,
    policies: {
      shipping: offer.listingPolicies?.fulfillmentPolicyId ?? base.policies.shipping,
      returns: offer.listingPolicies?.returnPolicyId ?? base.policies.returns,
      payment: offer.listingPolicies?.paymentPolicyId ?? base.policies.payment
    },
    locationKey: offer.merchantLocationKey ?? null,
    hasVariations: base.hasVariations || Boolean(offer.inventoryItemGroupKey) || Boolean(item?.groupIds?.length),
    inventoryItem: item ?? undefined,
    offer
  }
}

/** État minimal tiré de l'index (prix / quantité seulement). */
export function stateFromIndex(deps: Deps, entry: ActiveListing): ListingState {
  return {
    itemId: entry.itemId,
    sku: entry.sku,
    source: 'trading',
    offerId: null,
    title: entry.title,
    descriptionHtml: '',
    categoryId: null,
    categoryName: null,
    specifics: {},
    pictures: entry.pictureUrl ? [entry.pictureUrl] : [],
    price: entry.price,
    currency: entry.currency,
    quantity: entry.quantityAvailable,
    quantitySold: null,
    condition: { id: null, label: null, description: null },
    policies: { shipping: null, returns: null, payment: null },
    locationKey: null,
    status: 'Active',
    url: listingUrl(deps.ctx.environment, entry.itemId, deps.ctx.marketplaceId),
    hasVariations: entry.hasVariations,
    variations: []
  }
}

/** Retrouve le numéro d'annonce à partir d'un numéro et/ou d'un SKU. */
export async function resolveIdentity(
  deps: Deps,
  input: { numero?: string; sku?: string },
  index: ActiveListing[] | null = null
): Promise<{ itemId: string; sku: string | null }> {
  const numero = input.numero?.trim()
  const sku = input.sku?.trim() || null
  if (numero) {
    if (!/^\d{9,15}$/.test(numero)) throw new UserInputError(`Numéro d'annonce invalide : ${numero}`)
    return { itemId: numero, sku }
  }
  if (!sku) throw new UserInputError("Indique le numéro d'annonce (numero) ou le SKU (sku).")
  const known = await deps.sources.findBySku(sku)
  if (known && known.info.source === 'inventory') return { itemId: known.itemId, sku }
  const offers = await getOffersBySku(deps.ctx, sku)
  const published = offers.filter((o) => o.listing?.listingId && o.status === 'PUBLISHED')
  if (published.length === 1 && published[0]?.listing?.listingId) return { itemId: published[0].listing.listingId, sku }
  const items = index ?? (await deps.index.get()).items
  const matches = ActiveListingIndex.bySku(items, sku)
  if (matches.length === 1 && matches[0]) return { itemId: matches[0].itemId, sku }
  if (matches.length > 1) {
    throw new UserInputError(`SKU « ${sku} » présent sur ${matches.length} annonces (${matches.map((m) => m.itemId).join(', ')}) : précise le numéro.`)
  }
  throw new UserInputError(`Aucune annonce active avec le SKU « ${sku} ».`)
}

/**
 * Lit l'état d'une annonce. `content` = besoin du contenu complet (titre, description…) ;
 * sinon, si `indexEntry` est fourni, prix et quantité viennent de l'index (aucun GetItem).
 */
export async function readListingState(
  deps: Deps,
  itemId: string,
  skuHint: string | null,
  options: { content: boolean; indexEntry?: ActiveListing | null }
): Promise<ListingState> {
  if (!options.content && options.indexEntry) {
    const base = stateFromIndex(deps, options.indexEntry)
    const detected = await deps.sources.detect(deps.ctx, itemId, base.sku ?? skuHint)
    if (detected.source === 'inventory' && detected.offer) {
      const s = stateFromInventory(base, null, detected.offer)
      return { ...s, quantity: detected.offer.availableQuantity ?? base.quantity }
    }
    return base
  }
  const trading = await getItem(deps.ctx, itemId)
  const base = stateFromTrading(deps, trading)
  const detected = await deps.sources.detect(deps.ctx, itemId, trading.sku ?? skuHint)
  if (detected.source === 'inventory' && detected.offer) {
    const sku = trading.sku ?? skuHint ?? detected.offer.sku ?? null
    const item = sku ? await getInventoryItem(deps.ctx, sku) : null
    return stateFromInventory({ ...base, sku }, item, detected.offer)
  }
  return base
}
