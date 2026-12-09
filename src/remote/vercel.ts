/**
 * Point d'entrée Vercel (voir api/index.js et vercel.json) : une seule fonction reçoit tout le
 * trafic et le confie à l'application Express. Démarrage paresseux à la première requête de
 * chaque instance ; en cas d'erreur de configuration, réponse 503 avec le NOM de la variable à
 * corriger (jamais sa valeur), et nouvel essai à la requête suivante.
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { waitUntil } from '@vercel/functions'
import { redactor } from '../core/redact.js'
import { ConfigError, errorMessage } from '../errors.js'
import { prepareRemote } from './bootstrap.js'

type Handler = (req: IncomingMessage, res: ServerResponse) => void

let ready: Promise<Handler> | null = null

export function getApp(env: NodeJS.ProcessEnv = process.env): Promise<Handler> {
  ready ??= prepareRemote(env, {
    // Après la réponse, Vercel garde l'instance active jusqu'à la fin de l'opération en cours
    // (dans la limite de maxDuration ; le budget de temps des opérations reste en dessous).
    keepAlive: (promise) => waitUntil(promise.catch(() => undefined)),
    maintenanceTimers: false
  })
    .then((remote) => remote.app as unknown as Handler)
    .catch((err: unknown) => {
      ready = null
      throw err
    })
  return ready
}

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  let app: Handler
  try {
    app = await getApp()
  } catch (err) {
    const message = redactor.redact(errorMessage(err))
    console.error(`[démarrage] ${message}`)
    res.statusCode = 503
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    res.setHeader('Cache-Control', 'no-store')
    res.end(
      JSON.stringify({
        error: 'service_unavailable',
        error_description: err instanceof ConfigError ? `Configuration incomplète : ${message}` : 'Démarrage du service impossible : voir les journaux Vercel.'
      })
    )
    return
  }
  app(req, res)
}
