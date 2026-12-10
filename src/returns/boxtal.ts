/**
 * Client Boxtal V3 (repris d'EBAY MANAGER, `shipping/boxtal/v3`) : jeton, ordre d'expédition,
 * documents (étiquette PDF) et suivi.
 *
 * Règle de prudence : la création d'un ordre d'expédition est FACTURÉE. Elle part sur un seul
 * chemin, une seule fois, sans reprise automatique. Tout le reste est en lecture seule.
 */

export const BOXTAL_TOKEN_PATH = '/iam/account-app/token'
export const SHIPPING_ORDER_PATH = '/shipping-order'
const DOCUMENTS_PATH = '/shipping-document'
const TRACKING_PATH = '/tracking'

export interface BoxtalConfig {
  accessKey: string
  secretKey: string
  /** `https://api.boxtal.com` (production) — celle d'EBAY MANAGER. */
  baseUrl: string
  /** Préfixe de version du service d'expédition (`/shipping/v3.1`). */
  shippingPrefix: string
}

export class BoxtalError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body: string
  ) {
    super(message)
    this.name = 'BoxtalError'
  }
}

export interface BoxtalAddressInput {
  fullName: string
  company: string | null
  line1: string
  line2: string | null
  postalCode: string
  city: string
  countryCode: string
  phone: string
  email: string
}

export interface ShippingOrderInput {
  from: BoxtalAddressInput
  to: BoxtalAddressInput
  parcel: { weightKg: number; lengthCm: number; widthCm: number; heightCm: number; valueEur: number }
  serviceCode: string
  pickupPointCode: string
  contentCode: string
  contentDescription: string
  reference: string
  shippingDate: string
}

export interface ShippingOrderResult {
  shippingOrderId: string | null
  price: number | null
}

export interface BoxtalDocument {
  url: string
  type: string | null
}

export interface BoxtalTracking {
  trackingNumber: string | null
  trackingUrl: string | null
  status: string | null
}

// --- Contrat (formes de requête et lecture des réponses) -------------------------------------

function splitName(fullName: string): { firstName: string; lastName: string } {
  const parts = fullName.trim().split(/\s+/)
  const firstName = parts[0] ?? ''
  return { firstName, lastName: parts.slice(1).join(' ') || firstName || 'Client' }
}

/** Adresse V3 : un bloc `contact` et un bloc `location`. `RESIDENTIAL` est le type accepté en Shop2Shop. */
export function toV3Address(input: BoxtalAddressInput): Record<string, unknown> {
  const contact: Record<string, string> = { ...splitName(input.fullName), email: input.email, phone: input.phone }
  if (input.company) contact.company = input.company
  const address: Record<string, unknown> = {
    type: 'RESIDENTIAL',
    contact,
    location: { street: input.line1, city: input.city, postalCode: input.postalCode, countryIsoCode: input.countryCode || 'FR' }
  }
  if (input.line2) address.additionalInformation = input.line2
  return address
}

/** Corps de création conforme au schéma V3.1 (identique à EBAY MANAGER). */
export function buildOrderPayload(input: ShippingOrderInput): Record<string, unknown> {
  const parcel: Record<string, unknown> = {
    type: 'PARCEL',
    weight: Number(input.parcel.weightKg.toFixed(2)),
    length: Math.round(input.parcel.lengthCm),
    width: Math.round(input.parcel.widthCm),
    height: Math.round(input.parcel.heightCm),
    value: { value: Number(input.parcel.valueEur.toFixed(2)), currency: 'EUR' }
  }
  if (input.contentCode.trim()) parcel.content = { id: input.contentCode.trim(), description: input.contentDescription }
  return {
    shippingOfferCode: input.serviceCode,
    labelType: 'PDF_A4',
    expectedTakingOverDate: input.shippingDate,
    shipment: {
      externalId: input.reference,
      fromAddress: toV3Address(input.from),
      toAddress: toV3Address(input.to),
      packages: [parcel],
      // Shop2Shop : l'acheteur dépose où il veut, le vendeur retire à son point relais.
      pickupPointCode: input.pickupPointCode
    }
  }
}

function deepFind(value: unknown, keys: string[], depth = 0): unknown {
  if (depth > 6 || !value || typeof value !== 'object') return undefined
  const record = value as Record<string, unknown>
  for (const key of keys) {
    const found = record[key]
    if (found != null && typeof found !== 'object') return found
  }
  for (const nested of Object.values(record)) {
    for (const item of Array.isArray(nested) ? nested : [nested]) {
      const found = deepFind(item, keys, depth + 1)
      if (found !== undefined) return found
    }
  }
  return undefined
}

