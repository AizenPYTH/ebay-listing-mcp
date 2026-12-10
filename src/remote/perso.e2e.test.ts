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
      repondre_message: [false, false]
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
