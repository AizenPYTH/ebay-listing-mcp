/** Mise en forme des réponses d'outils (en français, compactes, sans secret). */
import type { OperationRecord } from '../core/operations.js'
import type { QuotaCheck } from '../core/quota.js'
import { excerpt } from '../listings/html.js'
import { FIELD_LABELS, type FieldName, type ListingFields, type ListingState } from '../listings/model.js'

export function listingView(state: ListingState, fullDescription: boolean): Record<string, unknown> {
  const modifiable = !state.hasVariations && (!state.status || /^active$/i.test(state.status))
  return {
    numero: state.itemId,
    sku: state.sku,
    source: state.source === 'inventory' ? 'Inventory API' : 'Trading API',
    offerId: state.offerId,
    statut: state.status,
    url: state.url,
    titre: state.title,
    description: fullDescription ? state.descriptionHtml : excerpt(state.descriptionHtml, 500),
    categorie: { id: state.categoryId, nom: state.categoryName },
    prix: state.price,
    devise: state.currency,
    quantiteDisponible: state.quantity,
    quantiteVendue: state.quantitySold,
    etat: state.condition,
    caracteristiques: state.specifics,
    photos: state.pictures,
    politiques: { expedition: state.policies.shipping, retour: state.policies.returns, paiement: state.policies.payment },
    lieuExpedition: state.locationKey,
    ...(state.hasVariations
      ? {
          variantes: state.variations.map((v) => ({ sku: v.sku, prix: v.price, quantiteDisponible: v.quantityAvailable, caracteristiques: v.specifics }))
        }
      : {}),
    modifiable,
    ...(modifiable
      ? {}
      : { raison: state.hasVariations ? 'annonce à variantes : modification non prise en charge dans cette version' : 'annonce non active' })
  }
}

function show(field: FieldName, value: unknown): unknown {
  if (field === 'descriptionHtml') return typeof value === 'string' ? excerpt(value) : value
  if (field === 'policies' && value && typeof value === 'object') {
    const p = value as Record<string, string | null>
    return Object.fromEntries(
      Object.entries(p).map(([k, v]) => [k === 'shipping' ? 'expedition' : k === 'returns' ? 'retour' : 'paiement', v])
    )
  }
  return value
}

export function diffView(before: ListingFields, after: ListingFields): Array<{ champ: string; avant: unknown; apres: unknown }> {
  const out: Array<{ champ: string; avant: unknown; apres: unknown }> = []
  for (const field of Object.keys(after) as FieldName[]) {
    if (field === 'specifics') {
      for (const [name, values] of Object.entries(after.specifics ?? {})) {
        const old = before.specifics?.[name] ?? []
        out.push({ champ: `caracteristique « ${name} »`, avant: old.length ? old.join(', ') : '(absente)', apres: values.length ? values.join(', ') : '(supprimée)' })
      }
      continue
    }
    out.push({ champ: FIELD_LABELS[field], avant: show(field, before[field]), apres: show(field, after[field]) })
  }
  return out
}

export function quotaView(check: QuotaCheck): Record<string, unknown> {
  return {
    suffisant: check.ok,
    lignes: check.lignes,
    ...(check.avertissements.length ? { avertissements: check.avertissements } : {})
  }
}

/** Résumé d'opération ; au plus `max` résultats détaillés (échecs d'abord). */
export function operationView(record: OperationRecord, finished: boolean, max = 100): Record<string, unknown> {
  const order = { echec: 0, non_publiee_frais: 1, partielle: 2, non_traitee: 3, reussie: 4 } as const
  const sorted = [...record.resultats].sort((a, b) => order[a.statut] - order[b.statut])
  const shown = sorted.slice(0, max)
  return {
    operationId: record.operationId,
    outil: record.outil,
    statut: record.statut,
    termine: finished && record.statut !== 'en_cours',
    total: record.total,
    traitees: record.traitees,
    reussies: record.reussies,
    echecs: record.echecs,
    nonTraitees: record.nonTraitees,
    ...(record.message ? { message: record.message } : {}),
    appelsEbay: record.appelsEbay,
    annulable: record.annulable,
    ...(record.annulationDe ? { annulationDe: record.annulationDe } : {}),
    resultats: shown,
    ...(sorted.length > shown.length ? { resultatsNonAffiches: sorted.length - shown.length } : {}),
    ...(record.statut === 'en_cours'
      ? { suivi: `Opération toujours en cours : appelle etat_operation avec operationId « ${record.operationId} » dans quelques secondes.` }
      : {})
  }
}
