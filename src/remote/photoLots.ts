/**
 * Lots de photos (connecteur en ligne) : le vendeur reçoit un lien, choisit toutes ses photos d'un
 * coup, et chaque photo part aussitôt sur eBay Picture Services. ListingFlow ne garde que :
 *  - l'adresse eBay de chaque photo, son nom de fichier et sa date de prise de vue ;
 *  - une miniature (320 px), pour que Claude puisse voir les photos et les répartir entre les annonces.
 * Tout est effacé après 24 heures. Le lien n'accepte de nouvelles photos que pendant 3 heures.
 *
 * Le secret du lien n'est jamais stocké en clair (seulement son empreinte) et voyage dans le
 * fragment de l'adresse (`/photos#secret`), qui n'est pas envoyé au serveur ni écrit dans les journaux.
 */
import { createHash, randomBytes } from 'node:crypto'
import type { EbayContext } from '../ebay/context.js'
import { detectImageType, uploadPictureData } from '../ebay/pictures.js'
import { UserInputError } from '../errors.js'
import type { SharedStore } from '../storage/docStore.js'

export const LOT_UPLOAD_MS = 3 * 3_600_000
export const LOT_RETENTION_MS = 24 * 3_600_000
export const MAX_PHOTOS_PER_LOT = 100
export const MAX_PHOTO_BYTES = 3 * 1024 * 1024
export const MAX_THUMB_BYTES = 150 * 1024
export const MAX_PAGE = 40

const PHOTO_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif'])
const THUMB_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp'])
const LINKS_SCOPE = 'photo-links'
const SECRET_RE = /^[A-Za-z0-9_-]{32,64}$/
const LOT_RE = /^l[a-z0-9]{8,30}$/

/** Lien expiré, inconnu ou plein : la page affiche le message tel quel. */
export class LotUnavailableError extends UserInputError {}

export interface LotPhoto {
  id: string
  url: string
  nom: string
  prisLe: number | null
  recuLe: number
  miniature: boolean
}

interface LotDoc {
  lotId: string
  createdAt: number
  uploadUntil: number
  photos: LotPhoto[]
}

interface LinkDoc {
  sellerId: string
  lotId: string
}

export interface NewLot {
  lot: string
  secret: string
  uploadUntil: number
}

export interface ReceivedPhoto {
  image: Buffer
  miniature?: Buffer
  nom?: string
  prisLe?: number | null
}

export interface LotPage {
  lot: string
  total: number
  envoiOuvertJusqua: number
  photos: Array<LotPhoto & { numero: number; ecartSecondes: number | null }>
  miniatures: Array<{ numero: number; data: string; mimeType: string }>
}

type Uploader = (ctx: EbayContext, data: Buffer, name: string, type: string, extension: string) => Promise<string>

const EXTENSIONS: Record<string, string> = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif' }

function hashSecret(secret: string): string {
  return createHash('sha256').update(secret).digest('hex').slice(0, 48)
}

function lotScope(sellerId: string): string {
  return `sellers/${sellerId}/lots`
}

function thumbScope(sellerId: string, lotId: string): string {
  return `sellers/${sellerId}/lots/${lotId}`
}

export function isLotSecret(value: string): boolean {
  return SECRET_RE.test(value)
}

export class PhotoLots {
  constructor(
    private readonly store: SharedStore,
    private readonly publicUrl: string,
    private readonly now: () => number = Date.now,
    private readonly upload: Uploader = uploadPictureData
  ) {}

  /** Adresse de la page d'envoi (le secret est dans le fragment, jamais envoyé au serveur par le navigateur). */
  link(secret: string): string {
    return `${this.publicUrl.replace(/\/+$/, '')}/photos#${secret}`
  }

  uploadUrl(): string {
    return `${this.publicUrl.replace(/\/+$/, '')}/photos/envoi`
  }

  async create(sellerId: string): Promise<NewLot> {
    const now = this.now()
    const lotId = `l${now.toString(36)}${randomBytes(4).toString('hex')}`
    const secret = randomBytes(24).toString('base64url')
    const doc: LotDoc = { lotId, createdAt: now, uploadUntil: now + LOT_UPLOAD_MS, photos: [] }
    await this.store.put(lotScope(sellerId), lotId, doc, { ttlMs: LOT_RETENTION_MS })
    await this.store.put(LINKS_SCOPE, hashSecret(secret), { sellerId, lotId } satisfies LinkDoc, { ttlMs: LOT_UPLOAD_MS, owner: sellerId })
    return { lot: lotId, secret, uploadUntil: doc.uploadUntil }
  }

  /** Vendeur et lot d'un lien d'envoi encore ouvert. */
  async resolve(secret: string): Promise<LinkDoc> {
    if (!isLotSecret(secret)) throw new LotUnavailableError('Lien incomplet : rouvre le lien donné par Claude.')
    const link = await this.store.get<LinkDoc>(LINKS_SCOPE, hashSecret(secret))
    if (!link) throw new LotUnavailableError('Ce lien a expiré (3 heures) ou n’existe pas : demande un nouveau lien à Claude.')
    return link
  }

