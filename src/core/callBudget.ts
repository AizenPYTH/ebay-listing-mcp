/**
 * Plafonds journaliers d'appels eBay du connecteur en ligne, comptés dans PostgreSQL (donc
 * communs à toutes les instances Vercel) :
 *  - par vendeur (USER_DAILY_CALL_LIMIT, 1 000 par défaut) : un vendeur ne peut pas épuiser le
 *    quota commun de l'application ;
 *  - global pour la Trading API (GLOBAL_TRADING_DAILY_LIMIT, 4 500 par défaut), en dessous du
 *    quota de l'application eBay (5 000 par jour avant augmentation) pour garder une marge.
 * Remise à zéro à minuit UTC. Un appel refusé n'est jamais envoyé à eBay.
 */
import type { CallKind } from '../ebay/context.js'
import { EbayRateLimitError } from '../errors.js'
import type { SharedStore } from '../storage/docStore.js'

export interface CallBudget {
  /** Réserve un appel ; lève EbayRateLimitError si un plafond est atteint. */
  consume(kind: CallKind): Promise<void>
}

export interface CallLimits {
  perSellerDaily: number
  tradingGlobalDaily: number
}

const TWO_DAYS = 2 * 86_400_000

export function utcDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10)
}

export class SharedCallBudget implements CallBudget {
  constructor(
    private readonly store: SharedStore,
    private readonly sellerId: string,
    private readonly limits: CallLimits,
    private readonly now: () => number = Date.now
  ) {}

  async consume(kind: CallKind): Promise<void> {
    if (kind.api === 'oauth') return
    const day = utcDay(this.now())
    const sellerCounter = `seller:${this.sellerId}:${day}`
    if ((await this.store.increment(sellerCounter, this.limits.perSellerDaily, TWO_DAYS, this.sellerId)) === null) {
      throw new EbayRateLimitError(
        `Limite quotidienne du service atteinte pour ce compte (${this.limits.perSellerDaily} appels eBay par jour). Réessaie demain (remise à zéro à minuit UTC).`
      )
    }
    if (kind.api === 'trading' && (await this.store.increment(`trading:${day}`, this.limits.tradingGlobalDaily, TWO_DAYS)) === null) {
      await this.store.refund(sellerCounter) // l'appel n'aura pas lieu : il ne compte pas pour le vendeur
      throw new EbayRateLimitError(
        'Le service a atteint sa limite quotidienne commune d’appels eBay (Trading API). Réessaie demain (remise à zéro à minuit UTC) ; rien n’a été envoyé à eBay pour cet appel.'
      )
    }
  }
}

/** Usage du jour (page d'état pour l'éditeur, sans donnée personnelle). */
export async function tradingUsage(store: SharedStore, now: number): Promise<number> {
  return store.readCounter(`trading:${utcDay(now)}`)
}
