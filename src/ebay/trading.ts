/**
 * Appels Trading API utilisés : GetItem, GetMyeBaySelling (liste des annonces actives),
 * ReviseFixedPriceItem (contenu), ReviseInventoryStatus (prix / quantité, 4 annonces par appel).
 */
import { EbayApiError } from '../errors.js'
import type { EbayContext } from './context.js'
import { describeTradingErrors, tradingCall, tradingRequest, type TradingMessage } from './http.js'
import { cdata, escapeXml, getAttr, getTag, getTags, getTagText, stripBlock, xmlText } from './xml.js'

export type ItemSpecifics = Record<string, string[]>

export interface SellerProfiles {
  shippingProfileId: string | null
  returnProfileId: string | null
  paymentProfileId: string | null
}

export interface VariationSummary {
  sku: string | null
  price: number | null
  quantityAvailable: number
  specifics: ItemSpecifics
}

export interface TradingItem {
  itemId: string
  sku: string | null
  title: string
  descriptionHtml: string
  categoryId: string | null
  categoryName: string | null
  price: number | null
  currency: string | null
  /** Quantité disponible à la vente (Quantity − QuantitySold). */
  quantityAvailable: number
  quantitySold: number
  conditionId: string | null
  conditionName: string | null
  conditionDescription: string | null
  pictures: string[]
  specifics: ItemSpecifics
  profiles: SellerProfiles
  listingType: string | null
  listingStatus: string | null
  viewItemUrl: string | null
  hasVariations: boolean
  variations: VariationSummary[]
}

