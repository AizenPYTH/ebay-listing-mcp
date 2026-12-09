import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ACCESS_TOKEN, CLIENT_SECRET, createWorld, type World } from '../test/world.js'

let w: World
beforeEach(async () => {
  w = await createWorld()
  w.items.set('110000000001', { itemId: '110000000001', sku: 'TR-1', title: 'Coque iPhone 12 noire', price: 9.9, quantity: 4, specifics: { Marque: ['Apple'] } })
  w.items.set('110000000002', { itemId: '110000000002', title: 'Chargeur USB-C 20W', price: 14.9, quantity: 10, specifics: { Marque: ['Apple'] } })
  w.items.set('110000000003', { itemId: '110000000003', sku: 'VAR-1', title: 'T-shirt', variations: true })
  // Annonce gérée par l'Inventory API.
  w.items.set('220000000001', { itemId: '220000000001', sku: 'INV-1', title: 'Écran Samsung S20', price: 49, quantity: 2, specifics: { Marque: ['Samsung'] } })
  w.inventory.set('INV-1', {
    item: { product: { title: 'Écran Samsung S20', description: 'Écran', aspects: { Marque: ['Samsung'] }, imageUrls: ['https://i.ebayimg.com/images/g/a/s-l1600.jpg'] }, condition: 'USED_EXCELLENT', availability: { shipToLocationAvailability: { quantity: 2 } } },
    offer: {
      offerId: 'OFF-INV-1',
      sku: 'INV-1',
      marketplaceId: 'EBAY_FR',
      format: 'FIXED_PRICE',
      categoryId: '9355',
      availableQuantity: 2,
      listingDescription: '<p>Écran</p>',
      pricingSummary: { price: { value: '49.00', currency: 'EUR' } },
      listingPolicies: { fulfillmentPolicyId: 'SHIP1', returnPolicyId: 'RET1', paymentPolicyId: 'PAY1' },
      status: 'PUBLISHED',
      listing: { listingId: '220000000001' }
    }
  })
  Object.assign(w.quota, { GetItem: 4000, ReviseFixedPriceItem: 4000, ReviseInventoryStatus: 4000, GetMyeBaySelling: 4000, UploadSiteHostedPictures: 4000 })
})
afterEach(async () => {
  await w.close()
})

const writes = () => w.fake.requests.filter((r) => ['ReviseFixedPriceItem', 'ReviseInventoryStatus'].includes(r.callName ?? '') || (r.method !== 'GET' && r.path.startsWith('/sell/inventory/') && !r.path.includes('bulk_get') && !r.path.includes('get_listing_fees')))

describe('outils MCP', () => {
  it('expose exactement les outils prévus', async () => {
    const { tools } = await w.client.listTools()
    expect(tools.map((t) => t.name).sort()).toEqual(
      [
        'annuler_modification',
        'chercher_annonces',
        'creer_annonces',
        'etat_operation',
        'exigences_categorie',
        'lire_annonce',
        'lister_politiques',
        'modifier_annonces',
        'quota_api',
        'suggerer_categorie'
      ].sort()
    )
    expect(tools.find((t) => t.name === 'lire_annonce')?.annotations?.readOnlyHint).toBe(true)
    expect(tools.find((t) => t.name === 'modifier_annonces')?.annotations?.destructiveHint).toBe(true)
  })

  it('cherche et lit sans jamais renvoyer de jeton', async () => {
    const found = await w.call('chercher_annonces', { requete: 'coque iphone' })
    expect((found.json.resultats as unknown[]).length).toBe(1)
    const read = await w.call('lire_annonce', { numero: '220000000001' })
    expect(read.json).toMatchObject({ source: 'Inventory API', sku: 'INV-1', prix: 49, modifiable: true })
    const variant = await w.call('lire_annonce', { numero: '110000000003' })
    expect(variant.json).toMatchObject({ modifiable: false })
    for (const r of [found, read, variant]) {
      expect(r.text).not.toContain(ACCESS_TOKEN)
      expect(r.text).not.toContain(CLIENT_SECRET)
    }
  })
})

describe('masquage des secrets', () => {
  it('une erreur eBay qui recopie le jeton est masquée dans la réponse', async () => {
    w.fake.trading('GetItem', () => ({
      text: `<?xml version="1.0"?><GetItemResponse><Ack>Failure</Ack><Errors><ShortMessage>Jeton</ShortMessage><LongMessage>Jeton ${ACCESS_TOKEN} invalide pour ${CLIENT_SECRET}</LongMessage><ErrorCode>931</ErrorCode><SeverityCode>Error</SeverityCode></Errors></GetItemResponse>`
    }))
    const res = await w.call('lire_annonce', { numero: '110000000001' })
    expect(res.isError).toBe(true)
    expect(res.text).toContain('[masqué]')
    expect(res.text).not.toContain(ACCESS_TOKEN)
    expect(res.text).not.toContain(CLIENT_SECRET)
  })
})

