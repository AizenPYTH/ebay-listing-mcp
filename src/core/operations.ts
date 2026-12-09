/**
 * Opérations d'écriture : exécutées en arrière-plan, état enregistré sur disque après chaque
 * paquet, consultable avec l'outil etat_operation. Une seule écriture à la fois.
 */
import { randomBytes } from 'node:crypto'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { errorMessage, UserInputError } from '../errors.js'
import { readJson, withFileLock, writeJsonAtomic } from './jsonFile.js'

export type OperationStatus =
  | 'en_cours'
  | 'terminee'
  | 'terminee_avec_erreurs'
  | 'arretee_limite_ebay'
  | 'interrompue'
  | 'echouee'

export type ItemStatus = 'reussie' | 'partielle' | 'echec' | 'non_traitee' | 'non_publiee_frais'

export interface ItemResult {
  /** Numéro d'annonce ou SKU. */
  annonce: string
  statut: ItemStatus
  [key: string]: unknown
}

export interface OperationRecord {
  operationId: string
  outil: string
  statut: OperationStatus
  creeLe: string
  misAJourLe: string
  total: number
  traitees: number
  reussies: number
  echecs: number
  nonTraitees: number
  message: string | null
  /** Appels eBay émis par cette opération, par type. */
  appelsEbay: Record<string, number>
  annulable: boolean
  annulationDe: string | null
  resultats: ItemResult[]
}

export interface OperationHandle {
  readonly id: string
  record(results: ItemResult[]): Promise<void>
  setMessage(message: string): void
  setCalls(calls: Record<string, number>): void
  /** eBay a signalé une limite d'appels : l'opération s'arrête proprement. */
  stopOnLimit(message: string): void
}

export function newOperationId(now: Date = new Date()): string {
  const stamp = now.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15)
  return `op-${stamp}-${randomBytes(3).toString('hex')}`
}

const ID_RE = /^op-[0-9]{8}-[0-9]{6}-[0-9a-f]{6}$/

export class OperationManager {
  private running: { id: string; promise: Promise<OperationRecord> } | null = null

  constructor(
    private readonly dir: string,
    private readonly now: () => number = Date.now
  ) {}

  private path(id: string): string {
    if (!ID_RE.test(id)) throw new UserInputError(`Identifiant d'opération invalide : ${id}`)
    return join(this.dir, `${id}.json`)
  }

  /** Au démarrage : une opération restée « en cours » a été coupée par l'arrêt du serveur. */
  async markInterrupted(): Promise<string[]> {
    const ids: string[] = []
    for (const record of await this.list(1000)) {
      if (record.statut !== 'en_cours') continue
      record.statut = 'interrompue'
      record.message =
        "Serveur arrêté pendant l'opération. Les annonces marquées « non_traitee » n'ont peut-être pas été modifiées : vérifie-les avec lire_annonce."
      for (const r of record.resultats) if (r.statut === 'non_traitee') r.detail = 'interrompue'
      await writeJsonAtomic(this.path(record.operationId), record)
      ids.push(record.operationId)
    }
    return ids
  }

  async get(id: string): Promise<OperationRecord | null> {
    return readJson<OperationRecord>(this.path(id))
  }

  async list(limit = 10): Promise<OperationRecord[]> {
    let files: string[]
    try {
      files = (await readdir(this.dir)).filter((f) => f.endsWith('.json')).sort().reverse()
    } catch {
      return []
    }
    const out: OperationRecord[] = []
    for (const f of files.slice(0, limit)) {
      const r = await readJson<OperationRecord>(join(this.dir, f)).catch(() => null)
      if (r) out.push(r)
    }
    return out
  }

  isBusy(): string | null {
    return this.running?.id ?? null
  }

  assertIdle(): void {
    if (this.running) {
      throw new UserInputError(
        `Une opération d'écriture est déjà en cours (${this.running.id}). Attends sa fin (etat_operation) avant d'en lancer une autre.`
      )
    }
  }

  /**
   * Lance une opération en arrière-plan et attend au plus `waitMs` : renvoie l'état final si elle
   * a fini, sinon l'état courant (Claude suivra avec etat_operation).
   */
  async start(
    options: { outil: string; total: number; annulable: boolean; annulationDe?: string | null; id?: string; waitMs?: number },
    run: (op: OperationHandle) => Promise<void>
  ): Promise<{ record: OperationRecord; finished: boolean }> {
    this.assertIdle()
    const id = options.id ?? newOperationId(new Date(this.now()))
    const iso = () => new Date(this.now()).toISOString()
    const record: OperationRecord = {
      operationId: id,
      outil: options.outil,
      statut: 'en_cours',
      creeLe: iso(),
      misAJourLe: iso(),
      total: options.total,
      traitees: 0,
      reussies: 0,
      echecs: 0,
      nonTraitees: 0,
      message: null,
      appelsEbay: {},
      annulable: options.annulable,
      annulationDe: options.annulationDe ?? null,
      resultats: []
    }
    const file = this.path(id)
    const save = () => withFileLock(file, () => writeJsonAtomic(file, { ...record, misAJourLe: iso() }))
    await save()

    const handle: OperationHandle = {
      id,
      record: async (results) => {
        for (const r of results) {
          const index = record.resultats.findIndex((x) => x.annonce === r.annonce)
          if (index >= 0) record.resultats[index] = r
          else record.resultats.push(r)
        }
        recount(record)
        await save()
      },
      setMessage: (message) => {
        record.message = message
      },
      setCalls: (calls) => {
        record.appelsEbay = calls
      },
      stopOnLimit: (message) => {
        record.statut = 'arretee_limite_ebay'
        record.message = message
      }
    }

    const promise = (async () => {
      try {
        await run(handle)
        recount(record)
        if (record.statut === 'en_cours') {
          record.statut = record.echecs > 0 || record.nonTraitees > 0 ? 'terminee_avec_erreurs' : 'terminee'
        }
      } catch (err) {
        record.statut = 'echouee'
        record.message = errorMessage(err)
      }
      await save().catch(() => undefined)
      return record
    })()
    this.running = { id, promise }
    void promise.finally(() => {
      if (this.running?.id === id) this.running = null
    })

    const waitMs = options.waitMs ?? 45_000
    const finished = await Promise.race([
      promise.then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), waitMs).unref?.())
    ])
    return { record: structuredClone(record), finished }
  }
}

function recount(record: OperationRecord): void {
  record.reussies = record.resultats.filter((r) => r.statut === 'reussie').length
  record.echecs = record.resultats.filter((r) => r.statut === 'echec' || r.statut === 'partielle' || r.statut === 'non_publiee_frais').length
  record.nonTraitees = record.resultats.filter((r) => r.statut === 'non_traitee').length
  record.traitees = record.resultats.filter((r) => r.statut !== 'non_traitee').length
}
