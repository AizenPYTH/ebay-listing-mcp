/**
 * Contexte d'appel eBay. Toute fonction de la couche eBay reçoit un `EbayContext` : c'est lui qui
 * fournit le jeton DU vendeur concerné, la marketplace et le `fetch` à utiliser.
 *
 * Aujourd'hui il n'existe qu'un vendeur local (`sellerId = 'default'`). Pour un futur serveur en
 * ligne multi-vendeurs, il suffira de créer un contexte par vendeur (un token par vendeur), sans
 * toucher aux modules eBay.
 */
import type { EbayEnvironment } from '../config.js'

export type CallKind =
  | { api: 'trading'; call: string }
  | { api: 'rest'; family: RestFamily }
  | { api: 'oauth' }

/** Familles REST utilisées (correspondent aux quotas eBay par API). */
export type RestFamily =
  | 'sell.inventory'
  | 'sell.account'
  | 'commerce.taxonomy'
  | 'sell.metadata'
  | 'commerce.identity'
  | 'developer.analytics'
  | 'commerce.media'
  | 'commerce.message'
  | 'sell.fulfillment'
  | 'post-order'

export interface EbayContext {
  readonly sellerId: string
  readonly environment: EbayEnvironment
  readonly marketplaceId: string
  readonly siteId: string
  readonly currency: string
  readonly contentLanguage: string
  readonly fetch: typeof fetch
  /** Jeton utilisateur (OAuth du vendeur), rafraîchi automatiquement. */
  getUserAccessToken(): Promise<string>
  /** Jeton applicatif (client_credentials) pour Taxonomy / Metadata / Analytics. */
  getAppAccessToken(): Promise<string>
  /** Appelé avant chaque requête : limiteur de débit et comptage des appels. */
  beforeCall(kind: CallKind): Promise<void>
}

export function apiBaseUrl(env: EbayEnvironment): string {
  return env === 'production' ? 'https://api.ebay.com' : 'https://api.sandbox.ebay.com'
}

/** Hôte « apiz » (Commerce Identity). */
export function apizBaseUrl(env: EbayEnvironment): string {
  return env === 'production' ? 'https://apiz.ebay.com' : 'https://apiz.sandbox.ebay.com'
}

/** Hôte « apim » de la Media API (envoi de photos sur eBay Picture Services). */
export function mediaBaseUrl(env: EbayEnvironment): string {
  return env === 'production' ? 'https://apim.ebay.com' : 'https://apim.sandbox.ebay.com'
}

export function authBaseUrl(env: EbayEnvironment): string {
  return env === 'production' ? 'https://auth.ebay.com' : 'https://auth.sandbox.ebay.com'
}

export function tradingEndpoint(env: EbayEnvironment): string {
  return env === 'production' ? 'https://api.ebay.com/ws/api.dll' : 'https://api.sandbox.ebay.com/ws/api.dll'
}

export function listingUrl(env: EbayEnvironment, itemId: string, marketplaceId: string): string {
  if (env === 'sandbox') return `https://www.sandbox.ebay.com/itm/${itemId}`
  const host: Record<string, string> = {
    EBAY_FR: 'www.ebay.fr',
    EBAY_DE: 'www.ebay.de',
    EBAY_GB: 'www.ebay.co.uk',
    EBAY_IT: 'www.ebay.it',
    EBAY_ES: 'www.ebay.es',
    EBAY_US: 'www.ebay.com'
  }
  return `https://${host[marketplaceId] ?? 'www.ebay.com'}/itm/${itemId}`
}
