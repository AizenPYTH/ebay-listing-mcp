/**
 * Modification d'annonces en ligne : calcul avant/après, contrôles, puis écriture par paquets
 * avec sauvegarde préalable. Choix automatique Inventory API / Trading API.
 */
import { addCalls, type CallEstimate } from '../core/quota.js'
import type { BackupEntry } from '../core/backups.js'
import { packetPacer, TIME_STOP_MESSAGE, type ItemResult, type OperationHandle } from '../core/operations.js'
import { EbayRateLimitError, errorMessage, UserInputError } from '../errors.js'
import { mergeSpecifics, normKey, validateSpecifics, type SpecificsInput } from '../ebay/aspects.js'
import {
  bulkPutInventoryItems,
  bulkUpdatePriceQuantity,
  describeBulkErrors,
  INVENTORY_BULK_MAX,
  updateOffer,
  type InventoryItem,
  type Offer
} from '../ebay/inventory.js'
import { classifyPicture } from '../ebay/pictures.js'
import { getCategoryAspects } from '../ebay/taxonomy.js'
import {
  REVISE_INVENTORY_STATUS_MAX,
  reviseFixedPriceItem,
  reviseInventoryStatus,
  type ActiveListing,
  type TradingRevision
} from '../ebay/trading.js'
import { PictureStore } from './pictureStore.js'
import type { Deps } from './deps.js'
import { htmlToText, sanitizeHtml } from './html.js'
import {
  FIELD_LABELS,
  fieldEquals,
  findSpecific,
  pictureKey,
  sameSpecificValues,
  type FieldName,
  type ListingFields,
  type ListingState,
  type PolicyIds
} from './model.js'
import { readListingState, resolveIdentity } from './state.js'

export const TITLE_MAX = 80
export const PACKET_SIZE = INVENTORY_BULK_MAX

export interface ChangeRequest {
  numero?: string
  sku?: string
  title?: string
  descriptionHtml?: string
  categoryId?: string
  specifics?: SpecificsInput
  replaceSpecifics?: boolean
  /** Liste complète des photos (URL https ou chemin local). */
  pictures?: string[]
  price?: number
  quantity?: number
  policies?: Partial<PolicyIds>
}

export function requestLabel(r: { numero?: string; sku?: string }): string {
  return r.numero?.trim() || r.sku?.trim() || '?'
}

export function touchesContent(r: ChangeRequest): boolean {
  return (
    r.title !== undefined ||
    r.descriptionHtml !== undefined ||
    r.categoryId !== undefined ||
    r.specifics !== undefined ||
    r.pictures !== undefined ||
    (r.policies !== undefined && Object.values(r.policies).some((v) => v !== undefined))
  )
}

export function touchesPriceQty(r: ChangeRequest): boolean {
  return r.price !== undefined || r.quantity !== undefined
}

/** Contrôles sans appel eBay. */
export function checkRequest(r: ChangeRequest): string[] {
  const errors: string[] = []
  if (!r.numero?.trim() && !r.sku?.trim()) errors.push("numero ou sku requis.")
  if (!touchesContent(r) && !touchesPriceQty(r)) errors.push('aucune modification demandée.')
  if (r.title !== undefined) {
    const t = r.title.trim()
    if (!t) errors.push('titre vide.')
    if (t.length > TITLE_MAX) errors.push(`titre trop long (${t.length} caractères, ${TITLE_MAX} maximum).`)
  }
  if (r.descriptionHtml !== undefined && !sanitizeHtml(r.descriptionHtml)) errors.push('description vide.')
  if (r.price !== undefined && !(r.price > 0)) errors.push('le prix doit être supérieur à 0.')
  if (r.quantity !== undefined && (!Number.isInteger(r.quantity) || r.quantity < 0)) errors.push('quantité entière positive ou nulle attendue.')
  if (r.pictures !== undefined) errors.push(...PictureStore.validate(r.pictures))
  return errors
}

export interface PlannedChange {
  state: ListingState
  before: ListingFields
  after: ListingFields
  /** Ensemble complet des caractéristiques à écrire (si elles changent). */
  fullSpecifics: Record<string, string[]> | null
  warnings: string[]
}

export function changedFields(plan: PlannedChange): FieldName[] {
  return Object.keys(plan.after) as FieldName[]
}

