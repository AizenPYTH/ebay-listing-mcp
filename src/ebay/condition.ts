/**
 * États (conditions) : correspondance identifiant Trading ↔ valeur Inventory API, et états
 * autorisés par catégorie (Sell Metadata API, jeton applicatif).
 */
import { DAY, type JsonCache } from '../core/cache.js'
import { UserInputError } from '../errors.js'
import type { EbayContext } from './context.js'
import { restRequest } from './http.js'

export const CONDITIONS: Array<{ id: string; enum: string; label: string }> = [
  { id: '1000', enum: 'NEW', label: 'Neuf' },
  { id: '1500', enum: 'NEW_OTHER', label: 'Neuf : autre (sans emballage d’origine…)' },
  { id: '1750', enum: 'NEW_WITH_DEFECTS', label: 'Neuf avec défauts' },
  { id: '2000', enum: 'CERTIFIED_REFURBISHED', label: 'Reconditionné certifié' },
  { id: '2010', enum: 'EXCELLENT_REFURBISHED', label: 'Reconditionné : excellent état' },
  { id: '2020', enum: 'VERY_GOOD_REFURBISHED', label: 'Reconditionné : très bon état' },
  { id: '2030', enum: 'GOOD_REFURBISHED', label: 'Reconditionné : bon état' },
  { id: '2500', enum: 'SELLER_REFURBISHED', label: 'Reconditionné par le vendeur' },
  { id: '2750', enum: 'LIKE_NEW', label: 'Comme neuf' },
  { id: '2990', enum: 'PRE_OWNED_EXCELLENT', label: 'Occasion : excellent état' },
  { id: '3000', enum: 'USED_EXCELLENT', label: 'Occasion' },
  { id: '3010', enum: 'PRE_OWNED_FAIR', label: 'Occasion : état correct' },
  { id: '4000', enum: 'USED_VERY_GOOD', label: 'Occasion : très bon état' },
  { id: '5000', enum: 'USED_GOOD', label: 'Occasion : bon état' },
  { id: '6000', enum: 'USED_ACCEPTABLE', label: 'Occasion : état acceptable' },
  { id: '7000', enum: 'FOR_PARTS_OR_NOT_WORKING', label: 'Pour pièces détachées / ne fonctionne pas' }
]

const BY_ID = new Map(CONDITIONS.map((c) => [c.id, c]))
const BY_ENUM = new Map(CONDITIONS.map((c) => [c.enum, c]))

/** Accepte « 3000 », 3000 ou « USED_EXCELLENT ». */
export function resolveCondition(input: string | number): { id: string; enum: string; label: string } {
  const value = String(input).trim().toUpperCase().replace(/\s+/g, '_')
  const found = BY_ID.get(value) ?? BY_ENUM.get(value)
  if (!found) {
    throw new UserInputError(
      `État « ${input} » inconnu. Utilise un identifiant eBay (ex. 1000 = Neuf, 3000 = Occasion) ; ` +
        'exigences_categorie liste les états autorisés pour la catégorie.'
    )
  }
  return found
}

export function conditionFromEnum(value: string | undefined | null): { id: string; enum: string; label: string } | null {
  return value ? (BY_ENUM.get(value) ?? null) : null
}

export interface CategoryConditions {
  required: boolean
  allowed: Array<{ id: string; label: string }>
}

interface RawConditionPolicies {
  itemConditionPolicies?: Array<{
    categoryId?: string
    itemConditionRequired?: boolean
    itemConditions?: Array<{ conditionId?: string; conditionDescription?: string }>
  }>
}

export async function getCategoryConditions(ctx: EbayContext, cache: JsonCache, categoryId: string): Promise<CategoryConditions> {
  return cache.wrap(`conditions-${ctx.environment}-${ctx.marketplaceId}-${categoryId}`, DAY, async () => {
    const data = await restRequest<RawConditionPolicies>(
      ctx,
      'GET',
      `/sell/metadata/v1/marketplace/${encodeURIComponent(ctx.marketplaceId)}/get_item_condition_policies`,
      { family: 'sell.metadata', auth: 'app', query: { filter: `categoryIds:{${categoryId}}` } }
    )
    const policy = data?.itemConditionPolicies?.find((p) => p.categoryId === categoryId) ?? data?.itemConditionPolicies?.[0]
    return {
      required: policy?.itemConditionRequired === true,
      allowed: (policy?.itemConditions ?? [])
        .filter((c) => c.conditionId)
        .map((c) => ({ id: c.conditionId ?? '', label: c.conditionDescription ?? BY_ID.get(c.conditionId ?? '')?.label ?? '' }))
    }
  })
}
