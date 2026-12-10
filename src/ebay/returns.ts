/**
 * Retours eBay côté vendeur : demandes de retour (Post-Order API v2) et commande d'origine
 * (Fulfillment API), d'où viennent l'adresse et le téléphone de l'acheteur.
 * Adapté de `postOrderReturns.ts` et `fulfillment.ts` d'EBAY MANAGER.
 */
import type { EbayContext } from './context.js'
import { restRequest } from './http.js'

export interface ReturnRequest {
  returnId: string
  orderId: string | null
  legacyOrderId: string | null
  itemId: string | null
  transactionId: string | null
  title: string | null
  buyer: string | null
  state: string | null
  status: string | null
  reason: string | null
  comments: string | null
  quantity: number | null
  createdAt: string | null
  /** Date limite de réponse du vendeur, quand eBay en donne une. */
  respondBy: string | null
}

interface RawDate {
  value?: string
}

interface RawReturn {
  returnId?: string | number
  legacyOrderId?: string
  orderId?: string
  itemId?: string
  transactionId?: string
  itemTitle?: string
  title?: string
  buyerLoginName?: string
  buyer?: { loginName?: string }
  state?: string
  status?: string
  returnReason?: string
  reason?: string
  buyerComments?: { content?: string }
  comments?: { content?: string }
  returnQuantity?: number
  quantity?: number
  creationDate?: RawDate | string
  creationInfo?: {
    creationDate?: RawDate
    reason?: string
    comments?: { content?: string }
    item?: { itemId?: string; transactionId?: string; returnQuantity?: number; itemTitle?: string }
  }
  sellerResponseDue?: { respondByDate?: RawDate } | null
}

function dateOf(value: RawDate | string | undefined): string | null {
  if (typeof value === 'string') return value
  return value?.value ?? null
}

export function mapReturn(raw: RawReturn): ReturnRequest {
  const info = raw.creationInfo
  return {
    returnId: String(raw.returnId ?? ''),
    orderId: raw.orderId ?? null,
    legacyOrderId: raw.legacyOrderId ?? null,
    itemId: raw.itemId ?? info?.item?.itemId ?? null,
    transactionId: raw.transactionId ?? info?.item?.transactionId ?? null,
    title: raw.itemTitle ?? raw.title ?? info?.item?.itemTitle ?? null,
    buyer: raw.buyerLoginName ?? raw.buyer?.loginName ?? null,
    state: raw.state ?? null,
    status: raw.status ?? null,
    reason: raw.returnReason ?? raw.reason ?? info?.reason ?? null,
    comments: raw.buyerComments?.content ?? raw.comments?.content ?? info?.comments?.content ?? null,
    quantity: raw.returnQuantity ?? raw.quantity ?? info?.item?.returnQuantity ?? null,
    createdAt: dateOf(raw.creationDate) ?? dateOf(info?.creationDate),
    respondBy: dateOf(raw.sellerResponseDue?.respondByDate)
  }
}

/** États terminés : on ne propose jamais de bordereau pour un retour soldé. */
const CLOSED = new Set(['CLOSED', 'CANCELLED', 'CANCELED', 'COMPLETED'])

export function isOpenReturn(r: ReturnRequest): boolean {
  return !CLOSED.has((r.state ?? '').toUpperCase()) && !CLOSED.has((r.status ?? '').toUpperCase())
}

/** Demandes de retour ouvertes où le compte est vendeur (les plus récentes d'abord). */
export async function searchOpenReturns(ctx: EbayContext, max = 100): Promise<{ returns: ReturnRequest[]; complete: boolean }> {
  const pageSize = 50
  const byId = new Map<string, ReturnRequest>()
  let offset = 0
  let complete = false
  for (let page = 0; page < Math.ceil(max / pageSize) + 1; page += 1) {
    const data = await restRequest<{ members?: RawReturn[]; total?: number }>(ctx, 'GET', '/post-order/v2/return/search', {
      family: 'post-order',
      authScheme: 'IAF',
      query: { role: 'SELLER', limit: pageSize, offset, return_state: 'ALL_OPEN' }
    })
    const members = data?.members ?? []
    for (const r of members.map(mapReturn)) if (r.returnId && !byId.has(r.returnId)) byId.set(r.returnId, r)
    offset += members.length
    if (members.length < pageSize || (typeof data?.total === 'number' && offset >= data.total)) {
      complete = true
      break
    }
    if (byId.size >= max) break
  }
  const returns = [...byId.values()].filter(isOpenReturn)
  returns.sort((a, b) => (Date.parse(b.createdAt ?? '') || 0) - (Date.parse(a.createdAt ?? '') || 0))
  return { returns, complete }
}

