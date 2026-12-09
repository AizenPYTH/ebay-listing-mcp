/**
 * Serveur d'autorisation OAuth 2.1 du connecteur en ligne.
 *
 * Claude (ou tout client MCP) s'enregistre (DCR), puis envoie le vendeur sur /authorize. Le vendeur
 * confirme sur NOTRE page, se connecte chez eBay, et revient sur /ebay/callback. Ses jetons eBay
 * restent ici, chiffrés ; Claude ne reçoit que des jetons émis par ce serveur :
 *  - jeton d'accès : 1 h, en mémoire seulement (après un redémarrage, Claude le renouvelle) ;
 *  - jeton de renouvellement : enregistré sous forme d'EMPREINTE SHA-256 (jamais en clair),
 *    à usage unique (rotation à chaque renouvellement).
 * Les adresses de retour sont limitées à Claude et aux adresses locales : un site tiers ne peut
 * pas se servir de ce serveur pour obtenir l'accès eBay d'un vendeur.
 * Les messages d'erreur OAuth sont en ASCII (RFC 6749 ; ils peuvent aller dans un en-tête HTTP).
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { Response } from 'express'
import type { OAuthRegisteredClientsStore } from '@modelcontextprotocol/sdk/server/auth/clients.js'
import {
  InvalidClientMetadataError,
  InvalidGrantError,
  InvalidScopeError,
  InvalidTargetError,
  InvalidTokenError,
  TemporarilyUnavailableError
} from '@modelcontextprotocol/sdk/server/auth/errors.js'
import type { AuthorizationParams, OAuthServerProvider } from '@modelcontextprotocol/sdk/server/auth/provider.js'
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js'
import type { OAuthClientInformationFull, OAuthTokenRevocationRequest, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js'
import { readJson, writeJsonAtomic } from '../core/jsonFile.js'
import { isAllowedRedirect, type RemoteSettings } from './settings.js'

export const SCOPE = 'annonces'
const CODE_TTL_MS = 5 * 60_000
const PENDING_TTL_MS = 15 * 60_000
const MAX_PENDING = 5_000

export function randomToken(): string {
  return randomBytes(32).toString('base64url')
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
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
  expiresAt: number
}

interface IssuedCode {
  clientId: string
  sellerId: string
  codeChallenge: string
  redirectUri: string
  scopes: string[]
  expiresAt: number
}

interface AccessGrant {
  clientId: string
  sellerId: string
  scopes: string[]
  expiresAt: number
}

interface RefreshGrant extends AccessGrant {
  createdAt: number
}

const CLIENT_ID_RE = /^[A-Za-z0-9_-]{8,64}$/
const HASH_RE = /^[0-9a-f]{64}$/

/** Clients OAuth enregistrés (un fichier par client). */
export class FileClientsStore implements OAuthRegisteredClientsStore {
  constructor(
    private readonly dir: string,
    private readonly settings: RemoteSettings
  ) {}

