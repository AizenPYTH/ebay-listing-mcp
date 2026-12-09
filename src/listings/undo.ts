/**
 * Annulation : ne restaure que les champs écrits par l'opération, et seulement si leur valeur
 * actuelle est encore celle écrite (sinon on le signale sans rien toucher).
 */
import type { BackupEntry, BackupFile } from '../core/backups.js'
import { UserInputError } from '../errors.js'
import type { Deps } from './deps.js'
import type { ChangeRequest, ExecItem } from './modify.js'
import { CONTENT_FIELDS, FIELD_LABELS, fieldEquals, findSpecific, sameSpecificValues, type FieldName, type ListingState } from './model.js'

export const UNDOABLE_TOOLS = new Set(['modifier_annonces', 'annuler_modification'])

export function buildUndoRequest(entry: BackupEntry, state: ListingState): { request: ChangeRequest; notes: string[]; conflicts: string[] } {
  const request: ChangeRequest = { numero: state.itemId }
  const conflicts: string[] = []
  const notes: string[] = []
  const written = entry.ecrit
  const before = entry.avant

  for (const field of Object.keys(written) as FieldName[]) {
    if (field === 'specifics') {
      const specifics: Record<string, string[] | null> = {}
      for (const [name, values] of Object.entries(written.specifics ?? {})) {
        if (sameSpecificValues(findSpecific(state.specifics, name), values)) {
          const old = before.specifics?.[name] ?? []
          specifics[name] = old.length ? old : null
        } else conflicts.push(`caractéristique « ${name} » (modifiée depuis)`)
      }
      if (Object.keys(specifics).length) request.specifics = specifics
      continue
    }
    if (field === 'policies') {
      const policies: ChangeRequest['policies'] = {}
      for (const [key, value] of Object.entries(written.policies ?? {}) as Array<[keyof NonNullable<ChangeRequest['policies']>, string | null]>) {
        const oldValue = before.policies?.[key]
        if ((state.policies[key] ?? null) === (value ?? null) && oldValue) policies[key] = oldValue
        else conflicts.push(`politique ${key} (modifiée depuis)`)
      }
      if (Object.keys(policies).length) request.policies = policies
      continue
    }
    if (!fieldEquals(state, field, written[field])) {
      conflicts.push(`${FIELD_LABELS[field]} (modifié depuis : valeur actuelle différente de celle écrite)`)
      continue
    }
    switch (field) {
      case 'title':
        request.title = before.title
        break
      case 'descriptionHtml':
        request.descriptionHtml = before.descriptionHtml
        break
      case 'categoryId':
        request.categoryId = before.categoryId
        break
      case 'pictures':
        request.pictures = before.pictures
        break
      case 'price':
        request.price = before.price
        break
      case 'quantity':
        request.quantity = before.quantity
        break
    }
  }
  if (conflicts.length) notes.push(`Non restauré (modifié depuis) : ${conflicts.join(' ; ')}.`)
  return { request, notes, conflicts }
}

export async function loadUndoable(deps: Deps, operationId: string, annonces?: string[]): Promise<{ backup: BackupFile; entries: BackupEntry[] }> {
  const backup = await deps.backups.load(operationId)
  if (!backup) throw new UserInputError(`Aucune sauvegarde pour l'opération ${operationId}.`)
  if (!UNDOABLE_TOOLS.has(backup.outil)) {
    throw new UserInputError(`L'opération ${operationId} (${backup.outil}) ne s'annule pas avec cet outil : seules les modifications s'annulent.`)
  }
  if (backup.vendeur !== deps.ctx.sellerId || backup.environnement !== deps.ctx.environment) {
    throw new UserInputError('Cette sauvegarde appartient à un autre compte ou environnement eBay.')
  }
  const wanted = annonces?.length ? new Set(annonces.map((a) => a.trim())) : null
  const entries = Object.values(backup.annonces).filter(
    (e) => Object.keys(e.ecrit).length > 0 && (!wanted || wanted.has(e.itemId) || (e.sku !== null && wanted.has(e.sku)))
  )
  if (!entries.length) throw new UserInputError("Rien à annuler : aucune annonce de cette opération n'a été effectivement modifiée.")
  return { backup, entries }
}

export function undoExecItems(entries: BackupEntry[]): ExecItem[] {
  return entries.map((entry) => ({
    label: entry.itemId,
    numero: entry.itemId,
    sku: entry.sku ?? undefined,
    needsContent: (Object.keys(entry.ecrit) as FieldName[]).some((f) => CONTENT_FIELDS.includes(f)),
    build: (state) => buildUndoRequest(entry, state)
  }))
}
