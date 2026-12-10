/** Dépendances partagées par les outils (un jeu par vendeur). */
import type { ServerConfig } from '../config.js'
import type { BackupStore } from '../core/backups.js'
import type { JsonCache } from '../core/cache.js'
import type { ConfirmationRegistry } from '../core/confirmation.js'
import type { OperationManager } from '../core/operations.js'
import type { QuotaService } from '../core/quota.js'
import type { RateLimiter } from '../core/rateLimiter.js'
import type { EbayContext } from '../ebay/context.js'
import type { ActiveListingIndex } from './activeIndex.js'
import type { PhotoLots } from '../remote/photoLots.js'
import type { ReturnDesk } from '../returns/desk.js'
import type { PictureStore } from './pictureStore.js'
import type { SourceRegistry } from './sources.js'

export interface Deps {
  ctx: EbayContext
  config: ServerConfig
  limiter: RateLimiter
  cache: JsonCache
  index: ActiveListingIndex
  sources: SourceRegistry
  pictures: PictureStore
  confirmations: ConfirmationRegistry
  quota: QuotaService
  operations: OperationManager
  backups: BackupStore
  now: () => number
  /** Attente maximale d'une opération avant de rendre la main (ms). */
  waitMs: number
  /** Lots de photos envoyées par lien (connecteur en ligne uniquement). */
  photoLots?: PhotoLots
  /** Bordereaux de retour (connecteur privé uniquement). */
  returns?: ReturnDesk
}
