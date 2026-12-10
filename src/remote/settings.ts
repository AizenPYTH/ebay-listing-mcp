/**
 * Réglages du serveur en ligne (mode `serve-http`), lus UNIQUEMENT depuis les variables
 * d'environnement de l'hébergeur. Aucun secret dans le code ; les messages ne citent que des noms
 * de variables, jamais leurs valeurs.
 */
import { ConfigError } from '../errors.js'

/** Adresses de retour OAuth acceptées par défaut : les applications Claude hébergées. */
export const CLAUDE_CALLBACKS = ['https://claude.ai/api/mcp/auth_callback', 'https://claude.com/api/mcp/auth_callback']

export interface RemoteSettings {
  /** Adresse publique https du service, sans chemin (ex. https://annonces.exemple.fr). */
  publicUrl: URL
  /** Adresse du point MCP (publicUrl + /mcp) : c'est elle qu'on donne à Claude. */
  mcpUrl: URL
  /** Connecteur privé « messages » (publicUrl + /perso/mcp), réservé aux comptes eBay de persoEbayUsers. */
  persoMcpUrl: URL
  /** Pseudos eBay (en minuscules) autorisés sur le connecteur privé ; vide = connecteur privé fermé. */
  persoEbayUsers: string[]
  port: number
  host: string
  /** Adresses de retour OAuth exactes acceptées à l'enregistrement d'un client (en plus du local). */
  allowedRedirectUris: string[]
  /** Accepter les adresses de retour locales (http://localhost:PORT/…) : Claude Code, MCP Inspector. */
  allowLoopbackRedirects: boolean
  /** Nom affiché sur les pages (consentement, accueil). */
  serviceName: string
  serviceDescription: string
  /** Éditeur du service (personne ou société) et contact support, affichés sur les pages légales. */
  publisherName: string
  supportEmail: string
  /** Mentions légales : adresse, téléphone et statut de l'éditeur (null = « à compléter » affiché sur la page). */
  publisherAddress: string | null
  publisherPhone: string | null
  publisherStatus: string | null
  /**
   * Éditeur personne physique non professionnel qui garde l'anonymat (LCEN) : adresse et téléphone jamais
   * publiés, seules les coordonnées de l'hébergeur le sont (identité communiquée à l'hébergeur).
   */
  publisherAnonymous: boolean
  /** Variables des mentions légales ignorées car elles ressemblent à un texte de remplacement (ex. « [ADRESSE] »). */
  ignoredLegalVars: string[]
  /** Jeton de vérification des notifications eBay de suppression de compte (32 à 80 caractères). */
  ebayVerificationToken: string | null
  /** Durées de vie des jetons émis pour Claude. */
  accessTokenTtlSeconds: number
  refreshTokenTtlDays: number
  /** Plafond d'appels eBay par vendeur et par jour (protège le quota commun de l'application). */
  userDailyCallLimit: number
  /** Plafond global d'appels Trading API par jour, tous vendeurs confondus (sous le quota eBay de l'application). */
  globalTradingDailyLimit: number
  /** Nombre maximal d'annonces par opération d'écriture (lots limités). */
  maxListingsPerOperation: number
  /** Durée maximale d'une fonction chez l'hébergeur (s) — doit être égale au maxDuration de vercel.json. */
  functionMaxDurationSeconds: number
  /** Durée de travail d'une opération (s), avec une marge sous la durée maximale de la fonction. */
  operationTimeBudgetSeconds: number
  /** Secret de la tâche planifiée de nettoyage (Vercel Cron) ; null = route désactivée. */
  cronSecret: string | null
}

/** Valeurs validées pour ListingFlow (modifiables par variables d'environnement). */
export const LISTINGFLOW = {
  serviceName: 'ListingFlow',
  serviceDescription: 'Assistant de gestion d’annonces pour vendeurs eBay',
  publisherName: 'Farouq Dib',
  supportEmail: 'FAROUQDIB@gmail.com'
} as const

/**
 * Texte de remplacement oublié dans une variable (« [ADRESSE POSTALE] », « à compléter », « TODO »…) :
 * jamais publié tel quel, la page affiche alors l'encadré « à compléter ».
 */
export function looksLikePlaceholder(value: string): boolean {
  return /[[\]{}<>]|[àa]\s*compl[ée]ter|\btodo\b|\bxxx+\b/i.test(value)
}

function legalVar(env: NodeJS.ProcessEnv, name: string, ignored: string[]): string | null {
  const value = env[name]?.trim()
  if (!value) return null
  if (looksLikePlaceholder(value)) {
    ignored.push(name)
    return null
  }
  return value
}

function boolVar(env: NodeJS.ProcessEnv, name: string): boolean {
  const raw = env[name]?.trim().toLowerCase()
  if (!raw || raw === 'false') return false
  if (raw === 'true') return true
  throw new ConfigError(`${name} doit valoir true ou false.`)
}

function intVar(env: NodeJS.ProcessEnv, name: string, fallback: number, min: number, max: number): number {
  const raw = env[name]?.trim()
  if (!raw) return fallback
  const n = Number(raw)
  if (!Number.isInteger(n) || n < min || n > max) throw new ConfigError(`${name} doit être un entier entre ${min} et ${max}.`)
  return n
}

