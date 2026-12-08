/**
 * Developer Analytics API : appels restants par API et par appel, pour l'application
 * (jeton applicatif) et pour le vendeur (jeton utilisateur).
 */
import type { EbayContext } from './context.js'
import { restRequest } from './http.js'

export interface RateWindow {
  count: number
  limit: number
  remaining: number
  /** Date de réinitialisation (ISO). */
  reset: string | null
  windowSeconds: number
}

export interface RateResource {
  apiContext: string
  apiName: string
  name: string
  windows: RateWindow[]
}

interface RawRateLimits {
  rateLimits?: Array<{
    apiContext?: string
    apiName?: string
    resources?: Array<{
      name?: string
      rates?: Array<{ count?: number; limit?: number; remaining?: number; reset?: string; timeWindow?: number }>
    }>
  }>
}

export function parseRateLimits(data: RawRateLimits | null): RateResource[] {
  const out: RateResource[] = []
  for (const api of data?.rateLimits ?? []) {
    for (const r of api.resources ?? []) {
      if (!r.name) continue
      out.push({
        apiContext: api.apiContext ?? '',
        apiName: api.apiName ?? '',
        name: r.name,
        windows: (r.rates ?? [])
          .filter((w) => typeof w.limit === 'number')
          .map((w) => ({
            count: w.count ?? 0,
            limit: w.limit ?? 0,
            remaining: w.remaining ?? Math.max(0, (w.limit ?? 0) - (w.count ?? 0)),
            reset: w.reset ?? null,
            windowSeconds: w.timeWindow ?? 86_400
          }))
      })
    }
  }
  return out
}

export async function getAppRateLimits(ctx: EbayContext): Promise<RateResource[]> {
  const data = await restRequest<RawRateLimits>(ctx, 'GET', '/developer/analytics/v1_beta/rate_limit/', {
    family: 'developer.analytics',
    auth: 'app'
  })
  return parseRateLimits(data)
}

export async function getUserRateLimits(ctx: EbayContext): Promise<RateResource[]> {
  const data = await restRequest<RawRateLimits>(ctx, 'GET', '/developer/analytics/v1_beta/user_rate_limit/', {
    family: 'developer.analytics',
    auth: 'user'
  })
  return parseRateLimits(data)
}
