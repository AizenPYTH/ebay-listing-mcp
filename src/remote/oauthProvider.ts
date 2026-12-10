/**
 * Serveur d'autorisation OAuth 2.1 du connecteur en ligne.
 *
 * Claude (ou tout client MCP) s'enregistre (DCR), puis envoie le vendeur sur /authorize. Le vendeur
 * confirme sur NOTRE page, se connecte chez eBay, et revient sur /ebay/callback. Ses jetons eBay
 * restent ici, chiffrés ; Claude ne reçoit que des jetons émis par ce serveur :
 *  - jeton d'accès : 1 h ;
 *  - jeton de renouvellement : à usage unique (rotation à chaque renouvellement).
 * Tout est rangé dans la base partagée (plusieurs instances Vercel), avec une durée de vie, et
 * seulement sous forme d'EMPREINTE SHA-256 pour les jetons et codes (jamais en clair).
 * Les adresses de retour sont limitées à Claude et aux adresses locales : un site tiers ne peut
 * pas se servir de ce serveur pour obtenir l'accès eBay d'un vendeur.
 * Les messages d'erreur OAuth sont en ASCII (RFC 6749 ; ils peuvent aller dans un en-tête HTTP).
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import type { Response } from 'express'
import type { OAuthRegisteredClientsStore } from '@modelcontextprotocol/sdk/server/auth/clients.js'
import {
  InvalidClientMetadataError,
  InvalidGrantError,
  InvalidScopeError,
  InvalidTargetError,
  InvalidTokenError
} from '@modelcontextprotocol/sdk/server/auth/errors.js'
import type { AuthorizationParams, OAuthServerProvider } from '@modelcontextprotocol/sdk/server/auth/provider.js'
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js'
import type { OAuthClientInformationFull, OAuthTokenRevocationRequest, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js'
import type { SharedStore } from '../storage/docStore.js'
import { isAllowedRedirect, type RemoteSettings } from './settings.js'

export const SCOPE = 'annonces'
/** Connecteur privé : messagerie acheteurs (ressource /perso/mcp). */
export const PERSO_SCOPE = 'messages'
const CODE_TTL_MS = 5 * 60_000
const PENDING_TTL_MS = 15 * 60_000

