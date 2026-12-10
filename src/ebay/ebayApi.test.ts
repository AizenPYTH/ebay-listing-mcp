import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { EbayApiError, EbayRateLimitError, UserInputError } from '../errors.js'
import { FakeEbay, itemXml, testContext, tradingFailure, tradingOk, USER_TOKEN } from '../test/fakeEbay.js'
import { mergeSpecifics, validateSpecifics, type AspectDefinition } from './aspects.js'
import { resolveCondition } from './condition.js'
import { restRequest, tradingCall } from './http.js'
import { bulkGetInventoryItems, bulkUpdatePriceQuantity, inventoryItemPayload, offerUpdatePayload } from './inventory.js'
import { classifyPicture, detectImageType, uploadExternalPicture, uploadLocalPicture } from './pictures.js'
import { buildReviseItemXml, getItem, parseActivePage, reviseInventoryStatus } from './trading.js'

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ebay-mcp-'))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('client HTTP', () => {
  it('REST : en-têtes marketplace et jeton, erreurs eBay reprises sans jeton', async () => {
    const fake = new FakeEbay().on('GET', '/sell/x', (req) => {
      expect(req.headers['x-ebay-c-marketplace-id']).toBe('EBAY_FR')
      expect(req.headers.authorization).toBe(`Bearer ${USER_TOKEN}`)
      return { status: 400, body: { errors: [{ errorId: 25001, longMessage: 'Catégorie invalide' }] } }
    })
    const err = await restRequest(testContext(fake), 'GET', '/sell/x', { family: 'sell.inventory' }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(EbayApiError)
    expect((err as Error).message).toBe('Catégorie invalide')
    expect((err as Error).message).not.toContain(USER_TOKEN)
  })

  it('REST : 429 → EbayRateLimitError', async () => {
    const fake = new FakeEbay().on('GET', '/sell/x', { status: 429, body: { errors: [{ message: 'Too many requests' }] } })
    await expect(restRequest(testContext(fake), 'GET', '/sell/x', { family: 'sell.inventory' })).rejects.toBeInstanceOf(EbayRateLimitError)
  })

  it('REST : 404 → null si demandé', async () => {
    const fake = new FakeEbay().on('GET', '/sell/x', { status: 404, body: {} })
    expect(await restRequest(testContext(fake), 'GET', '/sell/x', { family: 'sell.inventory', notFoundAsNull: true })).toBeNull()
  })

  it('Trading : code 518 → EbayRateLimitError ; autre erreur → EbayApiError', async () => {
    const fake = new FakeEbay()
      .trading('GetItem', tradingFailure('GetItem', [{ code: '518', message: 'Call usage limit has been reached' }]))
      .trading('GeteBayDetails', tradingFailure('GeteBayDetails', [{ code: '17', message: 'Objet introuvable' }]))
    const ctx = testContext(fake)
    await expect(tradingCall(ctx, 'GetItem', '')).rejects.toBeInstanceOf(EbayRateLimitError)
    await expect(tradingCall(ctx, 'GeteBayDetails', '')).rejects.toThrow('Objet introuvable (code 17)')
    expect(fake.requests[0]?.headers['x-ebay-api-siteid']).toBe('71')
  })
})

