/**
 * Outils d'écriture : creer_annonces, modifier_annonces, annuler_modification.
 * Toujours en deux temps : aperçu + jeton, puis exécution avec confirm: true et ce jeton.
 */
import { z } from 'zod'
import type { BackupEntry } from '../core/backups.js'
import { quotaRefusal, type CallEstimate } from '../core/quota.js'
import { checkNewListings, estimateCreateCalls, executeCreation, type NewListing } from '../listings/create.js'
import type { Deps } from '../listings/deps.js'
import { excerpt } from '../listings/html.js'
import {
  checkRequest,
  estimateModifyCalls,
  executeChanges,
  planChange,
  requestLabel,
  shouldUseIndex,
  touchesContent,
  type ChangeRequest,
  type ExecItem
} from '../listings/modify.js'
import { CONTENT_FIELDS, type FieldName } from '../listings/model.js'
import { readListingState, resolveIdentity } from '../listings/state.js'
import { buildUndoRequest, loadUndoable, undoExecItems } from '../listings/undo.js'
import { EbayRateLimitError, errorMessage, UserInputError } from '../errors.js'
import { diffView, operationView, quotaView } from './format.js'
import type { ToolRegistrar } from './registrar.js'

const confirmFields = {
  confirm: z.boolean().optional().describe("true pour exécuter (après l'aperçu), avec jetonConfirmation"),
  jetonConfirmation: z.string().optional().describe("Jeton renvoyé par l'aperçu (valable 10 minutes, usage unique)")
}

const specificsSchema = z.record(z.union([z.string(), z.array(z.string()), z.null()]))
const policiesSchema = z
  .object({
    expedition: z.string().optional(),
    retour: z.string().optional(),
    paiement: z.string().optional()
  })
  .strict()

const NEXT_STEP =
  "Montre cet aperçu à l'utilisateur. S'il valide, rappelle le même outil avec EXACTEMENT les mêmes arguments, plus confirm: true et jetonConfirmation."

function toPolicies(p: z.infer<typeof policiesSchema> | undefined): ChangeRequest['policies'] {
  if (!p) return undefined
  return { shipping: p.expedition, returns: p.retour, payment: p.paiement }
}

async function checkQuotaOrRefuse(deps: Deps, estimate: CallEstimate, listings: number) {
  const check = await deps.quota.check(estimate)
  if (!check.ok) throw new UserInputError(quotaRefusal(check, listings))
  return check
}

async function runOperation(
  deps: Deps,
  options: { outil: string; total: number; annulable: boolean; annulationDe?: string | null },
  run: Parameters<Deps['operations']['start']>[1]
) {
  const { record, finished } = await deps.operations.start({ ...options, waitMs: deps.waitMs }, run)
  return operationView(record, finished)
}

// --- creer_annonces --------------------------------------------------------------------------------

const newListingSchema = z
  .object({
    sku: z.string().optional().describe('SKU (généré automatiquement si absent)'),
    titre: z.string().min(1).max(80),
    description: z.string().min(1).describe('Description HTML (sans script)'),
    categorieId: z.string(),
    etat: z.union([z.string(), z.number()]).describe('Identifiant eBay (1000 neuf, 3000 occasion…) ou valeur Inventory (NEW, USED_EXCELLENT…)'),
    descriptionEtat: z.string().max(1000).optional().describe("Précisions sur l'état (objets non neufs)"),
    prix: z.number().positive(),
    quantite: z.number().int().min(1).default(1),
    photos: z.array(z.string()).min(1).max(24).describe('URL https (chemins de fichiers absolus acceptés seulement par le serveur local), 24 maximum'),
    caracteristiques: specificsSchema.default({}),
    politiques: policiesSchema.optional().describe('Identifiants de politiques (sinon valeurs par défaut configurées)'),
    lieuExpedition: z.string().optional().describe("Clé du lieu d'expédition (merchantLocationKey)"),
    ean: z.string().optional()
  })
  .strict()

type NewListingArgs = z.infer<typeof newListingSchema>

function toNewListing(a: NewListingArgs): NewListing {
  return {
    sku: a.sku,
    title: a.titre,
    descriptionHtml: a.description,
    categoryId: a.categorieId,
    condition: a.etat,
    conditionDescription: a.descriptionEtat,
    price: a.prix,
    quantity: a.quantite,
    pictures: a.photos,
    specifics: a.caracteristiques,
    policies: toPolicies(a.politiques) ?? undefined,
    locationKey: a.lieuExpedition,
    ean: a.ean
  }
}

// --- modifier_annonces -----------------------------------------------------------------------------

