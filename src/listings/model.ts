/** Modèle commun d'une annonce, quelle que soit l'API qui la gère (Inventory ou Trading). */
import { normKey } from '../ebay/aspects.js'
import type { InventoryItem, Offer } from '../ebay/inventory.js'
import type { VariationSummary } from '../ebay/trading.js'
import { descriptionFingerprint } from './html.js'

export type ListingSource = 'inventory' | 'trading'

export interface PolicyIds {
  shipping: string | null
  returns: string | null
  payment: string | null
}

/** Champs modifiables. Dans une sauvegarde, `specifics` ne contient que les noms touchés ([] = absent). */
export interface ListingFields {
  title?: string
  descriptionHtml?: string
  categoryId?: string
  specifics?: Record<string, string[]>
  pictures?: string[]
  price?: number
  quantity?: number
  policies?: Partial<PolicyIds>
}

export type FieldName = keyof ListingFields

export const CONTENT_FIELDS: FieldName[] = ['title', 'descriptionHtml', 'categoryId', 'specifics', 'pictures', 'policies']
export const PRICE_QTY_FIELDS: FieldName[] = ['price', 'quantity']

export const FIELD_LABELS: Record<FieldName, string> = {
  title: 'titre',
  descriptionHtml: 'description',
  categoryId: 'categorie',
  specifics: 'caracteristiques',
  pictures: 'photos',
  price: 'prix',
  quantity: 'quantite',
  policies: 'politiques'
}

export interface ListingState {
  itemId: string
  sku: string | null
  source: ListingSource
  offerId: string | null
  title: string
  descriptionHtml: string
  categoryId: string | null
  categoryName: string | null
  specifics: Record<string, string[]>
  pictures: string[]
  price: number | null
  currency: string | null
  quantity: number
  quantitySold: number | null
  condition: { id: string | null; label: string | null; description: string | null }
  policies: PolicyIds
  locationKey: string | null
  status: string | null
  url: string | null
  hasVariations: boolean
  variations: VariationSummary[]
  /** Données brutes pour réécrire l'annonce (Inventory). */
  inventoryItem?: InventoryItem
  offer?: Offer
}

/** Normalise une URL de photo eBay (les URLs i.ebayimg.com changent de taille / de suffixe). */
export function pictureKey(url: string): string {
  const m = /\/(?:z|g)\/([^/]+)\//.exec(url)
  if (m?.[1]) return m[1]
  return url.replace(/[?#].*$/, '').toLowerCase()
}

function sameList(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i])
}

function normValues(values: string[] | undefined): string[] {
  return (values ?? []).map((v) => normKey(v)).sort()
}

export function findSpecific(specifics: Record<string, string[]>, name: string): string[] {
  const key = normKey(name)
  for (const [n, v] of Object.entries(specifics)) if (normKey(n) === key) return v
  return []
}

export function sameSpecificValues(a: string[] | undefined, b: string[] | undefined): boolean {
  return sameList(normValues(a), normValues(b))
}

export function samePrice(a: number | null | undefined, b: number | null | undefined): boolean {
  if (a === null || a === undefined || b === null || b === undefined) return a === b
  return Math.abs(a - b) < 0.005
}

/** Vrai si la valeur actuelle d'un champ (hors caractéristiques) est égale à `value`. */
export function fieldEquals(state: ListingState, field: Exclude<FieldName, 'specifics'>, value: unknown): boolean {
  switch (field) {
    case 'title':
      return state.title.trim() === String(value ?? '').trim()
    case 'descriptionHtml':
      return descriptionFingerprint(state.descriptionHtml) === descriptionFingerprint(String(value ?? ''))
    case 'categoryId':
      return (state.categoryId ?? '') === String(value ?? '')
    case 'pictures':
      return sameList(state.pictures.map(pictureKey), ((value as string[] | undefined) ?? []).map(pictureKey))
    case 'price':
      return samePrice(state.price, value as number)
    case 'quantity':
      return state.quantity === value
    case 'policies': {
      const v = (value ?? {}) as Partial<PolicyIds>
      return (Object.keys(v) as Array<keyof PolicyIds>).every((k) => (state.policies[k] ?? null) === (v[k] ?? null))
    }
  }
}

export function stateFields(state: ListingState): Required<Omit<ListingFields, 'specifics'>> & { specifics: Record<string, string[]> } {
  return {
    title: state.title,
    descriptionHtml: state.descriptionHtml,
    categoryId: state.categoryId ?? '',
    specifics: state.specifics,
    pictures: state.pictures,
    price: state.price ?? 0,
    quantity: state.quantity,
    policies: state.policies
  }
}
