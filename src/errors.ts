/** Erreur renvoyée par eBay (REST ou Trading). Le message ne contient jamais de jeton. */
export class EbayApiError extends Error {
  constructor(
    message: string,
    public readonly status?: number,
    public readonly code?: string
  ) {
    super(message)
    this.name = 'EbayApiError'
  }
}

/** eBay signale qu'une limite d'appels est atteinte : on arrête proprement le lot. */
export class EbayRateLimitError extends EbayApiError {
  constructor(message: string, status?: number, code?: string) {
    super(message, status, code)
    this.name = 'EbayRateLimitError'
  }
}

/** Configuration locale absente ou invalide (identifiants de l'application eBay, etc.). */
export class ConfigError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ConfigError'
  }
}

/** Aucun vendeur connecté (pas de refresh token enregistré) ou connexion révoquée. */
export class NotLoggedInError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'NotLoggedInError'
  }
}

/** Demande invalide (arguments d'outil) : message destiné à Claude, en français. */
export class UserInputError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'UserInputError'
  }
}

export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message
  return String(err)
}

export function isRateLimitError(err: unknown): err is EbayRateLimitError {
  return err instanceof EbayRateLimitError
}