export interface BuyerAddress {
  fullName: string | null
  line1: string | null
  line2: string | null
  city: string | null
  postalCode: string | null
  countryCode: string | null
  phone: string | null
}

export interface OrderSummary {
  orderId: string
  legacyOrderId: string | null
  buyer: string | null
  shipTo: BuyerAddress | null
  lines: Array<{ title: string; itemId: string | null; quantity: number }>
  total: number | null
}

interface RawOrder {
  orderId: string
  legacyOrderId?: string
  buyer?: { username?: string }
  fulfillmentStartInstructions?: Array<{
    shippingStep?: {
      shipTo?: {
        fullName?: string
        contactAddress?: {
          addressLine1?: string
          addressLine2?: string
          city?: string
          postalCode?: string
          countryCode?: string
        }
        primaryPhone?: { phoneNumber?: string }
      }
    }
  }>
  lineItems?: Array<{ title?: string; legacyItemId?: string; itemId?: string; quantity?: number }>
  pricingSummary?: { total?: { value?: string } }
}

export function mapOrder(raw: RawOrder): OrderSummary {
  const shipTo = raw.fulfillmentStartInstructions?.[0]?.shippingStep?.shipTo
  const total = Number(raw.pricingSummary?.total?.value ?? '')
  return {
    orderId: raw.orderId,
    legacyOrderId: raw.legacyOrderId ?? null,
    buyer: raw.buyer?.username ?? null,
    shipTo: shipTo
      ? {
          fullName: shipTo.fullName ?? null,
          line1: shipTo.contactAddress?.addressLine1 ?? null,
          line2: shipTo.contactAddress?.addressLine2 ?? null,
          city: shipTo.contactAddress?.city ?? null,
          postalCode: shipTo.contactAddress?.postalCode ?? null,
          countryCode: shipTo.contactAddress?.countryCode ?? null,
          phone: shipTo.primaryPhone?.phoneNumber ?? null
        }
      : null,
    lines: (raw.lineItems ?? []).map((li) => ({ title: li.title ?? 'Article', itemId: li.legacyItemId ?? li.itemId ?? null, quantity: li.quantity ?? 1 })),
    total: Number.isFinite(total) && total > 0 ? total : null
  }
}

/**
 * Commandes par identifiants (moderne ou legacy, au plus 50) : `orderIds` accepte les deux formats,
 * ce qui évite de deviner lequel la Post-Order API a renvoyé.
 */
export async function getOrdersByIds(ctx: EbayContext, ids: Array<string | null | undefined>): Promise<OrderSummary[]> {
  const list = [...new Set(ids.filter((id): id is string => Boolean(id && id.trim())).map((id) => id.trim()))].slice(0, 50)
  if (!list.length) return []
  const data = await restRequest<{ orders?: RawOrder[] }>(ctx, 'GET', '/sell/fulfillment/v1/order', {
    family: 'sell.fulfillment',
    query: { orderIds: list.join(',') }
  })
  return (data?.orders ?? []).map(mapOrder)
}

/** Identifiants de la commande d'un retour, tels que la Post-Order API les donne (comme EBAY MANAGER). */
export function orderCandidates(r: ReturnRequest): string[] {
  return [...new Set([r.orderId, r.legacyOrderId].filter((id): id is string => Boolean(id)))]
}

/** Dernier recours, essayé seul : l'ancien format « objet-transaction ». */
export function legacyItemTransactionId(r: ReturnRequest): string | null {
  return r.itemId && r.transactionId ? `${r.itemId}-${r.transactionId}` : null
}

export function matchOrder(orders: OrderSummary[], r: ReturnRequest): OrderSummary | null {
  const ids = new Set([...orderCandidates(r), legacyItemTransactionId(r)].filter((id): id is string => Boolean(id)))
  return (
    orders.find((o) => ids.has(o.orderId) || (o.legacyOrderId !== null && ids.has(o.legacyOrderId))) ??
    (r.itemId ? orders.find((o) => o.lines.some((l) => l.itemId === r.itemId)) : undefined) ??
    null
  )
}
