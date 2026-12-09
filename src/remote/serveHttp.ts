/**
 * Démarrage du connecteur en ligne sur un serveur permanent (`ebay-listing-mcp serve-http`,
 * Docker). Même configuration que Vercel : variables d'environnement, base PostgreSQL
 * (DATABASE_URL) et clé de chiffrement des jetons (EBAY_MCP_TOKEN_KEY) obligatoires.
 * Aucun jeton n'est écrit sur le disque du serveur.
 */
import { redactor } from '../core/redact.js'
import { errorMessage } from '../errors.js'
import { prepareRemote } from './bootstrap.js'

export async function serveHttp(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const remote = await prepareRemote(env, { maintenanceTimers: true })
  const { settings } = remote
  const httpServer = remote.app.listen(settings.port, settings.host, () => {
    console.error(`[serve-http] ${settings.serviceName} : ${settings.mcpUrl.href} (écoute sur ${settings.host}:${settings.port})`)
  })
  httpServer.requestTimeout = (settings.functionMaxDurationSeconds + 30) * 1000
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
