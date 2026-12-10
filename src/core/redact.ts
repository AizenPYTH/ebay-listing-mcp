/**
 * Masquage des secrets : aucune réponse d'outil ni aucun message d'erreur ne doit contenir un
 * jeton OAuth, le Client Secret, un en-tête d'authentification ou un code d'autorisation.
 *
 * Deux protections : les valeurs secrètes connues (enregistrées au fil de l'eau) sont remplacées
 * telles quelles, puis des motifs génériques rattrapent tout ce qui ressemble à un jeton.
 */
const MASK = '[masqué]'

const PATTERNS: Array<[RegExp, string]> = [
  [/Bearer\s+[A-Za-z0-9._~+/=^#-]{8,}/g, `Bearer ${MASK}`],
  [/Basic\s+[A-Za-z0-9+/=]{16,}/g, `Basic ${MASK}`],
  [/v\^1\.1#[^\s"'<>&]+/g, MASK],
  [/<eBayAuthToken>[\s\S]*?<\/eBayAuthToken>/gi, `<eBayAuthToken>${MASK}</eBayAuthToken>`],
  [/IAF\s+[A-Za-z0-9._~+/=^#-]{8,}/g, `IAF ${MASK}`],
  [/(X-EBAY-API-IAF-TOKEN|Authorization)(["']?\s*[:=]\s*["']?)[^\s"',}]+/gi, `$1$2${MASK}`],
  [/\b(refresh_token|access_token|client_secret|code)=([^&\s"']+)/gi, `$1=${MASK}`],
  [/"(access_token|refresh_token|client_secret|clientSecret|refreshToken|accessToken)"\s*:\s*"[^"]*"/g, `"$1":"${MASK}"`]
]

export class Redactor {
  private readonly secrets = new Set<string>()

  /** Enregistre une valeur secrète à masquer partout (ignorée si trop courte pour être fiable). */
  add(value: string | null | undefined): void {
    const v = value?.trim()
    if (v && v.length >= 6) this.secrets.add(v)
  }

  redact(text: string): string {
    let out = text
    for (const secret of this.secrets) {
      if (out.includes(secret)) out = out.split(secret).join(MASK)
    }
    for (const [pattern, replacement] of PATTERNS) {
      out = out.replace(pattern, replacement)
    }
    return out
  }

  /** Copie profonde d'une valeur JSON avec toutes les chaînes masquées. */
  redactDeep<T>(value: T): T {
    return walk(value, (s) => this.redact(s)) as T
  }
}

function walk(value: unknown, fn: (s: string) => string): unknown {
  if (typeof value === 'string') return fn(value)
  if (Array.isArray(value)) return value.map((v) => walk(v, fn))
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = walk(v, fn)
    return out
  }
  return value
}

/** Instance partagée par le processus (un serveur MCP = un processus). */
export const redactor = new Redactor()
