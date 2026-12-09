/**
 * Confirmation en deux temps de toute écriture eBay.
 *
 * 1er appel (sans `confirm`) : aperçu + jeton lié à l'empreinte SHA-256 de l'outil et de ses
 * arguments. 2e appel : `confirm: true` + ce jeton, avec EXACTEMENT les mêmes arguments.
 * Jeton valable 10 minutes, utilisable une seule fois (même en cas d'échec de vérification).
 */
import { createHash, randomBytes } from 'node:crypto'
import { UserInputError } from '../errors.js'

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

export class ConfirmationRegistry {
  private readonly pending = new Map<string, Pending>()

  constructor(
    private readonly now: () => number = Date.now,
    private readonly ttlMs: number = CONFIRMATION_TTL_MS
  ) {}

  private purge(): void {
    const t = this.now()
    for (const [token, p] of this.pending) if (p.expiresAt <= t) this.pending.delete(token)
  }

  /** Émet un jeton pour cet aperçu. `payload` = données figées à l'aperçu (ex. SKU générés). */
  issue(tool: string, args: Record<string, unknown>, payload: unknown = null): { token: string; expiresAt: string } {
    this.purge()
    const token = randomBytes(18).toString('base64url')
    const expiresAt = this.now() + this.ttlMs
    this.pending.set(token, { tool, hash: argsHash(tool, args), expiresAt, payload })
    return { token, expiresAt: new Date(expiresAt).toISOString() }
  }

  /** Vérifie et consomme le jeton ; renvoie le `payload` figé à l'aperçu. */
  consume<P>(tool: string, args: Record<string, unknown>, token: string | undefined): P {
    if (!token) {
      throw new UserInputError(
        `jetonConfirmation manquant. Appelle d'abord ${tool} sans « confirm » pour obtenir l'aperçu et le jeton.`
      )
    }
    const entry = this.pending.get(token)
    // Usage unique : le jeton est retiré dès qu'on le présente.
    this.pending.delete(token)
    if (!entry) {
      throw new UserInputError(
        'Jeton de confirmation inconnu ou déjà utilisé (le serveur a peut-être redémarré). Refais un aperçu.'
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
