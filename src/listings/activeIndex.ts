/**
 * Index des annonces actives du vendeur (GetMyeBaySelling, 200 par page), gardé 5 minutes.
 * Sert à chercher par mot-clé / SKU et à lire prix et quantités en masse.
 */
import type { EbayContext } from '../ebay/context.js'
import { ACTIVE_PAGE_SIZE, getActiveListingsPage, type ActiveListing } from '../ebay/trading.js'
import { normKey } from '../ebay/aspects.js'

export const INDEX_TTL_MS = 5 * 60_000
export const INDEX_MAX_PAGES = 100

export interface IndexSnapshot {
  items: ActiveListing[]
  fetchedAt: number
  totalEntries: number
  truncated: boolean
}

export class ActiveListingIndex {
  private snapshot: IndexSnapshot | null = null
  private pending: Promise<IndexSnapshot> | null = null

  constructor(
    private readonly ctx: EbayContext,
    private readonly now: () => number = Date.now
  ) {}

  /** Nombre d'annonces actives lors de la dernière lecture (null si jamais lu). */
  knownTotal(): number | null {
    return this.snapshot?.totalEntries ?? null
  }

  isFresh(): boolean {
    return this.snapshot !== null && this.now() - this.snapshot.fetchedAt < INDEX_TTL_MS
  }

  /** Pages nécessaires pour (re)lire l'index. */
  pagesNeeded(fallbackCount: number): number {
    return Math.min(INDEX_MAX_PAGES, Math.max(1, Math.ceil((this.knownTotal() ?? fallbackCount) / ACTIVE_PAGE_SIZE)))
  }

  async get(force = false): Promise<IndexSnapshot> {
    if (!force && this.snapshot && this.isFresh()) return this.snapshot
    this.pending ??= this.load().finally(() => {
      this.pending = null
    })
    return this.pending
  }

  private async load(): Promise<IndexSnapshot> {
    const items: ActiveListing[] = []
    const first = await getActiveListingsPage(this.ctx, 1)
    items.push(...first.items)
    const pages = Math.min(first.totalPages, INDEX_MAX_PAGES)
    for (let page = 2; page <= pages; page++) {
      items.push(...(await getActiveListingsPage(this.ctx, page)).items)
    }
    this.snapshot = { items, fetchedAt: this.now(), totalEntries: first.totalEntries, truncated: first.totalPages > INDEX_MAX_PAGES }
    return this.snapshot
  }

  /** Recherche locale : tous les mots doivent apparaître dans le titre ou le SKU. */
  static search(items: ActiveListing[], query: string): ActiveListing[] {
    const words = normKey(query).split(' ').filter(Boolean)
    return items.filter((item) => {
      const hay = normKey(`${item.title} ${item.sku ?? ''} ${item.itemId}`)
      return words.every((w) => hay.includes(w))
    })
  }

  static bySku(items: ActiveListing[], sku: string): ActiveListing[] {
    const wanted = sku.trim().toLowerCase()
    return items.filter((i) => i.sku?.toLowerCase() === wanted)
  }
}