describe('confirmation en deux temps', () => {
  it('aperçu sans écriture, puis exécution avec le jeton, sauvegarde et réussite', async () => {
    const args = { modifications: [{ numero: '110000000001', titre: 'Coque iPhone 12 noire silicone', caracteristiques: { Couleur: 'Noir' } }] }
    const preview = await w.call('modifier_annonces', args)
    expect(preview.isError).toBe(false)
    expect(preview.json.jetonConfirmation).toEqual(expect.any(String))
    expect(JSON.stringify(preview.json.apercuEnDirect)).toContain('Coque iPhone 12 noire silicone')
    expect(writes()).toHaveLength(0)

    const done = await w.call('modifier_annonces', { ...args, confirm: true, jetonConfirmation: preview.json.jetonConfirmation })
    expect(done.json).toMatchObject({ statut: 'terminee', reussies: 1, annulable: true })
    expect(w.items.get('110000000001')?.title).toBe('Coque iPhone 12 noire silicone')
    expect(w.items.get('110000000001')?.specifics).toEqual({ Marque: ['Apple'], Couleur: ['Noir'] })
    const backup = JSON.parse(await readFile(join(w.dir, 'sellers', 'default', 'backups', `${String(done.json.operationId)}.json`), 'utf-8'))
    expect(backup.annonces['110000000001'].avant).toMatchObject({ title: 'Coque iPhone 12 noire', specifics: { Couleur: [] } })
  })

  it('refuse sans jeton, avec des arguments modifiés, et la réutilisation du jeton', async () => {
    const args = { modifications: [{ numero: '110000000001', prix: 12 }] }
    expect((await w.call('modifier_annonces', { ...args, confirm: true })).text).toMatch(/jetonConfirmation manquant/)
    const preview = await w.call('modifier_annonces', args)
    const token = preview.json.jetonConfirmation
    const changed = await w.call('modifier_annonces', { modifications: [{ numero: '110000000001', prix: 1 }], confirm: true, jetonConfirmation: token })
    expect(changed.isError).toBe(true)
    expect(changed.text).toMatch(/arguments ne sont pas exactement/)
    expect((await w.call('modifier_annonces', { ...args, confirm: true, jetonConfirmation: token })).text).toMatch(/déjà utilisé/)
    expect(writes()).toHaveLength(0)
  })

  it('refuse les annonces à variantes', async () => {
    const preview = await w.call('modifier_annonces', { modifications: [{ numero: '110000000003', prix: 5 }] })
    expect(preview.json.jetonConfirmation).toBeNull()
    expect(JSON.stringify(preview.json.erreurs)).toMatch(/variantes/)
  })
})

describe('quota', () => {
  it('refuse un lot qui dépasse le quota restant et propose de le découper', async () => {
    w.quota.ReviseInventoryStatus = 0
    w.quota.GetItem = 1
    const preview = await w.call('modifier_annonces', {
      modifications: [
        { numero: '110000000001', prix: 10 },
        { numero: '110000000002', prix: 15 }
      ]
    })
    expect(preview.json.jetonConfirmation).toBeNull()
    expect(String(preview.json.refus)).toMatch(/dépasse le quota/)
    expect(String(preview.json.refus)).toMatch(/réinitialisation/)
  })
})

describe('Inventory API ou Trading API', () => {
  it('choisit l’API selon la source de chaque annonce', async () => {
    const args = {
      modifications: [
        { numero: '220000000001', titre: 'Écran Samsung Galaxy S20 d’origine', prix: 45 },
        { numero: '110000000002', titre: 'Chargeur USB-C 20W Apple', quantite: 3 }
      ]
    }
    const preview = await w.call('modifier_annonces', args)
    const done = await w.call('modifier_annonces', { ...args, confirm: true, jetonConfirmation: preview.json.jetonConfirmation })
    expect(done.json).toMatchObject({ statut: 'terminee', reussies: 2 })
    const sources = Object.fromEntries((done.json.resultats as Array<{ numero: string; source: string }>).map((r) => [r.numero, r.source]))
    expect(sources).toEqual({ '220000000001': 'inventory', '110000000002': 'trading' })
    const revised = w.fake.calls('ReviseFixedPriceItem').map((r) => r.body)
    expect(revised).toHaveLength(1)
    expect(revised[0]).toContain('110000000002')
    expect(w.inventory.get('INV-1')?.item.product?.title).toBe('Écran Samsung Galaxy S20 d’origine')
    expect(w.inventory.get('INV-1')?.offer.pricingSummary?.price?.value).toBe('45.00')
    expect(w.items.get('110000000002')?.quantity).toBe(3)
  })
})

