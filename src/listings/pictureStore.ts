/**
 * Photos à envoyer sur eBay, avec mémoire des envois déjà faits (une même photo n'est pas
 * renvoyée deux fois, ce qui économise les envois sur eBay Picture Services).
 */
import { stat } from 'node:fs/promises'
import type { EbayContext } from '../ebay/context.js'
import { classifyPicture, MAX_PICTURES, uploadExternalPicture, uploadLocalPicture } from '../ebay/pictures.js'
import { UserInputError } from '../errors.js'
import type { DocStore } from '../storage/docStore.js'

/** eBay garde 30 jours une photo non utilisée : on ne réutilise pas un envoi de plus de 25 jours. */
const REUSE_MS = 25 * 24 * 3_600_000

type Uploads = Record<string, { url: string; at: number }>
const KEY = 'pictures'

export class PictureStore {
  private data: Uploads | null = null

  /** `scope` : espace du vendeur (`sellers/<vendeur>`), document `pictures`. */
  constructor(
    private readonly store: DocStore,
    private readonly scope: string,
    private readonly now: () => number = Date.now
  ) {}

  private async load(): Promise<Uploads> {
    this.data ??= (await this.store.get<Uploads>(this.scope, KEY).catch(() => null)) ?? {}
    return this.data
  }

  private async key(input: string): Promise<string> {
    const source = classifyPicture(input)
    if (source.kind === 'file') {
      const info = await stat(source.path).catch(() => null)
      return `file:${source.path}:${info?.size ?? 0}:${info?.mtimeMs ?? 0}`
    }
    return `url:${input.trim()}`
  }

  /** Contrôle sans appel eBay (nombre, format des sources). */
  static validate(pictures: string[]): string[] {
    const errors: string[] = []
    if (pictures.length === 0) errors.push('Au moins une photo est nécessaire.')
    if (pictures.length > MAX_PICTURES) errors.push(`${MAX_PICTURES} photos maximum (reçu ${pictures.length}).`)
    for (const p of pictures) {
      try {
        classifyPicture(p)
      } catch (err) {
        errors.push((err as Error).message)
      }
    }
    return errors
  }

  /** Renvoie les URLs eBay de toutes les photos, en envoyant celles qui ne le sont pas encore. */
  async resolve(ctx: EbayContext, pictures: string[]): Promise<{ urls: string[]; uploads: number }> {
    const errors = PictureStore.validate(pictures)
    if (errors.length) throw new UserInputError(errors.join(' '))
    let data = await this.load()
    const urls: string[] = []
    let uploads = 0
    for (const input of pictures) {
      const source = classifyPicture(input)
      if (source.kind === 'ebay') {
        urls.push(source.url)
        continue
      }
      const key = await this.key(input)
      const known = data[key]
      if (known && this.now() - known.at < REUSE_MS) {
        urls.push(known.url)
        continue
      }
      const url = source.kind === 'file' ? await uploadLocalPicture(ctx, source.path) : await uploadExternalPicture(ctx, source.url)
      uploads++
      const entry = { url, at: this.now() }
      data = this.data = await this.store.update<Uploads>(this.scope, KEY, (current) => {
        // Les envois de plus de 30 jours ne servent plus : on les oublie au passage.
        const kept = Object.entries(current ?? {}).filter(([, v]) => this.now() - v.at < 30 * 24 * 3_600_000)
        return { ...Object.fromEntries(kept), [key]: entry }
      })
      urls.push(url)
    }
    return { urls, uploads }
  }
}
