/**
 * Sauvegardes JSON : avant toute écriture, l'état des champs touchés de chaque annonce est
 * enregistré (`avant`), avec ce que l'opération prévoit d'écrire (`prevu`) puis ce qui a été
 * réellement écrit (`ecrit`). L'annulation s'appuie dessus.
 */
import { join } from 'node:path'
import { UserInputError } from '../errors.js'
import type { ListingFields, ListingSource } from '../listings/model.js'
import { readJson, withFileLock, writeJsonAtomic } from './jsonFile.js'

export interface BackupEntry {
  itemId: string
  sku: string | null
  source: ListingSource
  offerId: string | null
  avant: ListingFields
  prevu: ListingFields
  ecrit: ListingFields
  statut: 'en_attente' | 'appliquee' | 'partielle' | 'echec'
  erreur?: string
  date: string
}

export interface BackupFile {
  operationId: string
  outil: string
  vendeur: string
  environnement: string
  creeLe: string
  annulationDe: string | null
  annonces: Record<string, BackupEntry>
}

export class BackupStore {
  constructor(private readonly dir: string) {}

  path(operationId: string): string {
    if (!/^op-[0-9-]+-[0-9a-f]+$/.test(operationId)) throw new UserInputError(`Identifiant d'opération invalide : ${operationId}`)
    return join(this.dir, `${operationId}.json`)
  }

  async create(header: Omit<BackupFile, 'annonces'>): Promise<void> {
    const file = this.path(header.operationId)
    await withFileLock(file, () => writeJsonAtomic(file, { ...header, annonces: {} }))
  }

  async upsert(operationId: string, entries: BackupEntry[]): Promise<void> {
    if (!entries.length) return
    const file = this.path(operationId)
    await withFileLock(file, async () => {
      const current = await readJson<BackupFile>(file)
      if (!current) throw new Error(`Sauvegarde ${operationId} introuvable.`)
      for (const e of entries) current.annonces[e.itemId] = e
      await writeJsonAtomic(file, current)
    })
  }

  async load(operationId: string): Promise<BackupFile | null> {
    return readJson<BackupFile>(this.path(operationId))
  }
}
