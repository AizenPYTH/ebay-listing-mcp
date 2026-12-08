import { defineConfig } from 'vitest/config'

/**
 * Tests sans réseau : chaque test injecte un faux `fetch` qui simule eBay
 * (voir src/test/fakeEbay.ts). Aucun appel réel n'est jamais émis.
 */
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
    setupFiles: ['./src/test/setup.ts']
  }
})
