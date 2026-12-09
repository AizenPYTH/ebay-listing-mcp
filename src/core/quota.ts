/**
 * Quota d'appels eBay : appels restants (Developer Analytics, application ET vendeur), corrigés
 * des appels émis par ce serveur depuis la dernière lecture, et contrôle d'un lot avant exécution.
 */
import { errorMessage } from '../errors.js'
import type { EbayContext } from '../ebay/context.js'
import { getAppRateLimits, getUserRateLimits, type RateResource } from '../ebay/rateLimits.js'
import type { RateLimiter } from './rateLimiter.js'

/** Estimation : clé d'appel (`trading:GetItem`, `rest:sell.inventory`) → nombre d'appels. */
export type CallEstimate = Record<string, number>

export function addCalls(estimate: CallEstimate, key: string, n: number): void {
  if (n > 0) estimate[key] = (estimate[key] ?? 0) + n
}

export interface QuotaSnapshot {
  fetchedAt: number
  app: RateResource[] | null
  user: RateResource[] | null
  errors: string[]
  countsAtFetch: Record<string, number>
}

interface Bucket {
  id: string
  label: string
  /** Clés d'appel comptées dans ce quota. */
  keys: (key: string) => boolean
  remaining: number
  limit: number
  reset: string | null
}

export interface QuotaLine {
  quota: string
  necessaires: number
  restants: number | null
  limite: number | null
  reinitialisation: string | null
}

export interface QuotaCheck {
  ok: boolean
  lignes: QuotaLine[]
  avertissements: string[]
  /** Plus petit rapport restants / nécessaires (1 ou plus = le lot passe). */
  ratio: number
}

const CACHE_MS = 5 * 60_000

function tightest(resource: RateResource): { remaining: number; limit: number; reset: string | null } | null {
  if (!resource.windows.length) return null
  const w = [...resource.windows].sort((a, b) => a.remaining - b.remaining)[0]
  return w ? { remaining: w.remaining, limit: w.limit, reset: w.reset } : null
}

function isTrading(r: RateResource): boolean {
  return /trading/i.test(r.apiContext) || /trading/i.test(r.apiName)
}

/** Trouve les quotas eBay qui s'appliquent à une clé d'appel. */
function bucketsFor(key: string, resources: RateResource[], source: string): Bucket[] {
  const out: Bucket[] = []
  if (key.startsWith('trading:')) {
    const call = key.slice('trading:'.length)
    const trading = resources.filter(isTrading)
    const exact = trading.find((r) => r.name.toLowerCase() === call.toLowerCase())
    const aggregate = trading.find((r) => /trading/i.test(r.name))
    for (const [r, shared] of [
      [exact, false],
      [aggregate, true]
    ] as const) {
      const t = r ? tightest(r) : null
      if (r && t) {
        out.push({
          id: `${source}:${r.apiName}:${r.name}`,
          label: shared ? `Trading API (tous appels, ${source})` : `Trading ${r.name} (${source})`,
          keys: shared ? (k) => k.startsWith('trading:') : (k) => k === key,
          ...t
        })
      }
    }
    return out
  }
  if (key.startsWith('rest:')) {
    const family = key.slice('rest:'.length)
    for (const r of resources) {
      if (r.name !== family && !r.name.startsWith(`${family}.`)) continue
      const t = tightest(r)
      if (t) out.push({ id: `${source}:${r.apiName}:${r.name}`, label: `${r.name} (${source})`, keys: (k) => k === key, ...t })
    }
  }
  return out
}

export class QuotaService {
  private cached: QuotaSnapshot | null = null

  constructor(
    private readonly ctx: EbayContext,
    private readonly limiter: RateLimiter,
    private readonly now: () => number = Date.now
  ) {}

  async snapshot(force = false): Promise<QuotaSnapshot> {
    if (!force && this.cached && this.now() - this.cached.fetchedAt < CACHE_MS) return this.cached
    const errors: string[] = []
    const app = await getAppRateLimits(this.ctx).catch((err: unknown) => {
      errors.push(`quota de l'application illisible : ${errorMessage(err)}`)
      return null
    })
    const user = await getUserRateLimits(this.ctx).catch((err: unknown) => {
      errors.push(`quota du vendeur illisible : ${errorMessage(err)}`)
      return null
    })
    this.cached = { fetchedAt: this.now(), app, user, errors, countsAtFetch: this.limiter.snapshot() }
    return this.cached
  }

