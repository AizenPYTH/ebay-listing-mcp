/**
 * Configuration locale. Les identifiants de l'application eBay (Client ID, Client Secret, RuName)
 * viennent de variables d'environnement ou du fichier `config.json` du dossier de données —
 * jamais du code. Les variables d'environnement l'emportent sur le fichier.
 */
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { ConfigError } from './errors.js'

export type EbayEnvironment = 'production' | 'sandbox'

export interface AppCredentials {
  clientId: string
  clientSecret: string
  ruName: string
}

export interface ListingDefaults {
  fulfillmentPolicyId?: string
  returnPolicyId?: string
  paymentPolicyId?: string
  merchantLocationKey?: string
  vatPercent?: number
}

export interface ServerConfig {
  environment: EbayEnvironment
  marketplaceId: string
  siteId: string
  currency: string
  contentLanguage: string
  defaults: ListingDefaults
  /** Débit maximal d'appels eBay émis par ce serveur. */
  callsPerMinute: number
  /** Plafond d'annonces touchées par un appel d'outil (500 au maximum). */
  maxListingsPerCall: number
  /** Nombre d'annonces dont l'état actuel est lu en direct pour l'aperçu. */
  previewLiveCount: number
  dataDir: string
}

export interface LoadedConfig {
  app: AppCredentials | null
  /** Noms des réglages manquants pour joindre eBay (jamais leurs valeurs). */
  missing: string[]
  server: ServerConfig
  configFilePath: string
}

export const HARD_MAX_LISTINGS_PER_CALL = 500

const fileSchema = z
  .object({
    clientId: z.string().optional(),
    clientSecret: z.string().optional(),
    ruName: z.string().optional(),
    environment: z.enum(['production', 'sandbox']).optional(),
    marketplaceId: z.string().optional(),
    siteId: z.union([z.string(), z.number()]).optional(),
    currency: z.string().optional(),
    contentLanguage: z.string().optional(),
    fulfillmentPolicyId: z.string().optional(),
    returnPolicyId: z.string().optional(),
    paymentPolicyId: z.string().optional(),
    merchantLocationKey: z.string().optional(),
    vatPercent: z.number().min(0).max(100).optional(),
    callsPerMinute: z.number().int().min(1).max(600).optional(),
    maxListingsPerCall: z.number().int().min(1).max(HARD_MAX_LISTINGS_PER_CALL).optional()
  })
  .strict()

type FileConfig = z.infer<typeof fileSchema>

/** Dossier de données : tokens chiffrés, sauvegardes, caches, opérations. */
export function resolveDataDir(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = homedir()
): string {
  const explicit = env.EBAY_MCP_DATA_DIR?.trim()
  if (explicit) return explicit
  if (platform === 'win32') {
    return join(env.APPDATA?.trim() || join(home, 'AppData', 'Roaming'), 'ebay-listing-mcp')
  }
  if (platform === 'darwin') return join(home, 'Library', 'Application Support', 'ebay-listing-mcp')
  return join(env.XDG_CONFIG_HOME?.trim() || join(home, '.config'), 'ebay-listing-mcp')
}

function readConfigFile(path: string): FileConfig {
  if (!existsSync(path)) return {}
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(path, 'utf-8'))
  } catch (err) {
    throw new ConfigError(
      `Fichier de configuration illisible (${path}) : JSON invalide. ${err instanceof Error ? err.message : ''}`.trim()
    )
  }
  const parsed = fileSchema.safeParse(raw)
  if (!parsed.success) {
    const detail = parsed.error.issues.map((i) => `${i.path.join('.') || '(racine)'} : ${i.message}`).join(' ; ')
    throw new ConfigError(`Fichier de configuration invalide (${path}) : ${detail}`)
  }
  return parsed.data
}

function str(envValue: string | undefined, fileValue: string | number | undefined): string | undefined {
  const e = envValue?.trim()
  if (e) return e
  if (fileValue === undefined) return undefined
  const f = String(fileValue).trim()
  return f || undefined
}