function num(value: string | null): number | null {
  if (value === null || value.trim() === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

export function parseSpecifics(block: string | null): ItemSpecifics {
  const out: ItemSpecifics = {}
  if (!block) return out
  for (const nvl of getTags(block, 'NameValueList')) {
    const name = getTagText(nvl, 'Name')?.trim()
    if (!name) continue
    const values = getTags(nvl, 'Value')
      .map((v) => xmlText(v).trim())
      .filter(Boolean)
    out[name] = values
  }
  return out
}

/** Lecture d'une annonce GetItem (bloc `<Item>`). */
export function parseTradingItem(xml: string): TradingItem {
  const itemFull = getTag(xml, 'Item') ?? xml
  const variationsBlock = getTag(itemFull, 'Variations')
  const item = stripBlock(itemFull, 'Variations')
  const itemId = getTagText(item, 'ItemID')
  if (!itemId) throw new EbayApiError('Réponse GetItem sans numéro d’annonce.')
  const selling = getTag(item, 'SellingStatus') ?? ''
  const quantity = num(getTagText(stripBlock(item, 'SellingStatus'), 'Quantity')) ?? 0
  const quantitySold = num(getTagText(selling, 'QuantitySold')) ?? 0
  const startPrice = num(getTagText(item, 'StartPrice'))
  const currentPrice = num(getTagText(selling, 'CurrentPrice'))
  const pictureBlock = getTag(item, 'PictureDetails') ?? ''
  const profiles = getTag(item, 'SellerProfiles') ?? ''
  const category = getTag(item, 'PrimaryCategory') ?? ''

  const variations: VariationSummary[] = []
  if (variationsBlock) {
    for (const v of getTags(variationsBlock, 'Variation')) {
      const vq = num(getTagText(stripBlock(v, 'SellingStatus'), 'Quantity')) ?? 0
      const vs = num(getTagText(getTag(v, 'SellingStatus') ?? '', 'QuantitySold')) ?? 0
      variations.push({
        sku: getTagText(v, 'SKU'),
        price: num(getTagText(v, 'StartPrice')),
        quantityAvailable: Math.max(0, vq - vs),
        specifics: parseSpecifics(getTag(v, 'VariationSpecifics'))
      })
    }
  }

  return {
    itemId,
    sku: getTagText(item, 'SKU') || null,
    title: getTagText(item, 'Title') ?? '',
    descriptionHtml: getTagText(item, 'Description') ?? '',
    categoryId: getTagText(category, 'CategoryID'),
    categoryName: getTagText(category, 'CategoryName'),
    price: startPrice ?? currentPrice,
    currency: getAttr(item, 'StartPrice', 'currencyID') ?? getAttr(selling, 'CurrentPrice', 'currencyID'),
    quantityAvailable: Math.max(0, quantity - quantitySold),
    quantitySold,
    conditionId: getTagText(item, 'ConditionID'),
    conditionName: getTagText(item, 'ConditionDisplayName'),
    conditionDescription: getTagText(item, 'ConditionDescription'),
    pictures: getTags(pictureBlock, 'PictureURL').map((u) => xmlText(u)).filter(Boolean),
    specifics: parseSpecifics(getTag(item, 'ItemSpecifics')),
    profiles: {
      shippingProfileId: getTagText(profiles, 'ShippingProfileID'),
      returnProfileId: getTagText(profiles, 'ReturnProfileID'),
      paymentProfileId: getTagText(profiles, 'PaymentProfileID')
    },
    listingType: getTagText(item, 'ListingType'),
    listingStatus: getTagText(selling, 'ListingStatus'),
    viewItemUrl: getTagText(getTag(item, 'ListingDetails') ?? '', 'ViewItemURL'),
    hasVariations: variationsBlock !== null,
    variations
  }
}

export async function getItem(ctx: EbayContext, itemId: string): Promise<TradingItem> {
  const res = await tradingCall(
    ctx,
    'GetItem',
    `  <ItemID>${escapeXml(itemId)}</ItemID>
  <DetailLevel>ReturnAll</DetailLevel>
  <IncludeItemSpecifics>true</IncludeItemSpecifics>`
  )
  return parseTradingItem(res.xml)
}

// --- Annonces actives -------------------------------------------------------------------------

export interface ActiveListing {
  itemId: string
  sku: string | null
  title: string
  price: number | null
  currency: string | null
  quantityAvailable: number
  hasVariations: boolean
  pictureUrl: string | null
}

export interface ActivePage {
  items: ActiveListing[]
  totalPages: number
  totalEntries: number
}

export const ACTIVE_PAGE_SIZE = 200

export function parseActivePage(xml: string): ActivePage {
  const active = getTag(xml, 'ActiveList') ?? ''
  const pagination = getTag(active, 'PaginationResult') ?? ''
  const items: ActiveListing[] = []
  const list = getTag(active, 'ItemArray') ?? ''
  for (const raw of getTags(list, 'Item')) {
    const hasVariations = getTag(raw, 'Variations') !== null
    const block = stripBlock(raw, 'Variations')
    const itemId = getTagText(block, 'ItemID')
    if (!itemId) continue
    const selling = getTag(block, 'SellingStatus') ?? ''
    const quantity = num(getTagText(stripBlock(block, 'SellingStatus'), 'Quantity')) ?? 0
    const sold = num(getTagText(selling, 'QuantitySold')) ?? 0
    const available = num(getTagText(block, 'QuantityAvailable'))
    items.push({
      itemId,
      sku: getTagText(block, 'SKU') || null,
      title: getTagText(block, 'Title') ?? '',
      price: num(getTagText(selling, 'CurrentPrice')) ?? num(getTagText(block, 'StartPrice')),
      currency: getAttr(selling, 'CurrentPrice', 'currencyID'),
      quantityAvailable: available ?? Math.max(0, quantity - sold),
      hasVariations,
      pictureUrl: getTagText(getTag(block, 'PictureDetails') ?? '', 'GalleryURL')
    })
  }
  return {
    items,
    totalPages: Math.max(1, num(getTagText(pagination, 'TotalNumberOfPages')) ?? 1),
    totalEntries: num(getTagText(pagination, 'TotalNumberOfEntries')) ?? items.length
  }
}

export async function getActiveListingsPage(ctx: EbayContext, page: number): Promise<ActivePage> {
  const res = await tradingCall(
    ctx,
    'GetMyeBaySelling',
    `  <DetailLevel>ReturnAll</DetailLevel>
  <ActiveList>
    <Include>true</Include>
    <Pagination>
      <EntriesPerPage>${ACTIVE_PAGE_SIZE}</EntriesPerPage>
      <PageNumber>${page}</PageNumber>
    </Pagination>
  </ActiveList>
  <SoldList><Include>false</Include></SoldList>
  <UnsoldList><Include>false</Include></UnsoldList>
  <ScheduledList><Include>false</Include></ScheduledList>`
  )
  return parseActivePage(res.xml)
}

// --- Révisions --------------------------------------------------------------------------------

export interface TradingRevision {
  title?: string
  descriptionHtml?: string
  categoryId?: string
  /** Ensemble COMPLET des caractéristiques (remplace celles de l'annonce). */
  specifics?: ItemSpecifics
  /** Liste COMPLÈTE des photos (remplace celles de l'annonce). */
  pictures?: string[]
  profiles?: Partial<SellerProfiles>
}

export function buildReviseItemXml(itemId: string, rev: TradingRevision): string {
  const parts: string[] = [`    <ItemID>${escapeXml(itemId)}</ItemID>`]
  if (rev.title !== undefined) parts.push(`    <Title>${escapeXml(rev.title)}</Title>`)
  if (rev.descriptionHtml !== undefined) parts.push(`    <Description>${cdata(rev.descriptionHtml)}</Description>`)
  if (rev.categoryId !== undefined) {
    parts.push(`    <PrimaryCategory><CategoryID>${escapeXml(rev.categoryId)}</CategoryID></PrimaryCategory>`)
  }
  if (rev.specifics !== undefined) {
    const lists = Object.entries(rev.specifics)
      .filter(([, values]) => values.length > 0)
      .map(
        ([name, values]) =>
          `      <NameValueList><Name>${escapeXml(name)}</Name>${values
            .map((v) => `<Value>${escapeXml(v)}</Value>`)
            .join('')}</NameValueList>`
      )
    parts.push(`    <ItemSpecifics>\n${lists.join('\n')}\n    </ItemSpecifics>`)
  }
  if (rev.pictures !== undefined) {
    parts.push(
      `    <PictureDetails>${rev.pictures.map((u) => `<PictureURL>${escapeXml(u)}</PictureURL>`).join('')}</PictureDetails>`
    )
  }
  if (rev.profiles) {
    const p = rev.profiles
    const blocks: string[] = []
    if (p.shippingProfileId) {
      blocks.push(`<SellerShippingProfile><ShippingProfileID>${escapeXml(p.shippingProfileId)}</ShippingProfileID></SellerShippingProfile>`)
    }
    if (p.returnProfileId) {
      blocks.push(`<SellerReturnProfile><ReturnProfileID>${escapeXml(p.returnProfileId)}</ReturnProfileID></SellerReturnProfile>`)
    }
    if (p.paymentProfileId) {
      blocks.push(`<SellerPaymentProfile><PaymentProfileID>${escapeXml(p.paymentProfileId)}</PaymentProfileID></SellerPaymentProfile>`)
    }
    if (blocks.length) parts.push(`    <SellerProfiles>${blocks.join('')}</SellerProfiles>`)
  }
  return `  <Item>\n${parts.join('\n')}\n  </Item>`
}

/** Révise le contenu d'une annonce Trading. Lève une `EbayApiError` en cas d'échec. */
export async function reviseFixedPriceItem(
  ctx: EbayContext,
  itemId: string,
  rev: TradingRevision
): Promise<{ warnings: TradingMessage[] }> {
  const res = await tradingCall(ctx, 'ReviseFixedPriceItem', buildReviseItemXml(itemId, rev))
  return { warnings: res.warnings }
}

export interface InventoryStatusUpdate {
  itemId: string
  price?: number
  quantity?: number
}

export interface InventoryStatusResult {
  itemId: string
  ok: boolean
  error?: string
  warnings: string[]
}

export const REVISE_INVENTORY_STATUS_MAX = 4

/**
 * Prix et/ou quantité disponible de 1 à 4 annonces. Ne lève pas sur un échec partiel : chaque
 * annonce reçoit son propre résultat (une annonce présente dans `<InventoryStatus>` = appliquée).
 */
export async function reviseInventoryStatus(
  ctx: EbayContext,
  updates: InventoryStatusUpdate[]
): Promise<InventoryStatusResult[]> {
  if (updates.length === 0) return []
  if (updates.length > REVISE_INVENTORY_STATUS_MAX) {
    throw new EbayApiError(`ReviseInventoryStatus : ${REVISE_INVENTORY_STATUS_MAX} annonces maximum par appel.`)
  }
  const blocks = updates.map((u) => {
    const price = u.price !== undefined ? `<StartPrice currencyID="${escapeXml(ctx.currency)}">${u.price.toFixed(2)}</StartPrice>` : ''
    const qty = u.quantity !== undefined ? `<Quantity>${Math.max(0, Math.floor(u.quantity))}</Quantity>` : ''
    return `  <InventoryStatus><ItemID>${escapeXml(u.itemId)}</ItemID>${price}${qty}</InventoryStatus>`
  })
  const res = await tradingRequest(ctx, 'ReviseInventoryStatus', blocks.join('\n'))
  const applied = new Set(
    getTags(res.xml, 'InventoryStatus')
      .map((b) => getTagText(b, 'ItemID'))
      .filter((id): id is string => Boolean(id))
  )
  const errorsFor = (itemId: string): TradingMessage[] => {
    const specific = getTags(res.xml, 'Errors')
      .filter(
        (block) =>
          (getTagText(block, 'SeverityCode') ?? 'Error') !== 'Warning' &&
          getTags(block, 'ErrorParameters').some((p) => getTagText(p, 'Value')?.trim() === itemId)
      )
      .map((block) => ({
        code: getTagText(block, 'ErrorCode') ?? '',
        severity: 'Error',
        shortMessage: getTagText(block, 'ShortMessage') ?? '',
        longMessage: getTagText(block, 'LongMessage') ?? getTagText(block, 'ShortMessage') ?? ''
      }))
    return specific.length ? specific : res.errors
  }
  const allOk = res.ack === 'Success' || res.ack === 'Warning'
  return updates.map((u) => {
    const ok = applied.has(u.itemId) || (allOk && applied.size === 0)
    const warnings = updates.length === 1 ? res.warnings.map((w) => w.longMessage) : []
    if (ok) return { itemId: u.itemId, ok: true, warnings }
    return {
      itemId: u.itemId,
      ok: false,
      error: describeTradingErrors(errorsFor(u.itemId)) || `ReviseInventoryStatus : échec (Ack=${res.ack})`,
      warnings
    }
  })
}