function findMoney(value: unknown, keys: string[], depth = 0): number | null {
  if (depth > 6 || !value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  for (const key of keys) {
    const found = record[key]
    if (typeof found === 'number') return found
    if (found && typeof found === 'object') {
      const inner = (found as Record<string, unknown>).value
      if (typeof inner === 'number') return inner
    }
  }
  for (const nested of Object.values(record)) {
    for (const item of Array.isArray(nested) ? nested : [nested]) {
      const found = findMoney(item, keys, depth + 1)
      if (found != null) return found
    }
  }
  return null
}

export function parseOrderResult(payload: unknown): ShippingOrderResult {
  const id = deepFind(payload, ['shippingOrderId', 'shipping_order_id', 'orderId', 'id'])
  return {
    shippingOrderId: typeof id === 'string' && id.trim() ? id.trim() : typeof id === 'number' ? String(id) : null,
    price: findMoney(payload, ['deliveryPriceExclTax', 'price', 'amount', 'totalPrice'])
  }
}

function listOf(payload: unknown): unknown[] {
  const record = payload as Record<string, unknown> | null
  return Array.isArray(record?.content) ? record.content : Array.isArray(payload) ? payload : []
}

export function parseDocuments(payload: unknown): BoxtalDocument[] {
  const docs: BoxtalDocument[] = []
  for (const entry of listOf(payload)) {
    if (!entry || typeof entry !== 'object') continue
    const item = entry as Record<string, unknown>
    if (typeof item.url !== 'string' || !/^https:\/\//i.test(item.url)) continue
    docs.push({ url: item.url, type: typeof item.type === 'string' ? item.type : null })
  }
  return docs
}

export function parseTracking(payload: unknown): BoxtalTracking {
  const first = listOf(payload).find((e) => e && typeof e === 'object') as Record<string, unknown> | undefined
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null)
  return { trackingNumber: str(first?.trackingNumber), trackingUrl: str(first?.packageTrackingUrl), status: str(first?.status) }
}

function flattenViolations(list: unknown[], depth = 0): string[] {
  const out: string[] = []
  for (const entry of list) {
    if (typeof entry === 'string') {
      out.push(entry)
      continue
    }
    if (!entry || typeof entry !== 'object') continue
    const item = entry as Record<string, unknown>
    const nested = item.parameters ?? item.violations ?? item.errors
    const children = Array.isArray(nested) ? nested.filter((x) => x && typeof x === 'object') : []
    if (children.length > 0 && depth < 4) {
      out.push(...flattenViolations(children, depth + 1))
      continue
    }
    const choices = Array.isArray(nested) ? nested.filter((x): x is string => typeof x === 'string') : []
    const head = [item.field, item.message].filter(Boolean).join(' : ')
    const text = choices.length > 1 ? `${head} (au choix : ${choices.join(', ')})` : head
    if (text) out.push(text)
    else if (typeof item.code === 'string') out.push(item.code)
  }
  return out
}

const HINTS: Record<string, string> = {
  NoShippingOfferException:
    "aucune offre de transport ne correspond (acheteur hors de France, point relais non desservi, ou poids/dimensions hors limites). " +
    'Dans EBAY MANAGER, Paramètres → Retours, « Vérifier le relais pour cette offre » tranche sans rien coûter.',
  InvalidPaymentException:
    "les commandes par API exigent le paiement différé par prélèvement sur le compte Boxtal (à activer dans les préférences de facturation Boxtal)."
}

export function parseBoxtalError(payload: unknown, status: number): string {
  let message = ''
  if (payload && typeof payload === 'object') {
    const record = payload as Record<string, unknown>
    const violations = record.violations ?? record.errors
    if (Array.isArray(violations)) message = flattenViolations(violations).join(' · ')
    if (!message) {
      const found = [record.message, record.error_description, record.error, record.detail].find((v) => typeof v === 'string' && v.trim())
      if (typeof found === 'string') message = found
    }
  }
  if (!message) return `Boxtal a refusé la requête (HTTP ${status}).`
  for (const [code, hint] of Object.entries(HINTS)) if (message.includes(code)) return `${message} — ${hint}`
  return message
}

function readToken(payload: unknown): { token: string; expiresIn: number } | null {
  if (!payload || typeof payload !== 'object') return null
  const record = payload as Record<string, unknown>
  const nested = (record.data ?? record.token ?? record) as Record<string, unknown>
  const token = [record.accessToken, record.access_token, record.token, nested?.accessToken, nested?.access_token, nested?.value].find(
    (v) => typeof v === 'string' && v.length > 20
  )
  if (typeof token !== 'string') return null
  const expires = [record.expiresIn, record.expires_in, nested?.expiresIn, nested?.expires_in].find((v) => typeof v === 'number' && v > 0)
  return { token, expiresIn: typeof expires === 'number' ? expires : 3600 }
}

function safeJson(text: string): unknown {
  try {
    return text ? JSON.parse(text) : null
  } catch {
    return null
  }
}

// --- Client ----------------------------------------------------------------------------------

/** Jetons en mémoire uniquement (jamais écrits en base). */
const tokens = new Map<string, { token: string; expiresAt: number }>()

export class BoxtalClient {
  constructor(
    private readonly config: BoxtalConfig,
    private readonly fetchImpl: typeof fetch,
    private readonly now: () => number = Date.now
  ) {}

  private get base(): string {
    return this.config.baseUrl.replace(/\/+$/, '')
  }

  /**
   * Access Key + Secret Key → jeton Bearer. Mesuré par EBAY MANAGER sur le compte réel : seule
   * l'authentification Basic répond 200 (les corps JSON déclenchent un 500 chez Boxtal).
   */
  async token(): Promise<string> {
    const cacheKey = `${this.base}|${this.config.accessKey}`
    const cached = tokens.get(cacheKey)
    if (cached && cached.expiresAt > this.now()) return cached.token
    const response = await this.fetchImpl(`${this.base}${BOXTAL_TOKEN_PATH}`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Authorization: `Basic ${Buffer.from(`${this.config.accessKey}:${this.config.secretKey}`).toString('base64')}`
      },
      body: '{}',
      signal: AbortSignal.timeout(20_000)
    })
    const text = await response.text()
    const parsed = response.ok ? readToken(safeJson(text)) : null
    if (!parsed) {
      throw new BoxtalError(
        `Connexion à Boxtal refusée : ${parseBoxtalError(safeJson(text), response.status)} Vérifie les clés dans EBAY MANAGER (Paramètres → Retours) puis renvoie les réglages au connecteur.`,
        response.status,
        ''
      )
    }
    tokens.set(cacheKey, { token: parsed.token, expiresAt: this.now() + Math.max(60, parsed.expiresIn - 60) * 1000 })
    return parsed.token
  }

  private async call(method: 'GET' | 'POST', path: string, body?: unknown): Promise<{ status: number; text: string; json: unknown }> {
    const token = await this.token()
    const response = await this.fetchImpl(`${this.base}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {})
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(45_000)
    })
    const text = await response.text()
    return { status: response.status, text, json: safeJson(text) }
  }

  private orderPath(shippingOrderId: string, sub = ''): string {
    return `${this.config.shippingPrefix}${SHIPPING_ORDER_PATH}/${encodeURIComponent(shippingOrderId)}${sub}`
  }

  /** Achat du bordereau — FACTURÉ, un seul envoi, aucune reprise automatique. */
  async createShippingOrder(input: ShippingOrderInput): Promise<ShippingOrderResult> {
    const result = await this.call('POST', `${this.config.shippingPrefix}${SHIPPING_ORDER_PATH}`, buildOrderPayload(input))
    if (result.status < 200 || result.status >= 300) {
      throw new BoxtalError(parseBoxtalError(result.json, result.status), result.status, result.text.slice(0, 1000))
    }
    return parseOrderResult(result.json)
  }

  /** Documents (étiquette) : générés après coup, liste vide tant qu'ils ne sont pas prêts. */
  async documents(shippingOrderId: string): Promise<BoxtalDocument[]> {
    const result = await this.call('GET', this.orderPath(shippingOrderId, DOCUMENTS_PATH))
    if (result.status === 422 || result.status === 404) return []
    if (result.status < 200 || result.status >= 300) throw new BoxtalError(parseBoxtalError(result.json, result.status), result.status, '')
    return parseDocuments(result.json)
  }

  async label(shippingOrderId: string): Promise<BoxtalDocument | null> {
    const docs = await this.documents(shippingOrderId)
    return docs.find((d) => d.type === 'LABEL') ?? docs[0] ?? null
  }

  async tracking(shippingOrderId: string): Promise<BoxtalTracking> {
    const result = await this.call('GET', this.orderPath(shippingOrderId, TRACKING_PATH))
    if (result.status === 422 || result.status === 404) return { trackingNumber: null, trackingUrl: null, status: null }
    if (result.status < 200 || result.status >= 300) throw new BoxtalError(parseBoxtalError(result.json, result.status), result.status, '')
    return parseTracking(result.json)
  }

  /** Télécharge un document Boxtal (https uniquement). */
  async download(url: string): Promise<Buffer> {
    if (!/^https:\/\//i.test(url)) throw new BoxtalError('Adresse de document Boxtal invalide.', 0, '')
    // Le jeton Boxtal ne part que vers Boxtal : un lien de stockage signé (autre hôte) n'en a pas besoin.
    const host = new URL(url).hostname.toLowerCase()
    const isBoxtal = /(^|\.)boxtal\.(com|build)$/.test(host) || host === new URL(this.base).hostname.toLowerCase()
    const headers: Record<string, string> = { Accept: 'application/pdf, */*;q=0.8' }
    if (isBoxtal) headers.Authorization = `Bearer ${await this.token()}`
    const response = await this.fetchImpl(url, { headers, signal: AbortSignal.timeout(45_000) })
    if (!response.ok) throw new BoxtalError(`Téléchargement du bordereau impossible (HTTP ${response.status}).`, response.status, '')
    const data = Buffer.from(await response.arrayBuffer())
    if (data.length > 8 * 1024 * 1024) throw new BoxtalError('Bordereau trop volumineux (plus de 8 Mo).', 0, '')
    return data
  }
}

/** Réinitialise le cache des jetons (tests). */
export function clearBoxtalTokens(): void {
  tokens.clear()
}
