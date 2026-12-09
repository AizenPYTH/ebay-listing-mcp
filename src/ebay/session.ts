/**
 * Session d'un vendeur : implémente `EbayContext` à partir des identifiants de l'application,
 * du `TokenStore` (un enregistrement par vendeur) et du limiteur de débit.
 */
import type { AppCredentials, ServerConfig } from '../config.js'
import { NotLoggedInError } from '../errors.js'
import { RateLimiter } from '../core/rateLimiter.js'
import type { Redactor } from '../core/redact.js'
import type { CallKind, EbayContext } from './context.js'
import { refreshUserToken, requestAppToken } from './oauth.js'
import type { TokenStore } from './tokenStore.js'

export interface SessionOptions {
  app: AppCredentials
  server: ServerConfig
  tokenStore: TokenStore
  sellerId?: string
  fetchImpl?: typeof fetch
  limiter?: RateLimiter
  redactor?: Redactor
  now?: () => number
  /**
   * Serveur en ligne : message montré quand la connexion eBay manque ou a été révoquée (au lieu de
   * « lance login »), et action à mener (révoquer l'accès Claude pour forcer une reconnexion).
   */
  loggedOut?: { message: string; onLoggedOut?: () => Promise<void> | void }
}

export class SellerSession implements EbayContext {
  readonly sellerId: string
  readonly environment
  readonly marketplaceId: string
  readonly siteId: string
  readonly currency: string
  readonly contentLanguage: string
  readonly fetch: typeof fetch
  readonly limiter: RateLimiter

  private userToken: { value: string; expiresAt: number } | null = null
  private appToken: { value: string; expiresAt: number } | null = null
  private userTokenPending: Promise<string> | null = null
  private readonly now: () => number

  constructor(private readonly options: SessionOptions) {
    this.sellerId = options.sellerId ?? 'default'
    this.environment = options.server.environment
    this.marketplaceId = options.server.marketplaceId
    this.siteId = options.server.siteId
    this.currency = options.server.currency
    this.contentLanguage = options.server.contentLanguage
    this.fetch = options.fetchImpl ?? globalThis.fetch.bind(globalThis)
    this.limiter = options.limiter ?? new RateLimiter(options.server.callsPerMinute)
    this.now = options.now ?? Date.now
    options.redactor?.add(options.app.clientSecret)
  }

  beforeCall(kind: CallKind): Promise<void> {
    return this.limiter.acquire(kind)
  }

  async getUserAccessToken(): Promise<string> {
    if (this.userToken && this.userToken.expiresAt > this.now() + 30_000) return this.userToken.value
    // Un seul rafraîchissement à la fois, même si plusieurs appels partent ensemble.
    this.userTokenPending ??= this.refreshUser().finally(() => {
      this.userTokenPending = null
    })
    return this.userTokenPending
  }

  private async refreshUser(): Promise<string> {
    try {
      return await this.loadAndRefreshUser()
    } catch (err) {
      const loggedOut = this.options.loggedOut
      if (!(err instanceof NotLoggedInError) || !loggedOut) throw err
      await loggedOut.onLoggedOut?.()
      throw new NotLoggedInError(loggedOut.message)
    }
  }

  private async loadAndRefreshUser(): Promise<string> {
    const stored = await this.options.tokenStore.load(this.sellerId)
    if (!stored) {
      throw new NotLoggedInError('Aucun compte eBay connecté. Lance « npx ebay-listing-mcp login » dans un terminal.')
    }
    if (stored.environment !== this.environment) {
      throw new NotLoggedInError(
        `Le compte connecté est en ${stored.environment}, mais EBAY_ENVIRONMENT vaut ${this.environment}. Relance « ebay-listing-mcp login ».`
      )
    }
    this.options.redactor?.add(stored.refreshToken)
    await this.beforeCall({ api: 'oauth' })
    const token = await refreshUserToken(this.fetch, this.environment, this.options.app, stored.refreshToken)
    this.options.redactor?.add(token.accessToken)
    if (token.refreshToken && token.refreshToken !== stored.refreshToken) {
      this.options.redactor?.add(token.refreshToken)
      await this.options.tokenStore.save(this.sellerId, {
        ...stored,
        refreshToken: token.refreshToken,
        refreshTokenExpiresAt: token.refreshTokenExpiresAt ?? stored.refreshTokenExpiresAt,
        savedAt: new Date(this.now()).toISOString()
      })
    }
    this.userToken = { value: token.accessToken, expiresAt: token.expiresAt }
    return token.accessToken
  }

  async getAppAccessToken(): Promise<string> {
    if (this.appToken && this.appToken.expiresAt > this.now() + 30_000) return this.appToken.value
    await this.beforeCall({ api: 'oauth' })
    const token = await requestAppToken(this.fetch, this.environment, this.options.app)
    this.options.redactor?.add(token.accessToken)
    this.appToken = { value: token.accessToken, expiresAt: token.expiresAt }
    return token.accessToken
  }
}
