/**
 * Commerce Taxonomy API (jeton applicatif) : arbre de catégories par défaut, suggestions de
 * catégories, caractéristiques (aspects) d'une catégorie. Les résultats sont mis en cache.
 */
import { DAY, type JsonCache } from '../core/cache.js'
import type { EbayContext } from './context.js'
import { restRequest } from './http.js'
import { normalizeAspects, type AspectDefinition } from './aspects.js'

export interface CategorySuggestion {
  categoryId: string
  categoryName: string
  path: string
}

interface RawSuggestions {
  categorySuggestions?: Array<{
    category?: { categoryId?: string; categoryName?: string }
    categoryTreeNodeAncestors?: Array<{ categoryName?: string; categoryTreeNodeLevel?: number }>
  }>
}

export async function getCategoryTreeId(ctx: EbayContext, cache: JsonCache): Promise<string> {
  return cache.wrap(`tree-${ctx.environment}-${ctx.marketplaceId}`, 7 * DAY, async () => {
    const data = await restRequest<{ categoryTreeId?: string }>(
      ctx,
      'GET',
      '/commerce/taxonomy/v1/get_default_category_tree_id',
      { family: 'commerce.taxonomy', auth: 'app', query: { marketplace_id: ctx.marketplaceId } }
    )
    if (!data?.categoryTreeId) throw new Error(`Arbre de catégories introuvable pour ${ctx.marketplaceId}.`)
    return data.categoryTreeId
  })
}

export async function suggestCategories(ctx: EbayContext, cache: JsonCache, query: string): Promise<CategorySuggestion[]> {
  const treeId = await getCategoryTreeId(ctx, cache)
  const data = await restRequest<RawSuggestions>(
    ctx,
    'GET',
    `/commerce/taxonomy/v1/category_tree/${encodeURIComponent(treeId)}/get_category_suggestions`,
    { family: 'commerce.taxonomy', auth: 'app', query: { q: query.slice(0, 350) }, notFoundAsNull: true }
  )
  return (data?.categorySuggestions ?? [])
    .filter((s) => s.category?.categoryId)
    .map((s) => {
      const ancestors = [...(s.categoryTreeNodeAncestors ?? [])]
        .sort((a, b) => (a.categoryTreeNodeLevel ?? 0) - (b.categoryTreeNodeLevel ?? 0))
        .map((a) => a.categoryName ?? '')
        .filter(Boolean)
      const name = s.category?.categoryName ?? ''
      return { categoryId: s.category?.categoryId ?? '', categoryName: name, path: [...ancestors, name].join(' > ') }
    })
}

export async function getCategoryAspects(ctx: EbayContext, cache: JsonCache, categoryId: string): Promise<AspectDefinition[]> {
  const treeId = await getCategoryTreeId(ctx, cache)
  return cache.wrap(`aspects-${ctx.environment}-${treeId}-${categoryId}`, DAY, async () => {
    const data = await restRequest<{ aspects?: unknown[] }>(
      ctx,
      'GET',
      `/commerce/taxonomy/v1/category_tree/${encodeURIComponent(treeId)}/get_item_aspects_for_category`,
      { family: 'commerce.taxonomy', auth: 'app', query: { category_id: categoryId } }
    )
    return normalizeAspects(data?.aspects ?? [])
  })
}
