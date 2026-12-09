import { describe, expect, it } from 'vitest'
import { legalNoticePage, termsPage } from './pages.js'
import { loadRemoteSettings, looksLikePlaceholder } from './settings.js'

const BASE = { PUBLIC_URL: 'https://listingflow.exemple.fr' }

/** Texte visible d'une page (sans balises ni styles). */
function visibleText(html: string): string {
  return html
    .replace(/<style>[\s\S]*?<\/style>/g, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&[a-z#0-9]+;/gi, ' ')
}

describe('mentions légales et conditions', () => {
  it('reconnaît les textes de remplacement oubliés', () => {
    for (const v of ['[ADRESSE POSTALE]', '[TÉLÉPHONE]', 'à compléter', 'A completer', 'TODO', 'xxx', '{adresse}', '<adresse>']) {
      expect(looksLikePlaceholder(v), v).toBe(true)
    }
    for (const v of ['Personne physique', '12 rue des Lilas, 75011 Paris', '+33 6 12 34 56 78', '01 23 45 67 89']) {
      expect(looksLikePlaceholder(v), v).toBe(false)
    }
  })

  it('ne publie jamais un texte de remplacement : il est ignoré et « à compléter » est affiché', () => {
    const settings = loadRemoteSettings({ ...BASE, PUBLISHER_ADDRESS: '[ADRESSE POSTALE]', PUBLISHER_PHONE: '[TÉLÉPHONE]', PUBLISHER_STATUS: 'Personne physique' })
    expect(settings.ignoredLegalVars).toEqual(['PUBLISHER_ADDRESS', 'PUBLISHER_PHONE'])
    for (const html of [legalNoticePage(settings), termsPage(settings)]) {
      expect(visibleText(html)).not.toMatch(/\[[^\]]*\]/)
    }
    const legal = legalNoticePage(settings)
    expect(legal).toContain('Personne physique')
    expect(legal).toContain('adresse postale à compléter')
    expect(legal).toContain('numéro de téléphone à compléter')
  })

  it('affiche les informations fournies, échappées, sans encadré pour elles', () => {
    const settings = loadRemoteSettings({
      ...BASE,
      PUBLISHER_STATUS: 'Personne physique',
      PUBLISHER_ADDRESS: '1 rue de l’Exemple & Cie, 00000 Ville',
      PUBLISHER_PHONE: '+33 0 00 00 00 00'
    })
    expect(settings.ignoredLegalVars).toEqual([])
    const legal = legalNoticePage(settings)
    expect(legal).toContain('1 rue de l’Exemple &amp; Cie, 00000 Ville')
    expect(legal).toContain('+33 0 00 00 00 00')
    expect(legal).not.toContain('adresse postale à compléter')
    expect(legal).not.toContain('numéro de téléphone à compléter')
    expect(legal).toContain('Directeur de la publication : Farouq Dib</li>')
    expect(termsPage(settings)).toContain('ListingFlow est gratuit.')
  })
})
