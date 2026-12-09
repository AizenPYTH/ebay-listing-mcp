/**
 * Opérations d'écriture : exécutées en arrière-plan, état enregistré après chaque paquet,
 * consultable avec l'outil etat_operation. Une seule écriture à la fois par vendeur.
 *
 * En local : fichiers, verrou en mémoire, pas de limite de durée.
 * En ligne (Vercel) : état dans PostgreSQL, verrou partagé entre instances (avec bail), et budget
 * de temps : l'opération s'arrête proprement ENTRE deux paquets avant la durée maximale de la
 * fonction. Une opération dont le bail a expiré sans fin enregistrée est marquée « interrompue ».
 */
import { randomBytes } from 'node:crypto'
import { errorMessage, UserInputError } from '../errors.js'
import type { DocStore, SharedStore } from '../storage/docStore.js'

export type OperationStatus =
  | 'en_cours'
  | 'terminee'
  | 'terminee_avec_erreurs'
  | 'arretee_limite_ebay'
  | 'arretee_limite_duree'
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
  /** En ligne : au-delà de cette date, une opération encore « en_cours » a forcément été coupée. */
  bailJusquA?: string | null
  resultats: ItemResult[]
}

export interface OperationHandle {
  readonly id: string
  record(results: ItemResult[]): Promise<void>
  setMessage(message: string): void
  setCalls(calls: Record<string, number>): void
  /** eBay a signalé une limite d'appels : l'opération s'arrête proprement. */
  stopOnLimit(message: string): void
  /** Reste-t-il assez de temps pour un paquet de cette durée estimée (ms) ? Toujours vrai en local. */
  canStartPacket(estimateMs: number): boolean
  /** Durée maximale atteinte : arrêt propre entre deux paquets. */
  stopOnTime(message: string): void
}

export interface OperationOptions {
  /** En ligne : verrou partagé « une écriture à la fois » pour ce vendeur, toutes instances confondues. */
  lock?: { store: SharedStore; name: string; owner: string }
  /** Durée de travail maximale d'une opération (ms). null/absent = sans limite (local). */
  timeBudgetMs?: number | null
  /** Durée au-delà de laquelle une opération « en_cours » est forcément arrêtée (ms). */
  leaseMs?: number | null
  /** Garder l'instance active jusqu'à la fin de l'opération (Vercel : waitUntil). */
  keepAlive?: (promise: Promise<unknown>) => void
}

export const TIME_STOP_MESSAGE =
  "Durée maximale d'une opération atteinte sur le service en ligne : arrêt propre entre deux paquets. " +
  "Les annonces « non_traitee » n'ont PAS été modifiées. Pour les traiter, relance le même outil avec uniquement ces annonces (nouvel aperçu, puis confirmation)."

const INTERRUPTED_LOCAL =
  "Serveur arrêté pendant l'opération. Les annonces marquées « non_traitee » n'ont peut-être pas été modifiées : vérifie-les avec lire_annonce."
const INTERRUPTED_REMOTE =
  "Opération coupée par l'hébergeur (durée maximale dépassée ou redémarrage). Les annonces marquées « non_traitee » n'ont peut-être pas été modifiées : vérifie-les avec lire_annonce avant de relancer."

/** Durée minimale réservée à un paquet (estimation prudente avant d'avoir mesuré le premier). */
const MIN_PACKET_MS = 20_000

export function newOperationId(now: Date = new Date()): string {
  const stamp = now.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15)
  return `op-${stamp}-${randomBytes(3).toString('hex')}`
}

const ID_RE = /^op-[0-9]{8}-[0-9]{6}-[0-9a-f]{6}$/

/**
 * Cadence des paquets : mesure la durée du plus long paquet et dit, avant chaque nouveau paquet,
 * s'il reste assez de temps. Le premier paquet part toujours.
 */
export function packetPacer(op: OperationHandle, now: () => number): { next(): boolean } {
  let longest = 0
  let startedAt: number | null = null
  return {
    next() {
      const t = now()
      if (startedAt !== null) {
        longest = Math.max(longest, t - startedAt)
        if (!op.canStartPacket(Math.max(MIN_PACKET_MS, longest * 1.3))) return false
      }
      startedAt = t
      return true
    }
  }
}

export class OperationManager {
  private running: { id: string; promise: Promise<OperationRecord> } | null = null

  /** `scope` : espace du vendeur (`sellers/<vendeur>/operations`). */
  constructor(
    private readonly store: DocStore,
    private readonly scope: string,
    private readonly now: () => number = Date.now,
    private readonly options: OperationOptions = {}
  ) {}

  private key(id: string): string {
    if (!ID_RE.test(id)) throw new UserInputError(`Identifiant d'opération invalide : ${id}`)
    return id
  }

  private iso(offsetMs = 0): string {
    return new Date(this.now() + offsetMs).toISOString()
  }

  /** Une opération « en_cours » qui ne tourne plus devient « interrompue ». */
  private isDead(record: OperationRecord, everything: boolean): boolean {
    if (record.statut !== 'en_cours' || this.running?.id === record.operationId) return false
    if (record.bailJusquA) return Date.parse(record.bailJusquA) < this.now()
    return everything
  }

