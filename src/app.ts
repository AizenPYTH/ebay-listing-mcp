/** Assemble les dépendances d'un vendeur à partir de la configuration locale. */
import { join } from 'node:path'
import { missingCredentialsMessage, type LoadedConfig } from './config.js'
import { BackupStore } from './core/backups.js'
import { JsonCache } from './core/cache.js'
import { ConfirmationRegistry } from './core/confirmation.js'
import { OperationManager } from './core/operations.js'
import { QuotaService } from './core/quota.js'
import { RateLimiter, realClock, type Clock } from './core/rateLimiter.js'
import { redactor as sharedRedactor, type Redactor } from './core/redact.js'
import { ConfigError } from './errors.js'
import { SellerSession, type SessionOptions } from './ebay/session.js'
import { defaultKeyProvider, FileTokenStore, sellerDir, type TokenStore } from './ebay/tokenStore.js'
import { ActiveListingIndex } from './listings/activeIndex.js'
import type { Deps } from './listings/deps.js'
import { PictureStore } from './listings/pictureStore.js'
import { SourceRegistry } from './listings/sources.js'

export interface BuildOptions {
  sellerId?: string
  fetchImpl?: typeof fetch
  tokenStore?: TokenStore
  redactor?: Redactor
  clock?: Clock
  waitMs?: number
  loggedOut?: SessionOptions['loggedOut']
  /** Plafond d'appels eBay par jour pour ce vendeur (serveur en ligne). */
  dailyCallLimit?: number
}

export function buildDeps(loaded: LoadedConfig, options: BuildOptions = {}): Deps {
  if (!loaded.app) throw new ConfigError(missingCredentialsMessage(loaded))
  const server = loaded.server
  const sellerId = options.sellerId ?? 'default'
  const dir = sellerDir(server.dataDir, sellerId)
  const clock = options.clock ?? realClock
  const now = () => clock.now()
  const redactor = options.redactor ?? sharedRedactor
  const limiter = new RateLimiter(server.callsPerMinute, clock, options.dailyCallLimit ?? null)
  const tokenStore = options.tokenStore ?? new FileTokenStore(server.dataDir, defaultKeyProvider())
  const ctx = new SellerSession({ app: loaded.app, server, tokenStore, sellerId, fetchImpl: options.fetchImpl, limiter, redactor, now, loggedOut: options.loggedOut })
  return {
    ctx,
    config: server,
    limiter,
    cache: new JsonCache(join(server.dataDir, 'cache'), now),
    index: new ActiveListingIndex(ctx, now),
    sources: new SourceRegistry(dir),
    pictures: new PictureStore(dir, now),
    confirmations: new ConfirmationRegistry(now),
    quota: new QuotaService(ctx, limiter, now),
    operations: new OperationManager(join(dir, 'operations'), now),
    backups: new BackupStore(join(dir, 'backups')),
    now,
    waitMs: options.waitMs ?? 45_000
  }
}
