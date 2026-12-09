/**
 * Démarrage du connecteur en ligne (Vercel) : erreurs de configuration claires et sans secret,
 * démarrage complet sur une base en mémoire, réponse 503 lisible du point d'entrée Vercel.
 */
import { randomBytes } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { memoryPostgres } from '../test/pglite.js'
import { prepareRemote } from './bootstrap.js'

const realFetch = globalThis.fetch
const SECRET = 'valeur-secrete-qui-ne-doit-jamais-apparaitre'
let dir: string
let pg: Awaited<ReturnType<typeof memoryPostgres>>
const key = randomBytes(32).toString('base64')

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ebay-mcp-boot-'))
  pg = await memoryPostgres()
})
afterAll(async () => {
  await pg.close()
  await rm(dir, { recursive: true, force: true })
})

const base = () => ({
  EBAY_CLIENT_ID: 'client-id-test',
  EBAY_CLIENT_SECRET: SECRET,
  EBAY_RU_NAME: 'ru-name-test',
  EBAY_MCP_DATA_DIR: dir,
  PUBLIC_URL: 'https://listingflow.example'
})

async function failure(env: NodeJS.ProcessEnv): Promise<string> {
  try {
    await prepareRemote(env, { log: () => undefined })
  } catch (err) {
    return err instanceof Error ? err.message : String(err)
  }
  throw new Error('démarrage inattendu')
}

describe('démarrage en ligne', () => {
  it('erreurs de configuration : nom de la variable, jamais sa valeur', async () => {
    const messages = [
      await failure({ EBAY_MCP_DATA_DIR: dir, PUBLIC_URL: 'https://listingflow.example' }),
      await failure({ ...base() }),
      await failure({ ...base(), EBAY_MCP_TOKEN_KEY: 'trop-court' }),
      await failure({ ...base(), EBAY_MCP_TOKEN_KEY: key }),
      await failure({ ...base(), EBAY_MCP_TOKEN_KEY: key, DATABASE_URL: 'mysql://exemple' }),
      await failure({ ...base(), EBAY_MCP_TOKEN_KEY: key, EBAY_MARKETPLACE_ID: 'EBAY_DE' }),
      await failure({ ...base(), PUBLIC_URL: 'http://listingflow.example' }),
      await failure({ ...base(), EBAY_MCP_TOKEN_KEY: key, DATABASE_URL: `postgresql://neondb_owner:${SECRET}@ep-test.eu-central-1.aws.neon.tech/neondb` })
    ]
    expect(messages[0]).toMatch(/EBAY_CLIENT_ID/)
    expect(messages[1]).toMatch(/EBAY_MCP_TOKEN_KEY manquant/)
    expect(messages[2]).toMatch(/32 octets/)
    expect(messages[3]).toMatch(/DATABASE_URL manquant/)
    expect(messages[4]).toMatch(/DATABASE_URL invalide/)
    expect(messages[5]).toMatch(/eBay France/)
    expect(messages[6]).toMatch(/https/)
    expect(messages[7]).toMatch(/Base de données injoignable/)
    for (const m of messages) expect(m).not.toContain(SECRET)
  })

  it('démarrage complet : adresse Vercel, identité ListingFlow, base vérifiée', async () => {
    const env = { ...base(), PUBLIC_URL: undefined, VERCEL_PROJECT_PRODUCTION_URL: 'listingflow.vercel.app', EBAY_MCP_TOKEN_KEY: key, CRON_SECRET: 'x'.repeat(32) }
    const remote = await prepareRemote(env, { sql: pg.sql, log: () => undefined })
    expect(remote.settings.mcpUrl.href).toBe('https://listingflow.vercel.app/mcp')
    expect(remote.settings).toMatchObject({
      serviceName: 'ListingFlow',
      publisherName: 'Farouq Dib',
      supportEmail: 'FAROUQDIB@gmail.com',
      userDailyCallLimit: 1000,
      globalTradingDailyLimit: 4500,
      maxListingsPerOperation: 100,
      functionMaxDurationSeconds: 300,
      operationTimeBudgetSeconds: 240
    })
    const server = createServer(remote.app)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    expect(await (await realFetch(`${url}/healthz/complet`)).json()).toEqual({ status: 'ok', base: 'ok' })
    await new Promise<void>((resolve) => server.close(() => resolve()))
    remote.close()
  })

  it('point d’entrée Vercel : 503 lisible si la configuration manque', async () => {
    vi.stubEnv('EBAY_MCP_DATA_DIR', dir)
    vi.stubEnv('EBAY_CLIENT_ID', '')
    vi.stubEnv('EBAY_CLIENT_SECRET', SECRET)
    vi.stubEnv('PUBLIC_URL', 'https://listingflow.example')
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const { default: handler } = await import('./vercel.js')
      const server = createServer((req, res) => void handler(req, res))
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
      const res = await realFetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`)
      expect(res.status).toBe(503)
      const body = (await res.json()) as { error_description: string }
      expect(body.error_description).toMatch(/Configuration incomplète.*EBAY_CLIENT_ID/)
      expect(JSON.stringify(body)).not.toContain(SECRET)
      await new Promise<void>((resolve) => server.close(() => resolve()))
    } finally {
      errors.mockRestore()
      vi.unstubAllEnvs()
    }
  })
})
