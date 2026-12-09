/** Descriptions : nettoyage du HTML (contenu actif interdit par eBay), texte brut, empreinte. */
import { decodeXmlEntities } from '../ebay/xml.js'

/** Retire scripts, iframes, formulaires, gestionnaires d'événements et liens javascript:. */
export function sanitizeHtml(html: string): string {
  return html
    .replace(/<(script|iframe|object|embed|form|applet|frame|frameset)\b[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<(script|iframe|object|embed|form|applet|frame|frameset|meta|base|link)\b[^>]*\/?>/gi, '')
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(href|src)\s*=\s*("|')\s*javascript:[^"']*\2/gi, '$1=$2#$2')
    .trim()
}

/** Texte brut d'une description HTML. */
export function htmlToText(html: string): string {
  return decodeXmlEntities(
    html
      .replace(/<(style|script)\b[\s\S]*?<\/\1\s*>/gi, ' ')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/gi, ' ')
  )
    .replace(/[ \t]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .trim()
}

/** Empreinte insensible à la mise en forme : sert à savoir si une description a changé. */
export function descriptionFingerprint(html: string): string {
  return htmlToText(html).toLowerCase().replace(/\s+/g, ' ').trim()
}

/** Extrait lisible pour les aperçus. */
export function excerpt(html: string, max = 300): string {
  const text = htmlToText(html).replace(/\s+/g, ' ')
  return text.length > max ? `${text.slice(0, max)}…` : text
}
