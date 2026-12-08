/** Petits utilitaires XML pour la Trading API (repris et durcis depuis EBAY MANAGER). */

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

/** Bloc CDATA sûr (une séquence `]]>` dans le contenu est découpée). */
export function cdata(value: string): string {
  return `<![CDATA[${value.split(']]>').join(']]]]><![CDATA[>')}]]>`
}

export function decodeXmlEntities(value: string): string {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, d: string) => String.fromCodePoint(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&amp;/g, '&')
}

/** Contenu texte d'une valeur XML : CDATA conservé tel quel, entités décodées sinon. */
export function xmlText(raw: string): string {
  const trimmed = raw.trim()
  const cdataMatch = /^<!\[CDATA\[([\s\S]*)\]\]>$/.exec(trimmed)
  if (cdataMatch) return cdataMatch[1] ?? ''
  return decodeXmlEntities(trimmed)
}

/** Contenu brut de la première balise `<tag>` (null si absente). */
export function getTag(xml: string, tag: string): string | null {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'i')
  const m = re.exec(xml)
  return m ? (m[1] ?? '') : null
}

export function getTagText(xml: string, tag: string): string | null {
  const raw = getTag(xml, tag)
  return raw === null ? null : xmlText(raw)
}

export function getTags(xml: string, tag: string): string[] {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'gi')
  const out: string[] = []
  let m: RegExpExecArray | null
  while ((m = re.exec(xml)) !== null) out.push(m[1] ?? '')
  return out
}

export function getAttr(xml: string, tag: string, attr: string): string | null {
  const re = new RegExp(`<${tag}\\s[^>]*${attr}="([^"]*)"`, 'i')
  return re.exec(xml)?.[1] ?? null
}

/** Retire un bloc (ex. `<Variations>`) pour éviter de lire ses sous-balises homonymes. */
export function stripBlock(xml: string, tag: string): string {
  return xml.replace(new RegExp(`<${tag}(?:\\s[^>]*)?>[\\s\\S]*?</${tag}>`, 'gi'), '')
}
