/**
 * Caractéristiques (item specifics) : définitions eBay d'une catégorie et validation de celles
 * fournies par Claude (obligatoires manquantes, valeurs imposées, nombre de valeurs, longueur).
 */
export interface AspectDefinition {
  name: string
  required: boolean
  usage: 'REQUIRED' | 'RECOMMENDED' | 'OPTIONAL'
  mode: 'SELECTION_ONLY' | 'FREE_TEXT'
  cardinality: 'SINGLE' | 'MULTI'
  dataType: string
  maxLength: number | null
  values: string[]
}

interface RawAspect {
  localizedAspectName?: string
  aspectConstraint?: {
    aspectRequired?: boolean
    aspectUsage?: string
    aspectMode?: string
    itemToAspectCardinality?: string
    aspectDataType?: string
    aspectMaxLength?: number
  }
  aspectValues?: Array<{ localizedValue?: string }>
}

export function normalizeAspects(raw: unknown[]): AspectDefinition[] {
  return (raw as RawAspect[])
    .filter((a) => a.localizedAspectName)
    .map((a) => {
      const c = a.aspectConstraint ?? {}
      const required = c.aspectRequired === true
      return {
        name: a.localizedAspectName ?? '',
        required,
        usage: required ? 'REQUIRED' : c.aspectUsage === 'RECOMMENDED' ? 'RECOMMENDED' : 'OPTIONAL',
        mode: c.aspectMode === 'SELECTION_ONLY' ? 'SELECTION_ONLY' : 'FREE_TEXT',
        cardinality: c.itemToAspectCardinality === 'MULTI' ? 'MULTI' : 'SINGLE',
        dataType: c.aspectDataType ?? 'STRING',
        maxLength: typeof c.aspectMaxLength === 'number' ? c.aspectMaxLength : null,
        values: (a.aspectValues ?? []).map((v) => v.localizedValue ?? '').filter(Boolean)
      } satisfies AspectDefinition
    })
}

export type SpecificsInput = Record<string, string | string[] | null>

export function normKey(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
}

function toValues(value: string | string[] | null): string[] {
  if (value === null) return []
  const list = Array.isArray(value) ? value : [value]
  return list.map((v) => v.trim()).filter(Boolean)
}

/**
 * Fusionne des caractéristiques : `null` supprime, une valeur remplace. Avec `replaceAll`, on part
 * d'un ensemble vide. Les noms sont comparés sans casse ni accents.
 */
export function mergeSpecifics(
  current: Record<string, string[]>,
  changes: SpecificsInput,
  replaceAll = false
): Record<string, string[]> {
  const out = new Map<string, { name: string; values: string[] }>()
  if (!replaceAll) {
    for (const [name, values] of Object.entries(current)) out.set(normKey(name), { name, values: [...values] })
  }
  for (const [name, value] of Object.entries(changes)) {
    const key = normKey(name)
    const values = toValues(value)
    if (values.length === 0) out.delete(key)
    else out.set(key, { name: out.get(key)?.name ?? name.trim(), values })
  }
  return Object.fromEntries([...out.values()].map((e) => [e.name, e.values]))
}

export interface AspectCheck {
  /** Caractéristiques avec noms et valeurs ramenés à l'orthographe eBay quand elle est connue. */
  specifics: Record<string, string[]>
  errors: string[]
  warnings: string[]
}

export const DEFAULT_ASPECT_MAX_LENGTH = 65

export function validateSpecifics(defs: AspectDefinition[], specifics: Record<string, string[]>): AspectCheck {
  const byKey = new Map(defs.map((d) => [normKey(d.name), d]))
  const errors: string[] = []
  const warnings: string[] = []
  const out: Record<string, string[]> = {}
  const seen = new Set<string>()

  for (const [rawName, rawValues] of Object.entries(specifics)) {
    const values = rawValues.map((v) => v.trim()).filter(Boolean)
    if (!values.length) continue
    const def = byKey.get(normKey(rawName))
    const name = def?.name ?? rawName.trim()
    seen.add(normKey(name))
    if (name.length > 65) errors.push(`Nom de caractéristique trop long (65 caractères max) : « ${name} ».`)
    if (!def) {
      warnings.push(`« ${name} » n'est pas une caractéristique connue de cette catégorie (acceptée comme personnalisée).`)
    }
    const maxLength = def?.maxLength ?? DEFAULT_ASPECT_MAX_LENGTH
    const normalized = values.map((v) => {
      if (v.length > maxLength) errors.push(`« ${name} » : valeur trop longue (${maxLength} caractères max) : « ${v.slice(0, 40)}… ».`)
      if (def && def.values.length) {
        const match = def.values.find((allowed) => normKey(allowed) === normKey(v))
        if (match) return match
        if (def.mode === 'SELECTION_ONLY') {
          const sample = def.values.slice(0, 15).join(', ')
          errors.push(`« ${name} » : valeur « ${v} » non autorisée. Valeurs possibles : ${sample}${def.values.length > 15 ? '…' : ''}.`)
        }
      }
      return v
    })
    if (def?.cardinality === 'SINGLE' && normalized.length > 1) {
      errors.push(`« ${name} » n'accepte qu'une seule valeur (reçu : ${normalized.join(', ')}).`)
    }
    out[name] = [...new Set(normalized)]
  }

  for (const def of defs) {
    if (def.required && !seen.has(normKey(def.name))) {
      const hint = def.values.length ? ` (ex. ${def.values.slice(0, 5).join(', ')})` : ''
      errors.push(`Caractéristique obligatoire manquante : « ${def.name} »${hint}.`)
    }
  }
  return { specifics: out, errors, warnings }
}
