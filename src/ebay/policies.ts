/**
 * Politiques du vendeur (Sell Account API, lecture seule) et lieux d'expédition
 * (Sell Inventory API, emplacements d'inventaire).
 */
import type { EbayContext } from './context.js'
import { restRequest } from './http.js'

export interface PolicySummary {
  id: string
  name: string
  description: string | null
  details: string | null
}

export interface Policies {
  shipping: PolicySummary[]
  returns: PolicySummary[]
  payment: PolicySummary[]
}

interface Money {
  value?: string
  currency?: string
}

interface RawFulfillment {
  fulfillmentPolicyId?: string
  name?: string
  description?: string
  handlingTime?: { value?: number; unit?: string }
  shippingOptions?: Array<{
    optionType?: string
    shippingServices?: Array<{ shippingServiceCode?: string; shippingCost?: Money; freeShipping?: boolean }>
  }>
}

interface RawReturn {
  returnPolicyId?: string
  name?: string
  description?: string
  returnsAccepted?: boolean
  returnPeriod?: { value?: number; unit?: string }
  returnShippingCostPayer?: string
}

interface RawPayment {
  paymentPolicyId?: string
  name?: string
  description?: string
  immediatePay?: boolean
}

function money(m: Money | undefined): string {
  return m?.value ? `${m.value} ${m.currency ?? ''}`.trim() : ''
}

function shippingDetails(p: RawFulfillment): string | null {
  const parts: string[] = []
  if (p.handlingTime?.value !== undefined) parts.push(`préparation ${p.handlingTime.value} j`)
  for (const option of p.shippingOptions ?? []) {
    for (const s of option.shippingServices ?? []) {
      const cost = s.freeShipping ? 'gratuit' : money(s.shippingCost)
      parts.push(`${option.optionType === 'INTERNATIONAL' ? 'international' : 'national'} ${s.shippingServiceCode ?? ''}${cost ? ` (${cost})` : ''}`.trim())
    }
  }
  return parts.length ? parts.join(' ; ') : null
}

export async function getPolicies(ctx: EbayContext): Promise<Policies> {
  const query = { marketplace_id: ctx.marketplaceId }
  const [f, r, p] = await Promise.all([
    restRequest<{ fulfillmentPolicies?: RawFulfillment[] }>(ctx, 'GET', '/sell/account/v1/fulfillment_policy', { family: 'sell.account', query }),
    restRequest<{ returnPolicies?: RawReturn[] }>(ctx, 'GET', '/sell/account/v1/return_policy', { family: 'sell.account', query }),
    restRequest<{ paymentPolicies?: RawPayment[] }>(ctx, 'GET', '/sell/account/v1/payment_policy', { family: 'sell.account', query })
  ])
  return {
    shipping: (f?.fulfillmentPolicies ?? []).map((x) => ({
      id: x.fulfillmentPolicyId ?? '',
      name: x.name ?? '',
      description: x.description ?? null,
      details: shippingDetails(x)
    })),
    returns: (r?.returnPolicies ?? []).map((x) => ({
      id: x.returnPolicyId ?? '',
      name: x.name ?? '',
      description: x.description ?? null,
      details: x.returnsAccepted
        ? `retours acceptés${x.returnPeriod?.value ? ` sous ${x.returnPeriod.value} ${x.returnPeriod.unit === 'DAY' ? 'jours' : (x.returnPeriod.unit ?? '')}` : ''}${x.returnShippingCostPayer ? `, frais de retour : ${x.returnShippingCostPayer === 'BUYER' ? 'acheteur' : 'vendeur'}` : ''}`
        : 'retours non acceptés'
    })),
    payment: (p?.paymentPolicies ?? []).map((x) => ({
      id: x.paymentPolicyId ?? '',
      name: x.name ?? '',
      description: x.description ?? null,
      details: x.immediatePay ? 'paiement immédiat exigé' : null
    }))
  }
}

export interface InventoryLocation {
  key: string
  name: string | null
  address: string | null
  status: string | null
}

interface RawLocation {
  merchantLocationKey?: string
  name?: string
  merchantLocationStatus?: string
  location?: { address?: { city?: string; postalCode?: string; country?: string } }
}

export async function getInventoryLocations(ctx: EbayContext): Promise<InventoryLocation[]> {
  const data = await restRequest<{ locations?: RawLocation[] }>(ctx, 'GET', '/sell/inventory/v1/location', {
    family: 'sell.inventory',
    query: { limit: 100 },
    notFoundAsNull: true
  })
  return (data?.locations ?? []).map((l) => {
    const a = l.location?.address
    const address = [a?.postalCode, a?.city, a?.country].filter(Boolean).join(' ')
    return { key: l.merchantLocationKey ?? '', name: l.name ?? null, address: address || null, status: l.merchantLocationStatus ?? null }
  })
}
