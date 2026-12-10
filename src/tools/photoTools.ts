/** Outils du connecteur en ligne pour recevoir des photos en lot (lien d'envoi) et les consulter. */
import { z } from 'zod'
import { UserInputError } from '../errors.js'
import type { Deps } from '../listings/deps.js'
import { LOT_UPLOAD_MS, MAX_PAGE, MAX_PHOTO_BYTES, MAX_PHOTOS_PER_LOT, MAX_THUMB_BYTES, type PhotoLots } from '../remote/photoLots.js'
import { ToolResultWithImages, type ToolRegistrar } from './registrar.js'

function lots(deps: Deps): PhotoLots {
  if (!deps.photoLots) throw new UserInputError("L'envoi de photos par lien n'existe que dans le connecteur en ligne.")
  return deps.photoLots
}

export function registerPhotoTools(r: ToolRegistrar): void {
  r.tool(
    'envoyer_photos',
    {
      title: 'Envoyer des photos',
      description:
        `Crée un lien d'envoi de photos (valable ${LOT_UPLOAD_MS / 3_600_000} heures, ${MAX_PHOTOS_PER_LOT} photos au maximum). ` +
        "Sur ce lien, le vendeur choisit toutes ses photos d'un coup depuis son téléphone ou son ordinateur ; chacune est réduite, " +
        "puis déposée sur eBay. Renvoie le lien à donner au vendeur et l'identifiant du lot (consultable avec photos_recues). " +
        "Renvoie aussi l'adresse d'envoi direct (POST JSON) pour un envoi par programme.",
      inputSchema: {},
      readOnly: false,
      destructive: false
    },
    async (deps) => {
      const service = lots(deps)
      const created = await service.create(deps.ctx.sellerId)
      return {
        lot: created.lot,
        lien: service.link(created.secret),
        envoiOuvertJusqua: new Date(created.uploadUntil).toISOString(),
        maxPhotos: MAX_PHOTOS_PER_LOT,
        envoiDirect: {
          adresse: service.uploadUrl(),
          methode: 'POST',
          entetes: { 'Content-Type': 'application/json', 'X-Lot': created.secret },
          corps: {
            image: `photo JPEG, PNG ou WEBP en base64, ${MAX_PHOTO_BYTES / 1024 / 1024} Mo maximum (1600 px de côté conseillés)`,
            miniature: `facultatif : JPEG en base64, 320 px de côté, ${MAX_THUMB_BYTES / 1024} Ko maximum`,
            nom: 'facultatif : nom du fichier',
            prisLe: 'facultatif : date de prise de vue, en millisecondes depuis 1970'
          },
          reponse: '{ "total": nombre de photos reçues dans le lot }'
        }
      }
    }
  )

  r.tool(
    'photos_recues',
    {
      title: 'Photos reçues',
      description:
        "Photos reçues par un lien d'envoi, numérotées dans l'ordre de prise de vue : adresse eBay de chaque photo (utilisable telle " +
        "quelle dans les photos d'une annonce), nom du fichier, écart en secondes avec la photo précédente, et miniature de chaque " +
        `photo. Sans lot : le plus récent. ${MAX_PAGE / 2} photos par page (${MAX_PAGE} au maximum). Les lots sont effacés après 24 heures.`,
      inputSchema: {
        lot: z.string().optional().describe("Identifiant du lot renvoyé par envoyer_photos (sinon : le plus récent)"),
        debut: z.number().int().min(1).default(1).describe('Numéro de la première photo de la page'),
        limite: z.number().int().min(1).max(MAX_PAGE).default(MAX_PAGE / 2),
        miniatures: z.boolean().default(true).describe('false : liste sans les images')
      },
      readOnly: true
    },
    async (deps, args) => {
      const page = await lots(deps).read(deps.ctx.sellerId, args.lot, args.debut, args.limite, args.miniatures)
      const last = page.photos.at(-1)?.numero ?? 0
      const value = {
        lot: page.lot,
        total: page.total,
        envoiOuvertJusqua: new Date(page.envoiOuvertJusqua).toISOString(),
        page: { debut: page.photos[0]?.numero ?? null, fin: last || null, suivante: last && last < page.total ? last + 1 : null },
        photos: page.photos.map((p) => ({
          numero: p.numero,
          url: p.url,
          nom: p.nom,
          prisLe: p.prisLe === null ? null : new Date(p.prisLe).toISOString(),
          ecartSecondes: p.ecartSecondes
        }))
      }
      if (!page.miniatures.length) return value
      return new ToolResultWithImages(
        value,
        page.miniatures.map((m) => ({ label: `Photo ${m.numero}`, data: m.data, mimeType: m.mimeType }))
      )
    }
  )
}
