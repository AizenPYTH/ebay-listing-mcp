/**
 * Retour eBay → bordereau Boxtal, à l'envers d'une vente : l'acheteur (adresse de la commande)
 * expédie, le vendeur (réglages d'EBAY MANAGER) reçoit à son point relais (Chrono Shop2Shop).
 * Conversion pure, sans réseau : elle recopie et signale ce qui manque (comme EBAY MANAGER).
 */
import type { OrderSummary } from '../ebay/returns.js'
import type { ShippingOrderInput } from './boxtal.js'
import { missingSettings, type ReturnSettings } from './settings.js'

export interface ReturnShipmentDraft {
  input: ShippingOrderInput
  missing: string[]
  blocking: boolean
}

export function today(now: number = Date.now()): string {
  return new Date(now).toISOString().slice(0, 10)
}

function titles(order: OrderSummary): string {
  const joined = order.lines.map((l) => l.title).filter(Boolean).join(' + ') || 'Retour article'
  return joined.length > 120 ? `${joined.slice(0, 117)}…` : joined
}

export function buildReturnShipment(
  order: OrderSummary,
  settings: ReturnSettings,
  options: { weightKg?: number; now?: number } = {}
): ReturnShipmentDraft {
  const buyer = order.shipTo
  const missing: string[] = []
  if (!buyer?.fullName) missing.push("nom de l'acheteur")
  if (!buyer?.line1) missing.push("adresse de l'acheteur")
  if (!buyer?.postalCode) missing.push("code postal de l'acheteur")
  if (!buyer?.city) missing.push("ville de l'acheteur")
  if (!buyer?.phone) missing.push("téléphone de l'acheteur (exigé par Boxtal, Chronopost prévient par SMS)")
  missing.push(...missingSettings(settings))

  const buyerCountry = (buyer?.countryCode || 'FR').toUpperCase()
  const sellerCountry = settings.seller.countryCode || 'FR'
  if (buyerCountry !== sellerCountry) {
    missing.push(`acheteur en ${buyerCountry}, retrait en ${sellerCountry} : ${settings.serviceCode} est une offre nationale, il faut une offre internationale`)
  }

  const s = settings.seller
  const blocking =
    !buyer?.line1 ||
    !buyer.postalCode ||
    !buyer.city ||
    !buyer.phone ||
    !s.line1 ||
    !s.postalCode ||
    !s.city ||
    !s.phone ||
    !settings.pickupPoint.code ||
    buyerCountry !== sellerCountry

  const reference = order.legacyOrderId ?? order.orderId
  return {
    input: {
      from: {
        fullName: buyer?.fullName ?? order.buyer ?? 'Acheteur',
        company: null,
        line1: buyer?.line1 ?? '',
        line2: buyer?.line2 ?? null,
        postalCode: buyer?.postalCode ?? '',
        city: buyer?.city ?? '',
        countryCode: buyerCountry,
        phone: buyer?.phone ?? '',
        // eBay ne divulgue pas l'e-mail de l'acheteur : celui du compte Boxtal sert de contact (comme EBAY MANAGER).
        email: settings.boxtal.email
      },
      to: {
        fullName: s.fullName || 'Vendeur',
        company: s.company || null,
        line1: s.line1,
        line2: s.line2 || null,
        postalCode: s.postalCode,
        city: s.city,
        countryCode: sellerCountry,
        phone: s.phone,
        email: settings.boxtal.email
      },
      parcel: {
        weightKg: options.weightKg ?? settings.parcel.weightKg,
        lengthCm: settings.parcel.lengthCm,
        widthCm: settings.parcel.widthCm,
        heightCm: settings.parcel.heightCm,
        valueEur: order.total && order.total > 0 ? order.total : 1
      },
      serviceCode: settings.serviceCode,
      pickupPointCode: settings.pickupPoint.code,
      contentCode: settings.contentCode,
      contentDescription: titles(order),
      reference: `RETOUR ${reference}`,
      shippingDate: today(options.now)
    },
    missing: [...new Set(missing)],
    blocking
  }
}
