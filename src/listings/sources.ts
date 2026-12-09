/**
 * Quelle API gère une annonce ? Inventory API si son SKU a une offre publiée sur ce numéro,
 * sinon Trading API. Le résultat est mémorisé (fichier `sources.json` du vendeur).
 */
import { join } from 'node:path'
import type { EbayContext } from '../ebay/context.js'
import { getOffersBySku, type Offer } from '../ebay/inventory.js'
import { readJson, withFileLock, writeJsonAtomic } from '../core/jsonFile.js'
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

export class SourceRegistry {
  private data: SourcesFile | null = null
  private readonly file: string

  constructor(dir: string) {
    this.file = join(dir, 'sources.json')
  }

  private async load(): Promise<SourcesFile> {
    this.data ??= (await readJson<SourcesFile>(this.file).catch(() => null)) ?? { byItem: {}, unpublished: {} }
    return this.data
  }

  private async save(): Promise<void> {
    const data = await this.load()
    await withFileLock(this.file, () => writeJsonAtomic(this.file, data))
  }

  async get(itemId: string): Promise<SourceInfo | null> {
    return (await this.load()).byItem[itemId] ?? null
  }

  async findBySku(sku: string): Promise<{ itemId: string; info: SourceInfo } | null> {
    const data = await this.load()
    const wanted = sku.toLowerCase()
    for (const [itemId, info] of Object.entries(data.byItem)) {
      if (info.sku?.toLowerCase() === wanted) return { itemId, info }
    }
    return null
  }

  async set(itemId: string, info: SourceInfo): Promise<void> {
    const data = await this.load()
    data.byItem[itemId] = info
    if (info.sku) delete data.unpublished[info.sku]
    await this.save()
  }

  async markUnpublished(sku: string, offerId: string | null, at: string): Promise<void> {
    const data = await this.load()
    data.unpublished[sku] = { offerId, at }
    await this.save()
  }

  async isUnpublishedByServer(sku: string): Promise<boolean> {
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
