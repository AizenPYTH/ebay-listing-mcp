/**
 * Faux eBay pour les tests : un routeur `fetch` en mémoire. Aucune requête ne sort du processus.
 */
import type { EbayContext, CallKind } from '../ebay/context.js'

export interface FakeRequest {
  method: string
  url: URL
  path: string
  headers: Record<string, string>
  body: string
  /** Nom de l'appel Trading (en-tête X-EBAY-API-CALL-NAME), sinon null. */
  callName: string | null
  json<T = unknown>(): T
}

export interface FakeResponse {
  status?: number
  body?: unknown
  /** Corps brut (XML) : prioritaire sur `body`. */
  text?: string
  headers?: Record<string, string>
}

type Handler = (req: FakeRequest) => FakeResponse | Promise<FakeResponse>

interface Route {
  method: string
  match: string | RegExp
  handler: Handler
}

export class FakeEbay {
  readonly requests: FakeRequest[] = []
  private readonly routes: Route[] = []
  private readonly tradingHandlers = new Map<string, Handler>()

  on(method: string, match: string | RegExp, handler: Handler | FakeResponse): this {
    this.routes.push({ method: method.toUpperCase(), match, handler: typeof handler === 'function' ? handler : () => handler })
    return this
  }

  trading(callName: string, handler: Handler | string): this {
    this.tradingHandlers.set(callName, typeof handler === 'function' ? handler : () => ({ text: handler }))
    return this
  }

  calls(filter?: string): FakeRequest[] {
    if (!filter) return this.requests
    return this.requests.filter((r) => r.callName === filter || r.path.includes(filter))
  }

  readonly fetch: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url)
    const headers: Record<string, string> = {}
    new Headers(init?.headers).forEach((value, key) => {
      headers[key.toLowerCase()] = value
    })
    let body = ''
    const raw = init?.body
    if (typeof raw === 'string') body = raw
    else if (raw instanceof URLSearchParams) body = raw.toString()
    else if (raw instanceof Uint8Array) body = Buffer.from(raw).toString('latin1')
    const req: FakeRequest = {
      method: (init?.method ?? 'GET').toUpperCase(),
      url,
      path: url.pathname,
      headers,
      body,
      callName: headers['x-ebay-api-call-name'] ?? null,
      json: <T>() => JSON.parse(body) as T
    }
    this.requests.push(req)

    let handler: Handler | undefined
    if (req.callName) handler = this.tradingHandlers.get(req.callName)
    if (!handler) {
      handler = this.routes.find(
        (r) => r.method === req.method && (typeof r.match === 'string' ? req.path === r.match : r.match.test(req.path))
      )?.handler
    }
    if (!handler) {
      return new Response(JSON.stringify({ errors: [{ message: `Route non simulée : ${req.method} ${req.path} ${req.callName ?? ''}` }] }), {
        status: 501
      })
    }
    const res = await handler(req)
    const status = res.status ?? 200
    if (status === 204) return new Response(null, { status })
    const text = res.text ?? (res.body === undefined ? '' : JSON.stringify(res.body))
    return new Response(text, { status, headers: { 'Content-Type': res.text ? 'text/xml' : 'application/json', ...res.headers } })
  }
}

export const USER_TOKEN = 'v^1.1#i^1#user-access-token-for-tests'
export const APP_TOKEN = 'v^1.1#i^1#app-access-token-for-tests'

/** Contexte eBay de test : jetons fixes, pas d'attente, appels comptés. */
export function testContext(fake: FakeEbay, overrides: Partial<EbayContext> = {}): EbayContext & { kinds: CallKind[] } {
  const kinds: CallKind[] = []
  return {
    sellerId: 'default',
    environment: 'production',
    marketplaceId: 'EBAY_FR',
    siteId: '71',
    currency: 'EUR',
    contentLanguage: 'fr-FR',
    fetch: fake.fetch,
    getUserAccessToken: async () => USER_TOKEN,
    getAppAccessToken: async () => APP_TOKEN,
    beforeCall: async (kind) => {
      kinds.push(kind)
    },
    kinds,
    ...overrides
  }
}

