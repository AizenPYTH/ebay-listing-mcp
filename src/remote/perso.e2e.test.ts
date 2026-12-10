/**
 * Connecteur privé « messages » (/perso/mcp), de bout en bout contre un faux eBay : découverte,
 * connexion avec l'autorisation messagerie, accès réservé au propriétaire, jetons non
 * interchangeables avec ListingFlow, et les 3 outils (à traiter, lire, répondre en deux temps).
 */
import { createHash, randomBytes } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { LoadedConfig } from '../config.js'
import { MemoryKeyProvider } from '../ebay/tokenStore.js'
import { PgDocStore } from '../storage/docStore.js'
import { PgTokenStore } from '../storage/pgTokenStore.js'
import { FakeEbay, itemXml, tradingOk } from '../test/fakeEbay.js'
import { memoryPostgres } from '../test/pglite.js'
import { createRemoteApp, type RemoteApp } from './httpApp.js'
import { loadRemoteSettings } from './settings.js'
import { persoIdFor, sellerIdFor } from './tenants.js'

const realFetch = globalThis.fetch
const localFetch: typeof fetch = (input, init) => {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
  if (url.hostname !== '127.0.0.1') throw new Error(`Appel réseau interdit : ${url.hostname}`)
  return realFetch(input, init)
}

const CLAUDE_CB = 'https://claude.ai/api/mcp/auth_callback'
const MESSAGE_SCOPE = 'https://api.ebay.com/oauth/api_scope/commerce.message'
/** Code eBay → compte connecté. */
const ACCOUNTS: Record<string, { userId: string; username: string }> = {
  'code-proprio': { userId: 'ebay-proprio', username: 'Vendeur_Test' },
  'code-intrus': { userId: 'ebay-intrus', username: 'quelqu_un' }
}

let dir: string
let pg: Awaited<ReturnType<typeof memoryPostgres>>
let http: Server
let base: string
let remote: RemoteApp
let fake: FakeEbay
let lastScopeAsked = ''
const logs: string[] = []
const keys = new MemoryKeyProvider()

const b64url = (buf: Buffer) => buf.toString('base64url')

async function form(path: string, body: Record<string, string>): Promise<Response> {
  return localFetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body).toString(),
    redirect: 'manual'
  })
}

async function register(): Promise<{ client_id: string; client_secret?: string }> {
  const res = await localFetch(`${base}/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_name: 'Claude', redirect_uris: [CLAUDE_CB] })
  })
  expect(res.status).toBe(201)
  return (await res.json()) as { client_id: string; client_secret?: string }
}

/** Autorisation jusqu'au retour d'eBay. Renvoie la réponse du retour eBay et de quoi demander les jetons. */
async function authorize(target: 'perso' | 'public', ebayCode: string) {
  const client = await register()
  const verifier = b64url(randomBytes(32))
  const auth = new URL(`${base}/authorize`)
  auth.search = new URLSearchParams({
    response_type: 'code',
    client_id: client.client_id,
    redirect_uri: CLAUDE_CB,
    code_challenge: b64url(createHash('sha256').update(verifier).digest()),
    code_challenge_method: 'S256',
    state: 'etat',
    scope: target === 'perso' ? 'messages' : 'annonces',
    resource: `${base}${target === 'perso' ? '/perso/mcp' : '/mcp'}`
  }).toString()
  const html = await (await localFetch(auth.href, { redirect: 'manual' })).text()
  if (target === 'perso') expect(html).toContain('connecteur privé')
  else expect(html).not.toContain('connecteur privé')
  const pending = /name="pending" value="([^"]+)"/.exec(html)?.[1] ?? ''
  const csrf = /name="csrf" value="([^"]+)"/.exec(html)?.[1] ?? ''
  const toEbay = new URL((await form('/consent', { pending, csrf, decision: 'allow' })).headers.get('location') ?? '')
  lastScopeAsked = toEbay.searchParams.get('scope') ?? ''
  const back = await localFetch(`${base}/ebay/callback?code=${ebayCode}&state=${encodeURIComponent(toEbay.searchParams.get('state') ?? '')}`, {
    redirect: 'manual'
  })
  return { back, client, verifier }
}

async function tokensFor(target: 'perso' | 'public', ebayCode = 'code-proprio') {
  const { back, client, verifier } = await authorize(target, ebayCode)
  expect(back.status).toBe(302)
  const code = new URL(back.headers.get('location') ?? '').searchParams.get('code') ?? ''
  const params = {
    grant_type: 'authorization_code',
    code,
    code_verifier: verifier,
    redirect_uri: CLAUDE_CB,
    client_id: client.client_id,
    client_secret: client.client_secret ?? '',
    resource: `${base}${target === 'perso' ? '/perso/mcp' : '/mcp'}`
  }
  const res = await form('/token', params)
  expect(res.status).toBe(200)
  return { client, tokens: (await res.json()) as { access_token: string; refresh_token: string; scope: string } }
}

async function mcpClient(path: string, accessToken: string): Promise<Client> {
  const client = new Client({ name: 'test', version: '1' })
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${base}${path}`), {
      requestInit: { headers: { Authorization: `Bearer ${accessToken}` } },
      fetch: localFetch
    })
  )
  return client
}

