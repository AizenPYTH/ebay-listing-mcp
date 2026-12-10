/**
 * Client HTTP eBay (REST JSON + Trading XML), sans Electron. Adapté de `main/ebay/client.ts` et
 * `tradingClient.ts` d'EBAY MANAGER. Les erreurs ne reprennent que les messages renvoyés par eBay,
 * jamais les en-têtes ni le jeton.
 */
import { EbayApiError, EbayRateLimitError } from '../errors.js'
import { apiBaseUrl, mediaBaseUrl, tradingEndpoint, type EbayContext, type RestFamily } from './context.js'
import { getTags, getTagText } from './xml.js'

export const TRADING_COMPAT_LEVEL = '1193'

interface RestErrorPayload {
  errors?: Array<{ message?: string; longMessage?: string; errorId?: number; parameters?: Array<{ name?: string; value?: string }> }>
  warnings?: Array<{ message?: string; longMessage?: string }>
}

export interface RestOptions {
  family: RestFamily
  query?: Record<string, string | number | undefined>
  body?: unknown
  auth?: 'user' | 'app'
  baseUrl?: string
  /** Statuts considérés comme « absent » : renvoie null au lieu de lever une erreur. */
  notFoundAsNull?: boolean
  /** Post-Order API : le jeton utilisateur se présente en `IAF`, pas en `Bearer`. */
  authScheme?: 'Bearer' | 'IAF'
}

const RATE_LIMIT_TEXT =
  /usage limit|call limit|rate limit|too many requests|exceeded (the )?(daily|hourly|call|usage)|limite d'(utilisation|appels)/i

export function isRateLimitText(text: string): boolean {
  return RATE_LIMIT_TEXT.test(text)
}