/**
 * Compare l'état actuel et la demande. Avec `uploadPictures`, les nouvelles photos sont envoyées
 * sur eBay (exécution) ; sinon elles restent telles que fournies (aperçu).
 */
export async function planChange(
  deps: Deps,
  state: ListingState,
  req: ChangeRequest,
  options: { uploadPictures: boolean }
): Promise<PlannedChange> {
  if (state.hasVariations) {
    throw new UserInputError('Annonce à variantes : lecture possible, modification non prise en charge dans cette version.')
  }
  if (state.status && !/^active$/i.test(state.status)) {
    throw new UserInputError(`Annonce non active (statut eBay : ${state.status}).`)
  }
  const before: ListingFields = {}
  const after: ListingFields = {}
  const warnings: string[] = []
  const set = <K extends FieldName>(field: K, oldValue: ListingFields[K], newValue: ListingFields[K]) => {
    before[field] = oldValue
    after[field] = newValue
  }

  if (req.title !== undefined && req.title.trim() !== state.title.trim()) set('title', state.title, req.title.trim())
  if (req.descriptionHtml !== undefined) {
    const html = sanitizeHtml(req.descriptionHtml)
    if (html !== req.descriptionHtml.trim()) warnings.push('Contenu actif retiré de la description (scripts, formulaires, événements).')
    if (html !== state.descriptionHtml) set('descriptionHtml', state.descriptionHtml, html)
  }
  if (req.categoryId !== undefined && req.categoryId.trim() !== (state.categoryId ?? '')) {
    set('categoryId', state.categoryId ?? '', req.categoryId.trim())
  }

  let fullSpecifics: Record<string, string[]> | null = null
  if (req.specifics !== undefined || after.categoryId !== undefined) {
    let merged = req.specifics !== undefined ? mergeSpecifics(state.specifics, req.specifics, req.replaceSpecifics === true) : state.specifics
    const categoryId = after.categoryId ?? state.categoryId
    if (categoryId) {
      const defs = await getCategoryAspects(deps.ctx, deps.cache, categoryId)
      const check = validateSpecifics(defs, merged)
      if (check.errors.length) throw new UserInputError(`Caractéristiques refusées : ${check.errors.join(' ')}`)
      warnings.push(...check.warnings)
      merged = check.specifics
    }
    const names = new Map<string, string>()
    for (const n of [...Object.keys(state.specifics), ...Object.keys(merged)]) if (!names.has(normKey(n))) names.set(normKey(n), n)
    const b: Record<string, string[]> = {}
    const a: Record<string, string[]> = {}
    for (const [, name] of names) {
      const oldValues = findSpecific(state.specifics, name)
      const newValues = findSpecific(merged, name)
      if (!sameSpecificValues(oldValues, newValues) || (oldValues.length && newValues.join('|') !== oldValues.join('|'))) {
        b[name] = oldValues
        a[name] = newValues
      }
    }
    if (Object.keys(a).length) {
      set('specifics', b, a)
      fullSpecifics = merged
    }
  }

  if (req.pictures !== undefined) {
    const urls = options.uploadPictures ? (await deps.pictures.resolve(deps.ctx, req.pictures)).urls : req.pictures
    const same =
      urls.length === state.pictures.length &&
      urls.every((u, i) => classifyPicture(u).kind === 'ebay' && pictureKey(u) === pictureKey(state.pictures[i] ?? ''))
    if (!same) set('pictures', state.pictures, urls)
  }
  if (req.price !== undefined && !fieldEquals(state, 'price', req.price)) set('price', state.price ?? 0, Math.round(req.price * 100) / 100)
  if (req.quantity !== undefined && req.quantity !== state.quantity) {
    set('quantity', state.quantity, req.quantity)
    if (req.quantity === 0) warnings.push("Quantité 0 : selon tes réglages eBay, l'annonce sera masquée (rupture de stock) ou terminée.")
  }
  if (req.policies) {
    const b: Partial<PolicyIds> = {}
    const a: Partial<PolicyIds> = {}
    for (const key of ['shipping', 'returns', 'payment'] as const) {
      const v = req.policies[key]
      if (v !== undefined && v !== state.policies[key]) {
        b[key] = state.policies[key]
        a[key] = v
      }
    }
    if (Object.keys(a).length) set('policies', b, a)
  }
  return { state, before, after, fullSpecifics, warnings }
}

