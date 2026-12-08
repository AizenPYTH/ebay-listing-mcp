/** Cache JSON sur disque avec durée de validité (catégories, caractéristiques, conditions…). */
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { readJson, writeJsonAtomic } from './jsonFile.js'

interface Entry<T> {
  savedAt: number
  value: T
}

export class JsonCache {
  private readonly memory = new Map<string, Entry<unknown>>()

  constructor(
    private readonly dir: string | null,
    private readonly now: () => number = Date.now
  ) {}

  private file(key: string): string | null {
    if (!this.dir) return null
    const safe = key.replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 80)
    const hash = createHash('sha256').update(key).digest('hex').slice(0, 12)
    return join(this.dir, `${safe}-${hash}.json`)
  }

  async get<T>(key: string, ttlMs: number): Promise<T | null> {
    let entry = this.memory.get(key) as Entry<T> | undefined
    if (!entry) {
      const file = this.file(key)
      if (file) {
        try {
          entry = (await readJson<Entry<T>>(file)) ?? undefined
        } catch {
          entry = undefined
        }
        if (entry) this.memory.set(key, entry)
      }
    }
    if (!entry || this.now() - entry.savedAt > ttlMs) return null
    return entry.value
  }

  async set<T>(key: string, value: T): Promise<void> {
    const entry: Entry<T> = { savedAt: this.now(), value }
    this.memory.set(key, entry)
    const file = this.file(key)
    if (file) await writeJsonAtomic(file, entry).catch(() => undefined)
  }

  /** Lit la valeur en cache ou la calcule (et la met en cache). */
  async wrap<T>(key: string, ttlMs: number, load: () => Promise<T>): Promise<T> {
    const cached = await this.get<T>(key, ttlMs)
    if (cached !== null) return cached
    const value = await load()
    await this.set(key, value)
    return value
  }
}

export const HOUR = 3_600_000
export const DAY = 24 * HOUR
