/**
 * Quelle API gère une annonce ? Inventory API si son SKU a une offre publiée sur ce numéro,
 * sinon Trading API. Le résultat est mémorisé (fichier `sources.json` du vendeur).
 */
import { createHash } from 'node:crypto'
import type { EbayContext } from '../ebay/context.js'
import { getOffersBySku, type Offer } from '../ebay/inventory.js'
import type { DocStore } from '../storage/docStore.js'
import type { ListingSource } from './model.js'

export interface SourceInfo {
  source: ListingSource
  sku: string | null
  offerId: string | null
  /** Annonce créée par ce serveur. */
  createdByServer?: boolean
}

interface SourcesFile {
  byItem: Record<string, SourceInfo>
  /** SKU créés par ce serveur dont l'offre n'est pas (encore) publiée. */
  unpublished: Record<string, { offerId: string | null; at: string }>
}

const KEY = 'sources'
const empty = (): SourcesFile => ({ byItem: {}, unpublished: {} })
const skuKey = (sku: string) => createHash('sha256').update(sku.toLowerCase()).digest('hex').slice(0, 40)
const itemKey = (itemId: string) => (/^[0-9]{1,20}$/.test(itemId) ? itemId : `h${createHash('sha256').update(itemId).digest('hex').slice(0, 40)}`)

/**
 * `perItem` (connecteur en ligne) : un document par annonce et par SKU, au lieu d'un seul
 * document `sources` réécrit en entier à chaque changement (trop lourd en base pour une grosse
 * boutique). La version locale garde le fichier unique `sources.json`.
 */
export class SourceRegistry {
  private data: SourcesFile | null = null
  private readonly items = new Map<string, SourceInfo | null>()

  /** `scope` : espace du vendeur (`sellers/<vendeur>`). */
  constructor(
    private readonly store: DocStore,
    private readonly scope: string,
    private readonly options: { perItem?: boolean } = {}
  ) {}

  private async load(): Promise<SourcesFile> {
    this.data ??= (await this.store.get<SourcesFile>(this.scope, KEY).catch(() => null)) ?? empty()
    return this.data
  }

  /** Modification relue et réécrite d'un bloc (aucune perte si une autre instance écrit en même temps). */
  private async change(fn: (data: SourcesFile) => void): Promise<void> {
    this.data = await this.store.update<SourcesFile>(this.scope, KEY, (current) => {
      const data = current ?? empty()
      fn(data)
      return data
    })
  }

  async get(itemId: string): Promise<SourceInfo | null> {
    if (!this.options.perItem) return (await this.load()).byItem[itemId] ?? null
    if (!this.items.has(itemId)) this.items.set(itemId, await this.store.get<SourceInfo>(`${this.scope}/sources`, itemKey(itemId)))
    return this.items.get(itemId) ?? null
  }

  async findBySku(sku: string): Promise<{ itemId: string; info: SourceInfo } | null> {
    const wanted = sku.toLowerCase()
    if (this.options.perItem) {
      const ref = await this.store.get<{ itemId: string }>(`${this.scope}/sources-sku`, skuKey(sku))
      const info = ref ? await this.get(ref.itemId) : null
      return ref && info?.sku?.toLowerCase() === wanted ? { itemId: ref.itemId, info } : null
    }
    const data = await this.load()
    for (const [itemId, info] of Object.entries(data.byItem)) {
      if (info.sku?.toLowerCase() === wanted) return { itemId, info }
    }
    return null
  }

  async set(itemId: string, info: SourceInfo): Promise<void> {
    if (this.options.perItem) {
      await this.store.put(`${this.scope}/sources`, itemKey(itemId), info)
      this.items.set(itemId, info)
      if (info.sku) {
        await this.store.put(`${this.scope}/sources-sku`, skuKey(info.sku), { itemId })
        await this.store.delete(`${this.scope}/unpublished`, skuKey(info.sku))
      }
      return
    }
    await this.change((data) => {
      data.byItem[itemId] = info
      if (info.sku) delete data.unpublished[info.sku]
    })
  }

  async markUnpublished(sku: string, offerId: string | null, at: string): Promise<void> {
    if (this.options.perItem) {
      await this.store.put(`${this.scope}/unpublished`, skuKey(sku), { sku, offerId, at })
      return
    }
    await this.change((data) => {
      data.unpublished[sku] = { offerId, at }
    })
  }

  async isUnpublishedByServer(sku: string): Promise<boolean> {
    if (this.options.perItem) return (await this.store.get(`${this.scope}/unpublished`, skuKey(sku))) !== null
    return Boolean((await this.load()).unpublished[sku])
  }

  /** Détecte la source (un appel Inventory si le SKU n'est pas déjà connu). */
  async detect(ctx: EbayContext, itemId: string, sku: string | null): Promise<{ source: ListingSource; offer: Offer | null }> {
    const cached = await this.get(itemId)
    if (cached?.source === 'trading') return { source: 'trading', offer: null }
    const effectiveSku = sku ?? cached?.sku ?? null
    if (!effectiveSku) {
      await this.set(itemId, { source: 'trading', sku: null, offerId: null })
      return { source: 'trading', offer: null }
    }
    const offers = await getOffersBySku(ctx, effectiveSku)
    const offer = offers.find((o) => o.listing?.listingId === itemId) ?? null
    if (offer) {
      await this.set(itemId, { ...cached, source: 'inventory', sku: effectiveSku, offerId: offer.offerId ?? null })
      return { source: 'inventory', offer }
    }
    await this.set(itemId, { source: 'trading', sku: effectiveSku, offerId: null })
    return { source: 'trading', offer: null }
  }
}
