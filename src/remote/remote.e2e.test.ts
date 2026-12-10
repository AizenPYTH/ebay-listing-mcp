/**
 * Connecteur en ligne, de bout en bout, contre un faux eBay : découverte OAuth, enregistrement
 * (DCR), consentement, retour eBay, PKCE, appels d'outils en HTTP, renouvellement avec rotation,
 * révocation, suppression de compte signée par « eBay ». Le seul réseau utilisé est 127.0.0.1.
 * Base de données : PostgreSQL en mémoire (PGlite), mêmes requêtes que Neon.
 */
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { LoadedConfig } from '../config.js'
import { classifyPicture } from '../ebay/pictures.js'
import { MemoryKeyProvider } from '../ebay/tokenStore.js'
import { PgDocStore } from '../storage/docStore.js'
import { PgTokenStore } from '../storage/pgTokenStore.js'
import { FakeEbay, tradingOk } from '../test/fakeEbay.js'
import { memoryPostgres } from '../test/pglite.js'
import { challengeResponse } from './accountDeletion.js'
import { ACCOUNT_DELETION_PATH, createRemoteApp, type RemoteApp } from './httpApp.js'
import { loadRemoteSettings } from './settings.js'
import { RECONNECT_MESSAGE, sellerIdFor } from './tenants.js'

async function readdirSafe(path: string): Promise<string[]> {
  const { readdir } = await import('node:fs/promises')
  return (await readdir(path)).filter((f) => f !== 'config.json')
}

// Le fetch réel est capturé avant que la configuration de test ne le bloque ; il ne sert qu'à 127.0.0.1.
const realFetch = globalThis.fetch
const localFetch: typeof fetch = (input, init) => {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
  if (url.hostname !== '127.0.0.1') throw new Error(`Appel réseau interdit : ${url.hostname}`)
  return realFetch(input, init)
}

const EBAY_REFRESH = 'v^1.1#i^1#EBAY-REFRESH-DU-VENDEUR-424242'
const EBAY_ACCESS = 'v^1.1#i^1#EBAY-ACCESS-DU-VENDEUR-131313'
const CLIENT_SECRET = 'PRD-secret-application-ebay-777777'
const VERIFICATION_TOKEN = 'verification_token_de_test_0123456789_abcdef'
const CLAUDE_CB = 'https://claude.ai/api/mcp/auth_callback'
const CRON = 'secret-de-tache-planifiee-de-test'

let dir: string
let pg: Awaited<ReturnType<typeof memoryPostgres>>
let http: Server
let base: string
let remote: RemoteApp
let fake: FakeEbay
let refreshRevoked = false
const signingKeys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })

function b64url(buf: Buffer): string {
  return buf.toString('base64url')
}

async function form(path: string, body: Record<string, string>, extra: RequestInit = {}): Promise<Response> {
  return localFetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body).toString(),
    redirect: 'manual',
    ...extra
  })
}

interface Registered {
  client_id: string
  client_secret?: string
}

