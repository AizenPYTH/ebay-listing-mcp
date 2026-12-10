import { describe, expect, it } from 'vitest'
import type { EbayContext } from '../ebay/context.js'
import { MemoryDocStore } from '../storage/docStore.js'
import { LOT_RETENTION_MS, LOT_UPLOAD_MS, LotUnavailableError, MAX_PHOTOS_PER_LOT, PhotoLots } from './photoLots.js'

const jpeg = (n = 10) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(n, 1)])

function setup() {
  let now = Date.UTC(2026, 11, 10, 9, 0, 0)
  const store = new MemoryDocStore(() => now)
  const sent: string[] = []
  const lots = new PhotoLots(store, 'https://listingflow.fr', () => now, async (ctx, _data, name) => {
    sent.push(`${ctx.sellerId}:${name}`)
    return `https://i.ebayimg.com/images/g/${sent.length}/s-l1600.jpg`
  })
  const ctxFor = async (sellerId: string) => ({ sellerId }) as EbayContext
  return { store, lots, sent, ctxFor, advance: (ms: number) => (now += ms) }
}

describe('lots de photos', () => {
  it('lien avec le secret dans le fragment, photos envoyées au compte du bon vendeur', async () => {
    const { lots, sent, ctxFor } = setup()
    const lot = await lots.create('vendeur-a')
    expect(lots.link(lot.secret)).toBe(`https://listingflow.fr/photos#${lot.secret}`)
    await lots.receive(lot.secret, { image: jpeg(), nom: 'lampe.jpg' }, ctxFor)
    expect(sent).toEqual(['vendeur-a:lampe'])
  })

  it('un vendeur ne lit pas le lot d’un autre', async () => {
    const { lots, ctxFor } = setup()
    const lot = await lots.create('vendeur-a')
    await lots.receive(lot.secret, { image: jpeg() }, ctxFor)
    await expect(lots.read('vendeur-b', lot.lot, 1, 20, true)).rejects.toThrow('Lot introuvable')
    await expect(lots.read('vendeur-b', undefined, 1, 20, true)).rejects.toThrow('Aucun lot')
    expect((await lots.read('vendeur-a', undefined, 1, 20, true)).total).toBe(1)
  })

  it('le lien ferme après 3 heures, tout est effacé après 24 heures', async () => {
    const { lots, ctxFor, advance } = setup()
    const lot = await lots.create('vendeur-a')
    await lots.receive(lot.secret, { image: jpeg(), miniature: jpeg(5) }, ctxFor)
    advance(LOT_UPLOAD_MS + 1)
    await expect(lots.receive(lot.secret, { image: jpeg() }, ctxFor)).rejects.toBeInstanceOf(LotUnavailableError)
    expect((await lots.read('vendeur-a', lot.lot, 1, 20, true)).miniatures).toHaveLength(1)
    advance(LOT_RETENTION_MS)
    await expect(lots.read('vendeur-a', lot.lot, 1, 20, true)).rejects.toThrow('Lot introuvable')
  })

  it('refuse les liens invalides, les fichiers qui ne sont pas des photos et les miniatures trop lourdes', async () => {
    const { lots, ctxFor, sent } = setup()
    const lot = await lots.create('vendeur-a')
    await expect(lots.receive('court', { image: jpeg() }, ctxFor)).rejects.toThrow('Lien incomplet')
    await expect(lots.receive('a'.repeat(40), { image: jpeg() }, ctxFor)).rejects.toThrow('expiré')
    await expect(lots.receive(lot.secret, { image: Buffer.from('<svg/>') }, ctxFor)).rejects.toThrow('Format de photo')
    await expect(lots.receive(lot.secret, { image: jpeg(), miniature: jpeg(200 * 1024) }, ctxFor)).rejects.toThrow('Miniature invalide')
    expect(sent).toEqual([])
  })

  it(`${MAX_PHOTOS_PER_LOT} photos au maximum, pages de miniatures dans l'ordre de prise de vue`, async () => {
    const { lots, ctxFor } = setup()
    const lot = await lots.create('vendeur-a')
    const t0 = Date.UTC(2026, 11, 10, 8, 0, 0)
    for (let i = MAX_PHOTOS_PER_LOT - 1; i >= 0; i--) {
      await lots.receive(lot.secret, { image: jpeg(), miniature: jpeg(3), nom: `p${i}.jpg`, prisLe: t0 + i * 1000 }, ctxFor)
    }
    await expect(lots.receive(lot.secret, { image: jpeg() }, ctxFor)).rejects.toThrow(`${MAX_PHOTOS_PER_LOT} photos maximum`)
    const page = await lots.read('vendeur-a', lot.lot, 21, 20, true)
    expect(page.total).toBe(MAX_PHOTOS_PER_LOT)
    expect(page.photos.map((p) => p.nom)).toEqual(Array.from({ length: 20 }, (_, i) => `p${20 + i}.jpg`))
    expect(page.photos[0]?.numero).toBe(21)
    expect(page.photos[0]?.ecartSecondes).toBe(1)
    expect(page.miniatures.map((m) => m.numero)).toEqual(Array.from({ length: 20 }, (_, i) => 21 + i))
  })

  it('date de prise de vue absurde ignorée', async () => {
    const { lots, ctxFor } = setup()
    const lot = await lots.create('vendeur-a')
    await lots.receive(lot.secret, { image: jpeg(), prisLe: 12 }, ctxFor)
    expect((await lots.read('vendeur-a', lot.lot, 1, 20, false)).photos[0]?.prisLe).toBeNull()
  })
})
