/**
 * Un espace par vendeur : ses dépendances (session eBay, confirmations, opérations, sauvegardes)
 * et son propre masqueur de secrets. Les espaces inactifs sont libérés de la mémoire (jamais
 * pendant une opération en cours).
 */
import { createHash } from 'node:crypto'
import { readdir, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { buildDeps } from '../app.js'
import type { LoadedConfig } from '../config.js'
import { readJson, writeJsonAtomic } from '../core/jsonFile.js'
import { Redactor } from '../core/redact.js'
import type { EbayEnvironment } from '../config.js'
import { sellerDir, type TokenStore } from '../ebay/tokenStore.js'
import type { Deps } from '../listings/deps.js'

export const RECONNECT_MESSAGE =
  'Connexion eBay absente, expirée ou révoquée. Dans Claude : Paramètres → Connecteurs → ce connecteur → Déconnecter, puis Se connecter.'

const IDLE_MS = 30 * 60_000
const RETENTION_MS = 30 * 86_400_000

/** Identifiant interne d'un vendeur : empreinte de son identifiant eBay immuable (pas de donnée brute dans les chemins). */
export function sellerIdFor(environment: EbayEnvironment, ebayUserId: string): string {
  return `u${createHash('sha256').update(`${environment}:${ebayUserId}`).digest('hex').slice(0, 40)}`
}

export interface SellerProfile {
  ebayUserId: string
  username: string | null
  environment: EbayEnvironment
  connectedAt: string
}

export interface Tenant {
  deps: Deps
  redactor: Redactor
}

export interface TenantOptions {
  fetchImpl?: typeof fetch
  now?: () => number
  waitMs?: number
  dailyCallLimit?: number
  /** Appelé quand eBay refuse la connexion du vendeur (jeton révoqué) : couper l'accès Claude. */
  onLoggedOut(sellerId: string): Promise<void>
}

export class Tenants {
  private readonly entries = new Map<string, { tenant: Promise<Tenant>; lastUsed: number }>()
  private readonly now: () => number

  constructor(
    private readonly loaded: LoadedConfig,
    private readonly tokenStore: TokenStore,
    private readonly options: TenantOptions
  ) {
    this.now = options.now ?? Date.now
  }

  get dataDir(): string {
    return this.loaded.server.dataDir
  }

  async get(sellerId: string): Promise<Tenant> {
    const existing = this.entries.get(sellerId)
    if (existing) {
      existing.lastUsed = this.now()
      return existing.tenant
    }
    const tenant = this.build(sellerId)
    this.entries.set(sellerId, { tenant, lastUsed: this.now() })
    tenant.catch(() => this.entries.delete(sellerId))
    return tenant
  }

  private async build(sellerId: string): Promise<Tenant> {
    const redactor = new Redactor()
    const deps = buildDeps(this.loaded, {
      sellerId,
      tokenStore: this.tokenStore,
      fetchImpl: this.options.fetchImpl,
      redactor,
      waitMs: this.options.waitMs,
      dailyCallLimit: this.options.dailyCallLimit,
      clock: this.options.now ? { now: this.options.now, sleep: (ms) => new Promise((r) => setTimeout(r, ms)) } : undefined,
      loggedOut: { message: RECONNECT_MESSAGE, onLoggedOut: () => this.options.onLoggedOut(sellerId) }
    })
    await deps.operations.markInterrupted()
    return { deps, redactor }
  }

  /** Libère un espace (ex. après reconnexion) s'il n'a pas d'opération en cours. */
  async release(sellerId: string): Promise<void> {
    const entry = this.entries.get(sellerId)
    if (!entry) return
    const tenant = await entry.tenant.catch(() => null)
    if (tenant && tenant.deps.operations.isBusy()) return
    this.entries.delete(sellerId)
  }

  /** Libère les espaces inactifs depuis 30 minutes. */
  async evictIdle(): Promise<void> {
    const limit = this.now() - IDLE_MS
    for (const [id, entry] of this.entries) if (entry.lastUsed < limit) await this.release(id)
  }

  async saveProfile(sellerId: string, profile: SellerProfile): Promise<void> {
    await writeJsonAtomic(join(sellerDir(this.dataDir, sellerId), 'profile.json'), profile)
  }

  async loadProfile(sellerId: string): Promise<SellerProfile | null> {
    return readJson<SellerProfile>(join(sellerDir(this.dataDir, sellerId), 'profile.json')).catch(() => null)
  }

  /** Efface TOUTES les données d'un vendeur (jetons, sauvegardes, opérations, profil). */
  async deleteSeller(sellerId: string): Promise<boolean> {
    this.entries.delete(sellerId)
    const dir = sellerDir(this.dataDir, sellerId)
    const existed = await stat(dir).then(
      () => true,
      () => false
    )
    await this.tokenStore.remove(sellerId)
    await rm(dir, { recursive: true, force: true })
    return existed
  }

  /** Durée de conservation : sauvegardes et opérations de plus de 30 jours supprimées. */
  async purgeOld(): Promise<number> {
    const root = join(this.dataDir, 'sellers')
    const limit = this.now() - RETENTION_MS
    let removed = 0
    for (const seller of await readdir(root).catch(() => [] as string[])) {
      for (const sub of ['backups', 'operations']) {
        const dir = join(root, seller, sub)
        for (const name of await readdir(dir).catch(() => [] as string[])) {
          const file = join(dir, name)
          const info = await stat(file).catch(() => null)
          if (info && info.mtimeMs < limit) {
            await rm(file, { force: true })
            removed++
          }
        }
      }
    }
    return removed
  }
}