  private async markDead(record: OperationRecord): Promise<OperationRecord> {
    record.statut = 'interrompue'
    record.message = record.bailJusquA ? INTERRUPTED_REMOTE : INTERRUPTED_LOCAL
    for (const r of record.resultats) if (r.statut === 'non_traitee') r.detail = 'interrompue'
    await this.store.put(this.scope, record.operationId, record)
    return record
  }

  /**
   * Au démarrage (local) : toute opération restée « en cours » a été coupée par l'arrêt du serveur.
   * En ligne : seules celles dont le bail a expiré (une autre instance peut être en train d'écrire).
   */
  async markInterrupted(): Promise<string[]> {
    const ids: string[] = []
    // En ligne, seules les opérations récentes peuvent encore être « en cours ».
    for (const record of await this.store.list<OperationRecord>(this.scope, this.options.lock ? 20 : 1000)) {
      if (!this.isDead(record, !this.options.lock)) continue
      await this.markDead(record)
      ids.push(record.operationId)
    }
    return ids
  }

  async get(id: string): Promise<OperationRecord | null> {
    const record = await this.store.get<OperationRecord>(this.scope, this.key(id))
    return record && this.isDead(record, false) ? this.markDead(record) : record
  }

  async list(limit = 10): Promise<OperationRecord[]> {
    const records = await this.store.list<OperationRecord>(this.scope, limit)
    return Promise.all(records.map((r) => (this.isDead(r, false) ? this.markDead(r) : r)))
  }

  /** Opération en cours sur CETTE instance. */
  isBusy(): string | null {
    return this.running?.id ?? null
  }

  /** Opération en cours sur n'importe quelle instance (verrou partagé en ligne). */
  async runningOperation(): Promise<string | null> {
    if (this.running) return this.running.id
    const lock = this.options.lock
    return lock ? lock.store.lockHolder(lock.name) : null
  }

  async assertIdle(): Promise<void> {
    const busy = await this.runningOperation()
    if (busy) throw busyError(busy)
  }

  /**
   * Lance une opération en arrière-plan et attend au plus `waitMs` : renvoie l'état final si elle
   * a fini, sinon l'état courant (Claude suivra avec etat_operation).
   */
  async start(
    options: { outil: string; total: number; annulable: boolean; annulationDe?: string | null; id?: string; waitMs?: number },
    run: (op: OperationHandle) => Promise<void>
  ): Promise<{ record: OperationRecord; finished: boolean }> {
    if (this.running) throw busyError(this.running.id)
    const id = this.key(options.id ?? newOperationId(new Date(this.now())))
    const { lock, timeBudgetMs, leaseMs, keepAlive } = this.options
    const lease = leaseMs ?? null
    if (lock) {
      if (!(await lock.store.tryLock(lock.name, id, lease ?? 15 * 60_000, lock.owner))) {
        throw busyError((await lock.store.lockHolder(lock.name)) ?? 'inconnue')
      }
    }
    const startedAt = this.now()
    const deadline = timeBudgetMs ? startedAt + timeBudgetMs : null
    const record: OperationRecord = {
      operationId: id,
      outil: options.outil,
      statut: 'en_cours',
      creeLe: this.iso(),
      misAJourLe: this.iso(),
      total: options.total,
      traitees: 0,
      reussies: 0,
      echecs: 0,
      nonTraitees: 0,
      message: null,
      appelsEbay: {},
      annulable: options.annulable,
      annulationDe: options.annulationDe ?? null,
      bailJusquA: lease ? new Date(startedAt + lease).toISOString() : null,
      resultats: []
    }
    // Enregistrements dans l'ordre (jamais un état ancien écrit après un plus récent).
    let chain: Promise<void> = Promise.resolve()
    const save = (): Promise<void> => {
      const write = () => this.store.put(this.scope, id, { ...record, misAJourLe: this.iso() })
      chain = chain.then(write, write)
      return chain
    }
    try {
      await save()
    } catch (err) {
      if (lock) await lock.store.unlock(lock.name, id).catch(() => undefined)
      throw err
    }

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
      },
      canStartPacket: (estimateMs) => deadline === null || deadline - this.now() >= estimateMs,
      stopOnTime: (message) => {
        record.statut = 'arretee_limite_duree'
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
      if (lock) await lock.store.unlock(lock.name, id).catch(() => undefined)
      return record
    })()
    this.running = { id, promise }
    void promise.finally(() => {
      if (this.running?.id === id) this.running = null
    })
    keepAlive?.(promise)

    const waitMs = options.waitMs ?? 45_000
    const finished = await Promise.race([
      promise.then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), waitMs).unref?.())
    ])
    return { record: structuredClone(record), finished }
  }
}

function busyError(id: string): UserInputError {
  return new UserInputError(
    `Une opération d'écriture est déjà en cours (${id}). Attends sa fin (etat_operation) avant d'en lancer une autre.`
  )
}

function recount(record: OperationRecord): void {
  record.reussies = record.resultats.filter((r) => r.statut === 'reussie').length
  record.echecs = record.resultats.filter((r) => r.statut === 'echec' || r.statut === 'partielle' || r.statut === 'non_publiee_frais').length
  record.nonTraitees = record.resultats.filter((r) => r.statut === 'non_traitee').length
  record.traitees = record.resultats.filter((r) => r.statut !== 'non_traitee').length
}
