/**
 * Jetons eBay des vendeurs du connecteur en ligne, dans PostgreSQL (table lf_seller_tokens).
 * Chaque enregistrement est chiffré en AES-256-GCM par le serveur AVANT d'être envoyé à la base,
 * avec la clé EBAY_MCP_TOKEN_KEY (jamais stockée en base) et l'identifiant du vendeur comme donnée
 * liée : la base seule ne permet pas de lire un jeton, ni de l'attribuer à un autre vendeur.
 */
import { ConfigError } from '../errors.js'
import { decrypt, encrypt, type EncryptedFile, type KeyProvider, type SellerTokens, type TokenStore } from '../ebay/tokenStore.js'
import type { Sql } from './sql.js'

const SELLER_RE = /^[A-Za-z0-9_-]{1,64}$/

function checkSeller(sellerId: string): string {
  if (!SELLER_RE.test(sellerId)) throw new ConfigError('Identifiant vendeur invalide.')
  return sellerId
}

export class PgTokenStore implements TokenStore {
  constructor(
    private readonly sql: Sql,
    private readonly keys: KeyProvider,
    private readonly now: () => number = Date.now
  ) {}

  private async key(): Promise<Buffer> {
    const key = await this.keys.getKey(false)
    if (!key) throw new ConfigError('Clé de chiffrement des jetons indisponible (EBAY_MCP_TOKEN_KEY).')
    return key
  }

  async load(sellerId: string): Promise<SellerTokens | null> {
    const rows = await this.sql.query<{ ciphertext: EncryptedFile }>('SELECT ciphertext FROM lf_seller_tokens WHERE seller_id = $1', [
      checkSeller(sellerId)
    ])
    const row = rows[0]
    if (!row) return null
    try {
      return JSON.parse(decrypt(await this.key(), row.ciphertext, `seller:${sellerId}`)) as SellerTokens
    } catch {
      throw new ConfigError('Jetons eBay enregistrés indéchiffrables (clé de chiffrement changée ?). Le vendeur doit reconnecter son compte eBay.')
    }
  }

  async save(sellerId: string, tokens: SellerTokens): Promise<void> {
    const ciphertext = encrypt(await this.key(), JSON.stringify(tokens), `seller:${checkSeller(sellerId)}`)
    await this.sql.query(
      `INSERT INTO lf_seller_tokens (seller_id, environment, ciphertext, updated_at)
       VALUES ($1, $2, $3::jsonb, $4::timestamptz)
       ON CONFLICT (seller_id) DO UPDATE SET environment = EXCLUDED.environment, ciphertext = EXCLUDED.ciphertext, updated_at = EXCLUDED.updated_at`,
      [sellerId, tokens.environment, JSON.stringify(ciphertext), new Date(this.now()).toISOString()]
    )
  }

  async remove(sellerId: string): Promise<void> {
    await this.sql.query('DELETE FROM lf_seller_tokens WHERE seller_id = $1', [checkSeller(sellerId)])
  }

  /** Nombre de vendeurs connectés (page d'état, sans aucune donnée personnelle). */
  async count(): Promise<number> {
    const rows = await this.sql.query<{ n: number }>('SELECT count(*)::int AS n FROM lf_seller_tokens')
    return Number(rows[0]?.n ?? 0)
  }
}
