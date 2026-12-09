/**
 * Création d'annonces (toujours via l'Inventory API) : contrôles à l'aperçu, puis par paquets de
 * 25 : photos → articles → offres → vérification des frais d'insertion → publication.
 */
import { randomBytes } from 'node:crypto'
import { addCalls, type CallEstimate } from '../core/quota.js'
import { packetPacer, TIME_STOP_MESSAGE, type ItemResult, type OperationHandle } from '../core/operations.js'
import { EbayRateLimitError, errorMessage, UserInputError } from '../errors.js'
import { validateSpecifics, type SpecificsInput } from '../ebay/aspects.js'
import { getCategoryConditions, resolveCondition } from '../ebay/condition.js'
import { listingUrl } from '../ebay/context.js'
import {
  bulkCreateOffers,
  bulkGetInventoryItems,
  bulkPublishOffers,
  bulkPutInventoryItems,
  describeBulkErrors,
  getListingFees,
  getOffersBySku,
  INVENTORY_BULK_MAX,
  updateOffer,
  type InventoryItem,
  type Offer
} from '../ebay/inventory.js'
import { classifyPicture } from '../ebay/pictures.js'
import { getInventoryLocations } from '../ebay/policies.js'
import { getCategoryAspects } from '../ebay/taxonomy.js'
import type { Deps } from './deps.js'
import { htmlToText, sanitizeHtml } from './html.js'
import type { PolicyIds } from './model.js'
import { TITLE_MAX } from './modify.js'
import { PictureStore } from './pictureStore.js'

export interface NewListing {
  sku?: string
  title: string
  descriptionHtml: string
  categoryId: string
  condition: string | number
  conditionDescription?: string
  price: number
  quantity: number
  pictures: string[]
  specifics: SpecificsInput
  policies?: Partial<PolicyIds>
  locationKey?: string
  ean?: string
}

export interface PreparedListing {
  index: number
  sku: string
  generatedSku: boolean
  title: string
  descriptionHtml: string
  categoryId: string
  conditionId: string
  conditionEnum: string
  conditionDescription: string | null
  price: number
  quantity: number
  pictures: string[]
  specifics: Record<string, string[]>
  policies: PolicyIds
  locationKey: string
  ean: string | null
}

const SKU_RE = /^[A-Za-z0-9._\-/ ]{1,50}$/

export function generateSku(now: Date): string {
  const day = now.toISOString().slice(0, 10).replace(/-/g, '')
  return `MCP-${day}-${randomBytes(4).toString('hex').toUpperCase()}`
}

export interface CreationCheck {
  prepared: PreparedListing[]
  errors: Array<{ annonce: string; erreurs: string[] }>
  warnings: Array<{ annonce: string; avertissements: string[] }>
}

/**
 * Contrôle complet à l'aperçu (catégorie, état, caractéristiques, politiques, lieu, SKU).
 * `frozenSkus` : SKU générés lors de l'aperçu, réutilisés à l'exécution.
 */
