/** Outils du connecteur en ligne pour recevoir des photos en lot (lien d'envoi) et les consulter. */
import { z } from 'zod'
import { UserInputError } from '../errors.js'
import type { Deps } from '../listings/deps.js'
import {
  LOT_UPLOAD_MS,
  MAX_OBJET_LENGTH,
  MAX_OBJETS,
  MAX_PAGE,
  MAX_PHOTO_BYTES,
  MAX_PHOTOS_PER_LOT,
  MAX_THUMB_BYTES,
  type PhotoLots
} from '../remote/photoLots.js'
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
        "Avec une liste d'objets, la page affiche chaque objet avec son propre bouton d'ajout de photos : le vendeur range lui-même " +
        "ses photos (1 à plusieurs par objet, la première est la photo principale) et peut en retirer. Sans liste, il choisit toutes " +
        "ses photos d'un coup, en vrac. Chaque photo est réduite, puis déposée sur eBay. Renvoie le lien à donner au vendeur et " +
        "l'identifiant du lot (consultable avec photos_recues). " +
        "Le lien s'ouvre sur ordinateur ou sur téléphone ; sur ordinateur, la page affiche aussi un QR code à scanner avec le " +
        "téléphone pour y ouvrir la même page. Renvoie aussi l'adresse d'envoi direct (POST JSON) pour un envoi par programme.",
      inputSchema: {
        objets: z
          .array(z.string().min(1).max(MAX_OBJET_LENGTH))
          .max(MAX_OBJETS)
          .optional()
          .describe(`Noms courts des objets à photographier, dans l'ordre (${MAX_OBJETS} au maximum) ; absent : photos en vrac`)
      },
      readOnly: false,
      destructive: false
    },
    async (deps, args) => {
      const service = lots(deps)
      const created = await service.create(deps.ctx.sellerId, args.objets ?? [])
      return {
        lot: created.lot,
        lien: service.link(created.secret),
        objets: args.objets?.length ?? 0,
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
            prisLe: 'facultatif : date de prise de vue, en millisecondes depuis 1970',
            objet: "facultatif : numéro de l'objet (1 = premier de la liste)",
            rang: "facultatif : ordre de la photo pour son objet (la plus petite valeur = photo principale)"
          },
          reponse: '{ "total": nombre de photos reçues dans le lot, "id": identifiant de la photo }'
        }
      }
    }
  )

  r.tool(
    'photos_recues',
    {
      title: 'Photos reçues',
      description:
        "Photos reçues par un lien d'envoi : adresse eBay de chaque photo (utilisable telle quelle dans les photos d'une annonce), " +
        "nom du fichier, et miniature de chaque photo. Avec une liste d'objets : photos rangées par objet par le vendeur, dans " +
        "l'ordre choisi (la première est la photo principale), plus les photos non classées. Sans liste : photos numérotées dans " +
        "l'ordre de prise de vue, avec l'écart en secondes avec la photo précédente. Miniature de chaque " +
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
      const names = new Map(page.objets.map((o) => [o.numero, o.nom]))
      const value = {
        lot: page.lot,
        total: page.total,
        ...(page.objets.length
          ? {
              objets: page.objets.map((o) => ({ numero: o.numero, nom: o.nom, photos: o.photos })),
              objetsSansPhoto: page.objets.filter((o) => o.photos.length === 0).map((o) => o.numero),
              nonClassees: page.nonClassees
            }
          : {}),
        envoiOuvertJusqua: new Date(page.envoiOuvertJusqua).toISOString(),
        page: { debut: page.photos[0]?.numero ?? null, fin: last || null, suivante: last && last < page.total ? last + 1 : null },
        photos: page.photos.map((p) => ({
          numero: p.numero,
          ...(page.objets.length ? { objet: p.objet ?? null } : {}),
          url: p.url,
          nom: p.nom,
          prisLe: p.prisLe === null ? null : new Date(p.prisLe).toISOString(),
          ecartSecondes: p.ecartSecondes
        }))
      }
      if (!page.miniatures.length) return value
      return new ToolResultWithImages(
        value,
        page.miniatures.map((m) => {
          const objet = page.photos.find((p) => p.numero === m.numero)?.objet
          const label = objet ? `Photo ${m.numero} — objet ${objet} : ${names.get(objet) ?? ''}` : `Photo ${m.numero}`
          return { label, data: m.data, mimeType: m.mimeType }
        })
      )
    }
  )
}
