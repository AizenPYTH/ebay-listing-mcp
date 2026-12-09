/** Assemble les dépendances d'un vendeur à partir de la configuration (locale ou en ligne). */
import { join } from 'node:path'
import { missingCredentialsMessage, type LoadedConfig } from './config.js'
import { BackupStore } from './core/backups.js'
import { JsonCache } from './core/cache.js'
import { SharedCallBudget, type CallLimits } from './core/callBudget.js'
import { ConfirmationRegistry, CONFIRMATION_TTL_MS } from './core/confirmation.js'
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
import { FileDocStore, MemoryDocStore, type DocStore, type SharedStore } from './storage/docStore.js'

/** Connecteur en ligne : tout l'état est partagé (PostgreSQL), rien sur le disque de l'instance. */
export interface RemoteStorage {
  store: SharedStore
  limits: CallLimits
  /** Durée de travail maximale d'une opération (ms), sous la durée maximale de la fonction. */
  operationTimeBudgetMs: number
  /** Au-delà, une opération encore « en_cours » a forcément été coupée (ms). */
  operationLeaseMs: number
  /** Garder l'instance active jusqu'à la fin d'une opération (Vercel : waitUntil). */
  keepAlive?: (promise: Promise<unknown>) => void
}

export interface BuildOptions {
  sellerId?: string
  fetchImpl?: typeof fetch
  tokenStore?: TokenStore
  redactor?: Redactor
  clock?: Clock
  waitMs?: number
  loggedOut?: SessionOptions['loggedOut']
  remote?: RemoteStorage
}

export function buildDeps(loaded: LoadedConfig, options: BuildOptions = {}): Deps {
  if (!loaded.app) throw new ConfigError(missingCredentialsMessage(loaded))
  const server = loaded.server
  const sellerId = options.sellerId ?? 'default'
  sellerDir(server.dataDir, sellerId) // valide l'identifiant
  const scope = `sellers/${sellerId}`
  const clock = options.clock ?? realClock
  const now = () => clock.now()
  const redactor = options.redactor ?? sharedRedactor
  const remote = options.remote
  const store: DocStore = remote?.store ?? new FileDocStore(server.dataDir)
  const budget = remote ? new SharedCallBudget(remote.store, sellerId, remote.limits, now) : null
  const limiter = new RateLimiter(server.callsPerMinute, clock, budget)
  const tokenStore = options.tokenStore ?? new FileTokenStore(server.dataDir, defaultKeyProvider())
  const ctx = new SellerSession({ app: loaded.app, server, tokenStore, sellerId, fetchImpl: options.fetchImpl, limiter, redactor, now, loggedOut: options.loggedOut })
  return {
    ctx,
    config: server,
    limiter,
    // En ligne : cache en mémoire seulement (données publiques eBay : catégories, caractéristiques).
    cache: new JsonCache(remote ? null : join(server.dataDir, 'cache'), now),
    index: new ActiveListingIndex(ctx, now),
    sources: new SourceRegistry(store, scope, { perItem: Boolean(remote) }),
    pictures: new PictureStore(store, scope, now),
    confirmations: new ConfirmationRegistry(now, CONFIRMATION_TTL_MS, remote ? remote.store : new MemoryDocStore(now), `${scope}/confirmations`),
    quota: new QuotaService(ctx, limiter, now),
    operations: new OperationManager(
      store,
      `${scope}/operations`,
      now,
      remote
        ? {
            lock: { store: remote.store, name: `write:${sellerId}`, owner: sellerId },
            timeBudgetMs: remote.operationTimeBudgetMs,
            leaseMs: remote.operationLeaseMs,
            keepAlive: remote.keepAlive
          }
        : {}
    ),
    backups: new BackupStore(store, `${scope}/backups`, { perItem: Boolean(remote) }),
    now,
    waitMs: options.waitMs ?? 45_000
  }
}
