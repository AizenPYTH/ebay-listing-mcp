/**
 * Notifications eBay « Marketplace Account Deletion » (obligatoires pour une application qui
 * conserve des données de vendeurs) :
 *  - GET ?challenge_code=… : eBay vérifie l'adresse ; réponse = SHA-256(code + jeton + adresse) ;
 *  - POST : un compte eBay a été supprimé → on vérifie la signature eBay (ECDSA, clé publique
 *    obtenue auprès de l'API Notification), puis on efface toutes les données de ce vendeur.
 */
import { createHash, createPublicKey, verify, type KeyObject } from 'node:crypto'
import type { EbayEnvironment } from '../config.js'
import { apiBaseUrl } from '../ebay/context.js'

export function challengeResponse(challengeCode: string, verificationToken: string, endpoint: string): string {
  return createHash('sha256').update(challengeCode).update(verificationToken).update(endpoint).digest('hex')
}

export interface DeletionNotification {
  notificationId: string
  userId: string
  username: string | null
}

/** Extrait la notification (null si ce n'est pas une suppression de compte bien formée). */
export function parseDeletionNotification(raw: string): DeletionNotification | null {
  let body: {
    metadata?: { topic?: string }
    notification?: { notificationId?: string; data?: { userId?: string; username?: string } }
  }
  try {
    body = JSON.parse(raw) as typeof body
  } catch {
    return null
  }
  if (body.metadata?.topic !== 'MARKETPLACE_ACCOUNT_DELETION') return null
  const userId = body.notification?.data?.userId
  if (!userId) return null
  return { notificationId: body.notification?.notificationId ?? '', userId, username: body.notification?.data?.username ?? null }
}

interface SignatureHeader {
  alg?: string
  kid?: string
  signature?: string
  digest?: string
}

export function parseSignatureHeader(header: string | undefined): SignatureHeader | null {
  if (!header) return null
  try {
    return JSON.parse(Buffer.from(header, 'base64').toString('utf-8')) as SignatureHeader
  } catch {
    return null
  }
}

/** eBay renvoie parfois la clé PEM sans retours à la ligne : on la remet en forme. */
export function normalizePem(key: string): string {
  const match = /-----BEGIN PUBLIC KEY-----([\s\S]*?)-----END PUBLIC KEY-----/.exec(key)
  if (!match) return key
  const body = (match[1] ?? '').replace(/\s+/g, '')
  const lines = body.match(/.{1,64}/g) ?? []
  return `-----BEGIN PUBLIC KEY-----\n${lines.join('\n')}\n-----END PUBLIC KEY-----\n`
}

export class EbaySignatureVerifier {
  private readonly keys = new Map<string, { key: KeyObject; expiresAt: number }>()

  constructor(
    private readonly fetchImpl: typeof fetch,
    private readonly environment: EbayEnvironment,
    private readonly getAppToken: () => Promise<string>,
    private readonly now: () => number = Date.now
  ) {}

  private async publicKey(kid: string): Promise<KeyObject> {
    const cached = this.keys.get(kid)
    if (cached && cached.expiresAt > this.now()) return cached.key
    const token = await this.getAppToken()
    const response = await this.fetchImpl(`${apiBaseUrl(this.environment)}/commerce/notification/v1/public_key/${encodeURIComponent(kid)}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(15_000)
    })
    const data = (await response.json().catch(() => ({}))) as { key?: string }
    if (!response.ok || !data.key) throw new Error(`Clé publique eBay indisponible (HTTP ${response.status}).`)
    const key = createPublicKey(normalizePem(data.key))
    this.keys.set(kid, { key, expiresAt: this.now() + 3_600_000 })
    return key
  }

  /** true si la signature eBay du corps est valide. */
  async verify(rawBody: Buffer, header: string | undefined): Promise<boolean> {
    const sig = parseSignatureHeader(header)
    if (!sig?.kid || !sig.signature) return false
    if (sig.alg && sig.alg.toLowerCase() !== 'ecdsa') return false
    const digest = (sig.digest ?? 'SHA1').toLowerCase().replace('-', '')
    const key = await this.publicKey(sig.kid)
    return verify(digest, rawBody, key, Buffer.from(sig.signature, 'base64'))
  }
}