export async function checkNewListings(deps: Deps, listings: NewListing[], frozenSkus?: string[]): Promise<CreationCheck> {
  const errors: CreationCheck['errors'] = []
  const warnings: CreationCheck['warnings'] = []
  const prepared: PreparedListing[] = []
  const defaults = deps.config.defaults
  let locations: Awaited<ReturnType<typeof getInventoryLocations>> | null = null
  const seenSkus = new Set<string>()

  for (const [i, l] of listings.entries()) {
    const label = l.sku?.trim() || `annonce ${i + 1} (${l.title.slice(0, 40)})`
    const errs: string[] = []
    const warns: string[] = []
    const title = l.title.trim()
    if (!title) errs.push('titre vide.')
    if (title.length > TITLE_MAX) errs.push(`titre trop long (${title.length} caractères, ${TITLE_MAX} maximum).`)
    const html = sanitizeHtml(l.descriptionHtml)
    if (!html) errs.push('description vide.')
    if (html !== l.descriptionHtml.trim()) warns.push('Contenu actif retiré de la description (scripts, formulaires, événements).')
    if (!(l.price > 0)) errs.push('le prix doit être supérieur à 0.')
    if (!Number.isInteger(l.quantity) || l.quantity < 1) errs.push('quantité entière ≥ 1 attendue.')
    errs.push(...PictureStore.validate(l.pictures))
    const explicitSku = l.sku?.trim()
    if (explicitSku && !SKU_RE.test(explicitSku)) errs.push('SKU invalide (50 caractères max : lettres, chiffres, . _ - / espace).')
    const sku = explicitSku || frozenSkus?.[i] || generateSku(new Date(deps.now()))
    if (seenSkus.has(sku.toLowerCase())) errs.push(`SKU « ${sku} » en double dans ce lot.`)
    seenSkus.add(sku.toLowerCase())

    let condition: ReturnType<typeof resolveCondition> | null = null
    try {
      condition = resolveCondition(l.condition)
    } catch (err) {
      errs.push(errorMessage(err))
    }
    const categoryId = l.categoryId.trim()
    let specifics: Record<string, string[]> = {}
    if (!/^\d+$/.test(categoryId)) errs.push('categorieId doit être un identifiant numérique de catégorie eBay.')
    else {
      try {
        const conditions = await getCategoryConditions(deps.ctx, deps.cache, categoryId)
        if (condition && conditions.allowed.length && !conditions.allowed.some((c) => c.id === condition?.id)) {
          errs.push(
            `état ${condition.id} (${condition.label}) non autorisé dans cette catégorie. Autorisés : ${conditions.allowed.map((c) => `${c.id} ${c.label}`).join(', ')}.`
          )
        }
        const defs = await getCategoryAspects(deps.ctx, deps.cache, categoryId)
        const asLists = Object.fromEntries(
          Object.entries(l.specifics).map(([k, v]) => [k, v === null ? [] : Array.isArray(v) ? v : [v]])
        )
        const check = validateSpecifics(defs, asLists)
        errs.push(...check.errors)
        warns.push(...check.warnings)
        specifics = check.specifics
      } catch (err) {
        if (err instanceof EbayRateLimitError) throw err
        errs.push(`catégorie ${categoryId} : ${errorMessage(err)}`)
      }
    }
    if (condition?.id === '1000' && l.conditionDescription) warns.push("descriptionEtat ignorée : eBay ne l'accepte pas pour un objet neuf.")

    const policies: PolicyIds = {
      shipping: l.policies?.shipping ?? defaults.fulfillmentPolicyId ?? null,
      returns: l.policies?.returns ?? defaults.returnPolicyId ?? null,
      payment: l.policies?.payment ?? defaults.paymentPolicyId ?? null
    }
    const missingPolicies = [
      !policies.shipping && 'expedition',
      !policies.returns && 'retour',
      !policies.payment && 'paiement'
    ].filter(Boolean)
    if (missingPolicies.length) {
      errs.push(`politiques manquantes : ${missingPolicies.join(', ')} (indique-les ou configure des politiques par défaut ; voir lister_politiques).`)
    }
    let locationKey = l.locationKey?.trim() || defaults.merchantLocationKey || ''
    if (!locationKey) {
      locations ??= await getInventoryLocations(deps.ctx)
      const enabled = locations.filter((x) => x.status !== 'DISABLED')
      if (enabled.length === 1 && enabled[0]) locationKey = enabled[0].key
      else {
        errs.push(
          enabled.length
            ? `lieu d'expédition à préciser (lieuExpedition) parmi : ${enabled.map((x) => x.key).join(', ')}.`
            : "aucun lieu d'expédition (emplacement d'inventaire) n'existe sur ce compte eBay : crée-en un dans Seller Hub."
        )
      }
    }

    if (errs.length) errors.push({ annonce: label, erreurs: errs })
    if (warns.length) warnings.push({ annonce: label, avertissements: warns })
    if (!errs.length && condition) {
      prepared.push({
        index: i,
        sku,
        generatedSku: !explicitSku,
        title,
        descriptionHtml: html,
        categoryId,
        conditionId: condition.id,
        conditionEnum: condition.enum,
        conditionDescription: condition.id === '1000' ? null : l.conditionDescription?.trim() || null,
        price: Math.round(l.price * 100) / 100,
        quantity: l.quantity,
        pictures: l.pictures,
        specifics,
        policies,
        locationKey,
        ean: l.ean?.trim() || null
      })
    }
  }

  // SKU fournis : déjà utilisés sur le compte ?
  const explicit = prepared.filter((p) => !p.generatedSku)
  for (let i = 0; i < explicit.length; i += INVENTORY_BULK_MAX) {
    const group = explicit.slice(i, i + INVENTORY_BULK_MAX)
    const existing = await bulkGetInventoryItems(deps.ctx, group.map((p) => p.sku))
    for (const p of group) {
      if (existing.get(p.sku) && !(await deps.sources.isUnpublishedByServer(p.sku))) {
        errors.push({ annonce: p.sku, erreurs: ['SKU déjà utilisé sur ce compte eBay (pour changer cette annonce, utilise modifier_annonces).'] })
      }
    }
  }
  const blocked = new Set(errors.map((e) => e.annonce))
  return { prepared: prepared.filter((p) => !blocked.has(p.sku)), errors, warnings }
}