function int(
  name: string,
  envValue: string | undefined,
  fileValue: number | undefined,
  fallback: number,
  min: number,
  max: number
): number {
  const e = envValue?.trim()
  const value = e ? Number(e) : (fileValue ?? fallback)
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new ConfigError(`${name} doit être un entier entre ${min} et ${max}.`)
  }
  return value
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): LoadedConfig {
  const dataDir = resolveDataDir(env)
  const configFilePath = join(dataDir, 'config.json')
  const file = readConfigFile(configFilePath)

  const environmentRaw = str(env.EBAY_ENVIRONMENT, file.environment) ?? 'production'
  if (environmentRaw !== 'production' && environmentRaw !== 'sandbox') {
    throw new ConfigError('EBAY_ENVIRONMENT doit valoir « production » ou « sandbox ».')
  }

  const vatRaw = str(env.EBAY_VAT_PERCENT, file.vatPercent)
  const vatPercent = vatRaw === undefined ? undefined : Number(vatRaw)
  if (vatPercent !== undefined && (!Number.isFinite(vatPercent) || vatPercent < 0 || vatPercent > 100)) {
    throw new ConfigError('EBAY_VAT_PERCENT doit être un nombre entre 0 et 100.')
  }

  const server: ServerConfig = {
    environment: environmentRaw,
    marketplaceId: str(env.EBAY_MARKETPLACE_ID, file.marketplaceId) ?? 'EBAY_FR',
    siteId: str(env.EBAY_SITE_ID, file.siteId) ?? '71',
    currency: str(env.EBAY_CURRENCY, file.currency) ?? 'EUR',
    contentLanguage: str(env.EBAY_CONTENT_LANGUAGE, file.contentLanguage) ?? 'fr-FR',
    defaults: {
      fulfillmentPolicyId: str(env.EBAY_FULFILLMENT_POLICY_ID, file.fulfillmentPolicyId),
      returnPolicyId: str(env.EBAY_RETURN_POLICY_ID, file.returnPolicyId),
      paymentPolicyId: str(env.EBAY_PAYMENT_POLICY_ID, file.paymentPolicyId),
      merchantLocationKey: str(env.EBAY_MERCHANT_LOCATION_KEY, file.merchantLocationKey),
      vatPercent
    },
    callsPerMinute: int('EBAY_MCP_CALLS_PER_MINUTE', env.EBAY_MCP_CALLS_PER_MINUTE, file.callsPerMinute, 120, 1, 600),
    maxListingsPerCall: int(
      'EBAY_MCP_MAX_LISTINGS_PER_CALL',
      env.EBAY_MCP_MAX_LISTINGS_PER_CALL,
      file.maxListingsPerCall,
      HARD_MAX_LISTINGS_PER_CALL,
      1,
      HARD_MAX_LISTINGS_PER_CALL
    ),
    previewLiveCount: 10,
    dataDir
  }

  const clientId = str(env.EBAY_CLIENT_ID, file.clientId)
  const clientSecret = str(env.EBAY_CLIENT_SECRET, file.clientSecret)
  const ruName = str(env.EBAY_RU_NAME, file.ruName)
  const missing: string[] = []
  if (!clientId) missing.push('EBAY_CLIENT_ID')
  if (!clientSecret) missing.push('EBAY_CLIENT_SECRET')
  if (!ruName) missing.push('EBAY_RU_NAME')

  return {
    app: clientId && clientSecret && ruName ? { clientId, clientSecret, ruName } : null,
    missing,
    server,
    configFilePath
  }
}

export function missingCredentialsMessage(loaded: LoadedConfig): string {
  return (
    `Identifiants de l'application eBay manquants : ${loaded.missing.join(', ')}. ` +
    `Renseigne-les en variables d'environnement (section "env" de claude_desktop_config.json) ` +
    `ou dans ${loaded.configFilePath} (clés clientId, clientSecret, ruName).`
  )
}