async function call(mcp: Client, name: string, args: Record<string, unknown>) {
  const res = (await mcp.callTool({ name, arguments: args })) as { content: Array<{ text: string }>; isError?: boolean }
  const text = res.content[0]?.text ?? ''
  return { text, isError: res.isError === true, json: () => JSON.parse(text) as Record<string, unknown> }
}

function conversation(id: string, buyer: string, latestFrom: string, opts: { unread?: number; date: string; itemId?: string }) {
  return {
    conversationId: id,
    conversationType: 'FROM_MEMBERS',
    conversationStatus: opts.unread ? 'UNREAD' : 'READ',
    conversationTitle: `Question de ${buyer}`,
    otherPartyUsername: buyer,
    referenceId: opts.itemId ?? '110000000001',
    referenceType: 'LISTING',
    unreadCount: opts.unread ?? 0,
    latestMessage: { messageId: `${id}-last`, senderUsername: latestFrom, messageBody: `Dernier message de ${latestFrom}`, createdDate: opts.date, readStatus: !opts.unread }
  }
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ebay-mcp-perso-'))
  fake = new FakeEbay()
  fake.on('POST', '/identity/v1/oauth2/token', (req) => {
    const p = new URLSearchParams(req.body)
    if (p.get('grant_type') === 'authorization_code') {
      const code = p.get('code') ?? ''
      if (!ACCOUNTS[code]) return { status: 400, body: { error: 'invalid_grant' } }
      return { body: { access_token: `v^1.1#ACCESS-${code}`, expires_in: 7200, refresh_token: `v^1.1#REFRESH-${code}`, refresh_token_expires_in: 47_304_000 } }
    }
    return { body: { access_token: 'v^1.1#ACCESS-renouvele', expires_in: 7200 } }
  })
  fake.on('GET', '/commerce/identity/v1/user/', (req) => {
    const code = /ACCESS-(.+)$/.exec(req.headers.authorization ?? '')?.[1] ?? ''
    return { body: ACCOUNTS[code] ?? { userId: 'x', username: 'x' } }
  })
  fake.on('GET', '/commerce/message/v1/conversation', (req) => {
    const unread = conversation('c1', 'acheteur1', 'acheteur1', { unread: 2, date: '2026-12-10T09:00:00.000Z' })
    if (req.url.searchParams.get('conversation_status') === 'UNREAD') return { body: { conversations: [unread], total: 1 } }
    return {
      body: {
        conversations: [
          conversation('c3', 'acheteur3', 'Vendeur_Test', { date: '2026-12-10T08:00:00.000Z' }),
          conversation('c2', 'acheteur2', 'acheteur2', { date: '2026-12-09T08:00:00.000Z' }),
          unread
        ],
        total: 3
      }
    }
  })
  fake.on('GET', '/commerce/message/v1/conversation/c1', {
    body: {
      conversationId: 'c1',
      conversationType: 'FROM_MEMBERS',
      conversationStatus: 'UNREAD',
      conversationTitle: 'Question de acheteur1',
      otherPartyUsername: 'acheteur1',
      referenceId: '110000000001',
      referenceType: 'LISTING',
      total: 3,
      messages: [
        { messageId: 'a3', senderUsername: 'acheteur1', messageBody: 'Et la livraison&nbsp;? <br>Merci', createdDate: '2026-12-10T09:00:00.000Z', readStatus: false },
        { messageId: 'a1', senderUsername: 'acheteur1', messageBody: 'Bonjour, il est toujours dispo ?', createdDate: '2026-12-09T10:00:00.000Z', readStatus: false },
        { messageId: 'a2', senderUsername: 'Vendeur_Test', messageBody: 'Oui, toujours disponible.', createdDate: '2026-12-09T11:00:00.000Z', readStatus: true }
      ]
    }
  })
  fake.trading('GetItem', () => ({ text: tradingOk('GetItem', itemXml({ itemId: '110000000001', title: 'Xiaomi 14 Ultra 512 Go', price: 900, quantity: 1 })) }))
  fake.on('POST', '/commerce/message/v1/send_message', { body: { messageId: 'm-99' } })
  fake.on('POST', '/commerce/message/v1/update_conversation', { status: 204 })
  installReturnsAndBoxtal()

  http = createServer()
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(http.address() as AddressInfo).port}`
  const loaded: LoadedConfig = {
    app: { clientId: 'client-id', clientSecret: 'PRD-secret-perso-555555', ruName: 'ru-name' },
    missing: [],
    configFilePath: join(dir, 'config.json'),
    server: {
      environment: 'production',
      marketplaceId: 'EBAY_FR',
      siteId: '71',
      currency: 'EUR',
      contentLanguage: 'fr-FR',
      defaults: {},
      callsPerMinute: 600,
      maxListingsPerCall: 500,
      previewLiveCount: 10,
      dataDir: dir
    }
  }
  pg = await memoryPostgres()
  remote = createRemoteApp({
    settings: loadRemoteSettings({ PUBLIC_URL: base, PERSO_EBAY_USERNAME: ' vendeur_test ' }),
    loaded,
    store: new PgDocStore(pg.sql),
    tokenStore: new PgTokenStore(pg.sql, keys),
    keys,
    fetchImpl: fake.fetch,
    waitMs: 5_000,
    log: (line) => logs.push(line)
  })
  http.on('request', remote.app)
})

afterAll(async () => {
  remote.close()
  await new Promise<void>((resolve) => http.close(() => resolve()))
  await pg.close()
  await rm(dir, { recursive: true, force: true })
})

describe('connecteur privé « messages »', () => {
  it('annonce sa propre ressource OAuth et refuse les appels sans jeton', async () => {
    const meta = (await (await localFetch(`${base}/.well-known/oauth-protected-resource/perso/mcp`)).json()) as Record<string, unknown>
    expect(meta.resource).toBe(`${base}/perso/mcp`)
    expect(meta.authorization_servers).toEqual([`${base}/`])
    expect(meta.scopes_supported).toEqual(['messages'])
    // ListingFlow inchangé.
    const pub = (await (await localFetch(`${base}/.well-known/oauth-protected-resource/mcp`)).json()) as Record<string, unknown>
    expect(pub.scopes_supported).toEqual(['annonces'])

    const res = await localFetch(`${base}/perso/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
    expect(res.status).toBe(401)
    expect(res.headers.get('www-authenticate')).toContain(`resource_metadata="${base}/.well-known/oauth-protected-resource/perso/mcp"`)
    expect((await localFetch(`${base}/perso/mcp`)).status).toBe(405)
  })

  it('compte eBay non autorisé : page de refus, aucune connexion enregistrée', async () => {
    const { back } = await authorize('perso', 'code-intrus')
    expect(back.status).toBe(403)
    expect(await back.text()).toContain('réservé au compte eBay de son propriétaire')
    const id = persoIdFor(sellerIdFor('production', 'ebay-intrus'))
    expect(await pg.sql.query('SELECT seller_id FROM lf_seller_tokens WHERE seller_id = $1', [id])).toEqual([])
  })

  it('propriétaire : autorisation messagerie demandée à eBay, connexion rangée à part, jetons non interchangeables', async () => {
    const { client, tokens } = await tokensFor('perso')
    expect(lastScopeAsked.split(' ')).toContain(MESSAGE_SCOPE)
    expect(tokens.scope).toBe('messages')
    const ownerId = sellerIdFor('production', 'ebay-proprio')
    const rows = await pg.sql.query<{ seller_id: string }>('SELECT seller_id FROM lf_seller_tokens')
    expect(rows.map((r) => r.seller_id)).toContain(persoIdFor(ownerId))
    expect(rows.map((r) => r.seller_id)).not.toContain(ownerId)

    // ListingFlow : pas d'autorisation messagerie demandée.
    const pub = await tokensFor('public')
    expect(lastScopeAsked.split(' ')).not.toContain(MESSAGE_SCOPE)
    expect(pub.tokens.scope).toBe('annonces')

    // Un jeton ne sert que sur son propre point MCP.
    const cross = async (path: string, token: string) =>
      (
        await localFetch(`${base}${path}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
        })
      ).status
    expect(await cross('/mcp', tokens.access_token)).toBe(401)
    expect(await cross('/perso/mcp', pub.tokens.access_token)).toBe(401)

    // Renouvellement : reste un jeton du connecteur privé ; une autre ressource est refusée.
    const refresh = { grant_type: 'refresh_token', client_id: client.client_id, client_secret: client.client_secret ?? '' }
    expect((await form('/token', { ...refresh, refresh_token: tokens.refresh_token, resource: `${base}/mcp` })).status).toBe(400)
    const renewed = (await (await form('/token', { ...refresh, refresh_token: tokens.refresh_token, resource: `${base}/perso/mcp` })).json()) as {
      access_token: string
      scope: string
    }
    expect(renewed.scope).toBe('messages')
    expect(await cross('/perso/mcp', renewed.access_token)).toBe(200)
  })

  it('les 3 outils : à traiter, lire (avec l’annonce), répondre en deux temps puis marquer comme lu', async () => {
    const { tokens } = await tokensFor('perso')
    const mcp = await mcpClient('/perso/mcp', tokens.access_token)
    const list = await mcp.listTools()
    const hints = Object.fromEntries(list.tools.map((t) => [t.name, [t.annotations?.readOnlyHint, t.annotations?.destructiveHint]]))
    expect(hints).toEqual({
      messages_a_traiter: [true, false],
      lire_conversation: [true, false],
      repondre_message: [false, false],
      retours_a_traiter: [true, false],
      creer_bordereau_retour: [false, true],
      suivi_retour: [true, false]
    })

    const inbox = (await call(mcp, 'messages_a_traiter', {})).json() as {
      aTraiter: number
      nonLues: number
      conversations: Array<{ conversationId: string; nonLus: number; enAttenteDeReponse: boolean }>
    }
    expect(inbox.aTraiter).toBe(2)
    expect(inbox.nonLues).toBe(1)
    expect(inbox.conversations.map((c) => c.conversationId)).toEqual(['c1', 'c2'])
    const all = (await call(mcp, 'messages_a_traiter', { inclureTraitees: true })).json() as { conversations: Array<{ conversationId: string }> }
    expect(all.conversations.map((c) => c.conversationId)).toEqual(['c1', 'c2', 'c3'])

    const thread = (await call(mcp, 'lire_conversation', { conversationId: 'c1' })).json() as {
      messages: Array<{ de: string; texte: string }>
      annonce: { titre: string; prix: number; quantiteDisponible: number }
    }
    expect(thread.messages.map((m) => m.de)).toEqual(['acheteur', 'moi', 'acheteur'])
    expect(thread.messages[2]?.texte).toBe('Et la livraison ?\nMerci')
    expect(thread.annonce).toMatchObject({ titre: 'Xiaomi 14 Ultra 512 Go', prix: 900, quantiteDisponible: 1 })

    const args = { conversationId: 'c1', texte: 'Bonjour, envoi sous 24 h en Colissimo suivi. Bonne journée !' }
    const preview = (await call(mcp, 'repondre_message', args)).json() as { etape: string; destinataire: string; jetonConfirmation: string }
    expect(preview).toMatchObject({ etape: 'apercu', destinataire: 'acheteur1' })
    expect(fake.calls('/send_message')).toHaveLength(0)

    // Texte modifié après l'aperçu : refusé, rien n'est envoyé.
    const changed = await call(mcp, 'repondre_message', { ...args, texte: 'Autre texte', confirm: true, jetonConfirmation: preview.jetonConfirmation })
    expect(changed.isError).toBe(true)
    expect(fake.calls('/send_message')).toHaveLength(0)

    const again = (await call(mcp, 'repondre_message', args)).json() as { jetonConfirmation: string }
    const sent = (await call(mcp, 'repondre_message', { ...args, confirm: true, jetonConfirmation: again.jetonConfirmation })).json()
    expect(sent).toMatchObject({ etape: 'envoye', messageId: 'm-99', marqueeCommeLue: true })
    expect(fake.calls('/send_message').map((r) => r.json())).toEqual([{ conversationId: 'c1', messageText: args.texte }])
    expect(fake.calls('/update_conversation').map((r) => r.json())).toEqual([{ conversationId: 'c1', conversationType: 'FROM_MEMBERS', read: true }])
    // Même jeton une seconde fois : refusé.
    expect((await call(mcp, 'repondre_message', { ...args, confirm: true, jetonConfirmation: again.jetonConfirmation })).isError).toBe(true)
    expect(fake.calls('/send_message')).toHaveLength(1)
    await mcp.close()
  })
})

// --- Retours : faux eBay (Post-Order, Fulfillment) et faux Boxtal ------------------------------

const BUYERS: Record<string, { country: string; phone: string | null }> = {
  '12-00001-00001': { country: 'FR', phone: '0611111111' },
  '12-00002-00002': { country: 'FR', phone: '0622222222' },
  '12-00003-00003': { country: 'FR', phone: '0633333333' },
  '12-00004-00004': { country: 'BE', phone: '0444444444' }
}

function returnMember(n: number, state = 'RETURN_REQUESTED') {
  return {
    returnId: `500000000${n}`,
    orderId: `12-0000${n}-0000${n}`,
    buyerLoginName: `acheteur${n}`,
    state,
    status: state,
    creationInfo: {
      item: { itemId: `11000000000${n}`, transactionId: '0', returnQuantity: 1 },
      reason: 'NO_LONGER_NEED_ITEM',
      comments: { content: `Commentaire ${n}` },
      creationDate: { value: `2026-12-0${n}T10:00:00.000Z` }
    },
    sellerResponseDue: { respondByDate: { value: '2026-12-15T10:00:00.000Z' } }
  }
}

function installReturnsAndBoxtal(): void {
  fake.on('GET', '/post-order/v2/return/search', (req) => {
    if (!/^IAF v\^1\.1#ACCESS-/.test(req.headers.authorization ?? '')) return { status: 401, body: { errors: [{ message: 'IAF attendu' }] } }
    return { body: { members: [returnMember(1), returnMember(2), returnMember(3), returnMember(4), returnMember(9, 'CLOSED')], total: 5 } }
  })
  fake.on('GET', '/sell/fulfillment/v1/order', (req) => {
    const ids = (req.url.searchParams.get('orderIds') ?? '').split(',')
    const orders = ids
      .filter((id) => BUYERS[id])
      .map((id) => ({
        orderId: id,
        legacyOrderId: id,
        buyer: { username: `acheteur${id.slice(-1)}` },
        fulfillmentStartInstructions: [
          {
            shippingStep: {
              shipTo: {
                fullName: 'Jean Acheteur',
                contactAddress: { addressLine1: '5 avenue des Tests', city: 'Lyon', postalCode: '69001', countryCode: BUYERS[id]?.country },
                primaryPhone: { phoneNumber: BUYERS[id]?.phone }
              }
            }
          }
        ],
        lineItems: [{ title: `Article ${id.slice(-1)}`, legacyItemId: `11000000000${id.slice(-1)}`, quantity: 1 }],
        pricingSummary: { total: { value: '49.90', currency: 'EUR' } }
      }))
    return { body: { orders } }
  })
  fake.on('POST', '/iam/account-app/token', (req) => {
    const expected = `Basic ${Buffer.from('AK-test-123456:SK-secret-boxtal-987654').toString('base64')}`
    if (req.headers.authorization !== expected) return { status: 401, body: { message: 'Unauthorized' } }
    return { body: { accessToken: 'boxtal-bearer-token-0123456789abcdef', expiresIn: 3600 } }
  })
  fake.on('POST', '/shipping/v3.1/shipping-order', (req) => {
    const ref = (req.json() as { shipment: { externalId: string } }).shipment.externalId
    if (ref.endsWith('00002')) return { status: 400, body: { errors: [{ code: 'NoShippingOfferException', message: 'NoShippingOfferException' }] } }
    if (ref.endsWith('00003')) return { status: 500, body: { message: 'Internal error' } }
    return { body: { id: 'SO-1', status: 'PENDING', deliveryPriceExclTax: { value: 6.9, currency: 'EUR' } } }
  })
  fake.on('GET', '/shipping/v3.1/shipping-order/SO-1/shipping-document', {
    body: { content: [{ type: 'LABEL', url: 'https://api.boxtal.com/shipping/v3.1/documents/SO-1.pdf' }] }
  })
  fake.on('GET', '/shipping/v3.1/documents/SO-1.pdf', { text: '%PDF-1.4 bordereau de test', headers: { 'Content-Type': 'application/pdf' } })
  fake.on('GET', '/shipping/v3.1/shipping-order/SO-1/tracking', {
    body: { content: [{ trackingNumber: 'XW123456789FR', packageTrackingUrl: 'https://www.chronopost.fr/tracking-no-cms/suivi-page?listeNumerosLT=XW123456789FR', status: 'ANNOUNCED' }] }
  })
}

const RETURN_SETTINGS = {
  version: 1,
  boxtal: {
    accessKey: 'AK-test-123456',
    secretKey: 'SK-secret-boxtal-987654',
    email: 'vendeur@example.com',
    baseUrl: 'https://api.boxtal.com',
    shippingPrefix: '/shipping/v3.1'
  },
  serviceCode: 'CHRP-ChronoShoptoShop',
  contentCode: '10',
  pickupPoint: { code: 'C12345', label: 'Relais Test, 75001 Paris' },
  seller: { fullName: 'Vendeur Test', company: '', line1: '1 rue de Test', line2: '', postalCode: '75001', city: 'Paris', countryCode: 'FR', phone: '0600000000' },
  parcel: { weightKg: 0.5, lengthCm: 30, widthCm: 20, heightCm: 10 }
}

async function sendSettings(ebayToken: string | null, body: unknown = RETURN_SETTINGS): Promise<Response> {
  return localFetch(`${base}/perso/reglages-retour`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(ebayToken ? { Authorization: `Bearer ${ebayToken}` } : {}) },
    body: JSON.stringify(body)
  })
}

describe('connecteur privé : retours', () => {
  it('demande la lecture des commandes à eBay lors de la connexion', async () => {
    await tokensFor('perso')
    expect(lastScopeAsked.split(' ')).toContain('https://api.ebay.com/oauth/api_scope/sell.fulfillment')
    await tokensFor('public')
    expect(lastScopeAsked.split(' ')).not.toContain('https://api.ebay.com/oauth/api_scope/sell.fulfillment')
  })

  it('outils sans réglages : message clair qui renvoie vers EBAY MANAGER', async () => {
    const { tokens } = await tokensFor('perso')
    const mcp = await mcpClient('/perso/mcp', tokens.access_token)
    const res = await call(mcp, 'creer_bordereau_retour', { returnId: '5000000001' })
    expect(res.isError).toBe(true)
    expect(res.text).toContain('Envoyer au connecteur Claude')
    await mcp.close()
  })

  it('réglages envoyés par EBAY MANAGER : jeton eBay du propriétaire exigé, contenu vérifié, stockage chiffré', async () => {
    expect((await sendSettings(null)).status).toBe(401)
    expect((await sendSettings('v^1.1#jeton-inconnu-0000000000')).status).toBe(403)
    expect((await sendSettings('v^1.1#ACCESS-code-intrus')).status).toBe(403)
    expect((await sendSettings('v^1.1#ACCESS-code-proprio', { ...RETURN_SETTINGS, boxtal: { ...RETURN_SETTINGS.boxtal, baseUrl: 'https://evil.example.com' } })).status).toBe(400)
    expect((await sendSettings('v^1.1#ACCESS-code-proprio', { version: 1 })).status).toBe(400)

    const ok = await sendSettings('v^1.1#ACCESS-code-proprio')
    expect(ok.status).toBe(200)
    expect(await ok.json()).toEqual({ ok: true, message: 'Réglages retours enregistrés pour le connecteur Claude.', boxtal: 'production', manquants: [] })

    const persoId = persoIdFor(sellerIdFor('production', 'ebay-proprio'))
    const rows = await pg.sql.query<{ value: unknown }>(`SELECT value FROM lf_kv WHERE scope = $1 AND key = 'retours-reglages'`, [`sellers/${persoId}`])
    expect(rows).toHaveLength(1)
    const raw = JSON.stringify(rows[0]?.value)
    for (const secret of ['SK-secret-boxtal-987654', 'AK-test-123456', '1 rue de Test', '0600000000']) expect(raw).not.toContain(secret)
    expect(logs.join('\n')).not.toContain('ACCESS-code-proprio')
  })

  it('retours_a_traiter puis bordereau en deux temps : suivi, PDF, jamais deux achats', async () => {
    const { tokens } = await tokensFor('perso')
    const mcp = await mcpClient('/perso/mcp', tokens.access_token)

    const list = (await call(mcp, 'retours_a_traiter', {})).json() as {
      retoursOuverts: number
      retours: Array<{ returnId: string; article: string; motif: string; villeAcheteur: string; repondreAvant: string; bordereau: unknown }>
      reglagesRetour: { boxtal: string; pointRelaisRetrait: string; manquants: string[] }
    }
    expect(list.retoursOuverts).toBe(4) // le retour clos est écarté
    expect(list.retours[0]).toMatchObject({ returnId: '5000000004', article: 'Article 4', motif: "n'en a plus besoin", villeAcheteur: '69001 Lyon', bordereau: null })
    expect(list.reglagesRetour).toMatchObject({ boxtal: 'production', pointRelaisRetrait: 'Relais Test, 75001 Paris', manquants: [] })
    expect(fake.calls('/post-order/v2/return/search').every((r) => r.headers.authorization?.startsWith('IAF '))).toBe(true)

    // Aperçu : rien n'est acheté.
    const args = { returnId: '5000000001' }
    const preview = (await call(mcp, 'creer_bordereau_retour', args)).json() as Record<string, unknown> & { jetonConfirmation: string }
    expect(preview).toMatchObject({
      etape: 'apercu',
      commande: '12-00001-00001',
      article: 'Article 1',
      depart: { ville: '69001 Lyon' },
      arrivee: { pointRelaisRetrait: 'Relais Test, 75001 Paris' },
      colis: { poidsKg: 0.5 },
      transporteur: 'CHRP-ChronoShoptoShop'
    })
    expect(JSON.stringify(preview)).not.toContain('0600000000') // ni le téléphone ni l'adresse du vendeur dans la conversation
    expect(fake.calls('/shipping/v3.1/shipping-order')).toHaveLength(0)

    // Jeton d'un autre retour ou arguments modifiés : refusé.
    expect((await call(mcp, 'creer_bordereau_retour', { ...args, poidsKg: 2, confirm: true, jetonConfirmation: preview.jetonConfirmation })).isError).toBe(true)
    const preview2 = (await call(mcp, 'creer_bordereau_retour', args)).json() as { jetonConfirmation: string }

    const bought = (await call(mcp, 'creer_bordereau_retour', { ...args, confirm: true, jetonConfirmation: preview2.jetonConfirmation })).json() as {
      etape: string
      numeroSuivi: string
      lienSuivi: string
      prixHT: string
      bordereau: { lienPdf: string; valableJusquau: string }
    }
    expect(bought).toMatchObject({ etape: 'achete', numeroSuivi: 'XW123456789FR', prixHT: '6.90 €' })
    expect(bought.lienSuivi).toContain('XW123456789FR')
    expect(bought.bordereau.lienPdf).toMatch(new RegExp(`^${base}/perso/bordereau/[A-Za-z0-9_-]{30,}$`))

    const posted = fake.calls('/shipping/v3.1/shipping-order').filter((r) => r.method === 'POST')
    expect(posted).toHaveLength(1)
    const payload = posted[0]?.json() as { shippingOfferCode: string; shipment: Record<string, unknown> }
    expect(payload.shippingOfferCode).toBe('CHRP-ChronoShoptoShop')
    expect(payload.shipment).toMatchObject({
      externalId: 'RETOUR 12-00001-00001',
      pickupPointCode: 'C12345',
      fromAddress: { contact: { firstName: 'Jean', lastName: 'Acheteur', phone: '0611111111', email: 'vendeur@example.com' }, location: { city: 'Lyon', postalCode: '69001' } },
      toAddress: { contact: { firstName: 'Vendeur', lastName: 'Test', phone: '0600000000' }, location: { street: '1 rue de Test', city: 'Paris' } }
    })
    // Le jeton Boxtal ne part que vers Boxtal.
    expect(fake.calls('/documents/SO-1.pdf')[0]?.headers.authorization).toBe('Bearer boxtal-bearer-token-0123456789abcdef')

    // Le lien ouvre le PDF ; le secret n'apparaît pas dans les journaux.
    const pdf = await localFetch(bought.bordereau.lienPdf)
    expect(pdf.status).toBe(200)
    expect(pdf.headers.get('content-type')).toContain('application/pdf')
    expect(pdf.headers.get('content-disposition')).toContain('bordereau-retour-12-00001-00001.pdf')
    expect(await pdf.text()).toBe('%PDF-1.4 bordereau de test')
    const secret = bought.bordereau.lienPdf.split('/').pop() ?? ''
    expect(logs.join('\n')).not.toContain(secret)
    expect(logs.join('\n')).toContain('/perso/bordereau/[lien]')
    expect((await localFetch(`${base}/perso/bordereau/${'x'.repeat(40)}`)).status).toBe(410)

    // Second appel : le bordereau existant, aucun nouvel achat.
    const again = (await call(mcp, 'creer_bordereau_retour', args)).json() as { etape: string; numeroSuivi: string }
    expect(again).toMatchObject({ etape: 'deja_cree', numeroSuivi: 'XW123456789FR' })
    expect(fake.calls('/shipping/v3.1/shipping-order').filter((r) => r.method === 'POST')).toHaveLength(1)

    const tracked = (await call(mcp, 'suivi_retour', args)).json() as { etape: string; statutColis: string; bordereau: { lienPdf: string } }
    expect(tracked).toMatchObject({ etape: 'suivi', statutColis: 'ANNOUNCED' })
    expect(tracked.bordereau.lienPdf).not.toBe(bought.bordereau.lienPdf)
    const all = (await call(mcp, 'suivi_retour', {})).json() as { bordereaux: Array<{ returnId: string; statut: string }> }
    expect(all.bordereaux).toEqual([expect.objectContaining({ returnId: '5000000001', statut: 'bordereau créé' })])

    const listed = (await call(mcp, 'retours_a_traiter', {})).json() as { retours: Array<{ returnId: string; bordereau: { numeroSuivi: string } | null }> }
    expect(listed.retours.find((r) => r.returnId === '5000000001')?.bordereau?.numeroSuivi).toBe('XW123456789FR')
    expect(JSON.stringify(listed)).not.toContain('SK-secret-boxtal-987654')
    await mcp.close()
  })

  it('refus Boxtal : rien acheté ; réponse incertaine : aucun rachat sans vérification ; acheteur étranger : bloqué', async () => {
    const { tokens } = await tokensFor('perso')
    const mcp = await mcpClient('/perso/mcp', tokens.access_token)
    const buy = async (returnId: string, extra: Record<string, unknown> = {}) => {
      const preview = await call(mcp, 'creer_bordereau_retour', { returnId, ...extra })
      if (preview.isError) return preview
      const token = (preview.json() as { jetonConfirmation: string }).jetonConfirmation
      return call(mcp, 'creer_bordereau_retour', { returnId, ...extra, confirm: true, jetonConfirmation: token })
    }

    const refused = await buy('5000000002')
    expect(refused.isError).toBe(true)
    expect(refused.text).toContain("rien n'a été acheté")
    expect(refused.text).toContain('NoShippingOfferException')
    expect((await call(mcp, 'suivi_retour', { returnId: '5000000002' })).isError).toBe(true) // aucun dossier gardé

    const uncertain = await buy('5000000003')
    expect(uncertain.isError).toBe(true)
    expect(uncertain.text).toContain('peut-être été acheté')
    const blocked = await call(mcp, 'creer_bordereau_retour', { returnId: '5000000003' })
    expect(blocked.isError).toBe(true)
    expect(blocked.text).toContain('nouvelAchat: true')
    const postsBefore = fake.calls('/shipping/v3.1/shipping-order').filter((r) => r.method === 'POST').length
    const retried = await buy('5000000003', { nouvelAchat: true })
    expect(retried.isError).toBe(true) // le faux Boxtal répond encore 500 : toujours incertain
    expect(fake.calls('/shipping/v3.1/shipping-order').filter((r) => r.method === 'POST').length).toBe(postsBefore + 1)

    const abroad = await call(mcp, 'creer_bordereau_retour', { returnId: '5000000004' })
    expect(abroad.isError).toBe(true)
    expect(abroad.text).toContain('offre internationale')
    await mcp.close()
  })
})
