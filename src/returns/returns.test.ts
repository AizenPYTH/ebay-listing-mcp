import { describe, expect, it } from 'vitest'
import { legacyItemTransactionId, mapReturn, matchOrder, orderCandidates, type OrderSummary } from '../ebay/returns.js'
import { buildOrderPayload, parseBoxtalError, parseOrderResult } from './boxtal.js'
import { returnSettingsSchema, type ReturnSettings } from './settings.js'
import { buildReturnShipment } from './shipment.js'

const settings: ReturnSettings = returnSettingsSchema.parse({
  version: 1,
  boxtal: { accessKey: 'AK-1234', secretKey: 'SK-1234', email: 'v@example.com', baseUrl: 'https://api.boxtal.build/', shippingPrefix: '/shipping/v3.1' },
  serviceCode: 'CHRP-ChronoShoptoShop',
  pickupPoint: { code: 'C1', label: '' },
  seller: { fullName: 'A B', line1: 'rue', postalCode: '75001', city: 'Paris', phone: '06' },
  parcel: { weightKg: 0.5, lengthCm: 30, widthCm: 20, heightCm: 10 }
})

const order = (phone: string | null, country = 'FR'): OrderSummary => ({
  orderId: '12-1',
  legacyOrderId: null,
  buyer: 'b',
  shipTo: { fullName: 'Jean Dupont', line1: '1 rue', line2: null, city: 'Lyon', postalCode: '69001', countryCode: country, phone },
  lines: [{ title: 'Téléphone', itemId: '1', quantity: 1 }],
  total: null
})

describe('retours : conversion et lecture', () => {
  it('lit les champs imbriqués de la recherche Post-Order', () => {
    const r = mapReturn({
      returnId: 5000000001,
      orderId: '12-1',
      creationInfo: { item: { itemId: '9', transactionId: '7' }, reason: 'DEFECTIVE_ITEM', comments: { content: 'cassé' }, creationDate: { value: '2026-12-01' } }
    })
    expect(r).toMatchObject({ returnId: '5000000001', itemId: '9', transactionId: '7', reason: 'DEFECTIVE_ITEM', comments: 'cassé', createdAt: '2026-12-01' })
    expect(orderCandidates(r)).toEqual(['12-1'])
    expect(legacyItemTransactionId(r)).toBe('9-7')
    expect(matchOrder([{ ...order('06'), orderId: 'autre', legacyOrderId: '9-7' }], r)?.orderId).toBe('autre')
  })

  it('bloque sans téléphone acheteur ni acheteur étranger ; valeur déclarée minimale 1 €', () => {
    expect(buildReturnShipment(order(null), settings).blocking).toBe(true)
    expect(buildReturnShipment(order('06', 'BE'), settings).missing.join()).toContain('offre internationale')
    const ok = buildReturnShipment(order('06'), settings, { weightKg: 1.2, now: Date.parse('2026-12-10T12:00:00Z') })
    expect(ok.blocking).toBe(false)
    expect(ok.input).toMatchObject({ parcel: { weightKg: 1.2, valueEur: 1 }, shippingDate: '2026-12-10', reference: 'RETOUR 12-1' })
  })

  it('corps Boxtal V3.1, lecture du prix et des erreurs', () => {
    const payload = buildOrderPayload(buildReturnShipment(order('06'), settings).input) as { shipment: { pickupPointCode: string; packages: Array<{ content?: unknown }> } }
    expect(payload.shipment.pickupPointCode).toBe('C1')
    expect(payload.shipment.packages[0]?.content).toBeUndefined() // pas de catégorie inventée
    expect(parseOrderResult({ id: 'SO-9', deliveryPriceExclTax: { value: 5.5 } })).toEqual({ shippingOrderId: 'SO-9', price: 5.5 })
    expect(parseBoxtalError({ errors: [{ parameters: [{ field: 'shipment.toAddress', message: 'invalide' }] }] }, 400)).toBe('shipment.toAddress : invalide')
  })

  it('réglages : seuls les hôtes Boxtal sont acceptés', () => {
    expect(settings.boxtal.baseUrl).toBe('https://api.boxtal.build')
    const bad = returnSettingsSchema.safeParse({ ...settings, boxtal: { ...settings.boxtal, baseUrl: 'https://api.boxtal.com.evil.fr' } })
    expect(bad.success).toBe(false)
  })
})
