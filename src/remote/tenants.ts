/**
 * Un espace par vendeur : ses dépendances (session eBay, confirmations, opérations, sauvegardes)
 * et son propre masqueur de secrets. Toutes les données sont dans la base partagée, rangées sous
 * `sellers/<vendeur>` ; l'instance ne garde en mémoire qu'un cache, libéré après 30 minutes
 * d'inactivité (jamais pendant une opération en cours).
 */
import type { PhotoLots } from './photoLots.js'
import type { ReturnDesk } from '../returns/desk.js'
import { createHash } from 'node:crypto'
import { buildDeps, type RemoteStorage } from '../app.js'
import type { LoadedConfig } from '../config.js'
import { Redactor } from '../core/redact.js'
import type { EbayEnvironment } from '../config.js'
import type { TokenStore } from '../ebay/tokenStore.js'
import type { Deps } from '../listings/deps.js'

export const RECONNECT_MESSAGE =
  'Connexion eBay absente, expirée ou révoquée. Dans Claude : Paramètres → Connecteurs → ce connecteur → Déconnecter, puis Se connecter.'

const IDLE_MS = 30 * 60_000
const RETENTION_MS = 30 * 86_400_000
/** Compte inactif depuis 12 mois : connexion eBay et toutes ses données effacées. */
export const INACTIVE_RETENTION_MS = 365 * 86_400_000
/** Une instance n'enregistre l'activité d'un vendeur qu'une fois par heure (économie de requêtes). */
const TOUCH_EVERY_MS = 3_600_000

/** Identifiant interne d'un vendeur : empreinte de son identifiant eBay immuable (pas de donnée brute dans les chemins). */
export function sellerIdFor(environment: EbayEnvironment, ebayUserId: string): string {
  return `u${createHash('sha256').update(`${environment}:${ebayUserId}`).digest('hex').slice(0, 40)}`
}

/**
 * Espace du connecteur privé « messages » d'un vendeur : séparé de son espace ListingFlow (sa propre
 * connexion eBay, avec l'autorisation messagerie), pour qu'une reconnexion de l'un ne casse pas l'autre.
 */
export function persoIdFor(sellerId: string): string {
  return `m${sellerId.slice(1)}`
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
  storage: RemoteStorage
  /** Appelé quand eBay refuse la connexion du vendeur (jeton révoqué) : couper l'accès Claude. */
  onLoggedOut(sellerId: string): Promise<void>
  /** Lots de photos envoyées par lien (partagé par tous les vendeurs, données rangées par vendeur). */
  photoLots?: PhotoLots
  /** Bordereaux de retour : réservés aux espaces du connecteur privé (identifiant `m…`). */
  returns?: ReturnDesk
}

export class Tenants {
  private readonly entries = new Map<string, { tenant: Promise<Tenant>; lastUsed: number }>()
  private readonly touched = new Map<string, number>()
  private readonly now: () => number

  constructor(
    private readonly loaded: LoadedConfig,
    private readonly tokenStore: TokenStore,
    private readonly options: TenantOptions
  ) {
    this.now = options.now ?? Date.now
  }

  private get store() {
    return this.options.storage.store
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
      remote: this.options.storage,
      clock: this.options.now ? { now: this.options.now, sleep: (ms) => new Promise((r) => setTimeout(r, ms)) } : undefined,
      loggedOut: { message: RECONNECT_MESSAGE, onLoggedOut: () => this.options.onLoggedOut(sellerId) }
    })
    if (this.options.photoLots) deps.photoLots = this.options.photoLots
    if (this.options.returns && sellerId.startsWith('m')) deps.returns = this.options.returns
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

  /**
   * Note la dernière activité du vendeur (document `activity/<vendeur>`, sans autre donnée que la
   * date) : sert à effacer les comptes inactifs depuis 12 mois.
   */
  async touch(sellerId: string, force = false): Promise<void> {
    const last = this.touched.get(sellerId) ?? 0
    if (!force && this.now() - last < TOUCH_EVERY_MS) return
    this.touched.set(sellerId, this.now())
    await this.store.put('activity', sellerId, { derniereActivite: new Date(this.now()).toISOString() }, { owner: sellerId })
  }

  async saveProfile(sellerId: string, profile: SellerProfile): Promise<void> {
    await this.store.put(`sellers/${sellerId}`, 'profile', profile)
  }

  async loadProfile(sellerId: string): Promise<SellerProfile | null> {
    return this.store.get<SellerProfile>(`sellers/${sellerId}`, 'profile').catch(() => null)
  }

  /** Efface TOUTES les données d'un vendeur (jetons, sauvegardes, opérations, profil, compteurs). */
  async deleteSeller(sellerId: string): Promise<boolean> {
    this.entries.delete(sellerId)
    this.touched.delete(sellerId)
    const existed = (await this.tokenStore.load(sellerId).catch(() => null)) !== null || (await this.loadProfile(sellerId)) !== null
    await this.tokenStore.remove(sellerId)
    await this.store.deleteOwner(sellerId)
    return existed
  }

  /**
   * Entretien (tâche planifiée quotidienne) : sauvegardes et opérations de plus de 30 jours
   * supprimées, documents expirés (jetons de confirmation, autorisations…) effacés, comptes
   * inactifs depuis 12 mois entièrement effacés (connexion eBay, accès Claude, données).
   */
  async purgeOld(): Promise<{ anciens: number; expires: number; comptesInactifs: number }> {
    const anciens = await this.store.purgeOlderThan('^sellers/[^/]+/(backups|operations)(/|$)', this.now() - RETENTION_MS)
    const expires = await this.store.purgeExpired()
    let comptesInactifs = 0
    for (const sellerId of await this.store.keysOlderThan('activity', this.now() - INACTIVE_RETENTION_MS, 500)) {
      await this.deleteSeller(sellerId)
      comptesInactifs++
    }
    return { anciens, expires, comptesInactifs }
  }
}
