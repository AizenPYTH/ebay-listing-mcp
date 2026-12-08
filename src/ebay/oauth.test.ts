import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ServerConfig } from '../config.js'
import { Redactor } from '../core/redact.js'
import { NotLoggedInError, UserInputError } from '../errors.js'
import { FakeEbay } from '../test/fakeEbay.js'
import { assertState, buildConsentUrl, exchangeCode, parseReturnUrl, USER_SCOPES } from './oauth.js'
import { SellerSession } from './session.js'
import { FileTokenStore, MemoryKeyProvider, type SellerTokens } from './tokenStore.js'

const app = { clientId: 'Client-ID-123', clientSecret: 'SECRET-abcdef-123456', ruName: 'Mon-RuName' }

const server: ServerConfig = {
  environment: 'production',
  marketplaceId: 'EBAY_FR',
  siteId: '71',
  currency: 'EUR',
  contentLanguage: 'fr-FR',
  defaults: {},
  callsPerMinute: 6000,
  maxListingsPerCall: 500,
  previewLiveCount: 10,
  dataDir: ''
}

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ebay-mcp-'))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('URL de consentement et URL de retour', () => {
  it('construit une URL eBay avec state et scopes, sans secret', () => {
    const url = new URL(buildConsentUrl('production', app, 'etat123'))
    expect(url.origin).toBe('https://auth.ebay.com')
    expect(url.searchParams.get('client_id')).toBe(app.clientId)
    expect(url.searchParams.get('redirect_uri')).toBe(app.ruName)
    expect(url.searchParams.get('state')).toBe('etat123')
    expect(url.searchParams.get('scope')).toBe(USER_SCOPES.join(' '))
    expect(url.toString()).not.toContain(app.clientSecret)
  })

  it('extrait code et state de l’URL collée', () => {
    const parsed = parseReturnUrl('  https://example.com/ok?state=abc&code=v%5E1.1%23code&expires_in=299  ')
    expect(parsed).toEqual({ code: 'v^1.1#code', state: 'abc' })
  })

  it('refuse une URL sans code ou un refus eBay', () => {
    expect(() => parseReturnUrl('https://example.com/ok?state=abc')).toThrow(UserInputError)
    expect(() => parseReturnUrl('https://example.com/ko?isAuthSuccessful=false')).toThrow(/refusée/)
  })

  it('vérifie le state', () => {
    expect(() => assertState('a', 'a')).not.toThrow()
    expect(() => assertState('a', 'b')).toThrow(/state/)
    expect(() => assertState('a', null)).toThrow(/state/)
  })
})

describe('échange du code', () => {
  it('envoie le secret en Basic et renvoie les jetons', async () => {
    const fake = new FakeEbay().on('POST', '/identity/v1/oauth2/token', (req) => {
      expect(req.headers.authorization).toBe(`Basic ${Buffer.from(`${app.clientId}:${app.clientSecret}`).toString('base64')}`)
      expect(new URLSearchParams(req.body).get('grant_type')).toBe('authorization_code')
      return { body: { access_token: 'AT-1234567', expires_in: 7200, refresh_token: 'RT-7654321', refresh_token_expires_in: 47304000 } }
    })
    const tokens = await exchangeCode(fake.fetch, 'production', app, 'code')
    expect(tokens.accessToken).toBe('AT-1234567')
    expect(tokens.refreshToken).toBe('RT-7654321')
  })

  it('invalid_grant → reconnexion demandée', async () => {
    const fake = new FakeEbay().on('POST', '/identity/v1/oauth2/token', {
      status: 400,
      body: { error: 'invalid_grant', error_description: 'expired' }
    })
    await expect(exchangeCode(fake.fetch, 'production', app, 'code')).rejects.toBeInstanceOf(NotLoggedInError)
  })
})

describe('stockage chiffré', () => {
  const tokens: SellerTokens = {
    environment: 'production',
    refreshToken: 'v^1.1#refresh-token-secret',
    refreshTokenExpiresAt: null,
    scopes: [],
    username: 'snowolfstore',
    savedAt: new Date(0).toISOString()
  }

  it('chiffre le refresh token sur disque et le relit', async () => {
    const store = new FileTokenStore(dir, new MemoryKeyProvider())
    await store.save('default', tokens)
    const raw = await readFile(join(dir, 'sellers', 'default', 'tokens.enc'), 'utf-8')
    expect(raw).not.toContain('refresh-token-secret')
    expect(raw).toContain('aes-256-gcm')
    expect(await store.load('default')).toEqual(tokens)
  })

  it('refuse une clé différente avec un message clair', async () => {
    await new FileTokenStore(dir, new MemoryKeyProvider()).save('default', tokens)
    await expect(new FileTokenStore(dir, new MemoryKeyProvider()).load('default')).rejects.toThrow(/indéchiffrables/)
  })

  it('refuse un identifiant de vendeur dangereux', async () => {
    const store = new FileTokenStore(dir, new MemoryKeyProvider())
    await expect(store.save('../x', tokens)).rejects.toThrow(/invalide/)
  })
})

describe('session vendeur', () => {
  it('sans connexion → message « login »', async () => {
    const session = new SellerSession({ app, server, tokenStore: new FileTokenStore(dir, new MemoryKeyProvider()), fetchImpl: new FakeEbay().fetch })
    await expect(session.getUserAccessToken()).rejects.toThrow(/login/)
  })

  it('rafraîchit une seule fois pour des appels simultanés, enregistre la rotation et masque les jetons', async () => {
    const store = new FileTokenStore(dir, new MemoryKeyProvider())
    await store.save('default', {
      environment: 'production',
      refreshToken: 'RT-ancien-123456',
      refreshTokenExpiresAt: null,
      scopes: [],
      username: null,
      savedAt: new Date(0).toISOString()
    })
    const fake = new FakeEbay().on('POST', '/identity/v1/oauth2/token', {
      body: { access_token: 'AT-nouveau-123456', expires_in: 7200, refresh_token: 'RT-nouveau-123456' }
    })
    const redactor = new Redactor()
    const session = new SellerSession({ app, server, tokenStore: store, fetchImpl: fake.fetch, redactor })
    const [a, b] = await Promise.all([session.getUserAccessToken(), session.getUserAccessToken()])
    expect(a).toBe('AT-nouveau-123456')
    expect(b).toBe(a)
    expect(fake.requests).toHaveLength(1)
    expect((await store.load('default'))?.refreshToken).toBe('RT-nouveau-123456')
    expect(redactor.redact(`x AT-nouveau-123456 ${app.clientSecret} RT-ancien-123456`)).toBe('x [masqué] [masqué] [masqué]')
    await session.getUserAccessToken()
    expect(fake.requests).toHaveLength(1)
  })

  it('refuse un compte connecté sur un autre environnement', async () => {
    const store = new FileTokenStore(dir, new MemoryKeyProvider())
    await store.save('default', {
      environment: 'sandbox',
      refreshToken: 'RT-sandbox-123456',
      refreshTokenExpiresAt: null,
      scopes: [],
      username: null,
      savedAt: new Date(0).toISOString()
    })
    const session = new SellerSession({ app, server, tokenStore: store, fetchImpl: new FakeEbay().fetch })
    await expect(session.getUserAccessToken()).rejects.toThrow(/sandbox/)
  })
})
