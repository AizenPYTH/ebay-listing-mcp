/**
 * Limiteur de débit : espace les appels eBay pour ne jamais dépasser N appels par minute,
 * et compte les appels réellement émis (par API) pour les rapports.
 */
import type { CallKind } from '../ebay/context.js'
import { EbayRateLimitError } from '../errors.js'

export interface Clock {
  now(): number
  sleep(ms: number): Promise<void>
}

export const realClock: Clock = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms))
}

export function callKey(kind: CallKind): string {
  if (kind.api === 'trading') return `trading:${kind.call}`
  if (kind.api === 'rest') return `rest:${kind.family}`
  return 'oauth'
}

export class RateLimiter {
  private nextSlot = 0
  private readonly intervalMs: number
  private readonly counts = new Map<string, number>()
  private day = ''
  private dayCount = 0

  /**
   * @param dailyLimit Serveur en ligne : plafond d'appels eBay par vendeur et par jour (UTC), pour
   * qu'un seul vendeur ne puisse pas épuiser le quota commun de l'application. null = sans plafond.
   */
  constructor(
    callsPerMinute: number,
    private readonly clock: Clock = realClock,
    private readonly dailyLimit: number | null = null
  ) {
    this.intervalMs = 60_000 / Math.max(1, callsPerMinute)
  }

  async acquire(kind: CallKind): Promise<void> {
    const key = callKey(kind)
    if (kind.api !== 'oauth' && this.dailyLimit !== null) {
      const today = new Date(this.clock.now()).toISOString().slice(0, 10)
      if (today !== this.day) {
        this.day = today
        this.dayCount = 0
      }
      if (this.dayCount >= this.dailyLimit) {
        throw new EbayRateLimitError(
          `Limite quotidienne du service atteinte (${this.dailyLimit} appels eBay par vendeur et par jour). Réessaie demain (remise à zéro à minuit UTC).`
        )
      }
      this.dayCount++
    }
    this.counts.set(key, (this.counts.get(key) ?? 0) + 1)
    if (kind.api === 'oauth') return
    const now = this.clock.now()
    const slot = Math.max(now, this.nextSlot)
    this.nextSlot = slot + this.intervalMs
    const wait = slot - now
    if (wait > 0) await this.clock.sleep(wait)
  }

  /** Nombre d'appels émis depuis le démarrage, par clé (`trading:GetItem`, `rest:sell.inventory`…). */
  snapshot(): Record<string, number> {
    return Object.fromEntries(this.counts)
  }
}