// --- Estimation des appels ---------------------------------------------------------------------

/**
 * Appels eBay au pire pour une liste de demandes (source inconnue = on compte les deux chemins).
 * `knownSources` : sources déjà connues (aperçu en direct, mémoire locale).
 */
export function estimateModifyCalls(
  requests: ChangeRequest[],
  knownSources: Map<string, 'inventory' | 'trading'>,
  options: { useIndex: boolean; indexPages: number }
): CallEstimate {
  const e: CallEstimate = {}
  let tradingPriceQty = 0
  let inventoryItemWrites = 0
  let inventoryPriceQty = 0
  if (options.useIndex) addCalls(e, 'trading:GetMyeBaySelling', options.indexPages)
  for (const r of requests) {
    const key = r.numero ?? r.sku ?? ''
    const source = knownSources.get(key)
    const content = touchesContent(r)
    const priceQty = touchesPriceQty(r)
    if (!r.numero) addCalls(e, 'rest:sell.inventory', 1)
    if (source !== 'trading') addCalls(e, 'rest:sell.inventory', 1)
    if (content || !options.useIndex) addCalls(e, 'trading:GetItem', 1)
    if (r.pictures) addCalls(e, 'trading:UploadSiteHostedPictures', r.pictures.filter((p) => classifyPicture(p).kind !== 'ebay').length)
    if (source !== 'trading' && content) {
      addCalls(e, 'rest:sell.inventory', 2) // lecture article + mise à jour de l'offre
      inventoryItemWrites++
    }
    if (source !== 'inventory' && content) addCalls(e, 'trading:ReviseFixedPriceItem', 1)
    if (priceQty) {
      if (source !== 'inventory') tradingPriceQty++
      if (source !== 'trading') inventoryPriceQty++
    }
  }
  addCalls(e, 'rest:sell.inventory', Math.ceil(inventoryItemWrites / INVENTORY_BULK_MAX))
  addCalls(e, 'rest:sell.inventory', Math.ceil(inventoryPriceQty / INVENTORY_BULK_MAX))
  addCalls(e, 'trading:ReviseInventoryStatus', Math.ceil(tradingPriceQty / REVISE_INVENTORY_STATUS_MAX))
  return e
}

/** Au-delà de ce nombre de changements prix/quantité seuls, on relit l'index plutôt que GetItem. */
export const INDEX_THRESHOLD = 50

export function shouldUseIndex(requests: ChangeRequest[]): boolean {
  return requests.filter((r) => !touchesContent(r) && touchesPriceQty(r)).length > INDEX_THRESHOLD
}

// --- Exécution ----------------------------------------------------------------------------------

export interface ExecItem {
  /** Identifiant tel que donné (numéro ou SKU). */
  label: string
  numero?: string
  sku?: string
  needsContent: boolean
  /** Construit la demande à partir de l'état actuel (annulation) ; sinon `request` est utilisée. */
  request?: ChangeRequest
  build?: (state: ListingState) => { request: ChangeRequest; notes: string[]; conflicts: string[] }
}

interface Ready {
  exec: ExecItem
  plan: PlannedChange
  entry: BackupEntry
  applied: Set<FieldName>
  failed: string | null
  notes: string[]
  conflicts: string[]
}

const ITEM_FIELDS: FieldName[] = ['title', 'descriptionHtml', 'specifics', 'pictures']
const OFFER_FIELDS: FieldName[] = ['categoryId', 'descriptionHtml', 'policies']
const TRADING_CONTENT: FieldName[] = ['title', 'descriptionHtml', 'categoryId', 'specifics', 'pictures', 'policies']

class LimitReached extends Error {}

function has(plan: PlannedChange, fields: FieldName[]): boolean {
  return fields.some((f) => plan.after[f] !== undefined)
}

function pick(fields: ListingFields, names: Iterable<FieldName>): ListingFields {
  const out: ListingFields = {}
  for (const n of names) if (fields[n] !== undefined) (out as Record<string, unknown>)[n] = fields[n]
  return out
}