  /** Reçoit une photo : contrôle, envoi sur eBay, miniature gardée 24 heures. */
  async receive(secret: string, photo: ReceivedPhoto, getContext: (sellerId: string) => Promise<EbayContext>): Promise<{ total: number }> {
    const { sellerId, lotId } = await this.resolve(secret)
    const lot = await this.store.get<LotDoc>(lotScope(sellerId), lotId)
    if (!lot || this.now() > lot.uploadUntil) throw new LotUnavailableError('Ce lien a expiré : demande un nouveau lien à Claude.')
    if (lot.photos.length >= MAX_PHOTOS_PER_LOT) throw new LotUnavailableError(`${MAX_PHOTOS_PER_LOT} photos maximum par lien : demande un nouveau lien à Claude.`)

    if (photo.image.length === 0 || photo.image.length > MAX_PHOTO_BYTES) {
      throw new UserInputError(`Photo trop lourde (${MAX_PHOTO_BYTES / 1024 / 1024} Mo maximum après réduction).`)
    }
    const type = detectImageType(photo.image)
    if (!type || !PHOTO_TYPES.has(type)) throw new UserInputError('Format de photo non accepté (JPEG, PNG, WEBP ou GIF).')
    let thumb: Buffer | undefined
    let thumbType: string | null = null
    if (photo.miniature && photo.miniature.length > 0) {
      thumbType = detectImageType(photo.miniature)
      if (photo.miniature.length > MAX_THUMB_BYTES || !thumbType || !THUMB_TYPES.has(thumbType)) {
        throw new UserInputError('Miniature invalide (JPEG, PNG ou WEBP, 150 Ko maximum).')
      }
      thumb = photo.miniature
    }

    const nom = [...(photo.nom ?? '')].filter((c) => c >= ' ' && c !== '\u007f').join('').trim().slice(0, 120) || 'photo'
    const ctx = await getContext(sellerId)
    const url = await this.upload(ctx, photo.image, nom.replace(/\.[A-Za-z0-9]{2,5}$/, ''), type, EXTENSIONS[type] ?? '.jpg')

    const id = randomBytes(6).toString('hex')
    const ttlMs = Math.max(60_000, lot.createdAt + LOT_RETENTION_MS - this.now())
    if (thumb && thumbType) {
      await this.store.put(thumbScope(sellerId, lotId), id, { mimeType: thumbType, data: thumb.toString('base64') }, { ttlMs })
    }
    const entry: LotPhoto = { id, url, nom, prisLe: validDate(photo.prisLe, this.now()), recuLe: this.now(), miniature: Boolean(thumb) }
    const updated = await this.store.update<LotDoc>(
      lotScope(sellerId),
      lotId,
      (current) => ({ ...(current ?? lot), photos: [...(current ?? lot).photos, entry] }),
      { ttlMs }
    )
    return { total: updated.photos.length }
  }

  /** Photos d'un lot du vendeur, numérotées dans l'ordre de prise de vue, avec leurs miniatures. */
  async read(sellerId: string, lotId: string | undefined, start: number, limit: number, withThumbs: boolean): Promise<LotPage> {
    let id = lotId?.trim()
    if (id && !LOT_RE.test(id)) throw new UserInputError('Identifiant de lot invalide (il commence par « l »).')
    if (!id) {
      const recent = await this.store.list<LotDoc>(lotScope(sellerId), 1)
      id = recent[0]?.lotId
      if (!id) throw new UserInputError('Aucun lot de photos : crée d’abord un lien avec envoyer_photos.')
    }
    const lot = await this.store.get<LotDoc>(lotScope(sellerId), id)
    if (!lot) throw new UserInputError('Lot introuvable ou effacé (les lots sont gardés 24 heures).')

    const ordered = [...lot.photos].sort((a, b) => (a.prisLe ?? a.recuLe) - (b.prisLe ?? b.recuLe) || a.recuLe - b.recuLe)
    const numbered = ordered.map((p, i) => {
      const prev = ordered[i - 1]
      const gap = prev && p.prisLe !== null && prev.prisLe !== null ? Math.round((p.prisLe - prev.prisLe) / 1000) : null
      return { ...p, numero: i + 1, ecartSecondes: gap }
    })
    const from = Math.max(1, start)
    const page = numbered.slice(from - 1, from - 1 + Math.min(Math.max(1, limit), MAX_PAGE))

    const miniatures: LotPage['miniatures'] = []
    if (withThumbs) {
      for (const p of page) {
        if (!p.miniature) continue
        const t = await this.store.get<{ mimeType: string; data: string }>(thumbScope(sellerId, id), p.id)
        if (t) miniatures.push({ numero: p.numero, data: t.data, mimeType: t.mimeType })
      }
    }
    return { lot: id, total: numbered.length, envoiOuvertJusqua: lot.uploadUntil, photos: page, miniatures }
  }
}

function validDate(value: number | null | undefined, now: number): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  if (value < Date.UTC(2000, 0, 1) || value > now + 86_400_000) return null
  return Math.round(value)
}