describe('Trading', () => {
  it('GetItem : lit les champs sans confondre les variantes', async () => {
    const fake = new FakeEbay().trading(
      'GetItem',
      tradingOk(
        'GetItem',
        itemXml({
          itemId: '111',
          sku: 'SKU-1',
          description: '<p>Bonjour & bienvenue</p>',
          quantity: 5,
          sold: 2,
          specifics: { Marque: ['Apple'], Couleur: ['Noir', 'Gris'] },
          variations: true
        })
      )
    )
    const item = await getItem(testContext(fake), '111')
    expect(item).toMatchObject({
      itemId: '111',
      sku: 'SKU-1',
      descriptionHtml: '<p>Bonjour & bienvenue</p>',
      categoryId: '9355',
      price: 19.9,
      currency: 'EUR',
      quantityAvailable: 3,
      hasVariations: true,
      specifics: { Marque: ['Apple'], Couleur: ['Noir', 'Gris'] },
      profiles: { shippingProfileId: 'SHIP1', returnProfileId: 'RET1', paymentProfileId: 'PAY1' }
    })
    expect(item.specifics.Taille).toBeUndefined()
    expect(item.variations).toEqual([{ sku: 'SKU-1-1', price: 10, quantityAvailable: 2, specifics: { Taille: ['M'] } }])
  })

  it('ReviseFixedPriceItem : description en CDATA, caractéristiques complètes, XML échappé', () => {
    const xml = buildReviseItemXml('111', {
      title: 'Coque <iPhone> & co',
      descriptionHtml: '<p>a]]>b</p>',
      specifics: { Marque: ['Apple'], Vide: [] },
      pictures: ['https://i.ebayimg.com/a.jpg'],
      profiles: { shippingProfileId: 'S2' }
    })
    expect(xml).toContain('<Title>Coque &lt;iPhone&gt; &amp; co</Title>')
    expect(xml).toContain('<Description><![CDATA[<p>a]]]]><![CDATA[>b</p>]]></Description>')
    expect(xml).toContain('<NameValueList><Name>Marque</Name><Value>Apple</Value></NameValueList>')
    expect(xml).not.toContain('Vide')
    expect(xml).toContain('<ShippingProfileID>S2</ShippingProfileID>')
    expect(xml).not.toContain('ReturnProfileID')
  })

  it('ReviseInventoryStatus : échec partiel annonce par annonce', async () => {
    const fake = new FakeEbay().trading('ReviseInventoryStatus', (req) => {
      expect(req.body).toContain('<ItemID>1</ItemID><StartPrice currencyID="EUR">12.50</StartPrice>')
      return {
        text: `<?xml version="1.0"?><ReviseInventoryStatusResponse><Ack>Failure</Ack>
<Errors><ShortMessage>Annonce terminée</ShortMessage><LongMessage>L'annonce 2 est terminée.</LongMessage><ErrorCode>21916750</ErrorCode><SeverityCode>Error</SeverityCode><ErrorParameters ParamID="0"><Value>2</Value></ErrorParameters></Errors>
<InventoryStatus><ItemID>1</ItemID><StartPrice>12.5</StartPrice></InventoryStatus></ReviseInventoryStatusResponse>`
      }
    })
    const results = await reviseInventoryStatus(testContext(fake), [
      { itemId: '1', price: 12.5 },
      { itemId: '2', quantity: 3 }
    ])
    expect(results[0]).toMatchObject({ itemId: '1', ok: true })
    expect(results[1]).toMatchObject({ itemId: '2', ok: false })
    expect(results[1]?.error).toContain('terminée')
  })

  it('ReviseInventoryStatus : 4 annonces maximum', async () => {
    const updates = ['1', '2', '3', '4', '5'].map((itemId) => ({ itemId, quantity: 1 }))
    await expect(reviseInventoryStatus(testContext(new FakeEbay()), updates)).rejects.toThrow(/4 annonces/)
  })

  it('GetMyeBaySelling : pages et annonces à variantes repérées', () => {
    const page = parseActivePage(`<GetMyeBaySellingResponse><Ack>Success</Ack><ActiveList><ItemArray>
<Item><ItemID>1</ItemID><SKU>A</SKU><Title>Un</Title><Quantity>4</Quantity><QuantityAvailable>3</QuantityAvailable><SellingStatus><CurrentPrice currencyID="EUR">5.00</CurrentPrice></SellingStatus></Item>
<Item><ItemID>2</ItemID><Title>Deux</Title><Variations><Variation><SKU>X</SKU><Quantity>1</Quantity></Variation></Variations></Item>
</ItemArray><PaginationResult><TotalNumberOfPages>3</TotalNumberOfPages><TotalNumberOfEntries>401</TotalNumberOfEntries></PaginationResult></ActiveList></GetMyeBaySellingResponse>`)
    expect(page.totalPages).toBe(3)
    expect(page.totalEntries).toBe(401)
    expect(page.items[0]).toMatchObject({ itemId: '1', sku: 'A', price: 5, quantityAvailable: 3, hasVariations: false })
    expect(page.items[1]).toMatchObject({ itemId: '2', sku: null, hasVariations: true })
  })
})

describe('Inventory', () => {
  it('retire les champs en lecture seule avant écriture', () => {
    expect(inventoryItemPayload({ sku: 'A', groupIds: ['g'], product: { title: 't' } })).toEqual({ product: { title: 't' } })
    expect(
      inventoryItemPayload({ availability: { shipToLocationAvailability: { quantity: 2, allocationByFormat: { fixedPrice: 2 } } } })
    ).toEqual({ availability: { shipToLocationAvailability: { quantity: 2 } } })
    expect(
      offerUpdatePayload({ offerId: '1', sku: 'A', status: 'PUBLISHED', listing: { listingId: '9' }, marketplaceId: 'EBAY_FR', format: 'FIXED_PRICE', categoryId: '5' })
    ).toEqual({ categoryId: '5' })
  })

  it('bulk_update_price_quantity : 25 maximum, prix et quantité', async () => {
    const fake = new FakeEbay().on('POST', '/sell/inventory/v1/bulk_update_price_quantity', (req) => {
      const body = req.json<{ requests: Array<Record<string, unknown>> }>()
      expect(body.requests[0]).toEqual({
        sku: 'A',
        offers: [{ offerId: 'O1', availableQuantity: 2, price: { value: '9.90', currency: 'EUR' } }],
        shipToLocationAvailability: { quantity: 2 }
      })
      return { body: { responses: [{ sku: 'A', offerId: 'O1', statusCode: 200 }] } }
    })
    const ctx = testContext(fake)
    expect(await bulkUpdatePriceQuantity(ctx, [{ sku: 'A', offerId: 'O1', price: 9.9, quantity: 2 }])).toHaveLength(1)
    const many = Array.from({ length: 26 }, (_, i) => ({ sku: `S${i}`, offerId: `O${i}`, quantity: 1 }))
    await expect(bulkUpdatePriceQuantity(ctx, many)).rejects.toThrow(/25/)
  })
})

