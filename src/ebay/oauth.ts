/**
 * OAuth eBay du vendeur (Authorization Code) et jeton applicatif (client_credentials).
 * Adapté de `main/ebay/oauth.ts` d'EBAY MANAGER, sans Electron ni coffre global : les jetons
 * sont passés au `TokenStore`, jamais journalisés ni renvoyés.
 */
import { randomBytes } from 'node:crypto'
import type { AppCredentials, EbayEnvironment } from '../config.js'
import { EbayApiError, NotLoggedInError, UserInputError } from '../errors.js'
import { apiBaseUrl, apizBaseUrl, authBaseUrl } from './context.js'

/** Scopes strictement nécessaires : inventaire (création/modification) et lecture du compte. */
export const USER_SCOPES = [
  'https://api.ebay.com/oauth/api_scope',
  'https://api.ebay.com/oauth/api_scope/sell.inventory',
  'https://api.ebay.com/oauth/api_scope/sell.account.readonly',
  'https://api.ebay.com/oauth/api_scope/commerce.identity.readonly'
] as const

export const APP_SCOPE = 'https://api.ebay.com/oauth/api_scope'

/** Messagerie acheteurs (Commerce Message API) : demandée seulement par le connecteur privé. */
export const MESSAGE_SCOPE = 'https://api.ebay.com/oauth/api_scope/commerce.message'
/** Lecture des commandes (adresse et téléphone de l'acheteur) et des retours (Post-Order) pour les bordereaux de retour. */
export const FULFILLMENT_SCOPE = 'https://api.ebay.com/oauth/api_scope/sell.fulfillment'
export const PERSO_SCOPES = [...USER_SCOPES, MESSAGE_SCOPE, FULFILLMENT_SCOPE] as const

export interface TokenResponse {
  accessToken: string
  expiresAt: number
  refreshToken: string | null
  refreshTokenExpiresAt: number | null
  scopes: string[]
}

interface RawTokenResponse {
  access_token?: string
  expires_in?: number
  refresh_token?: string
  refresh_token_expires_in?: number
  scope?: string
  error?: string
  error_description?: string
}

export function newState(): string {
  return randomBytes(24).toString('hex')
}

export function buildConsentUrl(
  env: EbayEnvironment,
  app: AppCredentials,
  state: string,
  scopes: readonly string[] = USER_SCOPES
): string {
  const url = new URL(`${authBaseUrl(env)}/oauth2/authorize`)
  url.searchParams.set('client_id', app.clientId)
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('redirect_uri', app.ruName)
  url.searchParams.set('scope', scopes.join(' '))
  url.searchParams.set('state', state)
  url.searchParams.set('prompt', 'login')
  return url.toString()
}

/**
 * Extrait `code` et `state` de l'URL de retour collée par l'utilisateur. eBay renvoie aussi
 * `isAuthSuccessful=false` en cas de refus.
 */
export function parseReturnUrl(raw: string): { code: string; state: string | null } {
  const trimmed = raw.trim()
  if (!trimmed) throw new UserInputError("Colle l'URL complète de la page où eBay t'a renvoyé (elle contient « code= »).")
  let params: URLSearchParams
  try {
    params = new URL(trimmed).searchParams
  } catch {
    const query = trimmed.includes('?') ? trimmed.slice(trimmed.indexOf('?') + 1) : trimmed
    params = new URLSearchParams(query)
  }
  if (params.get('isAuthSuccessful') === 'false' || params.get('error')) {
    throw new UserInputError("eBay indique que l'autorisation a été refusée ou annulée. Relance la connexion.")
  }
  const code = params.get('code')
  if (!code) throw new UserInputError("Aucun paramètre « code » dans l'URL collée. Copie l'URL complète de la barre d'adresse.")
  return { code, state: params.get('state') }
}

export function assertState(expected: string, received: string | null): void {
  if (!received) {
    throw new UserInputError("L'URL collée ne contient pas de paramètre « state » : impossible de vérifier qu'elle vient de cette connexion.")
  }
  if (received !== expected) {
    throw new UserInputError("Le paramètre « state » ne correspond pas à cette connexion : URL refusée par sécurité. Relance la connexion.")
  }
}