export function tradingOk(callName: string, inner = ''): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<${callName}Response xmlns="urn:ebay:apis:eBLBaseComponents"><Ack>Success</Ack>${inner}</${callName}Response>`
}

export function tradingFailure(callName: string, errors: Array<{ code: string; message: string; severity?: string }>, inner = ''): string {
  const blocks = errors
    .map(
      (e) =>
        `<Errors><ShortMessage>${e.message}</ShortMessage><LongMessage>${e.message}</LongMessage><ErrorCode>${e.code}</ErrorCode><SeverityCode>${e.severity ?? 'Error'}</SeverityCode></Errors>`
    )
    .join('')
  return `<?xml version="1.0" encoding="UTF-8"?>
<${callName}Response xmlns="urn:ebay:apis:eBLBaseComponents"><Ack>Failure</Ack>${blocks}${inner}</${callName}Response>`
}

export interface FakeItemOptions {
  itemId: string
  sku?: string
  title?: string
  description?: string
  categoryId?: string
  price?: number
  quantity?: number
  sold?: number
  conditionId?: string
  pictures?: string[]
  specifics?: Record<string, string[]>
  shippingProfileId?: string
  returnProfileId?: string
  paymentProfileId?: string
  variations?: boolean
}

export function itemXml(o: FakeItemOptions): string {
  const specifics = Object.entries(o.specifics ?? { Marque: ['Sans marque'] })
    .map(([n, vs]) => `<NameValueList><Name>${n}</Name>${vs.map((v) => `<Value>${v}</Value>`).join('')}</NameValueList>`)
    .join('')
  const variations = o.variations
    ? `<Variations><Variation><SKU>${o.sku ?? 'V'}-1</SKU><StartPrice currencyID="EUR">10.00</StartPrice><Quantity>3</Quantity><SellingStatus><QuantitySold>1</QuantitySold></SellingStatus><VariationSpecifics><NameValueList><Name>Taille</Name><Value>M</Value></NameValueList></VariationSpecifics></Variation></Variations>`
    : ''
  return `<Item>
<ItemID>${o.itemId}</ItemID>
${o.sku ? `<SKU>${o.sku}</SKU>` : ''}
<Title>${o.title ?? `Annonce ${o.itemId}`}</Title>
<Description>${(o.description ?? '<p>Description</p>').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</Description>
<PrimaryCategory><CategoryID>${o.categoryId ?? '9355'}</CategoryID><CategoryName>Téléphones</CategoryName></PrimaryCategory>
<StartPrice currencyID="EUR">${(o.price ?? 19.9).toFixed(2)}</StartPrice>
<Quantity>${o.quantity ?? 5}</Quantity>
<SellingStatus><CurrentPrice currencyID="EUR">${(o.price ?? 19.9).toFixed(2)}</CurrentPrice><QuantitySold>${o.sold ?? 0}</QuantitySold><ListingStatus>Active</ListingStatus></SellingStatus>
<ConditionID>${o.conditionId ?? '3000'}</ConditionID><ConditionDisplayName>Occasion</ConditionDisplayName>
<PictureDetails>${(o.pictures ?? ['https://i.ebayimg.com/images/g/a/s-l1600.jpg']).map((u) => `<PictureURL>${u}</PictureURL>`).join('')}</PictureDetails>
<ItemSpecifics>${specifics}</ItemSpecifics>
<SellerProfiles><SellerShippingProfile><ShippingProfileID>${o.shippingProfileId ?? 'SHIP1'}</ShippingProfileID></SellerShippingProfile><SellerReturnProfile><ReturnProfileID>${o.returnProfileId ?? 'RET1'}</ReturnProfileID></SellerReturnProfile><SellerPaymentProfile><PaymentProfileID>${o.paymentProfileId ?? 'PAY1'}</PaymentProfileID></SellerPaymentProfile></SellerProfiles>
<ListingType>FixedPriceItem</ListingType>
<ListingDetails><ViewItemURL>https://www.ebay.fr/itm/${o.itemId}</ViewItemURL></ListingDetails>
${variations}
</Item>`
}