export async function restRequest<T>(
  ctx: EbayContext,
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  path: string,
  options: RestOptions
): Promise<T | null> {
  await ctx.beforeCall({ api: 'rest', family: options.family })
  const token = options.auth === 'app' ? await ctx.getAppAccessToken() : await ctx.getUserAccessToken()
  const url = new URL(`${options.baseUrl ?? apiBaseUrl(ctx.environment)}${path}`)
  for (const [key, value] of Object.entries(options.query ?? {})) {
    if (value !== undefined) url.searchParams.set(key, String(value))
  }

  const response = await ctx.fetch(url.toString(), {
    method,
    headers: {
      Authorization: `${options.authScheme ?? 'Bearer'} ${token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'Accept-Language': ctx.contentLanguage,
      'Content-Language': ctx.contentLanguage,
      'X-EBAY-C-MARKETPLACE-ID': ctx.marketplaceId
    },
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    signal: AbortSignal.timeout(30_000)
  })

  if (response.status === 204) return null as T | null
  const text = await response.text()
  let data: (T & RestErrorPayload) | null = null
  if (text) {
    try {
      data = JSON.parse(text) as T & RestErrorPayload
    } catch {
      data = null
    }
  }

  if (!response.ok) {
    if (options.notFoundAsNull && response.status === 404) return null
    throwRestError(response.status, data, `${method} ${path.split('?')[0]}`, rawDetail(response, text))
  }
  return (data ?? ({} as T)) as T
}

/**
 * Réponse d'erreur eBay sans liste « errors » (rejet par la passerelle eBay, page HTML, format OAuth) :
 * extrait court du corps et référence de la requête eBay, pour comprendre la cause. Jamais d'en-tête
 * d'autorisation ni de jeton.
 */
export function rawDetail(response: Response, text: string): string {
  let detail: string
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>
    detail = [parsed.error, parsed.error_description, parsed.message].filter((v) => typeof v === 'string' && v).join(' : ')
  } catch {
    detail = ''
  }
  if (!detail) detail = text.replace(/<[^>]*>/g, ' ')
  detail = detail
    .replace(/v\^1\.1#\S+/g, '[jeton masqué]')
    .replace(/Bearer\s+\S+/gi, 'Bearer [masqué]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200)
  const ref = (response.headers.get('x-ebay-c-request-id') || response.headers.get('rlogid') || '').replace(/[^\w.:%-]/g, '').slice(0, 80)
  return [detail, ref ? `réf. eBay ${ref}` : ''].filter(Boolean).join(' — ')
}

/** Erreur REST eBay : seul le message renvoyé par eBay est repris, jamais les en-têtes ni le jeton. */
function throwRestError(status: number, data: RestErrorPayload | null, label: string, detail = ''): never {
  const first = data?.errors?.[0]
  const message = first?.longMessage || first?.message || `Erreur eBay (HTTP ${status}) sur ${label}${detail ? ` : ${detail}` : ''}`
  const code = first?.errorId !== undefined ? String(first.errorId) : undefined
  if (status === 429 || code === '2001' || isRateLimitText(message)) {
    throw new EbayRateLimitError(`Limite d'appels eBay atteinte : ${message}`, status, code)
  }
  throw new EbayApiError(message, status, code)
}

export interface MediaFile {
  data: Buffer
  filename: string
  contentType: string
}

export interface MediaResponse {
  data: Record<string, unknown>
  /** En-tête Location (adresse de l'image créée), s'il est présent. */
  location: string | null
}

/**
 * Media API (commerce/media/v1_beta, hôte apim) : remplace UploadSiteHostedPictures, retiré par eBay.
 * Avec `file`, la requête part en multipart (champ « image ») ; avec `json`, en JSON.
 */
export async function mediaRequest(
  ctx: EbayContext,
  method: 'GET' | 'POST',
  path: string,
  payload?: { file: MediaFile } | { json: unknown }
): Promise<MediaResponse> {
  await ctx.beforeCall({ api: 'rest', family: 'commerce.media' })
  const token = await ctx.getUserAccessToken()
  const headers: Record<string, string> = { Authorization: `Bearer ${token}`, Accept: 'application/json' }
  let body: Uint8Array | string | undefined
  if (payload && 'file' in payload) {
    const boundary = `----ebayListingMcp${Date.now().toString(16)}${Math.random().toString(16).slice(2)}`
    const { file } = payload
    const head = Buffer.from(
      `--${boundary}\r\n` +
        `Content-Disposition: form-data; name="image"; filename="${file.filename.replace(/["\r\n]/g, '')}"\r\n` +
        `Content-Type: ${file.contentType}\r\n\r\n`,
      'utf-8'
    )
    body = new Uint8Array(Buffer.concat([head, file.data, Buffer.from(`\r\n--${boundary}--\r\n`, 'utf-8')]))
    headers['Content-Type'] = `multipart/form-data; boundary=${boundary}`
  } else if (payload) {
    body = JSON.stringify(payload.json)
    headers['Content-Type'] = 'application/json'
  }

  const response = await ctx.fetch(`${mediaBaseUrl(ctx.environment)}/commerce/media/v1_beta${path}`, {
    method,
    headers,
    body,
    signal: AbortSignal.timeout(payload && 'file' in payload ? 120_000 : 60_000)
  })
  const text = await response.text()
  let data: (Record<string, unknown> & RestErrorPayload) | null = null
  if (text) {
    try {
      data = JSON.parse(text) as Record<string, unknown> & RestErrorPayload
    } catch {
      data = null
    }
  }
  if (!response.ok) throwRestError(response.status, data, `Media API ${method} ${path}`, rawDetail(response, text))
  return { data: data ?? {}, location: response.headers.get('location') }
}

export interface TradingMessage {
  code: string
  severity: string
  shortMessage: string
  longMessage: string
}

export interface TradingResponse {
  xml: string
  ack: string
  errors: TradingMessage[]
  warnings: TradingMessage[]
}

/** Codes Trading de dépassement de quota (518 = limite d'utilisation de l'appel). */
const TRADING_RATE_LIMIT_CODES = new Set(['518', '218050', '21919165'])

function parseTradingMessages(xml: string): { errors: TradingMessage[]; warnings: TradingMessage[] } {
  const errors: TradingMessage[] = []
  const warnings: TradingMessage[] = []
  for (const block of getTags(xml, 'Errors')) {
    const msg: TradingMessage = {
      code: getTagText(block, 'ErrorCode') ?? '',
      severity: getTagText(block, 'SeverityCode') ?? 'Error',
      shortMessage: getTagText(block, 'ShortMessage') ?? '',
      longMessage: getTagText(block, 'LongMessage') ?? getTagText(block, 'ShortMessage') ?? ''
    }
    if (msg.severity.toLowerCase() === 'warning') warnings.push(msg)
    else errors.push(msg)
  }
  return { errors, warnings }
}

export function describeTradingErrors(errors: TradingMessage[]): string {
  return errors.map((e) => (e.code ? `${e.longMessage || e.shortMessage} (code ${e.code})` : e.longMessage)).join(' | ')
}

function tradingEnvelope(callName: string, innerXml: string): string {
  return `<?xml version="1.0" encoding="utf-8"?>
<${callName}Request xmlns="urn:ebay:apis:eBLBaseComponents">
  <ErrorLanguage>fr_FR</ErrorLanguage>
  <WarningLevel>High</WarningLevel>
${innerXml}
</${callName}Request>`
}

export interface TradingAttachment {
  data: Buffer
  filename: string
  contentType: string
}

function multipartBody(xmlPayload: string, file: TradingAttachment, boundary: string): Buffer {
  // eBay impose l'ordre : la partie « XML Payload » précède la partie binaire.
  const head = Buffer.from(
    `--${boundary}\r\n` +
      'Content-Disposition: form-data; name="XML Payload"\r\n' +
      'Content-Type: text/xml; charset=utf-8\r\n\r\n' +
      `${xmlPayload}\r\n` +
      `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="image"; filename="${file.filename.replace(/["\r\n]/g, '')}"\r\n` +
      `Content-Type: ${file.contentType}\r\n` +
      'Content-Transfer-Encoding: binary\r\n\r\n',
    'utf-8'
  )
  return Buffer.concat([head, file.data, Buffer.from(`\r\n--${boundary}--\r\n`, 'utf-8')])
}

/**
 * Appel Trading qui ne lève pas sur un Ack=Failure/PartialFailure (utile pour les lots).
 * Avec `attachment`, la requête part en multipart.
 */
export async function tradingRequest(
  ctx: EbayContext,
  callName: string,
  innerXml: string,
  attachment?: TradingAttachment
): Promise<TradingResponse> {
  await ctx.beforeCall({ api: 'trading', call: callName })
  const token = await ctx.getUserAccessToken()
  const xmlPayload = tradingEnvelope(callName, innerXml)
  const boundary = `----ebayListingMcp${Date.now().toString(16)}${Math.random().toString(16).slice(2)}`

  const response = await ctx.fetch(tradingEndpoint(ctx.environment), {
    method: 'POST',
    headers: {
      'Content-Type': attachment ? `multipart/form-data; boundary=${boundary}` : 'text/xml; charset=utf-8',
      'X-EBAY-API-COMPATIBILITY-LEVEL': TRADING_COMPAT_LEVEL,
      'X-EBAY-API-CALL-NAME': callName,
      'X-EBAY-API-SITEID': ctx.siteId,
      'X-EBAY-API-IAF-TOKEN': token
    },
    body: attachment ? new Uint8Array(multipartBody(xmlPayload, attachment, boundary)) : xmlPayload,
    signal: AbortSignal.timeout(attachment ? 120_000 : 60_000)
  })
  const xml = await response.text()
  if (!response.ok) {
    const msg = `Trading ${callName} : HTTP ${response.status}`
    if (response.status === 429 || isRateLimitText(xml)) throw new EbayRateLimitError(`Limite d'appels eBay atteinte (${msg}).`, response.status)
    throw new EbayApiError(msg, response.status)
  }
  const ack = getTagText(xml, 'Ack') ?? 'Failure'
  const { errors, warnings } = parseTradingMessages(xml)
  const limitHit = errors.find((e) => TRADING_RATE_LIMIT_CODES.has(e.code) || isRateLimitText(e.longMessage))
  if (limitHit) {
    throw new EbayRateLimitError(`Limite d'appels eBay atteinte : ${describeTradingErrors([limitHit])}`, response.status, limitHit.code)
  }
  return { xml, ack, errors, warnings }
}

/** Appel Trading qui lève une `EbayApiError` dès qu'eBay renvoie une erreur. */
export async function tradingCall(
  ctx: EbayContext,
  callName: string,
  innerXml: string,
  attachment?: TradingAttachment
): Promise<TradingResponse> {
  const res = await tradingRequest(ctx, callName, innerXml, attachment)
  if (res.ack !== 'Success' && res.ack !== 'Warning') {
    const code = res.errors[0]?.code
    throw new EbayApiError(describeTradingErrors(res.errors) || `${callName} : échec (Ack=${res.ack})`, undefined, code)
  }
  return res
}