  async getClient(clientId: string): Promise<OAuthClientInformationFull | undefined> {
    if (!CLIENT_ID_RE.test(clientId)) return undefined
    return (await readJson<OAuthClientInformationFull>(join(this.dir, `${clientId}.json`)).catch(() => null)) ?? undefined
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
    await writeJsonAtomic(join(this.dir, `${full.client_id}.json`), stored)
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
  readonly clientsStore: FileClientsStore
  private readonly pending = new Map<string, PendingAuthorization>()
  private readonly ebayStates = new Map<string, { pendingId: string; expiresAt: number }>()
  private readonly codes = new Map<string, IssuedCode>()
  private readonly access = new Map<string, AccessGrant>()
  private readonly refreshDir: string

  constructor(
    private readonly settings: RemoteSettings,
    dataDir: string,
    private readonly hooks: ProviderHooks,
    private readonly now: () => number = Date.now
  ) {
    this.clientsStore = new FileClientsStore(join(dataDir, 'oauth', 'clients'), settings)
    this.refreshDir = join(dataDir, 'oauth', 'refresh')
  }

  // --- Étape 1 : /authorize → page de consentement --------------------------------------------

  async authorize(client: OAuthClientInformationFull, params: AuthorizationParams, res: Response): Promise<void> {
    this.checkResource(params.resource)
    const scopes = this.checkScopes(params.scopes)
    this.purge()
    if (this.pending.size >= MAX_PENDING) throw new TemporarilyUnavailableError('Too many pending authorizations, retry in a few minutes')
    const pending: PendingAuthorization = {
      id: randomToken(),
      csrf: randomToken(),
      clientId: client.client_id,
      clientName: client.client_name?.trim() || 'Application inconnue',
      redirectUri: params.redirectUri,
      state: params.state,
      codeChallenge: params.codeChallenge,
      scopes,
      expiresAt: this.now() + PENDING_TTL_MS
    }
    this.pending.set(pending.id, pending)
    this.hooks.renderConsent(res, pending)
  }

  /** Étape 2 : réponse du vendeur sur la page de consentement. */
  takePending(id: string, csrf: string): PendingAuthorization | null {
    const pending = this.pending.get(id)
    if (!pending || pending.expiresAt < this.now() || !safeEqual(pending.csrf, csrf)) return null
    return pending
  }

  /** Le vendeur accepte : on retient la demande le temps du passage chez eBay. */
  startEbayLogin(pending: PendingAuthorization): string {
    const state = randomToken()
    pending.csrf = randomToken() // le formulaire ne peut pas être renvoyé une seconde fois
    this.ebayStates.set(state, { pendingId: pending.id, expiresAt: pending.expiresAt })
    return state
  }

  cancel(pending: PendingAuthorization): void {
    this.pending.delete(pending.id)
  }

  /** Étape 3 : retour d'eBay. Renvoie la demande d'origine (usage unique). */
  takeEbayState(state: string | null | undefined): PendingAuthorization | null {
    if (!state) return null
    const entry = this.ebayStates.get(state)
    this.ebayStates.delete(state)
    if (!entry || entry.expiresAt < this.now()) return null
    const pending = this.pending.get(entry.pendingId) ?? null
    this.pending.delete(entry.pendingId)
    return pending
  }

  /** Étape 4 : le vendeur est connecté chez eBay → code à usage unique pour Claude. */
  issueCode(pending: PendingAuthorization, sellerId: string): string {
    const code = randomToken()
    this.codes.set(hashToken(code), {
      clientId: pending.clientId,
      sellerId,
      codeChallenge: pending.codeChallenge,
      redirectUri: pending.redirectUri,
      scopes: pending.scopes,
      expiresAt: this.now() + CODE_TTL_MS
    })
    return code
  }

  // --- Étape 5 : /token -----------------------------------------------------------------------

  async challengeForAuthorizationCode(client: OAuthClientInformationFull, authorizationCode: string): Promise<string> {
    const entry = this.codes.get(hashToken(authorizationCode))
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
    const key = hashToken(authorizationCode)
    const entry = this.codes.get(key)
    this.codes.delete(key) // usage unique, même en cas d'échec
    if (!entry || entry.clientId !== client.client_id || entry.expiresAt < this.now()) {
      throw new InvalidGrantError('Invalid or expired authorization code')
    }
    if (redirectUri !== undefined && redirectUri !== entry.redirectUri) {
      throw new InvalidGrantError('redirect_uri does not match the authorization request')
    }
    this.checkResource(resource)
    return this.issueTokens(client.client_id, entry.sellerId, entry.scopes)
  }

  async exchangeRefreshToken(
    client: OAuthClientInformationFull,
    refreshToken: string,
    scopes?: string[],
    resource?: URL
  ): Promise<OAuthTokens> {
    this.checkResource(resource)
    const file = join(this.refreshDir, `${hashToken(refreshToken)}.json`)
    const grant = await readJson<RefreshGrant>(file).catch(() => null)
    if (!grant || grant.clientId !== client.client_id) throw new InvalidGrantError('Invalid refresh token')
    await rm(file, { force: true }) // rotation : l'ancien jeton ne sert qu'une fois
    if (grant.expiresAt < this.now()) throw new InvalidGrantError('Expired refresh token')
    if (!(await this.hooks.hasEbayConnection(grant.sellerId))) {
      throw new InvalidGrantError('eBay connection missing or revoked: reconnect the connector')
    }
    const requested = scopes?.length ? scopes : grant.scopes
    if (requested.some((s) => !grant.scopes.includes(s))) throw new InvalidScopeError('Scope was not originally granted')
    return this.issueTokens(client.client_id, grant.sellerId, requested)
  }

  private async issueTokens(clientId: string, sellerId: string, scopes: string[]): Promise<OAuthTokens> {
    const now = this.now()
    const accessToken = randomToken()
    const refreshToken = randomToken()
    const ttl = this.settings.accessTokenTtlSeconds
    this.access.set(hashToken(accessToken), { clientId, sellerId, scopes, expiresAt: now + ttl * 1000 })
    const grant: RefreshGrant = {
      clientId,
      sellerId,
      scopes,
      createdAt: now,
      expiresAt: now + this.settings.refreshTokenTtlDays * 86_400_000
    }
    await writeJsonAtomic(join(this.refreshDir, `${hashToken(refreshToken)}.json`), grant)
    return { access_token: accessToken, token_type: 'Bearer', expires_in: ttl, refresh_token: refreshToken, scope: scopes.join(' ') }
  }

  // --- Vérification et révocation -------------------------------------------------------------

  async verifyAccessToken(token: string): Promise<AuthInfo> {
    const grant = this.access.get(hashToken(token))
    if (!grant || grant.expiresAt < this.now()) throw new InvalidTokenError('Invalid or expired access token')
    return {
      token,
      clientId: grant.clientId,
      scopes: grant.scopes,
      expiresAt: Math.floor(grant.expiresAt / 1000),
      resource: this.settings.mcpUrl,
      extra: { sellerId: grant.sellerId }
    }
  }

  async revokeToken(client: OAuthClientInformationFull, request: OAuthTokenRevocationRequest): Promise<void> {
    const key = hashToken(request.token)
    const grant = this.access.get(key)
    if (grant?.clientId === client.client_id) this.access.delete(key)
    const file = join(this.refreshDir, `${key}.json`)
    const refresh = await readJson<RefreshGrant>(file).catch(() => null)
    if (refresh?.clientId === client.client_id) await rm(file, { force: true })
  }

  /** Coupe tous les accès d'un vendeur (connexion eBay révoquée, compte supprimé). */
  async revokeSeller(sellerId: string): Promise<void> {
    for (const [key, grant] of this.access) if (grant.sellerId === sellerId) this.access.delete(key)
    for (const [key, code] of this.codes) if (code.sellerId === sellerId) this.codes.delete(key)
    const files = await readdir(this.refreshDir).catch(() => [] as string[])
    for (const name of files) {
      if (!HASH_RE.test(name.replace(/\.json$/, ''))) continue
      const file = join(this.refreshDir, name)
      const grant = await readJson<RefreshGrant>(file).catch(() => null)
      if (grant?.sellerId === sellerId) await rm(file, { force: true })
    }
  }

  // --- Contrôles ------------------------------------------------------------------------------

  private checkResource(resource: URL | undefined): void {
    if (!resource) return
    const norm = (u: string) => u.replace(/#.*$/, '').replace(/\/$/, '')
    if (norm(resource.href) !== norm(this.settings.mcpUrl.href)) {
      throw new InvalidTargetError(`Unknown resource: ${encodeURI(resource.href)}`)
    }
  }

  private checkScopes(requested: string[] | undefined): string[] {
    const asked = (requested ?? []).filter((s) => s !== 'offline_access')
    if (asked.some((s) => s !== SCOPE)) throw new InvalidScopeError(`Unknown scope. Available scope: ${SCOPE}`)
    return [SCOPE]
  }

  private purge(): void {
    const now = this.now()
    for (const [k, v] of this.pending) if (v.expiresAt < now) this.pending.delete(k)
    for (const [k, v] of this.ebayStates) if (v.expiresAt < now) this.ebayStates.delete(k)
    for (const [k, v] of this.codes) if (v.expiresAt < now) this.codes.delete(k)
    for (const [k, v] of this.access) if (v.expiresAt < now) this.access.delete(k)
  }
}