  /** Appels émis par ce serveur depuis la lecture du quota, pour les clés concernées. */
  private usedSince(snapshot: QuotaSnapshot, match: (key: string) => boolean): number {
    const current = this.limiter.snapshot()
    let used = 0
    for (const [key, n] of Object.entries(current)) {
      if (match(key)) used += n - (snapshot.countsAtFetch[key] ?? 0)
    }
    return used
  }

  /** Quotas connus (application + vendeur), corrigés des appels émis depuis la lecture. */
  private bucketsForKey(snapshot: QuotaSnapshot, key: string): Bucket[] {
    const buckets = [
      ...bucketsFor(key, snapshot.app ?? [], 'application'),
      ...bucketsFor(key, snapshot.user ?? [], 'vendeur')
    ]
    return buckets.map((b) => ({ ...b, remaining: Math.max(0, b.remaining - this.usedSince(snapshot, b.keys)) }))
  }

  async check(estimate: CallEstimate): Promise<QuotaCheck> {
    const snapshot = await this.snapshot()
    const avertissements = [...snapshot.errors]
    const needed = new Map<string, { bucket: Bucket; n: number }>()
    for (const [key, n] of Object.entries(estimate)) {
      if (n <= 0 || key === 'oauth' || key === 'rest:developer.analytics') continue
      const buckets = this.bucketsForKey(snapshot, key)
      if (!buckets.length) {
        if (!snapshot.errors.length) {
          avertissements.push(`Quota inconnu pour ${key} : eBay le vérifiera pendant l'exécution (arrêt propre si la limite est atteinte).`)
        }
        continue
      }
      for (const bucket of buckets) {
        const entry = needed.get(bucket.id) ?? { bucket, n: 0 }
        entry.n += n
        needed.set(bucket.id, entry)
      }
    }
    let ratio = Number.POSITIVE_INFINITY
    const lignes: QuotaLine[] = []
    for (const { bucket, n } of needed.values()) {
      ratio = Math.min(ratio, bucket.remaining / n)
      lignes.push({ quota: bucket.label, necessaires: n, restants: bucket.remaining, limite: bucket.limit, reinitialisation: bucket.reset })
    }
    return { ok: ratio >= 1, lignes, avertissements, ratio }
  }

  /** Vue complète pour l'outil quota_api. */
  async report(force = false): Promise<{
    lu: string
    erreurs: string[]
    quotas: Array<{ source: string; api: string; appel: string; restants: number; limite: number; reinitialisation: string | null }>
  }> {
    const snapshot = await this.snapshot(force)
    const quotas: Array<{ source: string; api: string; appel: string; restants: number; limite: number; reinitialisation: string | null }> = []
    for (const [source, list] of [
      ['application', snapshot.app],
      ['vendeur', snapshot.user]
    ] as const) {
      for (const r of list ?? []) {
        const t = tightest(r)
        if (!t) continue
        quotas.push({ source, api: `${r.apiContext}/${r.apiName}`, appel: r.name, restants: t.remaining, limite: t.limit, reinitialisation: t.reset })
      }
    }
    return { lu: new Date(snapshot.fetchedAt).toISOString(), erreurs: snapshot.errors, quotas }
  }
}

/** Message de refus d'un lot trop gros pour le quota restant, avec découpage proposé. */
export function quotaRefusal(check: QuotaCheck, listings: number): string {
  const worst = check.lignes
    .filter((l) => l.restants !== null && l.restants < l.necessaires)
    .map((l) => `${l.quota} : ${l.necessaires} appels nécessaires, ${l.restants} restants${l.reinitialisation ? ` (réinitialisation ${l.reinitialisation})` : ''}`)
  const max = Math.max(0, Math.floor(listings * check.ratio))
  return (
    `Lot refusé : il dépasse le quota d'appels eBay restant aujourd'hui. ${worst.join(' ; ')}. ` +
    (max > 0
      ? `Découpe-le en lots de ${max} annonce${max > 1 ? 's' : ''} maximum, ou attends la réinitialisation du quota.`
      : 'Attends la réinitialisation du quota.')
  )
}
