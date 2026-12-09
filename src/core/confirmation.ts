/**
 * Confirmation en deux temps de toute écriture eBay.
 *
 * 1er appel (sans `confirm`) : aperçu + jeton lié à l'empreinte SHA-256 de l'outil et de ses
 * arguments. 2e appel : `confirm: true` + ce jeton, avec EXACTEMENT les mêmes arguments.
 * Jeton valable 10 minutes, utilisable une seule fois (même en cas d'échec de vérification).
 *
 * Les jetons sont rangés dans l'espace du vendeur (un vendeur ne peut pas utiliser le jeton d'un
 * autre) et seulement sous forme d'empreinte. En local : en mémoire ; en ligne : dans PostgreSQL,
 * pour que l'aperçu et la confirmation puissent arriver sur deux instances différentes.
 */
import { createHash, randomBytes } from 'node:crypto'
import { UserInputError } from '../errors.js'
import { MemoryDocStore, type DocStore } from '../storage/docStore.js'

export const CONFIRMATION_TTL_MS = 10 * 60_000
const CONTROL_KEYS = new Set(['confirm', 'jetonConfirmation'])

/** JSON canonique : clés triées, `undefined` ignoré. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v === undefined ? null : v)).join(',')}]`
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`
}

export function argsHash(tool: string, args: Record<string, unknown>): string {
  const filtered = Object.fromEntries(Object.entries(args).filter(([k]) => !CONTROL_KEYS.has(k)))
  return createHash('sha256').update(`${tool}\n${canonicalJson(filtered)}`).digest('hex')
}

interface Pending {
  tool: string
  hash: string
  expiresAt: number
  payload: unknown
}

const tokenKey = (token: string) => createHash('sha256').update(token).digest('hex')

export class ConfirmationRegistry {
  /**
   * @param store Mémoire (local) ou PostgreSQL (en ligne).
   * @param scope Espace du vendeur (`sellers/<vendeur>/confirmations`).
   */
  constructor(
    private readonly now: () => number = Date.now,
    private readonly ttlMs: number = CONFIRMATION_TTL_MS,
    private readonly store: DocStore = new MemoryDocStore(now),
    private readonly scope = 'local/confirmations'
  ) {}

  /** Émet un jeton pour cet aperçu. `payload` = données figées à l'aperçu (ex. SKU générés). */
  async issue(tool: string, args: Record<string, unknown>, payload: unknown = null): Promise<{ token: string; expiresAt: string }> {
    const token = randomBytes(18).toString('base64url')
    const expiresAt = this.now() + this.ttlMs
    const pending: Pending = { tool, hash: argsHash(tool, args), expiresAt, payload }
    await this.store.put(this.scope, tokenKey(token), pending, { ttlMs: this.ttlMs })
    return { token, expiresAt: new Date(expiresAt).toISOString() }
  }

  /** Vérifie et consomme le jeton ; renvoie le `payload` figé à l'aperçu. */
  async consume<P>(tool: string, args: Record<string, unknown>, token: string | undefined): Promise<P> {
    if (!token) {
      throw new UserInputError(
        `jetonConfirmation manquant. Appelle d'abord ${tool} sans « confirm » pour obtenir l'aperçu et le jeton.`
      )
    }
    // Usage unique : le jeton est retiré dès qu'on le présente.
    const entry = /^[A-Za-z0-9_-]{10,100}$/.test(token) ? await this.store.take<Pending>(this.scope, tokenKey(token)) : null
    if (!entry) {
      throw new UserInputError(
        'Jeton de confirmation inconnu, expiré (validité 10 minutes) ou déjà utilisé. Refais un aperçu.'
      )
    }
    if (entry.expiresAt <= this.now()) {
      throw new UserInputError('Jeton de confirmation expiré (validité 10 minutes). Refais un aperçu.')
    }
    if (entry.tool !== tool || entry.hash !== argsHash(tool, args)) {
      throw new UserInputError(
        "Les arguments ne sont pas exactement ceux de l'aperçu : rien n'a été modifié. Refais un aperçu avec les nouveaux arguments."
      )
    }
    return entry.payload as P
  }
}