async function requestToken(
  fetchImpl: typeof fetch,
  env: EbayEnvironment,
  app: AppCredentials,
  body: URLSearchParams
): Promise<TokenResponse> {
  const response = await fetchImpl(`${apiBaseUrl(env)}/identity/v1/oauth2/token`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Authorization: `Basic ${Buffer.from(`${app.clientId}:${app.clientSecret}`).toString('base64')}`
    },
    body,
    signal: AbortSignal.timeout(30_000)
  })
  let data: RawTokenResponse
  try {
    data = (await response.json()) as RawTokenResponse
  } catch {
    data = {}
  }
  if (!response.ok || !data.access_token) {
    const reason = data.error_description || data.error || `HTTP ${response.status}`
    if (data.error === 'invalid_grant') {
      throw new NotLoggedInError(`Connexion eBay expirée ou révoquée (${reason}). Relance « ebay-listing-mcp login ».`)
    }
    if (data.error === 'invalid_client') {
      throw new EbayApiError(
        `Identifiants de l'application eBay refusés (${reason}). Vérifie EBAY_CLIENT_ID / EBAY_CLIENT_SECRET et EBAY_ENVIRONMENT.`,
        response.status,
        data.error
      )
    }
    throw new EbayApiError(`Jeton eBay refusé : ${reason}`, response.status, data.error)
  }
  const now = Date.now()
  return {
    accessToken: data.access_token,
    expiresAt: now + (data.expires_in ?? 7200) * 1000 - 60_000,
    refreshToken: data.refresh_token ?? null,
    refreshTokenExpiresAt: data.refresh_token_expires_in ? now + data.refresh_token_expires_in * 1000 : null,
    scopes: (data.scope ?? '').split(/\s+/).filter(Boolean)
  }
}

export function exchangeCode(
  fetchImpl: typeof fetch,
  env: EbayEnvironment,
  app: AppCredentials,
  code: string
): Promise<TokenResponse> {
  return requestToken(
    fetchImpl,
    env,
    app,
    new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: app.ruName })
  )
}

export function refreshUserToken(
  fetchImpl: typeof fetch,
  env: EbayEnvironment,
  app: AppCredentials,
  refreshToken: string
): Promise<TokenResponse> {
  return requestToken(
    fetchImpl,
    env,
    app,
    // Sans « scope » : eBay reprend ceux du consentement d'origine (comme EBAY MANAGER, éprouvé en production).
    new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken })
  )
}

export function requestAppToken(
  fetchImpl: typeof fetch,
  env: EbayEnvironment,
  app: AppCredentials
): Promise<TokenResponse> {
  return requestToken(fetchImpl, env, app, new URLSearchParams({ grant_type: 'client_credentials', scope: APP_SCOPE }))
}

/** Pseudo eBay du vendeur (informatif, non bloquant). */
export async function fetchUsername(
  fetchImpl: typeof fetch,
  env: EbayEnvironment,
  accessToken: string
): Promise<string | null> {
  try {
    const response = await fetchImpl(`${apizBaseUrl(env)}/commerce/identity/v1/user/`, {
      headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(20_000)
    })
    if (!response.ok) return null
    const data = (await response.json()) as { username?: string }
    return data.username ?? null
  } catch {
    return null
  }
}

export interface EbayIdentity {
  /** Identifiant eBay immuable du compte (ne change pas si le pseudo change). */
  userId: string
  username: string | null
}

/** Identité du compte qui vient de se connecter (obligatoire pour le serveur en ligne). */
export async function fetchIdentity(fetchImpl: typeof fetch, env: EbayEnvironment, accessToken: string): Promise<EbayIdentity> {
  const response = await fetchImpl(`${apizBaseUrl(env)}/commerce/identity/v1/user/`, {
    headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(20_000)
  })
  const data = (await response.json().catch(() => ({}))) as { userId?: string; username?: string }
  if (!response.ok || !data.userId) {
    throw new EbayApiError(`eBay n'a pas fourni l'identité du compte (HTTP ${response.status}).`, response.status)
  }
  return { userId: data.userId, username: data.username ?? null }
}