export function estimateCreateCalls(listings: Array<{ pictures: string[] }>): CallEstimate {
  const e: CallEstimate = {}
  addCalls(e, 'trading:UploadSiteHostedPictures', listings.reduce((n, l) => n + l.pictures.filter((p) => classifyPicture(p).kind !== 'ebay').length, 0))
  // Par paquet de 25 : lecture des SKU, articles, offres, frais, publication.
  addCalls(e, 'rest:sell.inventory', Math.ceil(listings.length / INVENTORY_BULK_MAX) * 5)
  return e
}

function inventoryItemOf(p: PreparedListing, pictureUrls: string[], locale: string): InventoryItem {
  return {
    locale,
    product: {
      title: p.title,
      description: htmlToText(p.descriptionHtml).slice(0, 4000),
      aspects: p.specifics,
      imageUrls: pictureUrls,
      ...(p.ean ? { ean: [p.ean] } : {})
    },
    condition: p.conditionEnum,
    ...(p.conditionDescription ? { conditionDescription: p.conditionDescription } : {}),
    availability: { shipToLocationAvailability: { quantity: p.quantity } }
  }
}

function offerOf(deps: Deps, p: PreparedListing): Offer {
  const vat = deps.config.defaults.vatPercent
  return {
    sku: p.sku,
    marketplaceId: deps.ctx.marketplaceId,
    format: 'FIXED_PRICE',
    listingDuration: 'GTC',
    availableQuantity: p.quantity,
    categoryId: p.categoryId,
    listingDescription: p.descriptionHtml,
    listingPolicies: {
      fulfillmentPolicyId: p.policies.shipping ?? undefined,
      returnPolicyId: p.policies.returns ?? undefined,
      paymentPolicyId: p.policies.payment ?? undefined
    },
    pricingSummary: { price: { value: p.price.toFixed(2), currency: deps.ctx.currency } },
    merchantLocationKey: p.locationKey,
    ...(vat !== undefined ? { tax: { vatPercentage: vat, applyTax: true } } : {})
  }
}

class LimitReached extends Error {}

