/**
 * Outils « retours » du connecteur privé : retours_a_traiter, creer_bordereau_retour, suivi_retour.
 *
 * Les réglages (clés Boxtal, adresse, point relais, colis) sont ceux d'EBAY MANAGER, envoyés par son
 * bouton « Envoyer au connecteur Claude ». L'achat d'un bordereau est facturé : il se fait en deux
 * temps (aperçu + jeton, puis confirm: true), une seule fois par retour, jamais rejoué automatiquement.
 */
import { randomBytes } from 'node:crypto'
import { z } from 'zod'
import { EbayApiError, UserInputError, errorMessage } from '../errors.js'
import {
  getOrdersByIds,
  legacyItemTransactionId,
  matchOrder,
  orderCandidates,
  searchOpenReturns,
  type OrderSummary,
  type ReturnRequest
} from '../ebay/returns.js'
import type { Deps } from '../listings/deps.js'
import { BoxtalClient, BoxtalError } from '../returns/boxtal.js'
import type { LabelRecord, ReturnDesk } from '../returns/desk.js'
import { boxtalEnvironment, missingSettings, type ReturnSettings } from '../returns/settings.js'
import { buildReturnShipment } from '../returns/shipment.js'
import type { ToolRegistrar } from './registrar.js'

const TOOL_LABEL = 'creer_bordereau_retour'

export const NO_SETTINGS_MESSAGE =
  "Réglages retours pas encore reçus : dans EBAY MANAGER, Paramètres → Retours, clique « Envoyer au connecteur Claude » (une seule fois, et après chaque changement de ces réglages)."

export const RECONNECT_RETURNS_MESSAGE =
  "eBay refuse à ce connecteur la lecture des retours ou des commandes : reconnecte-le une fois (Claude → Paramètres → Connecteurs → ce connecteur → Déconnecter, puis Se connecter) pour accepter l'accès aux commandes."

const REASONS: Record<string, string> = {
  ARRIVED_DAMAGED: 'arrivé endommagé',
  DEFECTIVE_ITEM: 'article défectueux',
  NOT_AS_DESCRIBED: "non conforme à l'annonce",
  DIFFERENT_FROM_LISTING: "non conforme à l'annonce",
  NO_LONGER_NEED_ITEM: "n'en a plus besoin",
  NO_LONGER_NEEDED: "n'en a plus besoin",
  ORDERED_ACCIDENTALLY: 'commandé par erreur',
  ORDERED_WRONG_ITEM: 'mauvais article commandé',
  ORDERED_DIFFERENT_ITEM: 'mauvais article commandé',
  WRONG_SIZE: 'mauvaise taille',
  MISSING_PARTS: 'pièces ou accessoires manquants',
  FOUND_BETTER_PRICE: 'trouvé moins cher',
  ARRIVED_LATE: 'arrivé en retard',
  WRONG_ITEM: 'mauvais article reçu',
  FAKE_OR_COUNTERFEIT: 'contrefaçon (selon l’acheteur)',
  OTHER: 'autre'
}

const returnIdSchema = z.string().trim().regex(/^\d{5,25}$/, 'numéro de retour eBay attendu (donné par retours_a_traiter)')

function requireDesk(deps: Deps): ReturnDesk {
  if (!deps.returns) throw new UserInputError('Retours indisponibles sur ce serveur.')
  return deps.returns
}

async function requireSettings(deps: Deps, desk: ReturnDesk): Promise<ReturnSettings> {
  const loaded = await desk.loadSettings(deps.ctx.sellerId)
  if (!loaded) throw new UserInputError(NO_SETTINGS_MESSAGE)
  return loaded.settings
}

/** Accès eBay refusé (autorisation « commandes » absente du jeton) → message de reconnexion. */
async function ebayCall<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (err) {
    if (err instanceof EbayApiError && (err.status === 401 || err.status === 403)) throw new UserInputError(`${RECONNECT_RETURNS_MESSAGE} (${err.message})`)
    throw err
  }
}

function reasonLabel(code: string | null): string | null {
  if (!code) return null
  return REASONS[code.toUpperCase()] ?? code
}

async function findReturn(deps: Deps, returnId: string): Promise<ReturnRequest> {
  const { returns } = await ebayCall(() => searchOpenReturns(deps.ctx, 200))
  const found = returns.find((r) => r.returnId === returnId)
  if (!found) throw new UserInputError(`Retour ${returnId} introuvable parmi tes retours eBay ouverts (déjà clos ?). Vérifie avec retours_a_traiter.`)
  return found
}

