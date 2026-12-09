import { describe, expect, it } from 'vitest'
import { legalNoticePage, privacyPage, termsPage } from './pages.js'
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

  it('anonymat (LCEN) : adresse et téléphone jamais publiés, hébergeur affiché, aucun encadré « à compléter »', () => {
    const settings = loadRemoteSettings({
      ...BASE,
      PUBLISHER_ANONYMOUS: 'true',
      PUBLISHER_STATUS: 'Personne physique',
      // Même renseignés par erreur, ils ne doivent jamais apparaître.
      PUBLISHER_ADDRESS: '1 rue de l’Exemple, 00000 Ville',
      PUBLISHER_PHONE: '+33 0 00 00 00 00'
    })
    expect(settings.publisherAnonymous).toBe(true)
    const legal = legalNoticePage(settings)
    const privacy = privacyPage(settings)
    for (const html of [legal, privacy]) {
      expect(html).not.toContain('rue de l’Exemple')
      expect(html).not.toContain('00 00 00 00')
      expect(html).not.toContain('adresse postale à compléter')
    }
    expect(legal).not.toContain('Téléphone :')
    expect(legal).toContain('à titre non professionnel')
    expect(legal).toContain('communiqués à l’hébergeur')
    expect(legal).toContain('Vercel Inc., 440 N Barranca Avenue #4133, Covina, CA 91723, États-Unis')
    expect(legal).toContain('Directeur de la publication : Farouq Dib</li>')
    expect(legal).not.toContain('class="todo"')
    expect(legal).not.toContain('Brouillon')
  })

  it('conditions : clause de responsabilité et droit applicable, plus rien « à compléter »', () => {
    const terms = termsPage(loadRemoteSettings({ ...BASE, SUPPORT_EMAIL: 'farouqdib@gmail.com' }))
    expect(terms).toContain('ListingFlow est fourni gratuitement, « en l’état »')
    expect(terms).toContain('Ces conditions sont soumises au droit français.')
    expect(terms).toContain('tribunaux français compétents')
    expect(terms).toContain('mailto:farouqdib@gmail.com')
    expect(terms).not.toContain('à faire rédiger ou valider')
    expect(terms).not.toContain('class="todo"')
    expect(terms).not.toContain('Brouillon')
  })

  it('confidentialité (anonymat) : complète, sans encadré ni « Brouillon »', () => {
    const privacy = privacyPage(loadRemoteSettings({ ...BASE, SUPPORT_EMAIL: 'farouqdib@gmail.com', PUBLISHER_ANONYMOUS: 'true' }))
    expect(privacy).not.toContain('class="todo"')
    expect(privacy).not.toContain('Brouillon')
    expect(privacy).toContain('article 6.1.f du RGPD')
    expect(privacy).toContain('Data Privacy Framework')
  })

  it('PUBLISHER_ANONYMOUS : true ou false seulement', () => {
    expect(loadRemoteSettings({ ...BASE }).publisherAnonymous).toBe(false)
    expect(loadRemoteSettings({ ...BASE, PUBLISHER_ANONYMOUS: 'false' }).publisherAnonymous).toBe(false)
    expect(() => loadRemoteSettings({ ...BASE, PUBLISHER_ANONYMOUS: 'oui' })).toThrow('PUBLISHER_ANONYMOUS doit valoir true ou false.')
  })
})