export function randomToken(): string {
  return randomBytes(32).toString('base64url')
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

function sameResource(a: URL, b: URL): boolean {
  const norm = (u: string) => u.replace(/#.*$/, '').replace(/\/$/, '')
  return norm(a.href) === norm(b.href)
}

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

/** Demande d'autorisation en cours : de /authorize jusqu'au retour d'eBay. */
export interface PendingAuthorization {
  id: string
  csrf: string
  clientId: string
  clientName: string
  redirectUri: string
  state?: string
  codeChallenge: string
  scopes: string[]
  /** Demande pour le connecteur privé « messages » (/perso/mcp) plutôt que pour ListingFlow (/mcp). */
  perso?: boolean
  expiresAt: number
}

interface IssuedCode {
  clientId: string
  sellerId: string
  codeChallenge: string
  redirectUri: string
  scopes: string[]
  perso?: boolean
  expiresAt: number
}

interface AccessGrant {
  clientId: string
  sellerId: string
  scopes: string[]
  perso?: boolean
  expiresAt: number
}

interface RefreshGrant extends AccessGrant {
  createdAt: number
}

const CLIENT_ID_RE = /^[A-Za-z0-9_-]{8,64}$/
const TOKEN_RE = /^[A-Za-z0-9_-]{20,100}$/

/** Espaces de stockage. */
const S = {
  clients: 'oauth/clients',
  pending: 'oauth/pending',
  ebayState: 'oauth/ebay-state',
  codes: 'oauth/codes',
  access: 'oauth/access',
  refresh: 'oauth/refresh'
} as const

/** Empreinte d'un jeton reçu, ou null s'il n'a pas la forme d'un jeton émis ici. */
function tokenKey(token: string | null | undefined): string | null {
  return token && TOKEN_RE.test(token) ? hashToken(token) : null
}

/** Clients OAuth enregistrés (DCR). */
export class StoreClientsStore implements OAuthRegisteredClientsStore {
  constructor(
    private readonly store: SharedStore,
    private readonly settings: RemoteSettings
  ) {}

  async getClient(clientId: string): Promise<OAuthClientInformationFull | undefined> {
    if (!CLIENT_ID_RE.test(clientId)) return undefined
    return (await this.store.get<OAuthClientInformationFull>(S.clients, clientId)) ?? undefined
  }

  async registerClient(client: Omit<OAuthClientInformationFull, 'client_id' | 'client_id_issued_at'>): Promise<OAuthClientInformationFull> {
    const full = client as OAuthClientInformationFull
    if (!full.client_id || !CLIENT_ID_RE.test(full.client_id)) throw new InvalidClientMetadataError('invalid client_id')
    if (!client.redirect_uris.length) throw new InvalidClientMetadataError('redirect_uris is required')
    for (const uri of client.redirect_uris) {
      if (!isAllowedRedirect(this.settings, String(uri))) {
        throw new InvalidClientMetadataError(`redirect_uri not allowed by this server: ${encodeURI(String(uri))}`)
      }
    }
    const stored: OAuthClientInformationFull = {
      ...full,
      client_name: client.client_name?.slice(0, 100),
      client_uri: undefined,
      logo_uri: undefined,
      tos_uri: undefined,
      policy_uri: undefined
    }
    await this.store.put(S.clients, full.client_id, stored)
    return stored
  }
}

export interface ProviderHooks {
  /** Affiche la page de consentement du serveur (avant l'envoi chez eBay). */
  renderConsent(res: Response, pending: PendingAuthorization): void
  /** Le vendeur a-t-il encore une connexion eBay enregistrée ? */
  hasEbayConnection(sellerId: string): Promise<boolean>
}

export class EbayOAuthProvider implements OAuthServerProvider {
  readonly clientsStore: StoreClientsStore

  constructor(
    private readonly settings: RemoteSettings,
    private readonly store: SharedStore,
    private readonly hooks: ProviderHooks,
    private readonly now: () => number = Date.now
  ) {
    this.clientsStore = new StoreClientsStore(store, settings)
  }

  // --- Étape 1 : /authorize → page de consentement --------------------------------------------

  async authorize(client: OAuthClientInformationFull, params: AuthorizationParams, res: Response): Promise<void> {
    const perso = this.isPersoRequest(params.resource, params.scopes)
    const scopes = this.checkScopes(params.scopes, perso)
    const pending: PendingAuthorization = {
      id: randomToken(),
      csrf: randomToken(),
      clientId: client.client_id,
      clientName: client.client_name?.trim() || 'Application inconnue',
      redirectUri: params.redirectUri,
      state: params.state,
      codeChallenge: params.codeChallenge,
      scopes,
      ...(perso ? { perso: true } : {}),
      expiresAt: this.now() + PENDING_TTL_MS
    }
    await this.store.put(S.pending, hashToken(pending.id), pending, { ttlMs: PENDING_TTL_MS })
    this.hooks.renderConsent(res, pending)
  }

  /** Étape 2 : réponse du vendeur sur la page de consentement. */
  async takePending(id: string, csrf: string): Promise<PendingAuthorization | null> {
    const key = tokenKey(id)
    if (!key) return null
    const pending = await this.store.get<PendingAuthorization>(S.pending, key)
    if (!pending || pending.expiresAt < this.now() || !safeEqual(pending.csrf, csrf)) return null
    return pending
  }

  /** Le vendeur accepte : on retient la demande le temps du passage chez eBay. */
  async startEbayLogin(pending: PendingAuthorization): Promise<string> {
    const state = randomToken()
    const ttlMs = Math.max(1000, pending.expiresAt - this.now())
    // Nouveau jeton anti-rejeu : le formulaire ne peut pas être renvoyé une seconde fois.
    await this.store.put(S.pending, hashToken(pending.id), { ...pending, csrf: randomToken() }, { ttlMs })
    await this.store.put(S.ebayState, hashToken(state), { pendingId: pending.id }, { ttlMs })
    return state
  }

  async cancel(pending: PendingAuthorization): Promise<void> {
    await this.store.delete(S.pending, hashToken(pending.id))
  }

  /** Étape 3 : retour d'eBay. Renvoie la demande d'origine (usage unique). */
  async takeEbayState(state: string | null | undefined): Promise<PendingAuthorization | null> {
    const key = tokenKey(state)
    if (!key) return null
    const entry = await this.store.take<{ pendingId: string }>(S.ebayState, key)
    if (!entry) return null
    const pending = await this.store.take<PendingAuthorization>(S.pending, hashToken(entry.pendingId))
    return pending && pending.expiresAt >= this.now() ? pending : null
  }

  /** Étape 4 : le vendeur est connecté chez eBay → code à usage unique pour Claude. */
  async issueCode(pending: PendingAuthorization, sellerId: string): Promise<string> {
    const code = randomToken()
    const entry: IssuedCode = {
      clientId: pending.clientId,
      sellerId,
      codeChallenge: pending.codeChallenge,
      redirectUri: pending.redirectUri,
      scopes: pending.scopes,
      ...(pending.perso ? { perso: true } : {}),
      expiresAt: this.now() + CODE_TTL_MS
    }
    await this.store.put(S.codes, hashToken(code), entry, { ttlMs: CODE_TTL_MS, owner: sellerId })
    return code
  }

  // --- Étape 5 : /token -----------------------------------------------------------------------

  async challengeForAuthorizationCode(client: OAuthClientInformationFull, authorizationCode: string): Promise<string> {
    const key = tokenKey(authorizationCode)
    const entry = key ? await this.store.get<IssuedCode>(S.codes, key) : null
    if (!entry || entry.clientId !== client.client_id || entry.expiresAt < this.now()) {
      throw new InvalidGrantError('Invalid or expired authorization code')
    }
    return entry.codeChallenge
  }

  async exchangeAuthorizationCode(
    client: OAuthClientInformationFull,
    authorizationCode: string,
    _codeVerifier?: string,
    redirectUri?: string,
    resource?: URL
  ): Promise<OAuthTokens> {
    const key = tokenKey(authorizationCode)
    const entry = key ? await this.store.take<IssuedCode>(S.codes, key) : null // usage unique, même en cas d'échec
    if (!entry || entry.clientId !== client.client_id || entry.expiresAt < this.now()) {
      throw new InvalidGrantError('Invalid or expired authorization code')
    }
    if (redirectUri !== undefined && redirectUri !== entry.redirectUri) {
      throw new InvalidGrantError('redirect_uri does not match the authorization request')
    }
    this.checkResource(resource, entry.perso === true)
    return this.issueTokens(client.client_id, entry.sellerId, entry.scopes, entry.perso === true)
  }

  async exchangeRefreshToken(
    client: OAuthClientInformationFull,
    refreshToken: string,
    scopes?: string[],
    resource?: URL
  ): Promise<OAuthTokens> {
    const key = tokenKey(refreshToken)
    const grant = key ? await this.store.get<RefreshGrant>(S.refresh, key) : null
    if (!key || !grant || grant.clientId !== client.client_id) throw new InvalidGrantError('Invalid refresh token')
    this.checkResource(resource, grant.perso === true)
    // Rotation : l'ancien jeton ne sert qu'une fois (retrait atomique : deux demandes simultanées
    // ne peuvent pas l'utiliser toutes les deux).
    if (!(await this.store.take<RefreshGrant>(S.refresh, key))) throw new InvalidGrantError('Invalid refresh token')
    if (grant.expiresAt < this.now()) throw new InvalidGrantError('Expired refresh token')
    if (!(await this.hooks.hasEbayConnection(grant.sellerId))) {
      throw new InvalidGrantError('eBay connection missing or revoked: reconnect the connector')
    }
    const requested = scopes?.length ? scopes : grant.scopes
    if (requested.some((s) => !grant.scopes.includes(s))) throw new InvalidScopeError('Scope was not originally granted')
    return this.issueTokens(client.client_id, grant.sellerId, requested, grant.perso === true)
  }

  private async issueTokens(clientId: string, sellerId: string, scopes: string[], perso: boolean): Promise<OAuthTokens> {
    const now = this.now()
    const accessToken = randomToken()
    const refreshToken = randomToken()
    const ttl = this.settings.accessTokenTtlSeconds
    const refreshTtlMs = this.settings.refreshTokenTtlDays * 86_400_000
    const flag = perso ? { perso: true } : {}
    const access: AccessGrant = { clientId, sellerId, scopes, ...flag, expiresAt: now + ttl * 1000 }
    const grant: RefreshGrant = { clientId, sellerId, scopes, ...flag, createdAt: now, expiresAt: now + refreshTtlMs }
    await this.store.put(S.access, hashToken(accessToken), access, { ttlMs: ttl * 1000, owner: sellerId })
    await this.store.put(S.refresh, hashToken(refreshToken), grant, { ttlMs: refreshTtlMs, owner: sellerId })
    return { access_token: accessToken, token_type: 'Bearer', expires_in: ttl, refresh_token: refreshToken, scope: scopes.join(' ') }
  }

  // --- Vérification et révocation -------------------------------------------------------------

  async verifyAccessToken(token: string): Promise<AuthInfo> {
    const key = tokenKey(token)
    const grant = key ? await this.store.get<AccessGrant>(S.access, key) : null
    if (!grant || grant.expiresAt < this.now()) throw new InvalidTokenError('Invalid or expired access token')
    return {
      token,
      clientId: grant.clientId,
      scopes: grant.scopes,
      expiresAt: Math.floor(grant.expiresAt / 1000),
      resource: grant.perso ? this.settings.persoMcpUrl : this.settings.mcpUrl,
      extra: { sellerId: grant.sellerId }
    }
  }

  async revokeToken(client: OAuthClientInformationFull, request: OAuthTokenRevocationRequest): Promise<void> {
    const key = tokenKey(request.token)
    if (!key) return
    for (const scope of [S.access, S.refresh]) {
      const grant = await this.store.get<AccessGrant>(scope, key)
      if (grant?.clientId === client.client_id) await this.store.delete(scope, key)
    }
  }

  /** Coupe tous les accès d'un vendeur (connexion eBay révoquée, compte supprimé). */
  async revokeSeller(sellerId: string): Promise<void> {
    await this.store.deleteOwner(sellerId, [S.access, S.refresh, S.codes])
  }

  // --- Contrôles ------------------------------------------------------------------------------

  /**
   * Ressource visée : /perso/mcp (connecteur privé) ou /mcp (ListingFlow). Sans paramètre
   * « resource », la portée « messages » désigne le connecteur privé.
   */
  private isPersoRequest(resource: URL | undefined, scopes: string[] | undefined): boolean {
    if (!resource) return (scopes ?? []).includes(PERSO_SCOPE)
    if (sameResource(resource, this.settings.persoMcpUrl)) return true
    if (sameResource(resource, this.settings.mcpUrl)) return false
    throw new InvalidTargetError(`Unknown resource: ${encodeURI(resource.href)}`)
  }

  private checkResource(resource: URL | undefined, perso: boolean): void {
    if (!resource) return
    if (!sameResource(resource, perso ? this.settings.persoMcpUrl : this.settings.mcpUrl)) {
      throw new InvalidTargetError(`Unknown resource: ${encodeURI(resource.href)}`)
    }
  }

  private checkScopes(requested: string[] | undefined, perso: boolean): string[] {
    const asked = (requested ?? []).filter((s) => s !== 'offline_access')
    if (perso) {
      // Connecteur privé : une seule portée ; « annonces » (portée générale du serveur) est tolérée.
      if (asked.some((s) => s !== PERSO_SCOPE && s !== SCOPE)) throw new InvalidScopeError(`Unknown scope. Available scope: ${PERSO_SCOPE}`)
      return [PERSO_SCOPE]
    }
    if (asked.some((s) => s !== SCOPE)) throw new InvalidScopeError(`Unknown scope. Available scope: ${SCOPE}`)
    return [SCOPE]
  }
}
