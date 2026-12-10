/**
 * Application HTTP du connecteur en ligne :
 *  - /mcp : point MCP (Streamable HTTP, sans session), protégé par jeton ;
 *  - /perso/mcp : connecteur privé « messages et retours », réservé aux comptes eBay de
 *    PERSO_EBAY_USERNAME, avec sa propre connexion eBay (autorisations messagerie et commandes en plus) ;
 *  - /perso/reglages-retour : réception des réglages retours d'EBAY MANAGER (authentifiée par le jeton eBay
 *    du propriétaire) ; /perso/bordereau/<secret> : PDF d'un bordereau de retour (lien à durée limitée) ;
 *  - /authorize, /token, /register, /revoke, /.well-known/… : serveur OAuth pour Claude (SDK MCP) ;
 *  - /consent, /ebay/callback : consentement puis connexion eBay du vendeur ;
 *  - /ebay/account-deletion : notifications eBay de suppression de compte ;
 *  - /photos (page) et /photos/envoi : envoi de photos en lot par un lien à usage limité ;
 *  - pages publiques : /, /documentation, /confidentialite, /conditions, /mentions-legales, /support ;
 *  - /healthz (sans base) et /healthz/complet (vérifie la base) ; /cron/nettoyage (tâche planifiée).
 * Les journaux ne contiennent ni paramètres d'URL (codes), ni en-têtes d'authentification.
 * Aucun état n'est gardé sur le disque de l'instance : tout est dans la base partagée.
 */
import { randomBytes } from 'node:crypto'
import express, { type NextFunction, type Request, type Response } from 'express'
import { mcpAuthRouter, getOAuthProtectedResourceMetadataUrl } from '@modelcontextprotocol/sdk/server/auth/router.js'
import { requireBearerAuth } from '@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js'
import { metadataHandler } from '@modelcontextprotocol/sdk/server/auth/handlers/metadata.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import type { LoadedConfig } from '../config.js'
import { tradingUsage } from '../core/callBudget.js'
import { redactor as sharedRedactor } from '../core/redact.js'
import { EbayApiError, EbayRateLimitError, errorMessage, NotLoggedInError, UserInputError } from '../errors.js'
import { buildConsentUrl, exchangeCode, fetchIdentity, PERSO_SCOPES, requestAppToken, USER_SCOPES } from '../ebay/oauth.js'
import { setLocalPicturesAllowed } from '../ebay/pictures.js'
import type { KeyProvider, TokenStore } from '../ebay/tokenStore.js'
import { ReturnDesk } from '../returns/desk.js'
import { returnSettingsSchema, missingSettings, boxtalEnvironment } from '../returns/settings.js'
import { createMcpServer, createPersoMcpServer } from '../server.js'
import { challengeResponse, EbaySignatureVerifier, parseDeletionNotification } from './accountDeletion.js'
import { EbayOAuthProvider, PERSO_SCOPE, SCOPE, type PendingAuthorization } from './oauthProvider.js'
import { consentPage, documentationPage, homePage, legalNoticePage, messagePage, photoUploadPage, privacyPage, supportPage, termsPage } from './pages.js'
import { LotUnavailableError, PhotoLots } from './photoLots.js'
import QRCode from 'qrcode'
import { isPersoOwner, type RemoteSettings } from './settings.js'
import { persoIdFor, sellerIdFor, Tenants } from './tenants.js'
import type { SharedStore } from '../storage/docStore.js'
import { safeEqual } from './oauthProvider.js'

export const ACCOUNT_DELETION_PATH = '/ebay/account-deletion'