describe('photos', () => {
  it('classe les sources', () => {
    expect(classifyPicture('https://i.ebayimg.com/images/g/x/s-l1600.jpg').kind).toBe('ebay')
    expect(classifyPicture('https://exemple.fr/a.jpg').kind).toBe('url')
    expect(classifyPicture('/home/moi/a.jpg').kind).toBe('file')
    expect(() => classifyPicture('http://exemple.fr/a.jpg')).toThrow(UserInputError)
    expect(() => classifyPicture('photos/a.jpg')).toThrow(/absolu/)
  })

  it('reconnaît le vrai type de fichier', () => {
    expect(detectImageType(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg')
    expect(detectImageType(Buffer.from('not an image'))).toBeNull()
  })

  it('envoie un fichier local en multipart (Media API) et refuse un faux JPEG', async () => {
    const jpeg = join(dir, 'objet.jpg')
    await writeFile(jpeg, Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(100)]))
    const fake = new FakeEbay().on('POST', '/commerce/media/v1_beta/image/create_image_from_file', (req) => {
      expect(req.url.origin).toBe('https://apim.ebay.com')
      expect(req.headers.authorization).toBe(`Bearer ${USER_TOKEN}`)
      expect(req.headers['content-type']).toMatch(/^multipart\/form-data; boundary=/)
      expect(req.body).toContain('Content-Disposition: form-data; name="image"; filename="objet.jpg"')
      expect(req.body).toContain('Content-Type: image/jpeg')
      return { status: 201, body: { imageUrl: 'https://i.ebayimg.com/00/s/x.jpg' } }
    })
    const ctx = testContext(fake)
    expect(await uploadLocalPicture(ctx, jpeg)).toBe('https://i.ebayimg.com/00/s/x.jpg')
    expect(ctx.kinds).toEqual([{ api: 'rest', family: 'commerce.media' }])
    const fakeJpeg = join(dir, 'faux.jpg')
    await writeFile(fakeJpeg, 'texte')
    await expect(uploadLocalPicture(testContext(fake), fakeJpeg)).rejects.toThrow(/Format de photo/)
  })
})

describe('refus eBay sans liste d’erreurs', () => {
  it('le message reprend un extrait de la réponse et la référence eBay, jamais le jeton', async () => {
    const fake = new FakeEbay()
    const original = fake.fetch
    const ctx = testContext(fake, {
      fetch: async (input, init) => {
        await original(input, init)
        return new Response(`<html><body><h1>Bad Request</h1><p>Header invalide v^1.1#i^1#secret-token</p></body></html>`, {
          status: 400,
          headers: { 'Content-Type': 'text/html', 'x-ebay-c-request-id': 'abc-123' }
        })
      }
    })
    const err = (await restRequest(ctx, 'POST', '/sell/inventory/v1/bulk_get_inventory_item', { family: 'sell.inventory', body: {} }).catch((e: unknown) => e)) as EbayApiError
    expect(err).toBeInstanceOf(EbayApiError)
    expect(err.message).toContain('HTTP 400')
    expect(err.message).toContain('Bad Request Header invalide [jeton masqué]')
    expect(err.message).toContain('réf. eBay abc-123')
    expect(err.message).not.toContain('secret-token')
  })

  it('lecture groupée refusée sans motif : vérification des SKU un par un', async () => {
    const fake = new FakeEbay()
      .on('POST', '/sell/inventory/v1/bulk_get_inventory_item', { status: 400, text: '' })
      .on('GET', '/sell/inventory/v1/inventory_item/A-1', { body: { product: { title: 'Lampe' } } })
      .on('GET', '/sell/inventory/v1/inventory_item/B-2', { status: 404, body: { errors: [{ errorId: 25710, message: 'Not found' }] } })
    const found = await bulkGetInventoryItems(testContext(fake), ['A-1', 'B-2'])
    expect(found.get('A-1')?.product?.title).toBe('Lampe')
    expect(found.get('B-2')).toBeNull()
    // Une vraie erreur eBay (avec code) n'est pas contournée.
    const refused = new FakeEbay().on('POST', '/sell/inventory/v1/bulk_get_inventory_item', { status: 400, body: { errors: [{ errorId: 25709, message: 'Invalid value for sku.' }] } })
    await expect(bulkGetInventoryItems(testContext(refused), ['A-1'])).rejects.toThrow('Invalid value for sku.')
  })
})

