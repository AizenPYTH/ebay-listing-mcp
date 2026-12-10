/**
 * Bordereaux de retour du connecteur privé : réglages (chiffrés), bordereaux achetés, PDF (chiffrés)
 * et liens de téléchargement.
 *
 *  - Réglages : `sellers/<id>` / `retours-reglages`, chiffrés (clés Boxtal, adresse du vendeur).
 *  - Bordereaux achetés : `sellers/<id>/retours` / `r<returnId>` — empêche d'en acheter un second.
 *  - PDF : `sellers/<id>/bordereaux` / `r<returnId>`, chiffré (adresses de l'acheteur et du vendeur).
 *  - Liens : `bordereau-liens` / empreinte du secret → (vendeur, retour), 7 jours. Le secret n'est
 *    jamais stocké en clair ; un lien expiré se régénère avec suivi_retour.
 * Tout ce qui est rangé sous `sellers/<id>` (et les liens, rattachés au vendeur) est effacé avec lui.
 */
import { createHash, randomBytes } from 'node:crypto'
import { decrypt, encrypt, type EncryptedFile, type KeyProvider } from '../ebay/tokenStore.js'
import type { SharedStore } from '../storage/docStore.js'
import { returnSettingsSchema, type ReturnSettings } from './settings.js'

const LINKS_SCOPE = 'bordereau-liens'
export const LINK_TTL_MS = 7 * 86_400_000
const PDF_TTL_MS = 180 * 86_400_000
const RECORD_TTL_MS = 365 * 86_400_000
/** Achat en cours : au-delà, la fonction a forcément été coupée (durée maximale Vercel 300 s). */
const PURCHASE_LOCK_MS = 6 * 60_000

export type LabelStatus = 'achat_en_cours' | 'incertain' | 'achete'

export interface LabelRecord {
  returnId: string
  orderId: string
  status: LabelStatus
  shippingOrderId: string | null
  price: number | null
  trackingNumber: string | null
  trackingUrl: string | null
  trackingStatus: string | null
  hasPdf: boolean
  environment: 'production' | 'test'
  error: string | null
  createdAt: string
  updatedAt: string
}

interface StoredSettings {
  enc: EncryptedFile
  receivedAt: string
}

interface LinkDoc {
  sellerId: string
  returnId: string
}

function hashSecret(secret: string): string {
  return createHash('sha256').update(secret).digest('hex').slice(0, 48)
}

export function isLinkSecret(secret: string): boolean {
  return /^[A-Za-z0-9_-]{30,64}$/.test(secret)
}

const returnKey = (returnId: string) => `r${returnId.replace(/[^A-Za-z0-9_-]/g, '')}`

export class ReturnDesk {
  constructor(
    private readonly store: SharedStore,
    private readonly keys: KeyProvider,
    private readonly publicUrl: string,
    private readonly now: () => number = Date.now
  ) {}

  private async key(): Promise<Buffer> {
    const key = await this.keys.getKey(false)
    if (!key) throw new Error('Clé de chiffrement indisponible.')
    return key
  }

  // --- Réglages -------------------------------------------------------------------------------

  async saveSettings(sellerId: string, settings: ReturnSettings): Promise<void> {
    const enc = encrypt(await this.key(), JSON.stringify(settings), `retours:${sellerId}`)
    await this.store.put(`sellers/${sellerId}`, 'retours-reglages', { enc, receivedAt: new Date(this.now()).toISOString() } satisfies StoredSettings)
  }

  async loadSettings(sellerId: string): Promise<{ settings: ReturnSettings; receivedAt: string } | null> {
    const doc = await this.store.get<StoredSettings>(`sellers/${sellerId}`, 'retours-reglages')
    if (!doc) return null
    const parsed = returnSettingsSchema.safeParse(JSON.parse(decrypt(await this.key(), doc.enc, `retours:${sellerId}`)))
    return parsed.success ? { settings: parsed.data, receivedAt: doc.receivedAt } : null
  }

  // --- Bordereaux achetés --------------------------------------------------------------------

  async getRecord(sellerId: string, returnId: string): Promise<LabelRecord | null> {
    return this.store.get<LabelRecord>(`sellers/${sellerId}/retours`, returnKey(returnId))
  }

  async putRecord(sellerId: string, record: LabelRecord): Promise<LabelRecord> {
    const next = { ...record, updatedAt: new Date(this.now()).toISOString() }
    await this.store.put(`sellers/${sellerId}/retours`, returnKey(record.returnId), next, { ttlMs: RECORD_TTL_MS })
    return next
  }

  async deleteRecord(sellerId: string, returnId: string): Promise<void> {
    await this.store.delete(`sellers/${sellerId}/retours`, returnKey(returnId))
  }

  async listRecords(sellerId: string): Promise<LabelRecord[]> {
    return this.store.list<LabelRecord>(`sellers/${sellerId}/retours`, 200)
  }

  /** Verrou d'achat : un seul achat à la fois pour un même retour, même depuis deux conversations. */
  async lockPurchase(sellerId: string, returnId: string, holder: string): Promise<boolean> {
    return this.store.tryLock(`retour:${sellerId}:${returnKey(returnId)}`, holder, PURCHASE_LOCK_MS, sellerId)
  }

  async unlockPurchase(sellerId: string, returnId: string, holder: string): Promise<void> {
    await this.store.unlock(`retour:${sellerId}:${returnKey(returnId)}`, holder)
  }

  // --- PDF et liens -------------------------------------------------------------------------

  async savePdf(sellerId: string, returnId: string, pdf: Buffer): Promise<void> {
    const enc = encrypt(await this.key(), pdf.toString('base64'), `bordereau:${sellerId}:${returnId}`)
    await this.store.put(`sellers/${sellerId}/bordereaux`, returnKey(returnId), { enc }, { ttlMs: PDF_TTL_MS })
  }

  async loadPdf(sellerId: string, returnId: string): Promise<Buffer | null> {
    const doc = await this.store.get<{ enc: EncryptedFile }>(`sellers/${sellerId}/bordereaux`, returnKey(returnId))
    if (!doc) return null
    return Buffer.from(decrypt(await this.key(), doc.enc, `bordereau:${sellerId}:${returnId}`), 'base64')
  }

  /** Lien de téléchargement du PDF, valable 7 jours. */
  async createLink(sellerId: string, returnId: string): Promise<{ url: string; expiresAt: string }> {
    const secret = randomBytes(24).toString('base64url')
    await this.store.put(LINKS_SCOPE, hashSecret(secret), { sellerId, returnId } satisfies LinkDoc, { ttlMs: LINK_TTL_MS, owner: sellerId })
    return { url: `${this.publicUrl.replace(/\/+$/, '')}/perso/bordereau/${secret}`, expiresAt: new Date(this.now() + LINK_TTL_MS).toISOString() }
  }

  async openLink(secret: string): Promise<{ pdf: Buffer; returnId: string; orderId: string | null } | null> {
    if (!isLinkSecret(secret)) return null
    const link = await this.store.get<LinkDoc>(LINKS_SCOPE, hashSecret(secret))
    if (!link) return null
    const pdf = await this.loadPdf(link.sellerId, link.returnId)
    if (!pdf) return null
    const record = await this.getRecord(link.sellerId, link.returnId)
    return { pdf, returnId: link.returnId, orderId: record?.orderId ?? null }
  }
}
