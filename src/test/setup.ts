/**
 * Garde-fou des tests : tout appel réseau réel est interdit. Chaque test fournit son propre
 * `fetch` simulé (voir fakeEbay.ts) via le contexte eBay.
 */
import { beforeAll } from 'vitest'

beforeAll(() => {
  globalThis.fetch = (() => {
    throw new Error('Appel réseau réel interdit pendant les tests.')
  }) as typeof fetch
})