export interface RemoteAppOptions {
  settings: RemoteSettings
  /** Identifiants de l'application eBay + réglages serveur (place de marché, débit…). */
  loaded: LoadedConfig
  tokenStore: TokenStore
  /** Base partagée (PostgreSQL) : OAuth, opérations, sauvegardes, confirmations, compteurs. */
  store: SharedStore
  fetchImpl?: typeof fetch
  now?: () => number
  waitMs?: number
  log?: (line: string) => void
  /** Garder l'instance active jusqu'à la fin d'une opération (Vercel : waitUntil). */
  keepAlive?: (promise: Promise<unknown>) => void
  /** Serveur permanent (Docker) : entretien périodique en interne. Vercel : tâche planifiée à la place. */
  maintenanceTimers?: boolean
  /** Clé de chiffrement (celle des jetons) : réglages et bordereaux de retour du connecteur privé. Absente = retours désactivés. */
  keys?: KeyProvider
}

export interface RemoteApp {
  app: express.Express
  provider: EbayOAuthProvider
  tenants: Tenants
  close(): void
}

export function createRemoteApp(options: RemoteAppOptions): RemoteApp {
  const { settings, tokenStore, store } = options
  if (!options.loaded.app) throw new Error('Identifiants de l’application eBay manquants (EBAY_CLIENT_ID, EBAY_CLIENT_SECRET, EBAY_RU_NAME).')
  const app = options.loaded.app
  const env = options.loaded.server.environment
  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis)
  const now = options.now ?? Date.now
  const log = options.log ?? ((line: string) => console.error(line))
  const safe = (text: string) => sharedRedactor.redact(text)
  sharedRedactor.add(app.clientSecret)
  // Serveur partagé : jamais de lecture de fichiers du serveur comme photos.
  setLocalPicturesAllowed(false)
  if (settings.ebayVerificationToken) sharedRedactor.add(settings.ebayVerificationToken)

  // Réglages vendeur : AUCUNE valeur par défaut globale (politiques, lieu) ne doit s'appliquer à
  // un autre vendeur que celui qui les a configurées.
  // Lots limités : plafond d'annonces par opération propre au service en ligne.
  const loaded: LoadedConfig = {
    ...options.loaded,
    server: {
      ...options.loaded.server,
      defaults: {},
      maxListingsPerCall: Math.min(options.loaded.server.maxListingsPerCall, settings.maxListingsPerOperation)
    }
  }

  const provider = new EbayOAuthProvider(
    settings,
    store,
    {
      renderConsent: (res, pending) => sendHtml(res, 200, consentPage(settings, pending)),
      hasEbayConnection: async (sellerId) => (await tokenStore.load(sellerId).catch(() => null)) !== null
    },
    now
  )
  const photoLots = new PhotoLots(store, settings.publicUrl.origin, now)
  const returnDesk = options.keys ? new ReturnDesk(store, options.keys, settings.publicUrl.origin, now) : undefined
  const tenants = new Tenants(loaded, tokenStore, {
    photoLots,
    returns: returnDesk,
    fetchImpl,
    now: options.now,
    waitMs: options.waitMs ?? 40_000,
    storage: {
      store,
      limits: { perSellerDaily: settings.userDailyCallLimit, tradingGlobalDaily: settings.globalTradingDailyLimit },
      operationTimeBudgetMs: settings.operationTimeBudgetSeconds * 1000,
      // Au-delà de la durée maximale de la fonction (+ marge), une opération « en_cours » est forcément coupée.
      operationLeaseMs: (settings.functionMaxDurationSeconds + 60) * 1000,
      keepAlive: options.keepAlive
    },
    onLoggedOut: async (sellerId) => {
      await tokenStore.remove(sellerId)
      await provider.revokeSeller(sellerId)
    }
  })

  const server = express()
  server.disable('x-powered-by')
  server.set('trust proxy', 1)

  // En-têtes de sécurité + journal minimal (chemin sans paramètres, jamais d'en-tête d'authentification).
  server.use((req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'X-Frame-Options': 'DENY',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; frame-ancestors 'none'; base-uri 'none'"
    })
    if (settings.publicUrl.protocol === 'https:') res.set('Strict-Transport-Security', 'max-age=31536000')
    const start = Date.now()
    const path = req.path // capturé avant les sous-routeurs (qui raccourcissent req.path)
    res.on('finish', () => {
      // Le secret d'un lien de bordereau est dans le chemin : jamais écrit dans les journaux.
      const shown = path.startsWith('/perso/bordereau/') ? '/perso/bordereau/[lien]' : path
      if (path !== '/healthz') log(`${req.method} ${shown} ${res.statusCode} ${Date.now() - start}ms`)
    })
    next()
  })

  server.get('/healthz', (_req, res) => {
    res.json({ status: 'ok' })
  })
  // Vérification complète (base joignable) : à utiliser après un déploiement, pas par un moniteur
  // fréquent (la base Neon resterait éveillée inutilement).
  server.get('/healthz/complet', async (_req, res) => {
    try {
      await store.get('health', 'ping')
      res.set('Cache-Control', 'no-store').json({ status: 'ok', base: 'ok' })
    } catch (err) {
      log(`[healthz] base injoignable : ${safe(errorMessage(err))}`)
      res.status(503).set('Cache-Control', 'no-store').json({ status: 'erreur', base: 'injoignable' })
    }
  })
  server.get('/', (_req, res) => sendHtml(res, 200, homePage(settings)))
  server.get('/documentation', (_req, res) => sendHtml(res, 200, documentationPage(settings)))
  server.get('/confidentialite', (_req, res) => sendHtml(res, 200, privacyPage(settings)))
  server.get('/conditions', (_req, res) => sendHtml(res, 200, termsPage(settings)))
  server.get('/support', (_req, res) => sendHtml(res, 200, supportPage(settings)))
  server.get('/mentions-legales', (_req, res) => sendHtml(res, 200, legalNoticePage(settings)))
  server.get('/robots.txt', (_req, res) => {
    res.type('text/plain').send('User-agent: *\nDisallow: /authorize\nDisallow: /consent\nDisallow: /ebay/\nDisallow: /perso/\n')
  })

  // --- OAuth pour Claude (SDK MCP : métadonnées, DCR, PKCE, jetons, révocation) -----------------
  server.use(
    mcpAuthRouter({
      provider,
      issuerUrl: settings.publicUrl,
      resourceServerUrl: settings.mcpUrl,
      serviceDocumentationUrl: new URL('/documentation', settings.publicUrl),
      scopesSupported: [SCOPE],
      resourceName: settings.serviceName,
      // Pas d'expiration du secret client : Claude garde son enregistrement ; les jetons, eux, tournent.
      clientRegistrationOptions: { clientSecretExpirySeconds: 0 }
    })
  )
  // Connecteur privé : même serveur d'autorisation, ressource et portée distinctes.
  server.use(
    '/.well-known/oauth-protected-resource/perso/mcp',
    metadataHandler({
      resource: settings.persoMcpUrl.href,
      authorization_servers: [settings.publicUrl.href],
      scopes_supported: [PERSO_SCOPE],
      resource_name: `${settings.serviceName} — messages (privé)`
    })
  )

  // --- Consentement puis connexion eBay -------------------------------------------------------
  const redirectBack = (res: Response, pending: PendingAuthorization, params: Record<string, string>) => {
    const target = new URL(pending.redirectUri)
    for (const [k, v] of Object.entries(params)) target.searchParams.set(k, v)
    if (pending.state !== undefined) target.searchParams.set('state', pending.state)
    res.redirect(302, target.href)
  }

  server.post('/consent', express.urlencoded({ extended: false, limit: '4kb' }), async (req, res) => {
    const body = req.body as Record<string, unknown>
    const pending = await provider.takePending(String(body.pending ?? ''), String(body.csrf ?? ''))
    if (!pending) {
      sendHtml(res, 400, messagePage(settings, 'Demande expirée', 'Cette demande a expiré ou a déjà été utilisée. Recommence la connexion depuis Claude.'))
      return
    }
    if (body.decision !== 'allow') {
      await provider.cancel(pending)
      redirectBack(res, pending, { error: 'access_denied', error_description: 'Access denied by the seller' })
      return
    }
    // Connecteur privé : autorisation eBay « messagerie » en plus.
    res.redirect(302, buildConsentUrl(env, app, await provider.startEbayLogin(pending), pending.perso ? PERSO_SCOPES : USER_SCOPES))
  })

  server.get('/ebay/callback', async (req, res) => {
    const pending = await provider.takeEbayState(typeof req.query.state === 'string' ? req.query.state : null)
    if (!pending) {
      sendHtml(res, 400, messagePage(settings, 'Connexion expirée', 'Cette connexion a expiré ou a déjà été utilisée. Recommence depuis Claude.'))
      return
    }
    const code = typeof req.query.code === 'string' ? req.query.code : ''
    if (!code) {
      if (pending.perso && req.query.error === 'invalid_scope') {
        log('[connexion eBay] autorisation du connecteur privé (commerce.message ou sell.fulfillment) refusée par eBay pour cette application')
        sendHtml(
          res,
          400,
          messagePage(
            settings,
            'Autorisation refusée par eBay',
            'eBay refuse une autorisation du connecteur privé (« messages » ou « commandes ») pour cette application. Elle doit être activée pour l’application dans le portail développeur eBay (scopes commerce.message et sell.fulfillment).'
          )
        )
        return
      }
      redirectBack(res, pending, { error: 'access_denied', error_description: 'eBay sign-in declined or cancelled' })
      return
    }
    try {
      const tokens = await exchangeCode(fetchImpl, env, app, code)
      if (!tokens.refreshToken) throw new Error('eBay n’a pas fourni de jeton de renouvellement.')
      const identity = await fetchIdentity(fetchImpl, env, tokens.accessToken)
      if (pending.perso && !isPersoOwner(settings, identity.username)) {
        log('[connexion eBay] connecteur privé : compte eBay non autorisé')
        sendHtml(
          res,
          403,
          messagePage(
            settings,
            'Connecteur privé',
            settings.persoEbayUsers.length
              ? `Ce connecteur est réservé au compte eBay de son propriétaire. Compte connecté : ${identity.username ?? 'inconnu'}.`
              : `Ce connecteur privé n’est pas encore activé (variable PERSO_EBAY_USERNAME absente). Compte connecté : ${identity.username ?? 'inconnu'}.`
          )
        )
        return
      }
      // Connecteur privé : connexion eBay rangée à part (elle a l'autorisation messagerie en plus).
      const sellerId = pending.perso ? persoIdFor(sellerIdFor(env, identity.userId)) : sellerIdFor(env, identity.userId)
      await tokenStore.save(sellerId, {
        environment: env,
        refreshToken: tokens.refreshToken,
        refreshTokenExpiresAt: tokens.refreshTokenExpiresAt,
        scopes: tokens.scopes,
        username: identity.username,
        savedAt: new Date(now()).toISOString()
      })
      await tenants.saveProfile(sellerId, {
        ebayUserId: identity.userId,
        username: identity.username,
        environment: env,
        connectedAt: new Date(now()).toISOString()
      })
      await tenants.release(sellerId)
      await tenants.touch(sellerId, true)
      redirectBack(res, pending, { code: await provider.issueCode(pending, sellerId) })
    } catch (err) {
      log(`[connexion eBay] échec : ${safe(errorMessage(err))}`)
      redirectBack(res, pending, { error: 'server_error', error_description: 'eBay sign-in failed, please retry later' })
    }
  })

  // --- Notifications eBay de suppression de compte ----------------------------------------------
  let appToken: { value: string; expiresAt: number } | null = null
  const verifier = new EbaySignatureVerifier(
    fetchImpl,
    env,
    async () => {
      if (appToken && appToken.expiresAt > now() + 60_000) return appToken.value
      const t = await requestAppToken(fetchImpl, env, app)
      sharedRedactor.add(t.accessToken)
      appToken = { value: t.accessToken, expiresAt: t.expiresAt }
      return t.accessToken
    },
    now
  )
  const deletionEndpoint = new URL(ACCOUNT_DELETION_PATH, settings.publicUrl).href

  server.get(ACCOUNT_DELETION_PATH, (req, res) => {
    const challenge = typeof req.query.challenge_code === 'string' ? req.query.challenge_code : ''
    if (!settings.ebayVerificationToken || !challenge) {
      res.status(400).json({ error: 'challenge_code manquant ou service non configuré' })
      return
    }
    res.status(200).json({ challengeResponse: challengeResponse(challenge, settings.ebayVerificationToken, deletionEndpoint) })
  })

  server.post(ACCOUNT_DELETION_PATH, express.raw({ type: '*/*', limit: '64kb' }), async (req, res) => {
    const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0)
    try {
      if (!(await verifier.verify(raw, req.get('x-ebay-signature')))) {
        res.status(412).json({ error: 'signature invalide' })
        return
      }
    } catch (err) {
      log(`[suppression de compte] vérification impossible : ${safe(errorMessage(err))}`)
      res.status(500).json({ error: 'vérification de signature indisponible' })
      return
    }
    const notification = parseDeletionNotification(raw.toString('utf-8'))
    if (!notification) {
      res.status(204).end() // autre sujet : rien à faire
      return
    }
    const sellerId = sellerIdFor(env, notification.userId)
    let existed = false
    for (const id of [sellerId, persoIdFor(sellerId)]) {
      await provider.revokeSeller(id)
      if (await tenants.deleteSeller(id)) existed = true
    }
    log(`[suppression de compte] notification traitée (${existed ? 'données effacées' : 'aucune donnée'})`)
    res.status(204).end()
  })

  // --- Points MCP (ListingFlow et connecteur privé) ----------------------------------------------
  const bearer = requireBearerAuth({
    verifier: provider,
    requiredScopes: [SCOPE],
    resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(settings.mcpUrl),
    expectedResource: settings.mcpUrl
  })
  const persoBearer = requireBearerAuth({
    verifier: provider,
    requiredScopes: [PERSO_SCOPE],
    resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(settings.persoMcpUrl),
    expectedResource: settings.persoMcpUrl
  })

  // Connecteur privé : le compte eBay doit toujours figurer dans PERSO_EBAY_USERNAME (vérifié au plus toutes les 5 minutes).
  const persoChecks = new Map<string, { ok: boolean; at: number }>()
  const persoAllowed = async (persoId: string): Promise<boolean> => {
    const cached = persoChecks.get(persoId)
    if (cached && now() - cached.at < 5 * 60_000) return cached.ok
    const profile = await tenants.loadProfile(persoId)
    const ok = isPersoOwner(settings, profile?.username)
    persoChecks.set(persoId, { ok, at: now() })
    return ok
  }

  let lastEviction = 0
  const handleMcp = (perso: boolean) => async (req: Request, res: Response) => {
    const sellerId = req.auth?.extra?.sellerId
    if (typeof sellerId !== 'string') {
      res.status(401).json({ error: 'invalid_token' })
      return
    }
    if (now() - lastEviction > 60_000) {
      lastEviction = now()
      void tenants.evictIdle()
    }
    try {
      if (perso && !(await persoAllowed(sellerId))) {
        res.status(403).json({ jsonrpc: '2.0', error: { code: -32001, message: 'Connecteur privé : compte eBay non autorisé.' }, id: null })
        return
      }
      await tenants.touch(sellerId).catch((err: unknown) => log(`[activité] ${safe(errorMessage(err))}`))
      const tenant = await tenants.get(sellerId)
      const { server: mcp } = perso
        ? createPersoMcpServer(async () => tenant.deps, tenant.redactor)
        : createMcpServer(async () => tenant.deps, tenant.redactor, { photoLinks: true })
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
      res.on('close', () => {
        void transport.close()
        void mcp.close()
      })
      await mcp.connect(transport)
      await transport.handleRequest(req, res, req.body)
    } catch (err) {
      log(`[mcp${perso ? ' perso' : ''}] ${safe(errorMessage(err))}`)
      if (!res.headersSent) {
        res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'Le serveur n’a pas pu traiter la demande. Réessaie dans un instant.' }, id: null })
      }
    }
  }

  // Vercel refuse les requêtes de plus de 4,5 Mo : limite à 4 Mo (photos par adresse, jamais en fichier).
  server.post('/mcp', bearer, express.json({ limit: '4mb' }), handleMcp(false))
  server.post('/perso/mcp', persoBearer, express.json({ limit: '1mb' }), handleMcp(true))

  // --- Retours (connecteur privé) -----------------------------------------------------------------
  // Réglages envoyés par EBAY MANAGER : authentifiés par SON jeton eBay (même compte), vérifié auprès d'eBay.
  // Le jeton ne sert qu'à lire l'identité du compte : il n'est ni stocké ni journalisé.
  server.post('/perso/reglages-retour', express.json({ limit: '64kb' }), async (req, res) => {
    res.set('Cache-Control', 'no-store')
    if (!returnDesk) {
      res.status(503).json({ erreur: 'Retours indisponibles sur ce serveur.' })
      return
    }
    const ip = (req.ip ?? 'inconnu').replace(/[^A-Za-z0-9_.:-]/g, '').slice(0, 60) || 'inconnu'
    if ((await store.increment(`reglages-retour:${ip}`, 30, 3_600_000)) === null) {
      res.status(429).json({ erreur: 'Trop de tentatives : réessaie dans une heure.' })
      return
    }
    const header = req.get('authorization') ?? ''
    const ebayToken = /^Bearer\s+(\S{20,4096})$/.exec(header)?.[1]
    if (!ebayToken) {
      res.status(401).json({ erreur: 'Connexion eBay d’EBAY MANAGER absente : reconnecte eBay dans EBAY MANAGER puis réessaie.' })
      return
    }
    sharedRedactor.add(ebayToken)
    let identity
    try {
      identity = await fetchIdentity(fetchImpl, env, ebayToken)
    } catch {
      res.status(401).json({ erreur: 'eBay ne reconnaît pas la connexion d’EBAY MANAGER (expirée, ou environnement de test) : reconnecte eBay dans EBAY MANAGER puis réessaie.' })
      return
    }
    if (!isPersoOwner(settings, identity.username)) {
      log('[retours] réglages refusés : compte eBay non autorisé')
      res.status(403).json({ erreur: 'Ce compte eBay n’est pas celui du propriétaire du connecteur privé.' })
      return
    }
    const parsed = returnSettingsSchema.safeParse(req.body)
    if (!parsed.success) {
      const champs = parsed.error.issues.map((i) => i.path.join('.') || 'corps').slice(0, 8).join(', ')
      res.status(400).json({ erreur: `Réglages retours incomplets ou invalides (${champs}).` })
      return
    }
    sharedRedactor.add(parsed.data.boxtal.accessKey)
    sharedRedactor.add(parsed.data.boxtal.secretKey)
    const persoId = persoIdFor(sellerIdFor(env, identity.userId))
    try {
      await returnDesk.saveSettings(persoId, parsed.data)
    } catch (err) {
      log(`[retours] enregistrement des réglages impossible : ${safe(errorMessage(err))}`)
      res.status(500).json({ erreur: 'Enregistrement impossible : réessaie dans un instant.' })
      return
    }
    await tenants.touch(persoId, true).catch(() => undefined)
    log('[retours] réglages retours reçus d’EBAY MANAGER')
    res.json({
      ok: true,
      message: 'Réglages retours enregistrés pour le connecteur Claude.',
      boxtal: boxtalEnvironment(parsed.data),
      manquants: missingSettings(parsed.data)
    })
  })

  // PDF d'un bordereau : lien donné par Claude, valable 7 jours (secret dans le chemin, masqué dans les journaux).
  server.get('/perso/bordereau/:secret', async (req, res) => {
    res.set({ 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex' })
    if (!returnDesk) {
      sendHtml(res, 404, messagePage(settings, 'Bordereau introuvable', 'Ce service n’est pas disponible.'))
      return
    }
    try {
      const found = await returnDesk.openLink(String(req.params.secret ?? ''))
      if (!found) {
        sendHtml(res, 410, messagePage(settings, 'Lien expiré', 'Ce lien de bordereau a expiré. Demande-le à nouveau à Claude (« donne-moi le bordereau du retour »).'))
        return
      }
      const name = `bordereau-retour-${(found.orderId ?? found.returnId).replace(/[^A-Za-z0-9-]/g, '')}.pdf`
      // Visionneuse PDF du navigateur : la politique stricte des pages HTML l'empêcherait de s'afficher.
      res.removeHeader('Content-Security-Policy')
      res.status(200).type('application/pdf').set('Content-Disposition', `inline; filename="${name}"`).send(found.pdf)
    } catch (err) {
      log(`[retours] bordereau illisible : ${safe(errorMessage(err))}`)
      sendHtml(res, 500, messagePage(settings, 'Bordereau indisponible', 'Erreur inattendue : réessaie dans un instant.'))
    }
  })

  // --- Envoi de photos en lot ---------------------------------------------------------------------
  // Le secret est dans le fragment de l'adresse (#…) : jamais dans le chemin, donc jamais dans les journaux.
  server.get('/photos', (_req, res) => {
    const nonce = randomBytes(16).toString('base64')
    res.set({
      'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; img-src 'self' blob: data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex'
    })
    sendHtml(res, 200, photoUploadPage(settings, nonce))
  })

  const photoError = (res: express.Response, err: unknown): void => {
    const message = safe(errorMessage(err))
    if (err instanceof LotUnavailableError) res.status(410).json({ erreur: message })
    else if (err instanceof UserInputError) res.status(400).json({ erreur: message })
    else if (err instanceof NotLoggedInError) res.status(401).json({ erreur: 'Ta connexion eBay a expiré : reconnecte ListingFlow dans Claude.' })
    else if (err instanceof EbayRateLimitError) res.status(429).json({ erreur: 'Limite d’appels eBay atteinte : réessaie plus tard.' })
    else if (err instanceof EbayApiError) res.status(502).json({ erreur: `eBay a refusé la photo : ${message}` })
    else {
      log(`[photos] ${message}`)
      res.status(500).json({ erreur: 'Erreur inattendue : réessaie dans un instant.' })
    }
  }

  // État du lien pour la page : liste des objets et photos déjà reçues (pour reprendre après un rechargement).
  server.get('/photos/lot', async (req, res) => {
    res.set('Cache-Control', 'no-store')
    try {
      res.json(await photoLots.state(req.get('x-lot') ?? ''))
    } catch (err) {
      photoError(res, err)
    }
  })

  // QR code du lien, affiché par la page sur ordinateur : on le scanne avec le téléphone pour y ouvrir la même page.
  server.get('/photos/qr', async (req, res) => {
    res.set('Cache-Control', 'no-store')
    try {
      const secret = req.get('x-lot') ?? ''
      await photoLots.resolve(secret)
      const svg = await QRCode.toString(photoLots.link(secret), { type: 'svg', margin: 2, errorCorrectionLevel: 'M' })
      res.type('image/svg+xml').send(svg)
    } catch (err) {
      photoError(res, err)
    }
  })

  // Photo réduite (≤ 3 Mo) en base64 : sous la limite de 4,5 Mo des requêtes Vercel.
  server.post('/photos/envoi', express.json({ limit: '4400kb' }), async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>
    const text = (v: unknown) => (typeof v === 'string' ? v : undefined)
    const num = (v: unknown) => (typeof v === 'number' ? v : null)
    const image = text(body.image)
    if (!image) {
      res.status(400).json({ erreur: 'Photo manquante.' })
      return
    }
    try {
      const miniature = text(body.miniature)
      const result = await photoLots.receive(
        req.get('x-lot') ?? '',
        {
          image: Buffer.from(image, 'base64'),
          miniature: miniature ? Buffer.from(miniature, 'base64') : undefined,
          nom: text(body.nom),
          prisLe: num(body.prisLe),
          objet: num(body.objet),
          rang: num(body.rang)
        },
        async (sellerId) => (await tenants.get(sellerId)).deps.ctx
      )
      res.json(result)
    } catch (err) {
      photoError(res, err)
    }
  })

  // Retrait d'une photo mal placée : elle n'est plus proposée à Claude (la copie chez eBay expire seule).
  server.delete('/photos/envoi/:id', async (req, res) => {
    try {
      res.json(await photoLots.remove(req.get('x-lot') ?? '', req.params.id))
    } catch (err) {
      photoError(res, err)
    }
  })

  // --- Tâche planifiée de nettoyage (Vercel Cron, une fois par jour) ----------------------------
  server.get('/cron/nettoyage', async (req, res) => {
    const expected = settings.cronSecret
    const given = /^Bearer (.+)$/.exec(req.get('authorization') ?? '')?.[1] ?? ''
    if (!expected) {
      res.status(503).json({ error: 'CRON_SECRET non configuré' })
      return
    }
    if (!safeEqual(given, expected)) {
      res.status(401).json({ error: 'non autorisé' })
      return
    }
    try {
      const purged = await tenants.purgeOld()
      const usage = await tradingUsage(store, now())
      log(`[nettoyage] anciens=${purged.anciens} expirés=${purged.expires} comptesInactifs=${purged.comptesInactifs} appelsTradingAujourdhui=${usage}/${settings.globalTradingDailyLimit}`)
      res.json({ status: 'ok', ...purged, appelsTradingAujourdhui: usage, plafondTrading: settings.globalTradingDailyLimit })
    } catch (err) {
      log(`[nettoyage] échec : ${safe(errorMessage(err))}`)
      res.status(500).json({ error: 'nettoyage impossible, voir les journaux' })
    }
  })

  const methodNotAllowed = (_req: Request, res: Response) => {
    res.status(405).set('Allow', 'POST').json({ jsonrpc: '2.0', error: { code: -32000, message: 'Méthode non autorisée (utilise POST).' }, id: null })
  }
  for (const path of ['/mcp', '/perso/mcp']) {
    server.get(path, methodNotAllowed)
    server.delete(path, methodNotAllowed)
  }

  // Erreurs non prévues : message utile, jamais de pile ni de secret.
  server.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    log(`[http] ${safe(errorMessage(err))}`)
    if (!res.headersSent) res.status(500).json({ error: 'server_error', error_description: 'Erreur interne du service. Réessaie dans un instant.' })
  })

  // Serveur permanent seulement : entretien périodique (sur Vercel, c'est la tâche planifiée).
  const timers = options.maintenanceTimers
    ? [setInterval(() => void tenants.evictIdle(), 10 * 60_000), setInterval(() => void tenants.purgeOld().catch(() => null), 6 * 3_600_000)]
    : []
  for (const t of timers) t.unref()

  return {
    app: server,
    provider,
    tenants,
    close: () => timers.forEach((t) => clearInterval(t))
  }
}

function sendHtml(res: Response, status: number, html: string): void {
  res.status(status).type('html').set('Cache-Control', 'no-store').send(html)
}