function inventoryItemFor(plan: PlannedChange): InventoryItem {
  const current = plan.state.inventoryItem ?? {}
  const product = { ...(current.product ?? {}) }
  if (plan.after.title !== undefined) product.title = plan.after.title
  if (plan.after.descriptionHtml !== undefined) product.description = htmlToText(plan.after.descriptionHtml).slice(0, 4000)
  if (plan.fullSpecifics) product.aspects = plan.fullSpecifics
  if (plan.after.pictures !== undefined) product.imageUrls = plan.after.pictures
  return { ...current, product }
}

function offerFor(plan: PlannedChange): Offer {
  const offer: Offer = { ...(plan.state.offer ?? {}) }
  if (plan.after.categoryId !== undefined) offer.categoryId = plan.after.categoryId
  if (plan.after.descriptionHtml !== undefined) offer.listingDescription = plan.after.descriptionHtml
  if (plan.after.policies) {
    const p = plan.after.policies
    offer.listingPolicies = {
      ...(offer.listingPolicies ?? {}),
      ...(p.shipping ? { fulfillmentPolicyId: p.shipping } : {}),
      ...(p.returns ? { returnPolicyId: p.returns } : {}),
      ...(p.payment ? { paymentPolicyId: p.payment } : {})
    }
  }
  return offer
}

function tradingRevisionFor(plan: PlannedChange): TradingRevision {
  return {
    title: plan.after.title,
    descriptionHtml: plan.after.descriptionHtml,
    categoryId: plan.after.categoryId,
    specifics: plan.fullSpecifics ?? undefined,
    pictures: plan.after.pictures,
    profiles: plan.after.policies
      ? {
          shippingProfileId: plan.after.policies.shipping ?? null,
          returnProfileId: plan.after.policies.returns ?? null,
          paymentProfileId: plan.after.policies.payment ?? null
        }
      : undefined
  }
}

function resultFor(r: Ready, stopped: boolean): ItemResult {
  const planned = changedFields(r.plan)
  const appliedList = planned.filter((f) => r.applied.has(f))
  const statut: ItemResult['statut'] =
    appliedList.length === planned.length && !r.failed
      ? r.conflicts.length
        ? 'partielle'
        : 'reussie'
      : appliedList.length > 0
        ? 'partielle'
        : stopped && !r.failed
          ? 'non_traitee'
          : 'echec'
  return {
    annonce: r.plan.state.itemId,
    numero: r.plan.state.itemId,
    sku: r.plan.state.sku,
    source: r.plan.state.source,
    statut,
    champsModifies: appliedList.map((f) => FIELD_LABELS[f]),
    ...(r.failed ? { erreur: r.failed } : {}),
    ...(planned.length > appliedList.length && !r.failed && stopped ? { detail: "arrêt sur limite eBay avant l'écriture" } : {}),
    ...(r.conflicts.length ? { nonRestaures: r.conflicts } : {}),
    ...(r.notes.length || r.plan.warnings.length ? { avertissements: [...r.notes, ...r.plan.warnings] } : {})
  }
}