export function loadRemoteSettings(env: NodeJS.ProcessEnv = process.env): RemoteSettings {
  // Vercel fournit l'adresse de production : utilisée si PUBLIC_URL n'est pas défini.
  const vercelHost = env.VERCEL_PROJECT_PRODUCTION_URL?.trim()
  const rawUrl = env.PUBLIC_URL?.trim() || (vercelHost ? `https://${vercelHost}` : '')
  if (!rawUrl) throw new ConfigError('PUBLIC_URL manquant : adresse publique https du service (ex. https://annonces.exemple.fr).')
  let publicUrl: URL
  try {
    publicUrl = new URL(rawUrl)
  } catch {
    throw new ConfigError('PUBLIC_URL invalide : attendu une adresse comme https://annonces.exemple.fr')
  }
  const local = publicUrl.hostname === 'localhost' || publicUrl.hostname === '127.0.0.1'
  if (publicUrl.protocol !== 'https:' && !local) throw new ConfigError('PUBLIC_URL doit commencer par https://')
  if (publicUrl.pathname !== '/' || publicUrl.search || publicUrl.hash) {
    throw new ConfigError('PUBLIC_URL ne doit contenir ni chemin, ni paramètres (ex. https://annonces.exemple.fr).')
  }

  const token = env.EBAY_VERIFICATION_TOKEN?.trim() || null
  if (token && !/^[A-Za-z0-9_-]{32,80}$/.test(token)) {
    throw new ConfigError('EBAY_VERIFICATION_TOKEN doit faire 32 à 80 caractères (lettres, chiffres, _ et -).')
  }

  const extra = (env.ALLOWED_REDIRECT_URIS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  for (const uri of extra) {
    if (!/^https:\/\//.test(uri)) throw new ConfigError('ALLOWED_REDIRECT_URIS : chaque adresse doit commencer par https://')
  }

  const supportEmail = env.SUPPORT_EMAIL?.trim() || LISTINGFLOW.supportEmail
  if (!/^[^\s@<>"']+@[^\s@<>"']+\.[A-Za-z]{2,}$/.test(supportEmail)) throw new ConfigError('SUPPORT_EMAIL invalide : attendu une adresse e-mail.')

  const cronSecret = env.CRON_SECRET?.trim() || null
  if (cronSecret && cronSecret.length < 16) throw new ConfigError('CRON_SECRET doit faire au moins 16 caractères.')

  const ignoredLegalVars: string[] = []
  const maxDuration = intVar(env, 'FUNCTION_MAX_DURATION_SECONDS', 300, 60, 900)
  const budget = intVar(env, 'OPERATION_TIME_BUDGET_SECONDS', maxDuration - 60, 30, maxDuration - 30)

  return {
    publicUrl,
    mcpUrl: new URL('/mcp', publicUrl),
    persoMcpUrl: new URL('/perso/mcp', publicUrl),
    persoEbayUsers: (env.PERSO_EBAY_USERNAME ?? '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
    port: intVar(env, 'PORT', 8080, 1, 65535),
    host: env.HOST?.trim() || '0.0.0.0',
    allowedRedirectUris: [...CLAUDE_CALLBACKS, ...extra],
    allowLoopbackRedirects: env.ALLOW_LOOPBACK_REDIRECTS?.trim() !== 'false',
    serviceName: env.SERVICE_NAME?.trim() || LISTINGFLOW.serviceName,
    serviceDescription: env.SERVICE_DESCRIPTION?.trim() || LISTINGFLOW.serviceDescription,
    publisherName: env.PUBLISHER_NAME?.trim() || LISTINGFLOW.publisherName,
    supportEmail,
    publisherAddress: legalVar(env, 'PUBLISHER_ADDRESS', ignoredLegalVars),
    publisherPhone: legalVar(env, 'PUBLISHER_PHONE', ignoredLegalVars),
    publisherStatus: legalVar(env, 'PUBLISHER_STATUS', ignoredLegalVars),
    publisherAnonymous: boolVar(env, 'PUBLISHER_ANONYMOUS'),
    ignoredLegalVars,
    ebayVerificationToken: token,
    accessTokenTtlSeconds: intVar(env, 'ACCESS_TOKEN_TTL_SECONDS', 3600, 300, 86_400),
    refreshTokenTtlDays: intVar(env, 'REFRESH_TOKEN_TTL_DAYS', 60, 1, 365),
    userDailyCallLimit: intVar(env, 'USER_DAILY_CALL_LIMIT', 1000, 50, 1_000_000),
    globalTradingDailyLimit: intVar(env, 'GLOBAL_TRADING_DAILY_LIMIT', 4500, 100, 10_000_000),
    maxListingsPerOperation: intVar(env, 'MAX_LISTINGS_PER_OPERATION', 100, 1, 500),
    functionMaxDurationSeconds: maxDuration,
    operationTimeBudgetSeconds: budget,
    cronSecret
  }
}

/** Adresse de retour locale (Claude Code, MCP Inspector) : http://localhost ou 127.0.0.1, port libre. */
export function isLoopbackRedirect(uri: string): boolean {
  try {
    const u = new URL(uri)
    return u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1') && !u.username && !u.password
  } catch {
    return false
  }
}

/** Le compte eBay connecté a-t-il droit au connecteur privé ? (pseudo, sans tenir compte des majuscules) */
export function isPersoOwner(settings: RemoteSettings, username: string | null | undefined): boolean {
  const name = username?.trim().toLowerCase()
  return Boolean(name) && settings.persoEbayUsers.includes(name as string)
}

export function isAllowedRedirect(settings: RemoteSettings, uri: string): boolean {
  if (settings.allowedRedirectUris.includes(uri)) return true
  return settings.allowLoopbackRedirects && isLoopbackRedirect(uri)
}