const modificationSchema = z
  .object({
    numero: z.string().optional().describe("Numéro d'annonce"),
    sku: z.string().optional().describe('SKU (si pas de numéro)'),
    titre: z.string().min(1).max(80).optional(),
    description: z.string().min(1).optional().describe('Nouvelle description HTML complète'),
    caracteristiques: specificsSchema.optional().describe('Caractéristiques à changer ; null supprime une caractéristique'),
    remplacerCaracteristiques: z.boolean().optional().describe("true = remplace TOUTES les caractéristiques par celles fournies"),
    categorieId: z.string().optional(),
    prix: z.number().positive().optional(),
    quantite: z.number().int().min(0).optional().describe('Quantité disponible'),
    photos: z.array(z.string()).min(1).max(24).optional().describe('Liste COMPLÈTE des photos (remplace les actuelles)'),
    politiques: policiesSchema.optional()
  })
  .strict()

type ModificationArgs = z.infer<typeof modificationSchema>

function toChange(m: ModificationArgs): ChangeRequest {
  return {
    numero: m.numero?.trim() || undefined,
    sku: m.sku?.trim() || undefined,
    title: m.titre,
    descriptionHtml: m.description,
    categoryId: m.categorieId,
    specifics: m.caracteristiques,
    replaceSpecifics: m.remplacerCaracteristiques,
    pictures: m.photos,
    price: m.prix,
    quantity: m.quantite,
    policies: toPolicies(m.politiques)
  }
}

/** Forme des écritures d'une annulation, pour l'estimation des appels (valeurs sans importance). */
function undoEstimateRequest(entry: BackupEntry): ChangeRequest {
  const req: ChangeRequest = { numero: entry.itemId }
  for (const f of Object.keys(entry.ecrit) as FieldName[]) {
    if (f === 'price') req.price = entry.avant.price ?? 0
    else if (f === 'quantity') req.quantity = entry.avant.quantity ?? 0
    else if (f === 'pictures') req.pictures = entry.avant.pictures ?? []
    else if (CONTENT_FIELDS.includes(f)) req.title = entry.avant.title ?? ''
  }
  return req
}