/** Exécute les changements par paquets de 25. Toute erreur de limite eBay arrête proprement. */
export async function executeChanges(
  deps: Deps,
  op: OperationHandle,
  items: ExecItem[],
  meta: { outil: string; annulationDe: string | null }
): Promise<void> {
  const startCounts = deps.limiter.snapshot()
  const syncCalls = () => {
    const now = deps.limiter.snapshot()
    const diff: Record<string, number> = {}
    for (const [k, v] of Object.entries(now)) if (v - (startCounts[k] ?? 0) > 0) diff[k] = v - (startCounts[k] ?? 0)
    op.setCalls(diff)
  }
  await deps.backups.create({
    operationId: op.id,
    outil: meta.outil,
    vendeur: deps.ctx.sellerId,
    environnement: deps.ctx.environment,
    creeLe: new Date(deps.now()).toISOString(),
    annulationDe: meta.annulationDe
  })
  await op.record(items.map((i) => ({ annonce: i.label, statut: 'non_traitee' })))

  let stopped: string | null = null
  let timeStopped = false
  let indexItems: ActiveListing[] | null = null
  const useIndex = items.filter((i) => !i.needsContent).length > INDEX_THRESHOLD
  const iso = () => new Date(deps.now()).toISOString()

  const pacer = packetPacer(op, deps.now)
  for (let start = 0; start < items.length; start += PACKET_SIZE) {
    const packet = items.slice(start, start + PACKET_SIZE)
    if (stopped) break
    if (!pacer.next()) {
      // Service en ligne : plus assez de temps avant la limite de durée → arrêt propre, rien n'est entamé.
      await op.record(items.slice(start).map((i) => ({ annonce: i.label, statut: 'non_traitee', detail: 'non commencée (durée maximale atteinte)' })))
      timeStopped = true
      break
    }
    const ready: Ready[] = []
    const results: ItemResult[] = []
    try {
      if (useIndex && !indexItems) indexItems = (await deps.index.get(true)).items
      // 1. Lecture de l'état actuel et calcul des changements.
      for (const exec of packet) {
        try {
          const ids = await resolveIdentity(deps, { numero: exec.numero, sku: exec.sku }, indexItems)
          const indexEntry = indexItems?.find((i) => i.itemId === ids.itemId) ?? null
          const state = await readListingState(deps, ids.itemId, ids.sku, { content: exec.needsContent, indexEntry })
          const built = exec.build ? exec.build(state) : { request: exec.request ?? {}, notes: [], conflicts: [] }
          if (exec.build && !touchesContent(built.request) && !touchesPriceQty(built.request)) {
            results.push({
              annonce: exec.label,
              numero: state.itemId,
              statut: 'echec',
              erreur: 'Rien à restaurer : toutes les valeurs ont été modifiées depuis cette opération.',
              nonRestaures: built.conflicts
            })
            continue
          }
          const plan = await planChange(deps, state, built.request, { uploadPictures: true })
          if (!changedFields(plan).length) {
            results.push({ annonce: exec.label, numero: state.itemId, sku: state.sku, statut: 'reussie', champsModifies: [], detail: 'déjà à jour, rien à écrire' })
            continue
          }
          ready.push({
            exec,
            plan,
            applied: new Set(),
            failed: null,
            notes: built.notes,
            conflicts: built.conflicts,
            entry: {
              itemId: state.itemId,
              sku: state.sku,
              source: state.source,
              offerId: state.offerId,
              avant: plan.before,
              prevu: plan.after,
              ecrit: {},
              statut: 'en_attente',
              date: iso()
            }
          })
        } catch (err) {
          if (err instanceof EbayRateLimitError) throw new LimitReached(err.message)
          results.push({ annonce: exec.label, statut: 'echec', erreur: errorMessage(err) })
        }
      }

      // 2. Sauvegarde AVANT toute écriture.
      await deps.backups.upsert(op.id, ready.map((r) => r.entry))

      // 3. Écritures du contenu.
      const guard = async (fn: () => Promise<void>) => {
        try {
          await fn()
        } catch (err) {
          if (err instanceof EbayRateLimitError) throw new LimitReached(err.message)
          throw err
        }
      }
      for (const r of ready.filter((x) => x.plan.state.source === 'trading' && has(x.plan, TRADING_CONTENT))) {
        await guard(async () => {
          try {
            const res = await reviseFixedPriceItem(deps.ctx, r.plan.state.itemId, tradingRevisionFor(r.plan))
            for (const f of TRADING_CONTENT) if (r.plan.after[f] !== undefined) r.applied.add(f)
            r.notes.push(...res.warnings.map((w) => w.longMessage))
          } catch (err) {
            if (err instanceof EbayRateLimitError) throw err
            r.failed = errorMessage(err)
          }
        })
      }
      const inventoryContent = ready.filter((x) => x.plan.state.source === 'inventory' && has(x.plan, ITEM_FIELDS) && x.plan.state.sku)
      if (inventoryContent.length) {
        await guard(async () => {
          const statuses = await bulkPutInventoryItems(
            deps.ctx,
            inventoryContent.map((r) => ({ sku: r.plan.state.sku ?? '', item: inventoryItemFor(r.plan) }))
          )
          for (const r of inventoryContent) {
            const s = statuses.find((x) => x.sku === r.plan.state.sku)
            if (s && (s.statusCode === 200 || s.statusCode === 201 || s.statusCode === 204)) {
              for (const f of ITEM_FIELDS) if (r.plan.after[f] !== undefined && f !== 'descriptionHtml') r.applied.add(f)
            } else {
              r.failed = describeBulkErrors(s?.errors) || "eBay n'a pas confirmé la mise à jour de l'article."
            }
          }
        })
      }
      for (const r of ready.filter((x) => x.plan.state.source === 'inventory' && !x.failed && has(x.plan, OFFER_FIELDS))) {
        await guard(async () => {
          try {
            if (!r.plan.state.offerId) throw new Error('Offre Inventory introuvable pour cette annonce.')
            await updateOffer(deps.ctx, r.plan.state.offerId, offerFor(r.plan))
            for (const f of OFFER_FIELDS) if (r.plan.after[f] !== undefined) r.applied.add(f)
          } catch (err) {
            if (err instanceof EbayRateLimitError) throw err
            r.failed = errorMessage(err)
          }
        })
      }

      // 4. Prix et quantités (4 annonces par appel Trading, 25 par appel Inventory).
      const priceQty = ready.filter((x) => !x.failed && (x.plan.after.price !== undefined || x.plan.after.quantity !== undefined))
      const tradingPQ = priceQty.filter((x) => x.plan.state.source === 'trading')
      for (let i = 0; i < tradingPQ.length; i += REVISE_INVENTORY_STATUS_MAX) {
        const group = tradingPQ.slice(i, i + REVISE_INVENTORY_STATUS_MAX)
        await guard(async () => {
          const res = await reviseInventoryStatus(
            deps.ctx,
            group.map((r) => ({ itemId: r.plan.state.itemId, price: r.plan.after.price, quantity: r.plan.after.quantity }))
          )
          for (const r of group) {
            const one = res.find((x) => x.itemId === r.plan.state.itemId)
            if (one?.ok) {
              if (r.plan.after.price !== undefined) r.applied.add('price')
              if (r.plan.after.quantity !== undefined) r.applied.add('quantity')
              r.notes.push(...one.warnings)
            } else r.failed = one?.error ?? 'Échec de la mise à jour du prix / de la quantité.'
          }
        })
      }
      const inventoryPQ = priceQty.filter((x) => x.plan.state.source === 'inventory' && x.plan.state.offerId && x.plan.state.sku)
      if (inventoryPQ.length) {
        await guard(async () => {
          const statuses = await bulkUpdatePriceQuantity(
            deps.ctx,
            inventoryPQ.map((r) => ({
              sku: r.plan.state.sku ?? '',
              offerId: r.plan.state.offerId ?? '',
              price: r.plan.after.price,
              quantity: r.plan.after.quantity
            }))
          )
          for (const r of inventoryPQ) {
            const mine = statuses.filter((s) => s.offerId === r.plan.state.offerId || s.sku === r.plan.state.sku)
            const bad = mine.find((s) => s.statusCode !== undefined && s.statusCode >= 300)
            if (mine.length && !bad) {
              if (r.plan.after.price !== undefined) r.applied.add('price')
              if (r.plan.after.quantity !== undefined) r.applied.add('quantity')
            } else r.failed = describeBulkErrors(bad?.errors) || "eBay n'a pas confirmé le prix / la quantité."
          }
        })
      }
    } catch (err) {
      if (err instanceof LimitReached) {
        stopped = `eBay signale une limite d'appels atteinte : opération arrêtée proprement. ${err.message}`
      } else {
        // Erreur sur un appel groupé : les annonces du paquet non encore écrites sont en échec,
        // on passe au paquet suivant.
        for (const r of ready) if (!r.failed && r.applied.size < changedFields(r.plan).length) r.failed = errorMessage(err)
      }
    }

    // 5. Sauvegarde de ce qui a été réellement écrit + résultats.
    for (const r of ready) {
      r.entry.ecrit = pick(r.plan.after, r.applied)
      const planned = changedFields(r.plan)
      r.entry.statut = r.applied.size === 0 ? 'echec' : r.applied.size < planned.length ? 'partielle' : 'appliquee'
      if (r.failed) r.entry.erreur = r.failed
      results.push(resultFor(r, stopped !== null))
    }
    await deps.backups.upsert(op.id, ready.map((r) => r.entry))
    syncCalls()
    await op.record(results)
  }
  if (stopped) op.stopOnLimit(stopped)
  else if (timeStopped) op.stopOnTime(TIME_STOP_MESSAGE)
  syncCalls()
}