/** Exécute la création. `allowFees` : publier même si eBay annonce des frais d'insertion. */
export async function executeCreation(
  deps: Deps,
  op: OperationHandle,
  listings: PreparedListing[],
  options: { allowFees: boolean }
): Promise<void> {
  const startCounts = deps.limiter.snapshot()
  const syncCalls = () => {
    const now = deps.limiter.snapshot()
    const diff: Record<string, number> = {}
    for (const [k, v] of Object.entries(now)) if (v - (startCounts[k] ?? 0) > 0) diff[k] = v - (startCounts[k] ?? 0)
    op.setCalls(diff)
  }
  const locale = deps.ctx.contentLanguage.replace('-', '_')
  const iso = () => new Date(deps.now()).toISOString()
  await op.record(listings.map((l) => ({ annonce: l.sku, sku: l.sku, titre: l.title, statut: 'non_traitee' })))
  let stopped: string | null = null
  let timeStopped = false

  const pacer = packetPacer(op, deps.now)
  for (let start = 0; start < listings.length && !stopped; start += INVENTORY_BULK_MAX) {
    const packet = listings.slice(start, start + INVENTORY_BULK_MAX)
    if (!pacer.next()) {
      // Service en ligne : plus assez de temps avant la limite de durée → arrêt propre, rien n'est entamé.
      await op.record(
        listings.slice(start).map((l) => ({ annonce: l.sku, sku: l.sku, titre: l.title, statut: 'non_traitee', detail: 'non commencée (durée maximale atteinte)' }))
      )
      timeStopped = true
      break
    }
    const results = new Map<string, ItemResult>()
    const fail = (p: PreparedListing, erreur: string, extra: Record<string, unknown> = {}) =>
      results.set(p.sku, { annonce: p.sku, sku: p.sku, titre: p.title, statut: 'echec', erreur, ...extra })
    const alive = (p: PreparedListing) => !results.has(p.sku)
    const offers = new Map<string, string>()
    const pictures = new Map<string, string[]>()
    try {
      const guard = (err: unknown): never | void => {
        if (err instanceof EbayRateLimitError) throw new LimitReached(err.message)
      }
      // 1. Photos.
      for (const p of packet) {
        try {
          pictures.set(p.sku, (await deps.pictures.resolve(deps.ctx, p.pictures)).urls)
        } catch (err) {
          guard(err)
          fail(p, `photos : ${errorMessage(err)}`)
        }
      }
      // 2. SKU déjà présents (apparus depuis l'aperçu, ou reprise d'une création inachevée).
      let current = packet.filter(alive)
      const existing = await bulkGetInventoryItems(deps.ctx, current.map((p) => p.sku)).catch((err: unknown) => {
        guard(err)
        throw err
      })
      for (const p of current) {
        if (!existing.get(p.sku)) continue
        if (!(await deps.sources.isUnpublishedByServer(p.sku))) {
          fail(p, 'SKU déjà utilisé sur ce compte eBay : rien n’a été écrit pour cette annonce.')
          continue
        }
        const previous = (await getOffersBySku(deps.ctx, p.sku)).find((o) => o.marketplaceId === deps.ctx.marketplaceId)
        if (previous?.status === 'PUBLISHED') fail(p, 'Ce SKU a déjà une annonce publiée.')
        else if (previous?.offerId) offers.set(p.sku, previous.offerId)
      }
      // 3. Articles d'inventaire.
      current = packet.filter(alive)
      if (current.length) {
        const statuses = await bulkPutInventoryItems(
          deps.ctx,
          current.map((p) => ({ sku: p.sku, item: inventoryItemOf(p, pictures.get(p.sku) ?? [], locale) }))
        ).catch((err: unknown) => {
          guard(err)
          throw err
        })
        for (const p of current) {
          const s = statuses.find((x) => x.sku === p.sku)
          if (!s || (s.statusCode !== undefined && s.statusCode >= 300)) fail(p, `article : ${describeBulkErrors(s?.errors) || 'non confirmé par eBay'}`)
        }
      }
      // 4. Offres (création, ou mise à jour d'une offre non publiée laissée par un essai précédent).
      current = packet.filter(alive)
      const toCreate = current.filter((p) => !offers.has(p.sku))
      if (toCreate.length) {
        const statuses = await bulkCreateOffers(deps.ctx, toCreate.map((p) => offerOf(deps, p))).catch((err: unknown) => {
          guard(err)
          throw err
        })
        for (const p of toCreate) {
          const s = statuses.find((x) => x.sku === p.sku)
          if (s?.offerId && (s.statusCode === undefined || s.statusCode < 300)) offers.set(p.sku, s.offerId)
          else fail(p, `offre : ${describeBulkErrors(s?.errors) || 'non créée'}`)
        }
      }
      for (const p of current.filter((x) => offers.has(x.sku) && !toCreate.includes(x))) {
        try {
          await updateOffer(deps.ctx, offers.get(p.sku) ?? '', offerOf(deps, p))
        } catch (err) {
          guard(err)
          fail(p, `offre : ${errorMessage(err)}`)
        }
      }
      for (const p of packet) if (offers.has(p.sku)) await deps.sources.markUnpublished(p.sku, offers.get(p.sku) ?? null, iso())

      // 5. Garde-fou : frais d'insertion annoncés par eBay.
      current = packet.filter((p) => alive(p) && offers.has(p.sku))
      if (current.length) {
        const ids = current.map((p) => offers.get(p.sku) ?? '')
        const total = await getListingFees(deps.ctx, ids).catch((err: unknown) => {
          guard(err)
          throw err
        })
        if (total.total > 0 && !options.allowFees) {
          for (const p of current) {
            const fees = await getListingFees(deps.ctx, [offers.get(p.sku) ?? '']).catch((err: unknown) => {
              guard(err)
              throw err
            })
            if (fees.total > 0) {
              results.set(p.sku, {
                annonce: p.sku,
                sku: p.sku,
                titre: p.title,
                statut: 'non_publiee_frais',
                offerId: offers.get(p.sku),
                frais: fees.fees,
                erreur:
                  `Non publiée : eBay facturerait ${fees.total.toFixed(2)} ${fees.currency} de frais d'insertion. L'annonce reste en brouillon (non visible). ` +
                  `Pour la publier quand même, relance creer_annonces pour cette annonce avec sku « ${p.sku} » et autoriserFrais: true.`
              })
            }
          }
        }
      }
      // 6. Publication.
      current = packet.filter((p) => alive(p) && offers.has(p.sku))
      if (current.length) {
        const statuses = await bulkPublishOffers(deps.ctx, current.map((p) => offers.get(p.sku) ?? '')).catch((err: unknown) => {
          guard(err)
          throw err
        })
        for (const p of current) {
          const offerId = offers.get(p.sku) ?? ''
          const s = statuses.find((x) => x.offerId === offerId)
          if (s?.listingId && (s.statusCode === undefined || s.statusCode < 300)) {
            await deps.sources.set(s.listingId, { source: 'inventory', sku: p.sku, offerId, createdByServer: true })
            results.set(p.sku, {
              annonce: p.sku,
              sku: p.sku,
              titre: p.title,
              statut: 'reussie',
              numero: s.listingId,
              url: listingUrl(deps.ctx.environment, s.listingId, deps.ctx.marketplaceId),
              offerId,
              ...(s.warnings?.length ? { avertissements: s.warnings.map((w) => w.longMessage || w.message || '') } : {})
            })
          } else {
            fail(p, `publication : ${describeBulkErrors(s?.errors) || 'non confirmée par eBay'} (brouillon conservé, relance avec le même SKU pour réessayer)`, {
              offerId
            })
          }
        }
      }
    } catch (err) {
      if (err instanceof LimitReached) {
        stopped = `eBay signale une limite d'appels atteinte : création arrêtée proprement. ${err.message}`
      } else {
        // Erreur sur un appel groupé : le reste du paquet est en échec, on passe au suivant.
        for (const p of packet) {
          if (!results.has(p.sku)) {
            fail(p, errorMessage(err), offers.has(p.sku) ? { offerId: offers.get(p.sku), detail: 'brouillon créé, non publié (relance avec le même SKU)' } : {})
          }
        }
      }
    }
    await op.record(
      packet.map(
        (p) =>
          results.get(p.sku) ?? {
            annonce: p.sku,
            sku: p.sku,
            titre: p.title,
            statut: 'non_traitee',
            ...(offers.has(p.sku) ? { detail: 'brouillon créé, non publié (relance avec le même SKU)' } : {})
          }
      )
    )
    syncCalls()
  }
  if (stopped) op.stopOnLimit(stopped)
  else if (timeStopped) op.stopOnTime(TIME_STOP_MESSAGE)
  syncCalls()
}

export function assertCreationAllowed(listings: NewListing[], max: number): void {
  if (listings.length > Math.min(100, max)) throw new UserInputError(`${Math.min(100, max)} annonces maximum par appel de creer_annonces.`)
}
