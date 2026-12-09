/** Outils en lecture seule : recherche, lecture, catégories, politiques, quota, état d'opération. */
import { z } from 'zod'
import { EbayApiError } from '../errors.js'
import { getCategoryConditions } from '../ebay/condition.js'
import { getInventoryLocations, getPolicies } from '../ebay/policies.js'
import { getCategoryAspects, suggestCategories } from '../ebay/taxonomy.js'
import { getItem, type ActiveListing } from '../ebay/trading.js'
import { listingUrl } from '../ebay/context.js'
import { ActiveListingIndex } from '../listings/activeIndex.js'
import { readListingState, resolveIdentity, stateFromTrading } from '../listings/state.js'
import { listingView, operationView } from './format.js'
import type { ToolRegistrar } from './registrar.js'

function summary(deps: { ctx: { environment: 'production' | 'sandbox'; marketplaceId: string } }, a: ActiveListing): Record<string, unknown> {
  return {
    numero: a.itemId,
    sku: a.sku,
    titre: a.title,
    prix: a.price,
    devise: a.currency,
    quantiteDisponible: a.quantityAvailable,
    variantes: a.hasVariations,
    photo: a.pictureUrl,
    url: listingUrl(deps.ctx.environment, a.itemId, deps.ctx.marketplaceId)
  }
}