export function registerWriteTools(r: ToolRegistrar): void {
  r.tool(
    'creer_annonces',
    {
      title: 'Créer des annonces',
      description:
        'Crée de 1 à 100 annonces à prix fixe (Inventory API). 1er appel = aperçu, contrôles (catégorie, état, caractéristiques ' +
        "obligatoires, politiques), appels et quota, puis jeton. 2e appel = mêmes arguments + confirm: true + jetonConfirmation. " +
        "Garde-fou : une annonce pour laquelle eBay facturerait des frais d'insertion n'est PAS publiée (sauf autoriserFrais: true).",
      inputSchema: {
        annonces: z.array(newListingSchema).min(1).max(100),
        autoriserFrais: z.boolean().default(false).describe("true = publier même si eBay annonce des frais d'insertion"),
        ...confirmFields
      }
    },
    async (deps, args) => {
      await deps.operations.assertIdle()
      if (args.annonces.length > deps.config.maxListingsPerCall) {
        throw new UserInputError(`${deps.config.maxListingsPerCall} annonces maximum par appel (réglage EBAY_MCP_MAX_LISTINGS_PER_CALL).`)
      }
      const listings = args.annonces.map(toNewListing)
      const callArgs = args as unknown as Record<string, unknown>

      if (!args.confirm) {
        const check = await checkNewListings(deps, listings)
        const estimate = estimateCreateCalls(check.prepared)
        const quota = await deps.quota.check(estimate)
        const base = {
          apercu: true,
          annoncesValides: check.prepared.length,
          annoncesEnErreur: check.errors.length,
          annonces: check.prepared.slice(0, 20).map((p) => ({
            sku: p.sku + (p.generatedSku ? ' (généré)' : ''),
            titre: p.title,
            categorieId: p.categoryId,
            etat: p.conditionId,
            prix: p.price,
            quantite: p.quantity,
            photos: p.pictures.length,
            caracteristiques: p.specifics,
            description: excerpt(p.descriptionHtml, 200),
            politiques: p.policies,
            lieuExpedition: p.locationKey
          })),
          ...(check.prepared.length > 20 ? { autresAnnonces: check.prepared.length - 20 } : {}),
          ...(check.errors.length ? { erreurs: check.errors } : {}),
          ...(check.warnings.length ? { avertissements: check.warnings } : {}),
          appelsEstimes: estimate,
          quota: quotaView(quota),
          fraisInsertion: args.autoriserFrais
            ? "autoriserFrais: true — les annonces seront publiées même si eBay facture des frais d'insertion."
            : "Vérifiés par eBay juste avant la publication : toute annonce qui coûterait des frais d'insertion restera en brouillon, non publiée."
        }
        if (check.errors.length) {
          return { ...base, jetonConfirmation: null, aFaire: 'Corrige les erreurs puis refais un aperçu : aucun jeton tant qu’il reste des erreurs.' }
        }
        if (!quota.ok) return { ...base, jetonConfirmation: null, refus: quotaRefusal(quota, listings.length) }
        const skus = listings.map((_, i) => check.prepared.find((p) => p.index === i)?.sku ?? '')
        const token = await deps.confirmations.issue('creer_annonces', callArgs, { skus })
        return { ...base, jetonConfirmation: token.token, expireLe: token.expiresAt, etapeSuivante: NEXT_STEP }
      }

      const payload = await deps.confirmations.consume<{ skus: string[] }>('creer_annonces', callArgs, args.jetonConfirmation)
      const check = await checkNewListings(deps, listings, payload.skus)
      if (check.errors.length) {
        return { execute: false, message: "Rien n'a été créé : la situation a changé depuis l'aperçu.", erreurs: check.errors }
      }
      await checkQuotaOrRefuse(deps, estimateCreateCalls(check.prepared), listings.length)
      return runOperation(deps, { outil: 'creer_annonces', total: check.prepared.length, annulable: false }, (op) =>
        executeCreation(deps, op, check.prepared, { allowFees: args.autoriserFrais })
      )
    }
  )

  r.tool(
    'modifier_annonces',
    {
      title: 'Modifier des annonces en ligne',
      description:
        "Modifie de 1 à 500 annonces en ligne : titre, description, caractéristiques, catégorie, prix, quantité, photos, politiques. " +
        "Choix automatique Inventory API / Trading API. Annonces à variantes refusées. 1er appel = aperçu avant/après (10 premières " +
        'lues en direct), appels estimés, quota et jeton ; 2e appel = mêmes arguments + confirm: true + jetonConfirmation. ' +
        'Chaque annonce est sauvegardée avant modification (annulable avec annuler_modification).',
      inputSchema: {
        modifications: z.array(modificationSchema).min(1).max(500),
        ...confirmFields
      }
    },
    async (deps, args) => {
      await deps.operations.assertIdle()
      const max = deps.config.maxListingsPerCall
      if (args.modifications.length > max) {
        throw new UserInputError(`${max} annonces maximum par appel : découpe la demande en plusieurs lots.`)
      }
      const requests = args.modifications.map(toChange)
      const callArgs = args as unknown as Record<string, unknown>
      const errors: Array<{ annonce: string; erreurs: string[] }> = []
      const seen = new Set<string>()
      for (const req of requests) {
        const label = requestLabel(req)
        const errs = checkRequest(req)
        if (seen.has(label)) errs.push('annonce présente deux fois dans la demande.')
        seen.add(label)
        if (errs.length) errors.push({ annonce: label, erreurs: errs })
      }
      const useIndex = shouldUseIndex(requests)
      const indexPages = deps.index.pagesNeeded(requests.length)

      if (!args.confirm) {
        const known = new Map<string, 'inventory' | 'trading'>()
        const previews: Array<Record<string, unknown>> = []
        if (!errors.length) {
          for (const req of requests.slice(0, deps.config.previewLiveCount)) {
            const label = requestLabel(req)
            try {
              const ids = await resolveIdentity(deps, req)
              const state = await readListingState(deps, ids.itemId, ids.sku, { content: true })
              known.set(label, state.source)
              const plan = await planChange(deps, state, req, { uploadPictures: false })
              previews.push({
                numero: state.itemId,
                sku: state.sku,
                source: state.source === 'inventory' ? 'Inventory API' : 'Trading API',
                titreActuel: state.title,
                changements: diffView(plan.before, plan.after),
                ...(Object.keys(plan.after).length ? {} : { note: 'déjà à jour : rien à écrire' }),
                ...(plan.warnings.length ? { avertissements: plan.warnings } : {})
              })
            } catch (err) {
              if (err instanceof EbayRateLimitError) throw err
              errors.push({ annonce: label, erreurs: [errorMessage(err)] })
            }
          }
        }
        for (const req of requests) {
          const cached = req.numero ? await deps.sources.get(req.numero) : null
          if (cached) known.set(requestLabel(req), cached.source)
        }
        const estimate = estimateModifyCalls(requests, known, { useIndex, indexPages })
        const quota = await deps.quota.check(estimate)
        const base = {
          apercu: true,
          annonces: requests.length,
          apercuEnDirect: previews,
          ...(requests.length > previews.length
            ? { autresAnnonces: `${requests.length - previews.length} autres annonces : état lu et contrôlé au moment de l'exécution.` }
            : {}),
          ...(errors.length ? { erreurs: errors } : {}),
          appelsEstimes: estimate,
          quota: quotaView(quota),
          sauvegarde: "Chaque annonce est sauvegardée avant modification ; annuler_modification restaure les champs touchés."
        }
        if (errors.length) return { ...base, jetonConfirmation: null, aFaire: 'Corrige ou retire les annonces en erreur puis refais un aperçu.' }
        if (!quota.ok) return { ...base, jetonConfirmation: null, refus: quotaRefusal(quota, requests.length) }
        const token = await deps.confirmations.issue('modifier_annonces', callArgs)
        return { ...base, jetonConfirmation: token.token, expireLe: token.expiresAt, etapeSuivante: NEXT_STEP }
      }

      await deps.confirmations.consume('modifier_annonces', callArgs, args.jetonConfirmation)
      if (errors.length) throw new UserInputError(`Demande invalide : ${errors.map((e) => `${e.annonce} : ${e.erreurs.join(' ')}`).join(' | ')}`)
      const known = new Map<string, 'inventory' | 'trading'>()
      for (const req of requests) {
        const cached = req.numero ? await deps.sources.get(req.numero) : null
        if (cached) known.set(requestLabel(req), cached.source)
      }
      await checkQuotaOrRefuse(deps, estimateModifyCalls(requests, known, { useIndex, indexPages }), requests.length)
      const items: ExecItem[] = requests.map((req) => ({
        label: requestLabel(req),
        numero: req.numero,
        sku: req.sku,
        needsContent: touchesContent(req),
        request: req
      }))
      return runOperation(deps, { outil: 'modifier_annonces', total: items.length, annulable: true }, (op) =>
        executeChanges(deps, op, items, { outil: 'modifier_annonces', annulationDe: null })
      )
    }
  )

  r.tool(
    'annuler_modification',
    {
      title: 'Annuler une modification',
      description:
        "Restaure, depuis la sauvegarde, les champs écrits par une opération modifier_annonces (ou une annulation précédente). " +
        "Un champ n'est restauré que si sa valeur actuelle est encore celle écrite par l'opération ; sinon il est signalé et laissé tel quel. " +
        'Deux temps comme les autres écritures : aperçu + jeton, puis confirm: true.',
      inputSchema: {
        operationId: z.string().describe("Identifiant de l'opération à annuler (op-…)"),
        annonces: z.array(z.string()).optional().describe('Limiter à ces numéros d’annonce ou SKU'),
        ...confirmFields
      }
    },
    async (deps, args) => {
      await deps.operations.assertIdle()
      const { entries } = await loadUndoable(deps, args.operationId, args.annonces)
      const callArgs = args as unknown as Record<string, unknown>
      const undoRequests = entries.map(undoEstimateRequest)
      const known = new Map(entries.map((e) => [e.itemId, e.source] as const))
      const estimate = estimateModifyCalls(undoRequests, known, {
        useIndex: shouldUseIndex(undoRequests),
        indexPages: deps.index.pagesNeeded(entries.length)
      })

      if (!args.confirm) {
        const previews: Array<Record<string, unknown>> = []
        for (const entry of entries.slice(0, deps.config.previewLiveCount)) {
          try {
            const state = await readListingState(deps, entry.itemId, entry.sku, { content: true })
            const undo = buildUndoRequest(entry, state)
            const plan = await planChange(deps, state, undo.request, { uploadPictures: false })
            previews.push({
              numero: entry.itemId,
              restauration: diffView(plan.before, plan.after),
              ...(undo.conflicts.length ? { nonRestaures: undo.conflicts } : {})
            })
          } catch (err) {
            if (err instanceof EbayRateLimitError) throw err
            previews.push({ numero: entry.itemId, erreur: errorMessage(err) })
          }
        }
        const quota = await deps.quota.check(estimate)
        const base = {
          apercu: true,
          operationAnnulee: args.operationId,
          annonces: entries.length,
          apercuEnDirect: previews,
          ...(entries.length > previews.length ? { autresAnnonces: `${entries.length - previews.length} autres : comparées au moment de l'exécution.` } : {}),
          appelsEstimes: estimate,
          quota: quotaView(quota)
        }
        if (!quota.ok) return { ...base, jetonConfirmation: null, refus: quotaRefusal(quota, entries.length) }
        const token = await deps.confirmations.issue('annuler_modification', callArgs)
        return { ...base, jetonConfirmation: token.token, expireLe: token.expiresAt, etapeSuivante: NEXT_STEP }
      }

      await deps.confirmations.consume('annuler_modification', callArgs, args.jetonConfirmation)
      await checkQuotaOrRefuse(deps, estimate, entries.length)
      return runOperation(
        deps,
        { outil: 'annuler_modification', total: entries.length, annulable: true, annulationDe: args.operationId },
        (op) => executeChanges(deps, op, undoExecItems(entries), { outil: 'annuler_modification', annulationDe: args.operationId })
      )
    }
  )
}
