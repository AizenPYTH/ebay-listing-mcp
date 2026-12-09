#!/usr/bin/env node
/**
 * Ligne de commande :
 *   ebay-listing-mcp            → serveur MCP (stdio), lancé par Claude Desktop
 *   ebay-listing-mcp login      → connexion du compte vendeur eBay
 *   ebay-listing-mcp logout     → oublie la connexion
 *   ebay-listing-mcp status     → configuration et connexion (sans aucun secret)
 *   ebay-listing-mcp claude-config → bloc à copier dans claude_desktop_config.json
 *   ebay-listing-mcp serve-http → connecteur en ligne (HTTP + OAuth, plusieurs vendeurs)
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { stdin, stderr } from 'node:process'
import { createInterface } from 'node:readline/promises'
import { fileURLToPath } from 'node:url'
import { loadConfig, missingCredentialsMessage } from './config.js'
import { redactor } from './core/redact.js'
import { errorMessage } from './errors.js'
import { assertState, buildConsentUrl, exchangeCode, fetchUsername, newState, parseReturnUrl } from './ebay/oauth.js'
import { defaultKeyProvider, FileTokenStore } from './ebay/tokenStore.js'
import { serve } from './server.js'

function say(message = ''): void {
  stderr.write(`${message}\n`)
}

function openBrowser(url: string): void {
  try {
    const [cmd, args] =
      process.platform === 'win32'
        ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
        : process.platform === 'darwin'
          ? ['open', [url]]
          : ['xdg-open', [url]]
    const child = spawn(cmd, args, { detached: true, stdio: 'ignore' })
    child.on('error', () => undefined)
    child.unref()
  } catch {
    // L'URL est affichée de toute façon.
  }
}

function requireApp() {
  const loaded = loadConfig()
  if (!loaded.app) throw new Error(missingCredentialsMessage(loaded))
  redactor.add(loaded.app.clientSecret)
  return { loaded, app: loaded.app }
}

async function login(): Promise<void> {
  const { loaded, app } = requireApp()
  const env = loaded.server.environment
  const state = newState()
  const url = buildConsentUrl(env, app, state)
  say(`Connexion au compte vendeur eBay (${env}).`)
  say('1. Une page eBay va s’ouvrir dans ton navigateur (sinon, copie ce lien) :')
  say(`\n${url}\n`)
  say('2. Connecte-toi avec le compte VENDEUR et accepte.')
  say("3. Tu arrives sur une page de confirmation : copie l'URL COMPLÈTE de la barre d'adresse et colle-la ici.")
  openBrowser(url)
  const rl = createInterface({ input: stdin, output: stderr })
  const pasted = await rl.question('\nURL de retour : ')
  rl.close()
  const { code, state: received } = parseReturnUrl(pasted)
  assertState(state, received)
  redactor.add(code)
  const tokens = await exchangeCode(globalThis.fetch, env, app, code)
  if (!tokens.refreshToken) throw new Error("eBay n'a pas renvoyé de jeton de renouvellement : relance la connexion.")
  redactor.add(tokens.accessToken)
  redactor.add(tokens.refreshToken)
  const username = await fetchUsername(globalThis.fetch, env, tokens.accessToken)
  const store = new FileTokenStore(loaded.server.dataDir, defaultKeyProvider())
  await store.save('default', {
    environment: env,
    refreshToken: tokens.refreshToken,
    refreshTokenExpiresAt: tokens.refreshTokenExpiresAt,
    scopes: tokens.scopes,
    username,
    savedAt: new Date().toISOString()
  })
  const expires = tokens.refreshTokenExpiresAt ? new Date(tokens.refreshTokenExpiresAt).toLocaleDateString('fr-FR') : 'inconnue'
  say(`\nConnecté${username ? ` en tant que ${username}` : ''}. Connexion valable jusqu'au ${expires} (jeton chiffré sur ce PC).`)
  say('Redémarre Claude Desktop pour utiliser les outils eBay.')
}

async function logout(): Promise<void> {
  const loaded = loadConfig()
  await new FileTokenStore(loaded.server.dataDir, defaultKeyProvider()).remove('default')
  say('Connexion eBay oubliée sur ce PC. (Tu peux aussi révoquer l’accès dans ton compte eBay.)')
}

async function status(): Promise<void> {
  const loaded = loadConfig()
  say(`Dossier de données : ${loaded.server.dataDir}`)
  say(`Fichier de configuration : ${loaded.configFilePath}`)
  say(`Environnement eBay : ${loaded.server.environment} — marketplace ${loaded.server.marketplaceId}`)
  say(`Identifiants de l'application : ${loaded.app ? 'présents' : `manquants (${loaded.missing.join(', ')})`}`)
  const d = loaded.server.defaults
  say(
    `Politiques par défaut : expédition ${d.fulfillmentPolicyId ?? '—'}, retour ${d.returnPolicyId ?? '—'}, paiement ${d.paymentPolicyId ?? '—'}, lieu ${d.merchantLocationKey ?? '—'}`
  )
  try {
    const tokens = await new FileTokenStore(loaded.server.dataDir, defaultKeyProvider()).load('default')
    if (!tokens) say('Compte vendeur : non connecté (lance « npm run login »).')
    else {
      const expires = tokens.refreshTokenExpiresAt ? new Date(tokens.refreshTokenExpiresAt).toLocaleDateString('fr-FR') : 'inconnue'
      say(`Compte vendeur : ${tokens.username ?? 'connecté'} (${tokens.environment}), connexion valable jusqu'au ${expires}.`)
    }
  } catch (err) {
    say(`Compte vendeur : ${errorMessage(err)}`)
  }
}

function claudeConfig(): void {
  const cli = fileURLToPath(import.meta.url)
  const snippet = {
    mcpServers: {
      'ebay-listing': {
        command: process.execPath,
        args: [cli]
      }
    }
  }
  say('Ajoute ceci dans claude_desktop_config.json (Claude Desktop → Paramètres → Développeur → Modifier la config) :\n')
  process.stdout.write(`${JSON.stringify(snippet, null, 2)}\n`)
  const dotEnv = join(dirname(cli), '..', '.env')
  say(`\nLes identifiants eBay restent dans ${dotEnv} ou ${loadConfig().configFilePath} (ou en variables d'environnement), jamais dans ce fichier.`)
}

/**
 * Charge les fichiers .env.local puis .env du dossier du projet s'ils existent. Une variable déjà définie
 * l'emporte toujours : les vraies variables d'environnement, puis .env.local (écrit par `neon init`), puis .env.
 */
function loadDotEnv(): void {
  for (const name of ['.env.local', '.env']) {
    const file = join(dirname(fileURLToPath(import.meta.url)), '..', name)
    if (!existsSync(file)) continue
    try {
      process.loadEnvFile(file)
    } catch (err) {
      say(`Fichier ${name} illisible (${file}) : ${errorMessage(err)}`)
    }
  }
}

async function main(): Promise<void> {
  loadDotEnv()
  const command = process.argv[2] ?? 'serve'
  switch (command) {
    case 'serve':
      return serve()
    case 'login':
      return login()
    case 'logout':
      return logout()
    case 'status':
      return status()
    case 'claude-config':
      return claudeConfig()
    case 'serve-http': {
      const { serveHttp } = await import('./remote/serveHttp.js')
      return serveHttp()
    }
    default:
      say(`Commande inconnue : ${command}. Commandes : serve (défaut), login, logout, status, claude-config, serve-http.`)
      process.exitCode = 2
  }
}

main().catch((err: unknown) => {
  say(`Erreur : ${redactor.redact(errorMessage(err))}`)
  process.exitCode = 1
})
