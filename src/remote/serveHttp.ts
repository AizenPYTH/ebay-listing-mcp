/**
 * Démarrage du connecteur en ligne (`ebay-listing-mcp serve-http`).
 * Tout vient des variables d'environnement de l'hébergeur ; la clé de chiffrement des jetons
 * (EBAY_MCP_TOKEN_KEY) est obligatoire : pas de trousseau système sur un serveur.
 */
import { loadConfig, missingCredentialsMessage } from '../config.js'
import { redactor } from '../core/redact.js'
import { ConfigError, errorMessage } from '../errors.js'
import { setLocalPicturesAllowed } from '../ebay/pictures.js'
import { EnvKeyProvider, FileTokenStore } from '../ebay/tokenStore.js'
import { createRemoteApp } from './httpApp.js'
import { loadRemoteSettings } from './settings.js'

export async function serveHttp(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const loaded = loadConfig(env)
  if (!loaded.app) throw new ConfigError(missingCredentialsMessage(loaded))
  const settings = loadRemoteSettings(env)
  const key = env.EBAY_MCP_TOKEN_KEY?.trim()
  if (!key) {
    throw new ConfigError('EBAY_MCP_TOKEN_KEY manquant : clé de chiffrement des jetons (32 octets en base64), à ranger dans les secrets de l’hébergeur.')
  }
  const keys = new EnvKeyProvider(key)
  await keys.getKey() // erreur claire au démarrage si la clé est mal formée
  if (!settings.ebayVerificationToken) {
    console.error('[serve-http] EBAY_VERIFICATION_TOKEN absent : les notifications eBay de suppression de compte seront refusées.')
  }

  // Sur un serveur partagé, jamais de lecture de fichiers locaux comme photos.
  setLocalPicturesAllowed(false)

  const remote = createRemoteApp({ settings, loaded, tokenStore: new FileTokenStore(loaded.server.dataDir, keys) })
  const httpServer = remote.app.listen(settings.port, settings.host, () => {
    console.error(`[serve-http] ${settings.serviceName} : ${settings.mcpUrl.href} (écoute sur ${settings.host}:${settings.port}, eBay ${loaded.server.environment})`)
  })
  httpServer.requestTimeout = 120_000
  httpServer.headersTimeout = 30_000

  process.on('unhandledRejection', (err) => console.error(`[serve-http] ${redactor.redact(errorMessage(err))}`))
  const stop = () => {
    console.error('[serve-http] arrêt demandé…')
    remote.close()
    httpServer.close(() => process.exit(0))
    setTimeout(() => process.exit(0), 10_000).unref()
  }
  process.once('SIGTERM', stop)
  process.once('SIGINT', stop)
}