async function register(): Promise<Registered> {
  const res = await localFetch(`${base}/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_name: 'Claude', redirect_uris: [CLAUDE_CB] })
  })
  expect(res.status).toBe(201)
  return (await res.json()) as Registered
}

/** Parcours complet de connexion ; renvoie les jetons émis pour « Claude ». */
async function connect(client: Registered, ebayCode = 'ebay-code-ok'): Promise<{ access_token: string; refresh_token: string }> {
  const verifier = b64url(randomBytes(32))
  const challenge = b64url(createHash('sha256').update(verifier).digest())
  const auth = new URL(`${base}/authorize`)
  auth.search = new URLSearchParams({
    response_type: 'code',
    client_id: client.client_id,
    redirect_uri: CLAUDE_CB,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state: 'etat-claude',
    scope: 'annonces',
    resource: `${base}/mcp`
  }).toString()
  const page = await localFetch(auth.href, { redirect: 'manual' })
  expect(page.status).toBe(200)
  expect(page.headers.get('x-frame-options')).toBe('DENY')
  const html = await page.text()
  expect(html).toContain('Continuer vers eBay')
  const pending = /name="pending" value="([^"]+)"/.exec(html)?.[1] ?? ''
  const csrf = /name="csrf" value="([^"]+)"/.exec(html)?.[1] ?? ''

  const toEbay = await form('/consent', { pending, csrf, decision: 'allow' })
  expect(toEbay.status).toBe(302)
  const ebayUrl = new URL(toEbay.headers.get('location') ?? '')
  expect(ebayUrl.hostname).toBe('auth.ebay.com')
  const ebayState = ebayUrl.searchParams.get('state') ?? ''

  // Le même formulaire ne peut pas être rejoué.
  expect((await form('/consent', { pending, csrf, decision: 'allow' })).status).toBe(400)

  const back = await localFetch(`${base}/ebay/callback?code=${ebayCode}&state=${encodeURIComponent(ebayState)}`, { redirect: 'manual' })
  expect(back.status).toBe(302)
  const toClaude = new URL(back.headers.get('location') ?? '')
  expect(`${toClaude.origin}${toClaude.pathname}`).toBe(CLAUDE_CB)
  expect(toClaude.searchParams.get('state')).toBe('etat-claude')
  const code = toClaude.searchParams.get('code') ?? ''
  expect(code).not.toBe('')

  const params = {
    grant_type: 'authorization_code',
    code,
    code_verifier: verifier,
    redirect_uri: CLAUDE_CB,
    client_id: client.client_id,
    client_secret: client.client_secret ?? '',
    resource: `${base}/mcp`
  }
  const token = await form('/token', params)
  expect(token.status).toBe(200)
  const tokens = (await token.json()) as { access_token: string; refresh_token: string; expires_in: number }
  expect(tokens.expires_in).toBe(3600)
  // Code à usage unique.
  expect((await form('/token', params)).status).toBe(400)
  return tokens
}

async function mcpClient(accessToken: string): Promise<Client> {
  const client = new Client({ name: 'test-claude', version: '1' })
  const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${accessToken}` } },
    fetch: localFetch
  })
  await client.connect(transport)
  return client
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ebay-mcp-remote-'))
  fake = new FakeEbay()
  fake.on('POST', '/identity/v1/oauth2/token', (req) => {
    const p = new URLSearchParams(req.body)
    const grant = p.get('grant_type')
    if (grant === 'authorization_code') {
      if (p.get('code') !== 'ebay-code-ok') return { status: 400, body: { error: 'invalid_grant', error_description: 'code invalide' } }
      return { body: { access_token: EBAY_ACCESS, expires_in: 7200, refresh_token: EBAY_REFRESH, refresh_token_expires_in: 47_304_000 } }
    }
    if (grant === 'refresh_token') {
      if (refreshRevoked) return { status: 400, body: { error: 'invalid_grant', error_description: 'révoqué' } }
      return { body: { access_token: EBAY_ACCESS, expires_in: 7200 } }
    }
    return { body: { access_token: 'v^1.1#i^1#APP-TOKEN-0000000', expires_in: 7200 } }
  })
  fake.on('GET', '/commerce/identity/v1/user/', { body: { userId: 'ebay-user-1', username: 'vendeur_test' } })
  fake.trading('GetMyeBaySelling', () => ({
    text: tradingOk(
      'GetMyeBaySelling',
      '<ActiveList><ItemArray><Item><ItemID>110000000001</ItemID><SKU>TR-1</SKU><Title>Coque iPhone 12 noire</Title><Quantity>4</Quantity><QuantityAvailable>4</QuantityAvailable><SellingStatus><CurrentPrice currencyID="EUR">9.90</CurrentPrice></SellingStatus></Item></ItemArray><PaginationResult><TotalNumberOfPages>1</TotalNumberOfPages><TotalNumberOfEntries>1</TotalNumberOfEntries></PaginationResult></ActiveList>'
    )
  }))
  const pem = signingKeys.publicKey.export({ type: 'spki', format: 'pem' }).toString().replace(/\n/g, '')
  fake.on('GET', '/commerce/notification/v1/public_key/cle-1', { body: { key: pem, algorithm: 'ECDSA', digest: 'SHA1' } })

  http = createServer()
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(http.address() as AddressInfo).port}`

  const loaded: LoadedConfig = {
    app: { clientId: 'client-id', clientSecret: CLIENT_SECRET, ruName: 'ru-name-serveur' },
    missing: [],
    configFilePath: join(dir, 'config.json'),
    server: {
      environment: 'production',
      marketplaceId: 'EBAY_FR',
      siteId: '71',
      currency: 'EUR',
      contentLanguage: 'fr-FR',
      defaults: { fulfillmentPolicyId: 'POLITIQUE-DU-PROPRIETAIRE' },
      callsPerMinute: 600,
      maxListingsPerCall: 500,
      previewLiveCount: 10,
      dataDir: dir
    }
  }
  const settings = loadRemoteSettings({ PUBLIC_URL: base, EBAY_VERIFICATION_TOKEN: VERIFICATION_TOKEN, CRON_SECRET: CRON })
  pg = await memoryPostgres()
  remote = createRemoteApp({
    settings,
    loaded,
    store: new PgDocStore(pg.sql),
    tokenStore: new PgTokenStore(pg.sql, new MemoryKeyProvider()),
    fetchImpl: fake.fetch,
    waitMs: 5_000,
    log: () => undefined
  })
  http.on('request', remote.app)
})

afterAll(async () => {
  remote.close()
  await new Promise<void>((resolve) => http.close(() => resolve()))
  await pg.close()
  await rm(dir, { recursive: true, force: true })
})

describe('connecteur en ligne', () => {
  it('annonce sa configuration OAuth et refuse les appels sans jeton', async () => {
    const meta = (await (await localFetch(`${base}/.well-known/oauth-protected-resource/mcp`)).json()) as Record<string, unknown>
    expect(meta.resource).toBe(`${base}/mcp`)
    expect(meta.authorization_servers).toEqual([`${base}/`])
    const as = (await (await localFetch(`${base}/.well-known/oauth-authorization-server`)).json()) as Record<string, unknown>
    expect(as.code_challenge_methods_supported).toEqual(['S256'])
    expect(as.registration_endpoint).toBe(`${base}/register`)

    const res = await localFetch(`${base}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
    expect(res.status).toBe(401)
    expect(res.headers.get('www-authenticate')).toContain(`resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"`)
  })

  it("refuse l'enregistrement d'un client avec une adresse de retour étrangère", async () => {
    const res = await localFetch(`${base}/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_name: 'Pirate', redirect_uris: ['https://pirate.example/cb'] })
    })
    expect(res.status).toBe(400)
    expect(((await res.json()) as { error: string }).error).toBe('invalid_client_metadata')
  })

  it('refus du vendeur sur la page de consentement → access_denied renvoyé à Claude', async () => {
    const client = await register()
    const auth = new URL(`${base}/authorize`)
    auth.search = new URLSearchParams({
      response_type: 'code',
      client_id: client.client_id,
      redirect_uri: CLAUDE_CB,
      code_challenge: b64url(createHash('sha256').update('x'.repeat(43)).digest()),
      code_challenge_method: 'S256',
      state: 's1'
    }).toString()
    const html = await (await localFetch(auth.href)).text()
    const pending = /name="pending" value="([^"]+)"/.exec(html)?.[1] ?? ''
    const csrf = /name="csrf" value="([^"]+)"/.exec(html)?.[1] ?? ''
    expect((await form('/consent', { pending, csrf: 'mauvais', decision: 'allow' })).status).toBe(400)
    const res = await form('/consent', { pending, csrf, decision: 'deny' })
    const loc = new URL(res.headers.get('location') ?? '')
    expect(loc.searchParams.get('error')).toBe('access_denied')
    expect(loc.searchParams.get('state')).toBe('s1')
  })

  it('connexion complète, outils en HTTP, jetons jamais exposés, renouvellement avec rotation', async () => {
    const client = await register()
    const tokens = await connect(client)
    const sellerId = sellerIdFor('production', 'ebay-user-1')

    // Jetons eBay chiffrés en base ; jetons Claude seulement sous forme d'empreinte ; rien sur le disque.
    const enc = JSON.stringify(await pg.sql.query('SELECT * FROM lf_seller_tokens WHERE seller_id = $1', [sellerId]))
    expect(enc).toContain('aes-256-gcm')
    expect(enc).not.toContain(EBAY_REFRESH)
    const refreshKeys = (await pg.sql.query<{ key: string }>(`SELECT key FROM lf_kv WHERE scope = 'oauth/refresh'`)).map((r) => r.key)
    expect(refreshKeys).toContain(createHash('sha256').update(tokens.refresh_token).digest('hex'))
    const everything = JSON.stringify(await pg.sql.query('SELECT * FROM lf_kv'))
    for (const secret of [tokens.refresh_token, tokens.access_token, EBAY_REFRESH, EBAY_ACCESS, CLIENT_SECRET]) expect(everything).not.toContain(secret)
    expect(await readdirSafe(dir)).toEqual([])

    const mcp = await mcpClient(tokens.access_token)
    const list = await mcp.listTools()
    expect(list.tools).toHaveLength(12)
    expect(
      list.tools.every((t) => t.annotations?.title && typeof t.annotations.readOnlyHint === 'boolean' && typeof t.annotations.destructiveHint === 'boolean')
    ).toBe(true)
    // Écritures eBay : destructives ; création d'un lien d'envoi de photos : ajout seulement.
    const hints = Object.fromEntries(list.tools.map((t) => [t.name, [t.annotations?.readOnlyHint, t.annotations?.destructiveHint]]))
    for (const name of ['creer_annonces', 'modifier_annonces', 'annuler_modification']) expect(hints[name]).toEqual([false, true])
    expect(hints.envoyer_photos).toEqual([false, false])
    expect(hints.photos_recues).toEqual([true, false])
    const res = (await mcp.callTool({ name: 'chercher_annonces', arguments: { requete: 'iPhone' } })) as { content: Array<{ text: string }> }
    const text = res.content[0]?.text ?? ''
    expect(text).toContain('Coque iPhone 12 noire')
    for (const secret of [EBAY_ACCESS, EBAY_REFRESH, CLIENT_SECRET, tokens.access_token]) expect(text).not.toContain(secret)

    // --- Photos en lot : lien, page, envoi de 2 photos, lecture des miniatures par Claude ----------
    let uploaded = 0
    fake.on('POST', '/commerce/media/v1_beta/image/create_image_from_file', (req) => {
      uploaded++
      expect(req.url.origin).toBe('https://apim.ebay.com')
      expect(req.headers['content-type']).toContain('multipart/form-data')
      expect(req.body).toContain('name="image"')
      return { status: 201, body: { imageUrl: `https://i.ebayimg.com/images/g/lot${uploaded}/s-l1600.jpg` } }
    })
    const created = JSON.parse(((await mcp.callTool({ name: 'envoyer_photos', arguments: {} })) as { content: Array<{ text: string }> }).content[0]?.text ?? '{}') as {
      lot: string
      lien: string
      envoiDirect: { adresse: string; entetes: Record<string, string> }
    }
    const lotSecret = created.envoiDirect.entetes['X-Lot'] ?? ''
    expect(created.lien).toBe(`${base}/photos#${lotSecret}`)
    expect(created.envoiDirect.adresse).toBe(`${base}/photos/envoi`)
    const page = await localFetch(`${base}/photos`)
    expect(page.status).toBe(200)
    const csp = page.headers.get('content-security-policy') ?? ''
    const nonce = /'nonce-([^']+)'/.exec(csp)?.[1] ?? ''
    expect(nonce).not.toBe('')
    const pageHtml = await page.text()
    expect(pageHtml).toContain(`<script nonce="${nonce}">`)
    expect(pageHtml).toContain('Choisir les photos')

    const jpeg = (fill: number) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(2000, fill)]).toString('base64')
    const sendPhoto = (secret: string, body: Record<string, unknown>) =>
      localFetch(`${base}/photos/envoi`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Lot': secret }, body: JSON.stringify(body) })
    const t0 = Date.UTC(2026, 11, 10, 9, 0, 0)
    // Reçues dans le désordre : numérotées ensuite dans l'ordre de prise de vue.
    expect(await (await sendPhoto(lotSecret, { image: jpeg(2), miniature: jpeg(3), nom: 'IMG_0002.jpg', prisLe: t0 + 4000 })).json()).toMatchObject({ total: 1 })
    expect(await (await sendPhoto(lotSecret, { image: jpeg(1), miniature: jpeg(4), nom: 'IMG_0001.jpg', prisLe: t0 })).json()).toMatchObject({ total: 2 })
    expect((await sendPhoto('x'.repeat(40), { image: jpeg(1) })).status).toBe(410)
    expect((await sendPhoto(lotSecret, { image: Buffer.from('pas une image').toString('base64') })).status).toBe(400)
    expect(uploaded).toBe(2)

    const received = (await mcp.callTool({ name: 'photos_recues', arguments: {} })) as {
      content: Array<{ type: string; text?: string; data?: string; mimeType?: string }>
    }
    const listing = JSON.parse(received.content[0]?.text ?? '{}') as { lot: string; total: number; photos: Array<{ numero: number; nom: string; url: string; ecartSecondes: number | null }> }
    expect(listing.lot).toBe(created.lot)
    expect(listing.total).toBe(2)
    expect(listing.photos.map((p) => [p.numero, p.nom, p.ecartSecondes])).toEqual([
      [1, 'IMG_0001.jpg', null],
      [2, 'IMG_0002.jpg', 4]
    ])
    expect(listing.photos[0]?.url).toBe('https://i.ebayimg.com/images/g/lot2/s-l1600.jpg')
    expect(received.content.filter((c) => c.type === 'image').map((c) => [c.mimeType, c.data])).toEqual([
      ['image/jpeg', jpeg(4)],
      ['image/jpeg', jpeg(3)]
    ])
    expect(received.content.filter((c) => c.type === 'text').map((c) => c.text).slice(1)).toEqual(['Photo 1', 'Photo 2'])

    // --- Liste d'objets : la page range les photos par objet, une photo mal placée est retirée ------
    const withList = JSON.parse(
      ((await mcp.callTool({ name: 'envoyer_photos', arguments: { objets: ['Lampe laiton', 'Vase bleu', 'Casque audio'] } })) as { content: Array<{ text: string }> })
        .content[0]?.text ?? '{}'
    ) as { lot: string; objets: number; envoiDirect: { entetes: Record<string, string> } }
    expect(withList.objets).toBe(3)
    const listSecret = withList.envoiDirect.entetes['X-Lot'] ?? ''
    const lotState = async (secret: string) => localFetch(`${base}/photos/lot`, { headers: { 'X-Lot': secret } })
    const empty = await lotState(listSecret)
    expect(empty.headers.get('cache-control')).toBe('no-store')
    expect(await empty.json()).toMatchObject({ objets: ['Lampe laiton', 'Vase bleu', 'Casque audio'], photos: [] })
    expect((await lotState('x'.repeat(40))).status).toBe(410)
    const qr = await localFetch(`${base}/photos/qr`, { headers: { 'X-Lot': listSecret } })
    expect(qr.status).toBe(200)
    expect(qr.headers.get('content-type')).toContain('image/svg+xml')
    expect(qr.headers.get('cache-control')).toBe('no-store')
    expect(await qr.text()).toContain('<svg')
    expect((await localFetch(`${base}/photos/qr`, { headers: { 'X-Lot': 'x'.repeat(40) } })).status).toBe(410)

    const ids: string[] = []
    for (const [objet, rang, fill] of [[3, 1, 5], [1, 0, 6], [1, 2, 7]] as const) {
      const res = await sendPhoto(listSecret, { image: jpeg(fill), miniature: jpeg(fill), nom: `o${objet}-${rang}.jpg`, objet, rang })
      expect(res.status).toBe(200)
      ids.push(((await res.json()) as { id: string }).id)
    }
    expect((await sendPhoto(listSecret, { image: jpeg(8), objet: 4 })).status).toBe(400)
    // La photo du casque était mal placée : retirée depuis la page.
    const removePhoto = (secret: string, id: string) => localFetch(`${base}/photos/envoi/${id}`, { method: 'DELETE', headers: { 'X-Lot': secret } })
    expect((await removePhoto(lotSecret, ids[0] ?? '')).status).toBe(400)
    expect(await (await removePhoto(listSecret, ids[0] ?? '')).json()).toEqual({ total: 2 })
    expect(((await (await lotState(listSecret)).json()) as { photos: Array<{ id: string }> }).photos.map((p) => p.id)).toEqual([ids[1], ids[2]])

    const grouped = (await mcp.callTool({ name: 'photos_recues', arguments: { lot: withList.lot } })) as {
      content: Array<{ type: string; text?: string }>
    }
    const byObject = JSON.parse(grouped.content[0]?.text ?? '{}') as {
      objets: Array<{ numero: number; nom: string; photos: number[] }>
      objetsSansPhoto: number[]
      photos: Array<{ numero: number; objet: number | null; nom: string }>
    }
    expect(byObject.objets).toEqual([
      { numero: 1, nom: 'Lampe laiton', photos: [1, 2] },
      { numero: 2, nom: 'Vase bleu', photos: [] },
      { numero: 3, nom: 'Casque audio', photos: [] }
    ])
    expect(byObject.objetsSansPhoto).toEqual([2, 3])
    expect(byObject.photos.map((p) => [p.numero, p.objet, p.nom])).toEqual([
      [1, 1, 'o1-0.jpg'],
      [2, 1, 'o1-2.jpg']
    ])
    expect(grouped.content.filter((c) => c.type === 'text').map((c) => c.text).slice(1)).toEqual([
      'Photo 1 — objet 1 : Lampe laiton',
      'Photo 2 — objet 1 : Lampe laiton'
    ])

    // Le secret du lien n'est jamais stocké en clair.
    const kv = JSON.stringify(await pg.sql.query('SELECT * FROM lf_kv'))
    expect(kv).not.toContain(lotSecret)
    expect(kv).not.toContain(listSecret)
    await mcp.close()

    // Renouvellement : nouveau couple, l'ancien jeton de renouvellement ne sert plus.
    const refreshParams = {
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token,
      client_id: client.client_id,
      client_secret: client.client_secret ?? ''
    }
    const renewed = await form('/token', refreshParams)
    expect(renewed.status).toBe(200)
    const next = (await renewed.json()) as { access_token: string; refresh_token: string }
    expect(next.refresh_token).not.toBe(tokens.refresh_token)
    const replay = await form('/token', refreshParams)
    expect(replay.status).toBe(400)
    expect(((await replay.json()) as { error: string }).error).toBe('invalid_grant')

    // Un autre client ne peut pas utiliser ce jeton de renouvellement.
    const other = await register()
    const stolen = await form('/token', { ...refreshParams, refresh_token: next.refresh_token, client_id: other.client_id, client_secret: other.client_secret ?? '' })
    expect(stolen.status).toBe(400)
  })

  it('les politiques par défaut du propriétaire ne s’appliquent pas aux autres vendeurs, photos locales refusées', async () => {
    const sellerId = sellerIdFor('production', 'ebay-user-1')
    const tenant = await remote.tenants.get(sellerId)
    expect(tenant.deps.config.defaults).toEqual({})
    expect(() => classifyPicture('/etc/passwd')).toThrow(/URL https/)
    expect(() => classifyPicture('https://exemple.fr/photo.jpg')).not.toThrow()
  })

  it('connexion eBay révoquée → message de reconnexion, accès Claude coupé', async () => {
    const client = await register()
    const tokens = await connect(client)
    const sellerId = sellerIdFor('production', 'ebay-user-1')
    await remote.tenants.release(sellerId)
    refreshRevoked = true
    try {
      const mcp = await mcpClient(tokens.access_token)
      const res = (await mcp.callTool({ name: 'chercher_annonces', arguments: { requete: 'iPhone' } })) as { content: Array<{ text: string }>; isError?: boolean }
      expect(res.isError).toBe(true)
      expect(res.content[0]?.text).toContain(RECONNECT_MESSAGE)
      await mcp.close()
      const after = await localFetch(`${base}/mcp`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${tokens.access_token}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
      })
      expect(after.status).toBe(401)
      const refresh = await form('/token', {
        grant_type: 'refresh_token',
        refresh_token: tokens.refresh_token,
        client_id: client.client_id,
        client_secret: client.client_secret ?? ''
      })
      expect(refresh.status).toBe(400)
    } finally {
      refreshRevoked = false
    }
  })

  it('notifications eBay de suppression de compte : défi, signature, effacement', async () => {
    const endpoint = `${base}${ACCOUNT_DELETION_PATH}`
    const challenge = (await (await localFetch(`${endpoint}?challenge_code=abc123`)).json()) as { challengeResponse: string }
    expect(challenge.challengeResponse).toBe(challengeResponse('abc123', VERIFICATION_TOKEN, endpoint))
    expect(challenge.challengeResponse).toBe(createHash('sha256').update(`abc123${VERIFICATION_TOKEN}${endpoint}`).digest('hex'))

    await connect(await register())
    const sellerId = sellerIdFor('production', 'ebay-user-1')
    const stored = async () =>
      Number((await pg.sql.query<{ n: number }>('SELECT count(*)::int AS n FROM lf_kv WHERE seller_id = $1', [sellerId]))[0]?.n) +
      Number((await pg.sql.query<{ n: number }>('SELECT count(*)::int AS n FROM lf_seller_tokens WHERE seller_id = $1', [sellerId]))[0]?.n)
    expect(await stored()).toBeGreaterThan(1)

    const body = JSON.stringify({
      metadata: { topic: 'MARKETPLACE_ACCOUNT_DELETION', schemaVersion: '1.0', deprecated: false },
      notification: { notificationId: 'n-1', eventDate: '2026-12-09T10:00:00Z', publishDate: '2026-12-09T10:00:01Z', publishAttemptCount: 1, data: { username: 'vendeur_test', userId: 'ebay-user-1', eiasToken: 'eias' } }
    })
    const header = (signature: Buffer) =>
      Buffer.from(JSON.stringify({ alg: 'ecdsa', kid: 'cle-1', signature: signature.toString('base64'), digest: 'SHA1' })).toString('base64')

    const forged = await localFetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-EBAY-SIGNATURE': header(sign('sha1', Buffer.from('autre chose'), signingKeys.privateKey)) },
      body
    })
    expect(forged.status).toBe(412)
    expect(await stored()).toBeGreaterThan(1)

    const genuine = await localFetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-EBAY-SIGNATURE': header(sign('sha1', Buffer.from(body), signingKeys.privateKey)) },
      body
    })
    expect(genuine.status).toBe(204)
    expect(await stored()).toBe(0)
  })

  it('pages publiques : ListingFlow, éditeur, support, points juridiques signalés', async () => {
    for (const path of ['/', '/documentation', '/confidentialite', '/conditions', '/mentions-legales', '/support']) {
      const res = await localFetch(`${base}${path}`)
      expect(res.status).toBe(200)
      expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'none'")
      expect(res.headers.get('set-cookie')).toBeNull()
      const html = await res.text()
      expect(html).toContain('ListingFlow')
      expect(html).toContain('Farouq Dib')
      expect(html).toContain('mailto:FAROUQDIB@gmail.com')
    }
    const home = await (await localFetch(`${base}/`)).text()
    expect(home).toContain(`${base}/mcp`)
    expect(home).toContain('Assistant de gestion d’annonces pour vendeurs eBay')
    // Informations juridiques absentes : signalées, jamais inventées.
    const legal = await (await localFetch(`${base}/mentions-legales`)).text()
    expect(legal).toContain('adresse postale à compléter')
    expect(legal).toContain('numéro de téléphone à compléter')
    expect(legal).not.toContain('à confirmer')
    const terms = await (await localFetch(`${base}/conditions`)).text()
    expect(terms).toContain('ListingFlow est gratuit.')
    expect(terms).not.toContain('gratuité ou conditions tarifaires')
    expect(await (await localFetch(`${base}/confidentialite`)).text()).toContain('class="todo"')
    expect((await localFetch(`${base}/healthz`)).status).toBe(200)
    expect(await (await localFetch(`${base}/healthz/complet`)).json()).toEqual({ status: 'ok', base: 'ok' })
  })

  it('tâche planifiée de nettoyage : protégée par CRON_SECRET', async () => {
    expect((await localFetch(`${base}/cron/nettoyage`)).status).toBe(401)
    expect((await localFetch(`${base}/cron/nettoyage`, { headers: { Authorization: 'Bearer mauvais-secret-de-test' } })).status).toBe(401)
    const ok = await localFetch(`${base}/cron/nettoyage`, { headers: { Authorization: `Bearer ${CRON}` } })
    expect(ok.status).toBe(200)
    const body = (await ok.json()) as Record<string, unknown>
    expect(body).toMatchObject({ status: 'ok', plafondTrading: 4500 })
    expect(typeof body.appelsTradingAujourdhui).toBe('number')
  })

  it('compte inactif depuis 12 mois : tout est effacé par le nettoyage, les comptes actifs restent', async () => {
    const client = await register()
    await connect(client)
    const sellerId = sellerIdFor('production', 'ebay-user-1')
    const activity = await pg.sql.query('SELECT key FROM lf_kv WHERE scope = $1 AND key = $2', ['activity', sellerId])
    expect(activity).toHaveLength(1)
    const tokens = async () => Number((await pg.sql.query<{ n: number }>('SELECT count(*)::int AS n FROM lf_seller_tokens WHERE seller_id = $1', [sellerId]))[0]?.n)
    const cron = async () =>
      (await (await localFetch(`${base}/cron/nettoyage`, { headers: { Authorization: `Bearer ${CRON}` } })).json()) as { comptesInactifs: number }

    // Activité récente : rien n'est effacé.
    expect((await cron()).comptesInactifs).toBe(0)
    expect(await tokens()).toBe(1)

    // 13 mois sans utilisation : connexion eBay, accès Claude et données effacés.
    await pg.sql.query(`UPDATE lf_kv SET updated_at = now() - interval '13 months' WHERE scope = 'activity' AND key = $1`, [sellerId])
    expect((await cron()).comptesInactifs).toBe(1)
    expect(await tokens()).toBe(0)
    const left = await pg.sql.query<{ n: number }>('SELECT count(*)::int AS n FROM lf_kv WHERE seller_id = $1', [sellerId])
    expect(Number(left[0]?.n)).toBe(0)
  })
})
