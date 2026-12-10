/**
 * Réglages « retours » du connecteur privé : ce sont ceux d'EBAY MANAGER (Paramètres → Retours),
 * envoyés par le bouton « Envoyer au connecteur Claude ». Rien n'est ressaisi à la main.
 */
import { z } from 'zod'

const BOXTAL_HOSTS = new Set(['api.boxtal.com', 'api.boxtal.build'])

const text = (max: number) => z.string().trim().max(max).default('')

export const returnSettingsSchema = z.object({
  version: z.literal(1),
  boxtal: z.object({
    accessKey: z.string().trim().min(4).max(300),
    secretKey: z.string().trim().min(4).max(500),
    email: z.string().trim().email().max(200),
    baseUrl: z
      .string()
      .trim()
      .url()
      .refine((u) => {
        const url = new URL(u)
        return url.protocol === 'https:' && BOXTAL_HOSTS.has(url.hostname) && (url.pathname === '/' || url.pathname === '')
      }, 'adresse Boxtal inattendue')
      .transform((u) => new URL(u).origin),
    shippingPrefix: z.string().trim().regex(/^\/shipping\/v3(\.\d{1,2})?$/, 'préfixe Boxtal inattendu')
  }),
  serviceCode: z.string().trim().min(2).max(80).regex(/^[A-Za-z0-9_-]+$/),
  contentCode: z.string().trim().max(20).regex(/^[A-Za-z0-9._-]*$/).default(''),
  pickupPoint: z.object({ code: text(60), label: text(300) }),
  seller: z.object({
    fullName: text(120),
    company: text(120),
    line1: text(200),
    line2: text(200),
    postalCode: text(20),
    city: text(120),
    countryCode: z.string().trim().regex(/^[A-Za-z]{2}$/).default('FR').transform((c) => c.toUpperCase()),
    phone: text(40)
  }),
  parcel: z.object({
    weightKg: z.number().positive().max(30),
    lengthCm: z.number().positive().max(200),
    widthCm: z.number().positive().max(200),
    heightCm: z.number().positive().max(200)
  })
})

export type ReturnSettings = z.infer<typeof returnSettingsSchema>

export function boxtalEnvironment(settings: ReturnSettings): 'production' | 'test' {
  return new URL(settings.boxtal.baseUrl).hostname === 'api.boxtal.com' ? 'production' : 'test'
}

/** Réglages incomplets (mêmes contrôles qu'EBAY MANAGER) : liste vide = tout est prêt. */
export function missingSettings(s: ReturnSettings): string[] {
  const missing: string[] = []
  if (!s.seller.fullName) missing.push('ton nom (EBAY MANAGER → Paramètres → Impression)')
  if (!s.seller.line1) missing.push('ton adresse')
  if (!s.seller.postalCode) missing.push('ton code postal')
  if (!s.seller.city) missing.push('ta ville')
  if (!s.seller.phone) missing.push('ton téléphone')
  if (!s.pickupPoint.code) missing.push('point relais de retrait (EBAY MANAGER → Paramètres → Retours)')
  return missing
}