describe('photos par adresse https (Media API)', () => {
  it('copie l’image chez eBay ; sans URL dans la réponse, la lit via l’adresse renvoyée', async () => {
    const fake = new FakeEbay()
      .on('POST', '/commerce/media/v1_beta/image/create_image_from_url', (req) => {
        expect(req.json()).toEqual({ imageUrl: 'https://exemple.fr/lampe.jpg' })
        expect(req.headers['content-type']).toBe('application/json')
        return { status: 201, headers: { Location: 'https://apim.ebay.com/commerce/media/v1_beta/image/v1%7C123%7C0' } }
      })
      .on('GET', '/commerce/media/v1_beta/image/v1%7C123%7C0', { body: { imageUrl: 'https://i.ebayimg.com/images/g/abc/s-l1600.jpg' } })
    expect(await uploadExternalPicture(testContext(fake), 'https://exemple.fr/lampe.jpg')).toBe('https://i.ebayimg.com/images/g/abc/s-l1600.jpg')
  })

  it('erreur eBay reprise telle quelle, limite d’appels reconnue', async () => {
    const refused = new FakeEbay().on('POST', '/commerce/media/v1_beta/image/create_image_from_url', {
      status: 400,
      body: { errors: [{ errorId: 190001, message: 'The image URL is invalid.' }] }
    })
    await expect(uploadExternalPicture(testContext(refused), 'https://exemple.fr/x.jpg')).rejects.toThrow('The image URL is invalid.')
    const limited = new FakeEbay().on('POST', '/commerce/media/v1_beta/image/create_image_from_url', { status: 429, body: {} })
    await expect(uploadExternalPicture(testContext(limited), 'https://exemple.fr/x.jpg')).rejects.toBeInstanceOf(EbayRateLimitError)
  })
})

describe('caractéristiques et états', () => {
  const defs: AspectDefinition[] = [
    { name: 'Marque', required: true, usage: 'REQUIRED', mode: 'FREE_TEXT', cardinality: 'SINGLE', dataType: 'STRING', maxLength: 65, values: ['Apple', 'Samsung'] },
    { name: 'Type', required: true, usage: 'REQUIRED', mode: 'SELECTION_ONLY', cardinality: 'SINGLE', dataType: 'STRING', maxLength: null, values: ['Coque', 'Écran'] },
    { name: 'Couleur', required: false, usage: 'RECOMMENDED', mode: 'FREE_TEXT', cardinality: 'MULTI', dataType: 'STRING', maxLength: 30, values: [] }
  ]

  it('normalise noms et valeurs, signale les erreurs', () => {
    const ok = validateSpecifics(defs, { marque: ['apple'], type: ['ecran'], Couleur: ['Noir', 'Gris'] })
    expect(ok.errors).toEqual([])
    expect(ok.specifics).toEqual({ Marque: ['Apple'], Type: ['Écran'], Couleur: ['Noir', 'Gris'] })

    const ko = validateSpecifics(defs, { Type: ['Chargeur'], Couleur: ['x'.repeat(31)], Perso: ['v'] })
    expect(ko.errors.join('\n')).toMatch(/Chargeur.*non autorisée/)
    expect(ko.errors.join('\n')).toMatch(/trop longue/)
    expect(ko.errors.join('\n')).toMatch(/obligatoire manquante : « Marque »/)
    expect(ko.warnings.join('\n')).toMatch(/Perso/)

    expect(validateSpecifics(defs, { Marque: ['Apple', 'Samsung'], Type: ['Coque'] }).errors[0]).toMatch(/une seule valeur/)
  })

  it('fusionne : null supprime, remplacement complet possible', () => {
    const current = { Marque: ['Apple'], Couleur: ['Noir'] }
    expect(mergeSpecifics(current, { couleur: null, Modèle: 'iPhone 12' })).toEqual({ Marque: ['Apple'], Modèle: ['iPhone 12'] })
    expect(mergeSpecifics(current, { Marque: ['Samsung'] }, true)).toEqual({ Marque: ['Samsung'] })
  })

  it('résout les états', () => {
    expect(resolveCondition(3000).enum).toBe('USED_EXCELLENT')
    expect(resolveCondition('new').id).toBe('1000')
    expect(() => resolveCondition('Bof')).toThrow(UserInputError)
  })
})
