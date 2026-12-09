/**
 * Sauvegardes JSON : avant toute écriture, l'état des champs touchés de chaque annonce est
 * enregistré (`avant`), avec ce que l'opération prévoit d'écrire (`prevu`) puis ce qui a été
 * réellement écrit (`ecrit`). L'annulation s'appuie dessus.
 */
import { UserInputError } from '../errors.js'
import type { ListingFields, ListingSource } from '../listings/model.js'
import type { DocStore } from '../storage/docStore.js'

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

/**
 * `perItem` (connecteur en ligne) : l'en-tête et chaque annonce sont des documents séparés (pas
 * de gros document réécrit à chaque paquet). La version locale garde un fichier par opération.
 */
export class BackupStore {
  /** `scope` : espace du vendeur (`sellers/<vendeur>/backups`). */
  constructor(
    private readonly store: DocStore,
    private readonly scope: string,
    private readonly options: { perItem?: boolean } = {}
  ) {}

  private key(operationId: string): string {
    if (!/^op-[0-9-]+-[0-9a-f]+$/.test(operationId)) throw new UserInputError(`Identifiant d'opération invalide : ${operationId}`)
    return operationId
  }

  private itemsScope(operationId: string): string {
    return `${this.scope}/${this.key(operationId)}`
  }

  async create(header: Omit<BackupFile, 'annonces'>): Promise<void> {
    await this.store.put(this.scope, this.key(header.operationId), { ...header, annonces: {} })
  }

  async upsert(operationId: string, entries: BackupEntry[]): Promise<void> {
    if (!entries.length) return
    if (this.options.perItem) {
      if (!(await this.store.get(this.scope, this.key(operationId)))) throw new Error(`Sauvegarde ${operationId} introuvable.`)
      for (const e of entries) {
        if (!/^[0-9]{1,20}$/.test(e.itemId)) throw new Error(`Numéro d'annonce invalide dans la sauvegarde : ${e.itemId}`)
        await this.store.put(this.itemsScope(operationId), e.itemId, e)
      }
      return
    }
    await this.store.update<BackupFile>(this.scope, this.key(operationId), (current) => {
      if (!current) throw new Error(`Sauvegarde ${operationId} introuvable.`)
      for (const e of entries) current.annonces[e.itemId] = e
      return current
    })
  }

  async load(operationId: string): Promise<BackupFile | null> {
    const header = await this.store.get<BackupFile>(this.scope, this.key(operationId))
    if (!header || !this.options.perItem) return header
    const entries = await this.store.list<BackupEntry>(this.itemsScope(operationId), 100_000)
    return { ...header, annonces: Object.fromEntries(entries.map((e) => [e.itemId, e])) }
  }
}
