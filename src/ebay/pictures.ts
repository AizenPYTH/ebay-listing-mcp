/**
 * Photos : une URL déjà hébergée par eBay (i.ebayimg.com) est gardée telle quelle ; une URL https
 * externe ou un fichier local est envoyé sur eBay Picture Services (Media API : createImageFromFile /
 * createImageFromUrl ; l'ancien appel Trading UploadSiteHostedPictures a été retiré par eBay).
 * Pas de traitement d'image côté serveur : eBay redimensionne lui-même.
 */
import { readFile, stat } from 'node:fs/promises'
import { basename, extname, isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'
import { EbayApiError, UserInputError } from '../errors.js'
import type { EbayContext } from './context.js'
import { mediaRequest, type MediaResponse } from './http.js'

export const MAX_PICTURE_BYTES = 12 * 1024 * 1024
export const MAX_PICTURES = 24

export type PictureSource =
  | { kind: 'ebay'; url: string }
  | { kind: 'url'; url: string }
  | { kind: 'file'; path: string }

const EBAY_HOSTS = /^(i\.ebayimg\.com|i\.ebayimg\.sandbox\.ebay\.com|[a-z0-9-]+\.ebayimg\.com)$/i

/**
 * Fichiers locaux autorisés comme photos ? Oui pour le serveur local (le PC du vendeur), NON pour
 * le serveur en ligne : un chemin donnerait accès aux fichiers du serveur partagé.
 */
let localFilesAllowed = true

export function setLocalPicturesAllowed(allowed: boolean): void {
  localFilesAllowed = allowed
}

export function classifyPicture(input: string): PictureSource {
  const value = input.trim()
  if (!value) throw new UserInputError('Photo vide.')
  if (/^https:\/\//i.test(value)) {
    let url: URL
    try {
      url = new URL(value)
    } catch {
      throw new UserInputError(`URL de photo invalide : ${value}`)
    }
    return EBAY_HOSTS.test(url.hostname) ? { kind: 'ebay', url: value } : { kind: 'url', url: value }
  }
  if (/^http:\/\//i.test(value)) {
    throw new UserInputError(
      `Photo refusée (http non sécurisé) : ${value}. Utilise une URL https${localFilesAllowed ? ' ou un fichier local' : ''}.`
    )
  }
  if (!localFilesAllowed) {
    throw new UserInputError(`Photo refusée : ${value}. Ce serveur en ligne n'accepte que des URL https publiques.`)
  }
  const path = /^file:\/\//i.test(value) ? fileURLToPath(value) : value
  if (!isAbsolute(path)) {
    throw new UserInputError(`Chemin de photo non absolu : ${value}. Donne le chemin complet (ex. C:\\Photos\\objet.jpg).`)
  }
  return { kind: 'file', path }
}

const TYPES: Array<{ type: string; test: (b: Buffer) => boolean }> = [
  { type: 'image/jpeg', test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { type: 'image/png', test: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { type: 'image/gif', test: (b) => b.subarray(0, 4).toString('latin1') === 'GIF8' },
  { type: 'image/bmp', test: (b) => b.subarray(0, 2).toString('latin1') === 'BM' },
  {
    type: 'image/tiff',
    test: (b) => ['49492a00', '4d4d002a'].includes(b.subarray(0, 4).toString('hex'))
  },
  { type: 'image/webp', test: (b) => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP' },
  {
    type: 'image/heic',
    test: (b) => b.subarray(4, 8).toString('latin1') === 'ftyp' && /^(heic|heix|mif1|msf1|avif)$/.test(b.subarray(8, 12).toString('latin1'))
  }
]

export function detectImageType(data: Buffer): string | null {
  return TYPES.find((t) => t.test(data))?.type ?? null
}

/** Lit et contrôle un fichier image local (taille, type réel). */
export async function readLocalPicture(path: string): Promise<{ data: Buffer; type: string; size: number; mtimeMs: number }> {
  let info
  try {
    info = await stat(path)
  } catch {
    throw new UserInputError(`Photo introuvable : ${path}`)
  }
  if (!info.isFile()) throw new UserInputError(`Ce chemin n'est pas un fichier : ${path}`)
  if (info.size > MAX_PICTURE_BYTES) throw new UserInputError(`Photo trop lourde (12 Mo maximum) : ${path}`)
  if (info.size === 0) throw new UserInputError(`Photo vide : ${path}`)
  const data = await readFile(path)
  const type = detectImageType(data)
  if (!type) {
    throw new UserInputError(`Format de photo non reconnu (JPEG, PNG, GIF, BMP, TIFF, WEBP, HEIC acceptés) : ${path}`)
  }
  return { data, type, size: info.size, mtimeMs: info.mtimeMs }
}

function pictureName(raw: string): string {
  return raw.replace(/[^\p{L}\p{N} ._-]/gu, '').slice(0, 60) || 'photo'
}

/** URL i.ebayimg.com de l'image créée : dans la réponse, sinon lue via l'adresse renvoyée (getImage). */
async function imageUrlOf(ctx: EbayContext, res: MediaResponse): Promise<string> {
  let url = typeof res.data.imageUrl === 'string' ? res.data.imageUrl : null
  if (!url && res.location) {
    const id = /\/image\/([^/?#]+)/.exec(res.location)?.[1]
    if (id) {
      const image = await mediaRequest(ctx, 'GET', `/image/${encodeURIComponent(decodeURIComponent(id))}`)
      url = typeof image.data.imageUrl === 'string' ? image.data.imageUrl : null
    }
  }
  if (!url || !/^https:\/\//i.test(url)) throw new EbayApiError("eBay n'a pas renvoyé d'URL pour la photo envoyée.")
  return url
}

/** Envoie un fichier local sur eBay Picture Services et renvoie l'URL i.ebayimg.com. */
export async function uploadLocalPicture(ctx: EbayContext, path: string): Promise<string> {
  if (!localFilesAllowed) throw new UserInputError("Ce serveur en ligne n'accepte que des URL https publiques pour les photos.")
  const file = await readLocalPicture(path)
  return uploadPictureData(ctx, file.data, basename(path, extname(path)), file.type, extname(path) || '.jpg')
}

/** Envoie une image reçue en mémoire (lien d'envoi de photos) sur eBay Picture Services (createImageFromFile). */
export async function uploadPictureData(ctx: EbayContext, data: Buffer, rawName: string, contentType: string, extension = '.jpg'): Promise<string> {
  const res = await mediaRequest(ctx, 'POST', '/image/create_image_from_file', {
    file: { data, filename: `${pictureName(rawName)}${extension}`, contentType }
  })
  return imageUrlOf(ctx, res)
}

/** Demande à eBay de copier une image https externe sur ses serveurs (createImageFromUrl). */
export async function uploadExternalPicture(ctx: EbayContext, url: string): Promise<string> {
  const res = await mediaRequest(ctx, 'POST', '/image/create_image_from_url', { json: { imageUrl: url } })
  return imageUrlOf(ctx, res)
}

/** Nombre d'envois nécessaires (pour l'estimation des appels). */
export function countUploads(pictures: string[]): number {
  return pictures.filter((p) => classifyPicture(p).kind !== 'ebay').length
}