describe('échecs partiels et limite eBay', () => {
  it('une annonce refusée n’empêche pas les autres', async () => {
    w.failStatus.add('110000000002')
    const args = {
      modifications: [
        { numero: '110000000001', prix: 11 },
        { numero: '110000000002', prix: 16 }
      ]
    }
    const preview = await w.call('modifier_annonces', args)
    const done = await w.call('modifier_annonces', { ...args, confirm: true, jetonConfirmation: preview.json.jetonConfirmation })
    expect(done.json).toMatchObject({ statut: 'terminee_avec_erreurs', reussies: 1, echecs: 1 })
    expect(w.items.get('110000000001')?.price).toBe(11)
    expect(w.items.get('110000000002')?.price).toBe(14.9)
  })

  it('s’arrête proprement quand eBay signale une limite', async () => {
    w.rateLimited.add('ReviseFixedPriceItem')
    const args = {
      modifications: [
        { numero: '110000000001', titre: 'Titre A' },
        { numero: '110000000002', titre: 'Titre B' }
      ]
    }
    const preview = await w.call('modifier_annonces', args)
    const done = await w.call('modifier_annonces', { ...args, confirm: true, jetonConfirmation: preview.json.jetonConfirmation })
    expect(done.json.statut).toBe('arretee_limite_ebay')
    expect(done.json.nonTraitees).toBe(2)
    expect(w.fake.calls('ReviseFixedPriceItem')).toHaveLength(1)
  })
})

describe('annulation', () => {
  async function modify(args: Record<string, unknown>) {
    const preview = await w.call('modifier_annonces', args)
    return w.call('modifier_annonces', { ...args, confirm: true, jetonConfirmation: preview.json.jetonConfirmation })
  }

  it('restaure les champs touchés, mais pas ceux modifiés depuis', async () => {
    const done = await modify({
      modifications: [
        { numero: '110000000001', titre: 'Nouveau titre 1', prix: 12 },
        { numero: '110000000002', titre: 'Nouveau titre 2' }
      ]
    })
    const operationId = String(done.json.operationId)
    // Quelqu'un change le prix de la 1re annonce depuis eBay.
    const item = w.items.get('110000000001')
    if (item) item.price = 13

    const undoArgs = { operationId }
    const preview = await w.call('annuler_modification', undoArgs)
    expect(JSON.stringify(preview.json.apercuEnDirect)).toMatch(/prix \(modifié depuis/)
    const undone = await w.call('annuler_modification', { ...undoArgs, confirm: true, jetonConfirmation: preview.json.jetonConfirmation })
    expect(undone.json.annulationDe).toBe(operationId)
    expect(w.items.get('110000000001')).toMatchObject({ title: 'Coque iPhone 12 noire', price: 13 })
    expect(w.items.get('110000000002')?.title).toBe('Chargeur USB-C 20W')
    const first = (undone.json.resultats as Array<Record<string, unknown>>).find((r) => r.numero === '110000000001')
    expect(first?.statut).toBe('partielle')
    expect(JSON.stringify(first?.nonRestaures)).toMatch(/prix/)
  })

  it('refuse d’annuler une création', async () => {
    const res = await w.call('annuler_modification', { operationId: 'op-20261209-100000-abcdef' })
    expect(res.isError).toBe(true)
    expect(res.text).toMatch(/Aucune sauvegarde/)
  })
})

describe('création', () => {
  const annonce = (sku: string, extra: Record<string, unknown> = {}) => ({
    sku,
    titre: `Coque ${sku}`,
    description: '<p>Coque neuve</p><script>alert(1)</script>',
    categorieId: '9355',
    etat: 1000,
    prix: 8.5,
    quantite: 2,
    photos: ['https://i.ebayimg.com/images/g/b/s-l1600.jpg'],
    caracteristiques: { Marque: 'Apple' },
    ...extra
  })

  it('bloque le jeton tant qu’une caractéristique obligatoire manque', async () => {
    const preview = await w.call('creer_annonces', { annonces: [annonce('NEW-1', { caracteristiques: {} })] })
    expect(preview.json.jetonConfirmation).toBeNull()
    expect(JSON.stringify(preview.json.erreurs)).toMatch(/obligatoire manquante : « Marque »/)
  })

  it('publie, mais garde en brouillon une annonce qui coûterait des frais d’insertion', async () => {
    w.fees['NEW-2'] = 0.35
    const args = { annonces: [annonce('NEW-1'), annonce('NEW-2')] }
    const preview = await w.call('creer_annonces', args)
    expect(preview.json.jetonConfirmation).toEqual(expect.any(String))
    expect(w.inventory.size).toBe(1)
    const done = await w.call('creer_annonces', { ...args, confirm: true, jetonConfirmation: preview.json.jetonConfirmation })
    const results = done.json.resultats as Array<Record<string, unknown>>
    expect(results.find((r) => r.sku === 'NEW-1')).toMatchObject({ statut: 'reussie', numero: expect.any(String) })
    expect(results.find((r) => r.sku === 'NEW-2')).toMatchObject({ statut: 'non_publiee_frais' })
    expect(w.inventory.get('NEW-2')?.offer.status).toBe('UNPUBLISHED')
    expect(w.inventory.get('NEW-1')?.offer.listingDescription).not.toContain('<script>')
  })

  it('refuse un SKU déjà utilisé sur le compte', async () => {
    const preview = await w.call('creer_annonces', { annonces: [annonce('INV-1')] })
    expect(preview.json.jetonConfirmation).toBeNull()
    expect(JSON.stringify(preview.json.erreurs)).toMatch(/SKU déjà utilisé/)
  })
})
