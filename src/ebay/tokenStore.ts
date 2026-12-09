/**
 * Stockage chiffré des jetons du vendeur.
 *
 * Le refresh token est chiffré en AES-256-GCM dans `<données>/sellers/<vendeur>/tokens.enc`.
 * La clé de chiffrement (32 octets aléatoires) est rangée dans le trousseau du système :
 * Gestionnaire d'identification Windows, Trousseau macOS ou Secret Service Linux.
 * Sans trousseau disponible, une clé peut être fournie via EBAY_MCP_TOKEN_KEY.
 *
 * Interface `TokenStore` : un futur serveur multi-vendeurs pourra la remplacer par une base de
 * données, un enregistrement par vendeur.
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { EbayEnvironment } from '../config.js'
import { ConfigError } from '../errors.js'
import { readJson, withFileLock, writeJsonAtomic } from '../core/jsonFile.js'

export interface SellerTokens {
  environment: EbayEnvironment
  refreshToken: string
  /** Date d'expiration du refresh token (ms epoch), si eBay l'a fournie. */
  refreshTokenExpiresAt: number | null
  scopes: string[]
  username: string | null
  savedAt: string
}

export interface TokenStore {
  load(sellerId: string): Promise<SellerTokens | null>
  save(sellerId: string, tokens: SellerTokens): Promise<void>
  remove(sellerId: string): Promise<void>
}

export interface KeyProvider {
  /** Clé AES-256 ; `create` = la générer et l'enregistrer si elle n'existe pas encore. */
  getKey(create: boolean): Promise<Buffer | null>
  readonly description: string
}

const KEYRING_SERVICE = 'ebay-listing-mcp'
const KEYRING_ACCOUNT = 'token-encryption-key'

/** Clé fournie par variable d'environnement (base64, 32 octets). */
export class EnvKeyProvider implements KeyProvider {
  readonly description = 'variable EBAY_MCP_TOKEN_KEY'
  constructor(private readonly value: string) {}
  async getKey(): Promise<Buffer> {
    const key = Buffer.from(this.value.trim(), 'base64')
    if (key.length !== 32) {
      throw new ConfigError('EBAY_MCP_TOKEN_KEY doit contenir 32 octets encodés en base64.')
    }
    return key
  }
}

/** Clé rangée dans le trousseau du système (@napi-rs/keyring, binaires précompilés). */
export class KeyringKeyProvider implements KeyProvider {
  readonly description = 'trousseau du système'
  async getKey(create: boolean): Promise<Buffer | null> {
    let Entry: typeof import('@napi-rs/keyring').Entry
    try {
      ;({ Entry } = await import('@napi-rs/keyring'))
    } catch {
      throw new ConfigError(
        'Trousseau du système indisponible. Définis EBAY_MCP_TOKEN_KEY (32 octets en base64) pour chiffrer les jetons.'
      )
    }
    const entry = new Entry(KEYRING_SERVICE, KEYRING_ACCOUNT)
    let existing: string | null | undefined
    try {
      existing = entry.getPassword()
    } catch (err) {
      throw new ConfigError(
        `Lecture du trousseau du système impossible (${err instanceof Error ? err.message : String(err)}). ` +
          'Définis EBAY_MCP_TOKEN_KEY (32 octets en base64) pour chiffrer les jetons.'
      )
    }
    if (existing) return Buffer.from(existing, 'base64')
    if (!create) return null
    const key = randomBytes(32)
    try {
      entry.setPassword(key.toString('base64'))
    } catch (err) {
      throw new ConfigError(
        `Écriture dans le trousseau du système impossible (${err instanceof Error ? err.message : String(err)}). ` +
          'Définis EBAY_MCP_TOKEN_KEY (32 octets en base64) pour chiffrer les jetons.'
      )
    }
    return key
  }
}

/** Clé en mémoire (tests uniquement). */
export class MemoryKeyProvider implements KeyProvider {
  readonly description = 'mémoire (tests)'
  constructor(private key: Buffer | null = randomBytes(32)) {}
  async getKey(create: boolean): Promise<Buffer | null> {
    if (!this.key && create) this.key = randomBytes(32)
    return this.key
  }
}

export function defaultKeyProvider(env: NodeJS.ProcessEnv = process.env): KeyProvider {
  const fromEnv = env.EBAY_MCP_TOKEN_KEY?.trim()
  return fromEnv ? new EnvKeyProvider(fromEnv) : new KeyringKeyProvider()
}

export interface EncryptedFile {
  v: 1
  alg: 'aes-256-gcm'
  iv: string
  tag: string
  data: string
}

/** `aad` (facultatif) : donnée liée au chiffré (ex. identifiant du vendeur) — un chiffré copié sur un autre vendeur devient illisible. */
export function encrypt(key: Buffer, plaintext: string, aad?: string): EncryptedFile {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  if (aad !== undefined) cipher.setAAD(Buffer.from(aad, 'utf-8'))
  const data = Buffer.concat([cipher.update(plaintext, 'utf-8'), cipher.final()])
  return { v: 1, alg: 'aes-256-gcm', iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') }
}

export function decrypt(key: Buffer, file: EncryptedFile, aad?: string): string {
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(file.iv, 'base64'))
  if (aad !== undefined) decipher.setAAD(Buffer.from(aad, 'utf-8'))
  decipher.setAuthTag(Buffer.from(file.tag, 'base64'))
  return Buffer.concat([decipher.update(Buffer.from(file.data, 'base64')), decipher.final()]).toString('utf-8')
}

export function sellerDir(dataDir: string, sellerId: string): string {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(sellerId)) throw new ConfigError('Identifiant vendeur invalide.')
  return join(dataDir, 'sellers', sellerId)
}

export class FileTokenStore implements TokenStore {
  constructor(
    private readonly dataDir: string,
    private readonly keys: KeyProvider
  ) {}

  private path(sellerId: string): string {
    return join(sellerDir(this.dataDir, sellerId), 'tokens.enc')
  }

  async load(sellerId: string): Promise<SellerTokens | null> {
    const file = await readJson<EncryptedFile>(this.path(sellerId))
    if (!file) return null
    const key = await this.keys.getKey(false)
    if (!key) {
      throw new ConfigError(
        `Clé de chiffrement introuvable (${this.keys.description}) : les jetons enregistrés ne peuvent pas être lus. Relance « ebay-listing-mcp login ».`
      )
    }
    try {
      return JSON.parse(decrypt(key, file)) as SellerTokens
    } catch {
      throw new ConfigError(
        'Jetons eBay enregistrés indéchiffrables (clé de chiffrement différente ?). Relance « ebay-listing-mcp login ».'
      )
    }
  }

  async save(sellerId: string, tokens: SellerTokens): Promise<void> {
    const path = this.path(sellerId)
    await withFileLock(path, async () => {
      const key = await this.keys.getKey(true)
      if (!key) throw new ConfigError('Clé de chiffrement indisponible.')
      await writeJsonAtomic(path, encrypt(key, JSON.stringify(tokens)))
    })
  }

  async remove(sellerId: string): Promise<void> {
    await rm(this.path(sellerId), { force: true })
  }
}
