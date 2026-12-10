/**
 * Démarrage commun du connecteur en ligne (Vercel ou serveur permanent) : vérifie la
 * configuration, ouvre la base, applique les migrations, puis assemble l'application HTTP.
 * Les erreurs de configuration citent les NOMS des variables à corriger, jamais leurs valeurs.
 */
import { loadConfig } from '../config.js'
import { redactor } from '../core/redact.js'
import { ConfigError, errorMessage } from '../errors.js'
import { setLocalPicturesAllowed } from '../ebay/pictures.js'
import { EnvKeyProvider } from '../ebay/tokenStore.js'
import { PgDocStore } from '../storage/docStore.js'
import { PgTokenStore } from '../storage/pgTokenStore.js'
import { migrate, neonSql, type Sql } from '../storage/sql.js'
import { createRemoteApp, type RemoteApp } from './httpApp.js'
import { loadRemoteSettings, type RemoteSettings } from './settings.js'

export interface BootstrapOptions {
  /** Accès SQL (tests : PGlite). Par défaut : Neon via DATABASE_URL. */
  sql?: Sql
  fetchImpl?: typeof fetch
  now?: () => number
  waitMs?: number
  keepAlive?: (promise: Promise<unknown>) => void
  maintenanceTimers?: boolean
  log?: (line: string) => void
}

export async function prepareRemote(env: NodeJS.ProcessEnv, options: BootstrapOptions = {}): Promise<RemoteApp & { settings: RemoteSettings }> {
  const loaded = loadConfig(env)
  if (!loaded.app) {
    throw new ConfigError(
      `Identifiants de l'application eBay manquants : ${loaded.missing.join(', ')} (à définir dans les variables d'environnement de l'hébergeur).`
    )
  }
  if (loaded.server.marketplaceId !== 'EBAY_FR') {
    throw new ConfigError('Le service en ligne est limité à eBay France : EBAY_MARKETPLACE_ID doit valoir EBAY_FR (ou être absent).')
  }
  const settings = loadRemoteSettings(env)

  const key = env.EBAY_MCP_TOKEN_KEY?.trim()
  if (!key) {
    throw new ConfigError('EBAY_MCP_TOKEN_KEY manquant : clé de chiffrement des jetons (32 octets en base64), à ranger dans les variables secrètes de l’hébergeur.')
  }
  const keys = new EnvKeyProvider(key)
  await keys.getKey() // erreur claire si la clé est mal formée

  let sql = options.sql
  if (!sql) {
    const url = env.DATABASE_URL?.trim()
    if (!url) throw new ConfigError('DATABASE_URL manquant : adresse de la base PostgreSQL (Neon), à ranger dans les variables secrètes de l’hébergeur.')
    // L'adresse contient le mot de passe de la base : jamais dans un message ni un journal.
    redactor.add(url)
    try {
      const password = decodeURIComponent(new URL(url).password)
      if (password) redactor.add(password)
    } catch {
      // adresse mal formée : neonSql le signale
    }
    sql = neonSql(url)
  }
  try {
    await migrate(sql)
  } catch (err) {
    throw new ConfigError(
      `Base de données injoignable ou refusée (vérifie DATABASE_URL et que la base Neon est active) : ${redactor.redact(errorMessage(err)).slice(0, 300)}`
    )
  }

  const log = options.log ?? ((line: string) => console.error(line))
  if (!settings.ebayVerificationToken) log('[démarrage] EBAY_VERIFICATION_TOKEN absent : les notifications eBay de suppression de compte seront refusées.')
  if (!settings.cronSecret) log('[démarrage] CRON_SECRET absent : la tâche planifiée de nettoyage sera refusée.')
  for (const name of settings.ignoredLegalVars) {
    log(`[démarrage] ${name} ressemble à un texte de remplacement : ignoré, la page affiche « à compléter ».`)
  }

  // Serveur partagé : jamais de lecture de fichiers locaux comme photos.
  setLocalPicturesAllowed(false)

  const now = options.now ?? Date.now
  const remote = createRemoteApp({
    settings,
    loaded,
    store: new PgDocStore(sql, now),
    tokenStore: new PgTokenStore(sql, keys, now),
    keys,
    fetchImpl: options.fetchImpl,
    now: options.now,
    waitMs: options.waitMs,
    keepAlive: options.keepAlive,
    maintenanceTimers: options.maintenanceTimers,
    log
  })
  return { ...remote, settings }
}