export function registerReadTools(r: ToolRegistrar): void {
  r.tool(
    'chercher_annonces',
    {
      title: 'Chercher des annonces',
      description:
        "Cherche parmi les annonces ACTIVES du vendeur par mot-clé (titre), SKU ou numéro d'annonce. " +
        "La liste des annonces actives est lue chez eBay puis gardée 5 minutes (1 appel par tranche de 200 annonces).",
      inputSchema: {
        requete: z.string().min(1).describe("Mots-clés, SKU ou numéro d'annonce"),
        type: z.enum(['auto', 'motcle', 'sku', 'numero']).default('auto').describe('auto = numéro si 9 à 15 chiffres, sinon SKU exact puis mots-clés'),
        limite: z.number().int().min(1).max(100).default(20),
        page: z.number().int().min(1).default(1)
      },
      readOnly: true
    },
    async (deps, args) => {
      const query = args.requete.trim()
      const asNumber = args.type === 'numero' || (args.type === 'auto' && /^\d{9,15}$/.test(query))
      if (asNumber) {
        try {
          const state = stateFromTrading(deps, await getItem(deps.ctx, query))
          return {
            total: 1,
            resultats: [
              {
                numero: state.itemId,
                sku: state.sku,
                titre: state.title,
                prix: state.price,
                devise: state.currency,
                quantiteDisponible: state.quantity,
                statut: state.status,
                variantes: state.hasVariations,
                photo: state.pictures[0] ?? null,
                url: state.url
              }
            ]
          }
        } catch (err) {
          if (err instanceof EbayApiError && !/limite/i.test(err.message)) return { total: 0, resultats: [], message: `Annonce ${query} introuvable : ${err.message}` }
          throw err
        }
      }
      const index = await deps.index.get()
      let found = args.type !== 'motcle' ? ActiveListingIndex.bySku(index.items, query) : []
      if (!found.length && args.type !== 'sku') found = ActiveListingIndex.search(index.items, query)
      const start = (args.page - 1) * args.limite
      return {
        total: found.length,
        page: args.page,
        pages: Math.max(1, Math.ceil(found.length / args.limite)),
        annoncesActives: index.totalEntries,
        indexLuLe: new Date(index.fetchedAt).toISOString(),
        ...(index.truncated ? { avertissement: 'Boutique très grande : seules les 20 000 premières annonces actives sont cherchées.' } : {}),
        resultats: found.slice(start, start + args.limite).map((a) => summary(deps, a))
      }
    }
  )

  r.tool(
    'lire_annonce',
    {
      title: 'Lire une annonce',
      description:
        "Détail complet d'une annonce (titre, description, catégorie, prix, quantité, état, caractéristiques, photos, politiques) " +
        "et l'API qui la gère (Inventory ou Trading). Les annonces à variantes sont lisibles mais pas modifiables.",
      inputSchema: {
        numero: z.string().optional().describe("Numéro d'annonce eBay"),
        sku: z.string().optional().describe('SKU (si pas de numéro)'),
        descriptionComplete: z.boolean().default(true).describe('false = extrait de 500 caractères seulement')
      },
      readOnly: true
    },
    async (deps, args) => {
      const ids = await resolveIdentity(deps, { numero: args.numero, sku: args.sku })
      const state = await readListingState(deps, ids.itemId, ids.sku, { content: true })
      return listingView(state, args.descriptionComplete)
    }
  )

  r.tool(
    'suggerer_categorie',
    {
      title: 'Suggérer une catégorie',
      description: "Catégories eBay suggérées pour un titre ou des mots-clés (marketplace configurée, ex. eBay.fr).",
      inputSchema: { texte: z.string().min(2).describe('Titre ou mots-clés du produit') },
      readOnly: true
    },
    async (deps, args) => {
      const suggestions = await suggestCategories(deps.ctx, deps.cache, args.texte)
      return {
        suggestions: suggestions.slice(0, 10).map((s) => ({ categorieId: s.categoryId, nom: s.categoryName, chemin: s.path })),
        conseil: 'Vérifie ensuite exigences_categorie pour les caractéristiques obligatoires et les états autorisés.'
      }
    }
  )

  r.tool(
    'exigences_categorie',
    {
      title: "Exigences d'une catégorie",
      description: 'Caractéristiques obligatoires et recommandées (avec valeurs possibles) et états autorisés pour une catégorie eBay.',
      inputSchema: {
        categorieId: z.string().regex(/^\d+$/, 'identifiant numérique attendu'),
        inclureOptionnelles: z.boolean().default(false)
      },
      readOnly: true
    },
    async (deps, args) => {
      const [defs, conditions] = await Promise.all([
        getCategoryAspects(deps.ctx, deps.cache, args.categorieId),
        getCategoryConditions(deps.ctx, deps.cache, args.categorieId)
      ])
      const view = (usage: string) =>
        defs
          .filter((d) => d.usage === usage)
          .map((d) => ({
            nom: d.name,
            saisie: d.mode === 'SELECTION_ONLY' ? 'valeur imposée (liste)' : 'texte libre (valeurs suggérées)',
            plusieursValeurs: d.cardinality === 'MULTI',
            longueurMax: d.maxLength,
            valeurs: d.values.slice(0, 40),
            ...(d.values.length > 40 ? { autresValeurs: d.values.length - 40 } : {})
          }))
      return {
        categorieId: args.categorieId,
        etats: {
          obligatoire: conditions.required,
          autorises: conditions.allowed.map((c) => ({ id: c.id, libelle: c.label }))
        },
        caracteristiques: {
          obligatoires: view('REQUIRED'),
          recommandees: view('RECOMMENDED'),
          ...(args.inclureOptionnelles
            ? { optionnelles: view('OPTIONAL') }
            : { optionnellesNonAffichees: defs.filter((d) => d.usage === 'OPTIONAL').map((d) => d.name) })
        }
      }
    }
  )

  r.tool(
    'lister_politiques',
    {
      title: 'Lister les politiques',
      description: "Politiques d'expédition, de retour et de paiement du vendeur, lieux d'expédition, et valeurs par défaut configurées.",
      inputSchema: {},
      readOnly: true
    },
    async (deps) => {
      const [policies, locations] = await Promise.all([getPolicies(deps.ctx), getInventoryLocations(deps.ctx)])
      const d = deps.config.defaults
      return {
        expedition: policies.shipping,
        retour: policies.returns,
        paiement: policies.payment,
        lieuxExpedition: locations,
        parDefaut: {
          expedition: d.fulfillmentPolicyId ?? null,
          retour: d.returnPolicyId ?? null,
          paiement: d.paymentPolicyId ?? null,
          lieuExpedition: d.merchantLocationKey ?? null,
          tvaPourcent: d.vatPercent ?? null
        }
      }
    }
  )

  r.tool(
    'quota_api',
    {
      title: 'Quota API eBay',
      description: "Appels eBay restants aujourd'hui (application et vendeur), par API et par appel, et appels émis par ce serveur depuis son démarrage.",
      inputSchema: { actualiser: z.boolean().default(false).describe('Relire chez eBay au lieu du cache de 5 minutes') },
      readOnly: true
    },
    async (deps, args) => {
      const report = await deps.quota.report(args.actualiser)
      return { ...report, appelsEmisDepuisDemarrage: deps.limiter.snapshot() }
    }
  )

  r.tool(
    'etat_operation',
    {
      title: "État d'une opération",
      description:
        "Suivi d'une création / modification / annulation (lecture seule). Sans operationId : les 10 dernières opérations.",
      inputSchema: { operationId: z.string().optional() },
      readOnly: true
    },
    async (deps, args) => {
      if (args.operationId) {
        const record = await deps.operations.get(args.operationId)
        if (!record) return { message: `Opération ${args.operationId} introuvable.` }
        return operationView(record, record.statut !== 'en_cours')
      }
      const list = await deps.operations.list(10)
      return {
        enCours: await deps.operations.runningOperation(),
        operations: list.map((o) => ({
          operationId: o.operationId,
          outil: o.outil,
          statut: o.statut,
          creeLe: o.creeLe,
          total: o.total,
          reussies: o.reussies,
          echecs: o.echecs,
          nonTraitees: o.nonTraitees,
          annulable: o.annulable
        }))
      }
    }
  )
}