async function findOrder(deps: Deps, request: ReturnRequest): Promise<OrderSummary> {
  let order = matchOrder(await ebayCall(() => getOrdersByIds(deps.ctx, orderCandidates(request))), request)
  const legacy = legacyItemTransactionId(request)
  if (!order && legacy) {
    // Format ancien, essayé à part : un identifiant refusé ne doit pas faire échouer la recherche principale.
    order = matchOrder(await getOrdersByIds(deps.ctx, [legacy]).catch(() => []), request)
  }
  if (!order) throw new UserInputError(`Commande du retour ${request.returnId} introuvable chez eBay (commande ${request.orderId ?? '?'}).`)
  return order
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Récupère étiquette et suivi d'un bordereau déjà acheté (lecture seule, rejouable sans frais).
 * Boxtal génère les documents après coup : quelques essais espacés juste après l'achat.
 */
async function collectDocuments(deps: Deps, desk: ReturnDesk, client: BoxtalClient, record: LabelRecord, attempts: number): Promise<LabelRecord> {
  if (!record.shippingOrderId) return record
  let hasPdf = record.hasPdf
  let tracking = { trackingNumber: record.trackingNumber, trackingUrl: record.trackingUrl, status: record.trackingStatus }
  let lastError: string | null = null
  for (let attempt = 0; attempt < Math.max(1, attempts); attempt += 1) {
    if (attempt > 0) await sleep(2500)
    try {
      if (!hasPdf) {
        const doc = await client.label(record.shippingOrderId)
        if (doc) {
          await desk.savePdf(deps.ctx.sellerId, record.returnId, await client.download(doc.url))
          hasPdf = true
        }
      }
      const fresh = await client.tracking(record.shippingOrderId)
      tracking = {
        trackingNumber: fresh.trackingNumber ?? tracking.trackingNumber,
        trackingUrl: fresh.trackingUrl ?? tracking.trackingUrl,
        status: fresh.status ?? tracking.status
      }
      lastError = null
    } catch (err) {
      lastError = errorMessage(err)
    }
    if (hasPdf && tracking.trackingNumber) break
  }
  return desk.putRecord(deps.ctx.sellerId, {
    ...record,
    hasPdf,
    trackingNumber: tracking.trackingNumber,
    trackingUrl: tracking.trackingUrl,
    trackingStatus: tracking.status,
    error: hasPdf ? null : (lastError ?? 'Boxtal n’a pas encore généré le bordereau.')
  })
}

async function labelView(deps: Deps, desk: ReturnDesk, record: LabelRecord, etape: string): Promise<Record<string, unknown>> {
  const link = record.hasPdf ? await desk.createLink(deps.ctx.sellerId, record.returnId) : null
  return {
    etape,
    returnId: record.returnId,
    commande: record.orderId,
    numeroSuivi: record.trackingNumber ?? 'pas encore attribué : rappelle suivi_retour dans une minute (rien ne sera racheté)',
    lienSuivi: record.trackingUrl,
    statutColis: record.trackingStatus,
    ...(record.price != null ? { prixHT: `${record.price.toFixed(2)} €` } : {}),
    bordereau: link
      ? { lienPdf: link.url, valableJusquau: link.expiresAt }
      : 'pas encore généré par Boxtal : rappelle suivi_retour dans une minute (rien ne sera racheté)',
    ...(record.environment === 'test' ? { attention: 'Boxtal en mode TEST (bac à sable) : ce bordereau n’est pas valable pour un vrai envoi.' } : {}),
    ...(record.error && !record.hasPdf ? { detail: record.error } : {}),
    conseil:
      "Donne à l'utilisateur le numéro de suivi et le lien du PDF tels quels. L'acheteur doit imprimer le bordereau et déposer le colis " +
      "dans un point relais Chronopost : le vendeur le lui transmet depuis la demande de retour sur eBay."
  }
}

function recordSummary(record: LabelRecord) {
  return {
    statut: record.status === 'achete' ? 'bordereau créé' : record.status === 'achat_en_cours' ? 'achat en cours' : 'achat incertain (à vérifier sur boxtal.com)',
    numeroSuivi: record.trackingNumber,
    statutColis: record.trackingStatus,
    creeLe: record.createdAt
  }
}

/** Un achat précédent sans issue connue : on ne rachète jamais sans vérification explicite. */
function blockedByPrevious(record: LabelRecord, now: number): string | null {
  if (record.status === 'achete') return null
  if (record.status === 'achat_en_cours' && now - Date.parse(record.updatedAt) < 6 * 60_000) {
    return 'Un achat de bordereau est déjà en cours pour ce retour : attends une minute puis utilise suivi_retour.'
  }
  return (
    "Un achat précédent pour ce retour n'a pas pu être confirmé : le bordereau a peut-être été acheté. Vérifie sur boxtal.com (tes envois) " +
    "avant tout. S'il n'y a aucun bordereau pour ce retour, rappelle creer_bordereau_retour avec nouvelAchat: true." +
    (record.error ? ` Détail : ${record.error}` : '')
  )
}

export function registerReturnTools(r: ToolRegistrar): void {
  r.tool(
    'retours_a_traiter',
    {
      title: 'Retours à traiter',
      description:
        "Demandes de retour eBay ouvertes (vendeur) : numéro de retour, commande, article, acheteur, motif, commentaire, date limite " +
        "de réponse, et bordereau déjà créé s'il y en a un. Indique aussi si les réglages retours d'EBAY MANAGER ont été reçus.",
      inputSchema: { nombre: z.number().int().min(1).max(50).default(20).describe('Nombre maximal de retours renvoyés') },
      readOnly: true
    },
    async (deps, args) => {
      const desk = requireDesk(deps)
      const sellerId = deps.ctx.sellerId
      const [{ returns, complete }, loaded, records] = await Promise.all([
        ebayCall(() => searchOpenReturns(deps.ctx, 200)),
        desk.loadSettings(sellerId),
        desk.listRecords(sellerId)
      ])
      const shown = returns.slice(0, args.nombre)
      // Titre et commande : la recherche Post-Order ne donne pas toujours le titre de l'article.
      let orders: OrderSummary[] = []
      let ordersNote: string | null = null
      if (shown.length) {
        try {
          orders = await ebayCall(() => getOrdersByIds(deps.ctx, shown.flatMap(orderCandidates)))
        } catch (err) {
          ordersNote = errorMessage(err)
        }
      }
      const byReturn = new Map(records.map((rec) => [rec.returnId, rec]))
      return {
        retoursOuverts: returns.length,
        ...(complete ? {} : { note: 'Liste partielle : eBay a renvoyé plus de 200 retours ouverts.' }),
        retours: shown.map((ret) => {
          const order = matchOrder(orders, ret)
          const rec = byReturn.get(ret.returnId)
          return {
            returnId: ret.returnId,
            commande: order?.legacyOrderId ?? order?.orderId ?? ret.orderId,
            article: ret.title ?? order?.lines.map((l) => l.title).join(' + ') ?? null,
            acheteur: ret.buyer ?? order?.buyer ?? null,
            villeAcheteur: order?.shipTo ? [order.shipTo.postalCode, order.shipTo.city].filter(Boolean).join(' ') || null : null,
            motif: reasonLabel(ret.reason),
            commentaire: ret.comments,
            etat: ret.state,
            statut: ret.status,
            ouvertLe: ret.createdAt,
            repondreAvant: ret.respondBy,
            bordereau: rec ? recordSummary(rec) : null
          }
        }),
        ...(ordersNote ? { commandes: `Commandes non lues : ${ordersNote}` } : {}),
        reglagesRetour: loaded
          ? {
              recusLe: loaded.receivedAt,
              boxtal: boxtalEnvironment(loaded.settings) === 'production' ? 'production' : 'TEST (bac à sable, bordereaux non valables)',
              pointRelaisRetrait: loaded.settings.pickupPoint.label || loaded.settings.pickupPoint.code || null,
              manquants: missingSettings(loaded.settings)
            }
          : NO_SETTINGS_MESSAGE,
        conseil: returns.length
          ? 'Pour créer un bordereau : creer_bordereau_retour avec le returnId (aperçu d’abord, achat seulement après accord explicite).'
          : 'Aucun retour ouvert.'
      }
    }
  )

  r.tool(
    TOOL_LABEL,
    {
      title: 'Créer un bordereau de retour',
      description:
        "Achète un bordereau de retour Boxtal (Chrono Shop2Shop : l'acheteur dépose en point relais, le vendeur retire à son point relais) " +
        "avec les réglages d'EBAY MANAGER. PAYANT : en deux temps. Sans confirm, renvoie l'aperçu (article, ville de l'acheteur, poids, " +
        "point relais de retrait) et un jetonConfirmation ; après l'accord explicite de l'utilisateur, rappeler avec les mêmes arguments + " +
        "confirm: true et le jeton. Renvoie alors le numéro de suivi et un lien vers le PDF. Un seul bordereau par retour : un second appel " +
        'renvoie celui déjà créé.',
      inputSchema: {
        returnId: returnIdSchema,
        poidsKg: z.number().positive().max(30).optional().describe("Poids du colis en kg (par défaut celui des réglages d'EBAY MANAGER)"),
        nouvelAchat: z
          .boolean()
          .optional()
          .describe("true UNIQUEMENT si un achat précédent est resté incertain et que l'utilisateur a vérifié sur boxtal.com qu'aucun bordereau n'existe"),
        confirm: z.boolean().optional().describe("true pour acheter (après l'aperçu et l'accord explicite de l'utilisateur), avec jetonConfirmation"),
        jetonConfirmation: z.string().optional().describe("Jeton renvoyé par l'aperçu (valable 10 minutes, usage unique)")
      }
    },
    async (deps, args) => {
      const desk = requireDesk(deps)
      const sellerId = deps.ctx.sellerId
      const settings = await requireSettings(deps, desk)
      const environment = boxtalEnvironment(settings)
      const previous = await desk.getRecord(sellerId, args.returnId)
      if (previous?.status === 'achete') return labelView(deps, desk, previous, 'deja_cree')
      if (previous && !args.nouvelAchat) {
        const blocked = blockedByPrevious(previous, deps.now())
        if (blocked) throw new UserInputError(blocked)
      }

      const request = await findReturn(deps, args.returnId)
      const order = await findOrder(deps, request)
      const draft = buildReturnShipment(order, settings, { weightKg: args.poidsKg, now: deps.now() })
      if (draft.blocking) throw new UserInputError(`Bordereau impossible pour l'instant : ${draft.missing.join(' ; ')}.`)
      const frozen = {
        orderId: order.orderId,
        weightKg: draft.input.parcel.weightKg,
        pickupPointCode: draft.input.pickupPointCode,
        serviceCode: draft.input.serviceCode,
        buyerPostalCode: draft.input.from.postalCode,
        environment
      }

      if (!args.confirm) {
        const { token, expiresAt } = await deps.confirmations.issue(TOOL_LABEL, args, frozen)
        const p = draft.input.parcel
        return {
          etape: 'apercu',
          retour: { returnId: request.returnId, motif: reasonLabel(request.reason), commentaire: request.comments },
          commande: order.legacyOrderId ?? order.orderId,
          article: draft.input.contentDescription,
          depart: {
            acheteur: draft.input.from.fullName,
            ville: `${draft.input.from.postalCode} ${draft.input.from.city}`,
            depot: "l'acheteur dépose le colis dans le point relais Chronopost de son choix"
          },
          arrivee: {
            pointRelaisRetrait: settings.pickupPoint.label || settings.pickupPoint.code,
            destinataire: "toi (adresse des réglages d'EBAY MANAGER)"
          },
          colis: { poidsKg: p.weightKg, dimensionsCm: `${p.lengthCm} × ${p.widthCm} × ${p.heightCm}`, valeurDeclaree: `${p.valueEur.toFixed(2)} €` },
          transporteur: draft.input.serviceCode,
          boxtal:
            environment === 'production'
              ? 'production : bordereau facturé sur ton compte Boxtal'
              : 'TEST (bac à sable) : aucun vrai bordereau, rien de facturé',
          prix: "connu après l'achat (l'API Boxtal V3 ne donne pas de devis)",
          ...(draft.missing.length ? { aSavoir: draft.missing } : {}),
          jetonConfirmation: token,
          expireLe: expiresAt,
          prochaineEtape:
            "Montre cet aperçu à l'utilisateur. S'il valide l'achat, rappelle creer_bordereau_retour avec EXACTEMENT les mêmes arguments, plus confirm: true et jetonConfirmation."
        }
      }

      const atPreview = await deps.confirmations.consume<typeof frozen>(TOOL_LABEL, args, args.jetonConfirmation)
      // Comparaison champ par champ : la base (jsonb) ne garde pas l'ordre des clés.
      const changed = (Object.keys(frozen) as Array<keyof typeof frozen>).some((k) => atPreview?.[k] !== frozen[k])
      if (changed) {
        throw new UserInputError("Les informations ont changé depuis l'aperçu (réglages ou commande) : refais l'aperçu avant d'acheter. Rien n'a été acheté.")
      }

      const holder = randomBytes(8).toString('hex')
      if (!(await desk.lockPurchase(sellerId, args.returnId, holder))) {
        throw new UserInputError('Un achat de bordereau est déjà en cours pour ce retour : attends une minute puis utilise suivi_retour.')
      }
      try {
        const again = await desk.getRecord(sellerId, args.returnId)
        if (again?.status === 'achete') return labelView(deps, desk, again, 'deja_cree')
        if (again && !args.nouvelAchat) {
          const blocked = blockedByPrevious(again, deps.now())
          if (blocked) throw new UserInputError(blocked)
        }
        const stamp = new Date(deps.now()).toISOString()
        let record = await desk.putRecord(sellerId, {
          returnId: args.returnId,
          orderId: order.legacyOrderId ?? order.orderId,
          status: 'achat_en_cours',
          shippingOrderId: null,
          price: null,
          trackingNumber: null,
          trackingUrl: null,
          trackingStatus: null,
          hasPdf: false,
          environment,
          error: null,
          createdAt: stamp,
          updatedAt: stamp
        })
        const client = new BoxtalClient(settings.boxtal, deps.ctx.fetch, deps.now)
        let created
        try {
          created = await client.createShippingOrder(draft.input)
        } catch (err) {
          // Refus net de Boxtal (4xx) : rien n'est acheté. Sinon (panne, délai) : issue inconnue, on ne rejoue pas.
          if (err instanceof BoxtalError && err.status >= 400 && err.status < 500 && err.status !== 408) {
            await desk.deleteRecord(sellerId, args.returnId)
            throw new UserInputError(`Boxtal a refusé le bordereau, rien n'a été acheté : ${err.message}`)
          }
          await desk.putRecord(sellerId, { ...record, status: 'incertain', error: errorMessage(err) })
          throw new UserInputError(
            `Réponse de Boxtal incertaine : le bordereau a peut-être été acheté. Vérifie sur boxtal.com (tes envois) avant toute nouvelle tentative. Détail : ${errorMessage(err)}`
          )
        }
        if (!created.shippingOrderId) {
          await desk.putRecord(sellerId, { ...record, status: 'incertain', price: created.price, error: "Boxtal n'a pas renvoyé de numéro d'expédition." })
          throw new UserInputError("Boxtal a répondu sans numéro d'expédition : le bordereau a peut-être été acheté. Vérifie sur boxtal.com (tes envois).")
        }
        record = await desk.putRecord(sellerId, { ...record, status: 'achete', shippingOrderId: created.shippingOrderId, price: created.price })
        record = await collectDocuments(deps, desk, client, record, 4)
        return labelView(deps, desk, record, 'achete')
      } finally {
        await desk.unlockPurchase(sellerId, args.returnId, holder).catch(() => undefined)
      }
    }
  )

  r.tool(
    'suivi_retour',
    {
      title: 'Suivi d’un retour',
      description:
        "Suivi d'un bordereau de retour déjà créé : numéro de suivi, état du colis, nouveau lien vers le PDF (le récupère chez Boxtal s'il " +
        "n'était pas encore prêt). N'achète jamais rien. Sans returnId : tous les bordereaux créés par ce connecteur.",
      inputSchema: { returnId: returnIdSchema.optional() },
      readOnly: true
    },
    async (deps, args) => {
      const desk = requireDesk(deps)
      const sellerId = deps.ctx.sellerId
      if (!args.returnId) {
        const records = (await desk.listRecords(sellerId)).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 20)
        return {
          bordereaux: records.map((rec) => ({ returnId: rec.returnId, commande: rec.orderId, ...recordSummary(rec) })),
          conseil: records.length ? 'Détail et lien du PDF : suivi_retour avec le returnId.' : 'Aucun bordereau créé avec Claude pour l’instant.'
        }
      }
      const record = await desk.getRecord(sellerId, args.returnId)
      if (!record) throw new UserInputError(`Aucun bordereau créé avec Claude pour le retour ${args.returnId}.`)
      if (record.status !== 'achete') {
        const blocked = blockedByPrevious(record, deps.now())
        return { returnId: record.returnId, ...recordSummary(record), detail: blocked }
      }
      const settings = await requireSettings(deps, desk)
      const client = new BoxtalClient(settings.boxtal, deps.ctx.fetch, deps.now)
      const updated = await collectDocuments(deps, desk, client, record, 1)
      return labelView(deps, desk, updated, 'suivi')
    }
  )
}
