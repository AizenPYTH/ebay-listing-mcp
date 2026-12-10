/**
 * Commerce Message API : conversations entre le vendeur et les membres eBay (acheteurs).
 * Portée OAuth requise : commerce.message (demandée seulement par le connecteur privé).
 *
 * Les réponses d'eBay arrivent parfois en camelCase, parfois en snake_case, et `readStatus` peut
 * être un booléen ou la chaîne « READ »/« UNREAD » : tout est normalisé ici.
 */
import type { EbayContext } from './context.js'
import { restRequest } from './http.js'

const BASE = '/commerce/message/v1'
/** Maximum accepté par eBay pour `limit` (au-delà : HTTP 400). */
const PAGE_MAX = 50
/** Longueur maximale d'un message envoyé (limite eBay). */
export const MESSAGE_MAX_LENGTH = 2000

export type ConversationType = 'FROM_MEMBERS' | 'FROM_EBAY'

export interface Message {
  id: string
  date: string
  sender: string | null
  recipient: string | null
  text: string
  read: boolean
  /** Pièces jointes (photos envoyées par l'acheteur). */
  media: Array<{ name: string | null; type: string | null; url: string }>
}

export interface Conversation {
  conversationId: string
  type: ConversationType
  title: string | null
  status: string | null
  otherParty: string | null
  /** Numéro de l'annonce concernée (référence de type LISTING), sinon null. */
  itemId: string | null
  unreadCount: number
  createdDate: string | null
  latest: Message | null
  /** Date de la dernière activité connue (dernier message, sinon modification). */
  lastDate: string | null
}

export interface ConversationThread extends Conversation {
  messages: Message[]
  total: number
}

type Raw = Record<string, unknown>

function str(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

function num(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() && Number.isFinite(Number(value))) return Number(value)
  return null
}

function bool(value: unknown): boolean | null {
  if (typeof value === 'boolean') return value
  const text = str(value)?.toUpperCase()
  if (text === 'TRUE' || text === 'READ') return true
  if (text === 'FALSE' || text === 'UNREAD') return false
  return null
}

const ENTITIES: Record<string, string> = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'" }

/** Texte lisible : eBay renvoie parfois du HTML et des entités dans le corps des messages. */
export function plainText(raw: string): string {
  let text = raw.replace(/\r\n?/g, '\n')
  if (/<[a-z/][^>]*>/i.test(text)) {
    text = text
      .replace(/<\s*br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|li|tr|h\d)>/gi, '\n')
      .replace(/<[^>]+>/g, '')
  }
  text = text.replace(/&(#\d+|#x[0-9a-f]+|[a-z]+\d*);/gi, (all, code: string) => {
    const lower = code.toLowerCase()
    if (ENTITIES[lower]) return ENTITIES[lower]
    if (lower.startsWith('#x')) return String.fromCodePoint(parseInt(lower.slice(2), 16))
    if (lower.startsWith('#')) return String.fromCodePoint(Number(lower.slice(1)))
    return all
  })
  return text
    .split('\n')
    .map((l) => l.replace(/[ \t\u00a0]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function normalizeMessage(raw: unknown): Message | null {
  if (!raw || typeof raw !== 'object') return null
  const m = raw as Raw
  const date = str(m.createdDate ?? m.created_date)
  const sender = str(m.senderUsername ?? m.sender_username)
  const media = Array.isArray(m.messageMedia ?? m.message_media) ? ((m.messageMedia ?? m.message_media) as Raw[]) : []
  return {
    id: str(m.messageId ?? m.message_id) ?? `${sender ?? 'message'}-${date ?? ''}`,
    date: date ?? '',
    sender,
    recipient: str(m.recipientUsername ?? m.recipient_username),
    text: plainText(str(m.messageBody ?? m.message_body) ?? ''),
    read: bool(m.readStatus ?? m.read_status) ?? true,
    media: media
      .map((x) => ({ name: str(x.mediaName ?? x.media_name), type: str(x.mediaType ?? x.media_type), url: str(x.mediaUrl ?? x.media_url) ?? '' }))
      .filter((x) => x.url)
  }
}

function normalizeConversation(raw: Raw, messages: Message[] = []): Conversation {
  const latest = normalizeMessage(raw.latestMessage ?? raw.latest_message) ?? messages[messages.length - 1] ?? null
  const type = (str(raw.conversationType ?? raw.conversation_type) ?? 'FROM_MEMBERS').toUpperCase() === 'FROM_EBAY' ? 'FROM_EBAY' : 'FROM_MEMBERS'
  const status = str(raw.conversationStatus ?? raw.conversation_status)
  const refType = (str(raw.referenceType ?? raw.reference_type) ?? 'LISTING').toUpperCase()
  const refId = str(raw.referenceId ?? raw.reference_id)
  const fromSummary = Math.max(0, num(raw.unreadCount ?? raw.unread_count) ?? 0)
  const fromMessages = messages.filter((m) => !m.read).length
  let unreadCount = Math.max(fromSummary, fromMessages)
  if (unreadCount === 0 && status?.toUpperCase() === 'UNREAD') unreadCount = 1
  return {
    conversationId: str(raw.conversationId ?? raw.conversation_id) ?? '',
    type,
    title: str(raw.conversationTitle ?? raw.conversation_title),
    status,
    otherParty: str(raw.otherPartyUsername ?? raw.other_party_username),
    itemId: refType === 'LISTING' && refId && /^\d{6,20}$/.test(refId) ? refId : null,
    unreadCount,
    createdDate: str(raw.createdDate ?? raw.created_date),
    latest,
    lastDate: latest?.date || str(raw.modifiedDate ?? raw.modified_date) || str(raw.createdDate ?? raw.created_date)
  }
}

export interface ListOptions {
  status?: 'UNREAD' | 'READ' | 'ACTIVE' | 'ARCHIVE'
  type?: ConversationType
  /** Nombre maximal de conversations (pages de 50). */
  max?: number
}

/** Conversations du vendeur, les plus récentes d'abord. */
export async function listConversations(ctx: EbayContext, options: ListOptions = {}): Promise<Conversation[]> {
  const max = Math.max(1, Math.min(options.max ?? PAGE_MAX, 200))
  const out: Conversation[] = []
  for (let offset = 0; out.length < max; ) {
    const limit = Math.min(PAGE_MAX, max - out.length)
    const data = await restRequest<{ conversations?: Raw[]; total?: number }>(ctx, 'GET', `${BASE}/conversation`, {
      family: 'commerce.message',
      query: { conversation_type: options.type ?? 'FROM_MEMBERS', conversation_status: options.status, limit, offset }
    })
    const batch = (data?.conversations ?? []).map((c) => normalizeConversation(c)).filter((c) => c.conversationId)
    out.push(...batch)
    offset += batch.length
    if (batch.length < limit || (typeof data?.total === 'number' && offset >= data.total)) break
  }
  return out.sort((a, b) => Date.parse(b.lastDate ?? '') - Date.parse(a.lastDate ?? '') || 0)
}

/** Fil complet d'une conversation (jusqu'à `maxMessages`, les plus récents), dans l'ordre chronologique. */
export async function getConversation(
  ctx: EbayContext,
  conversationId: string,
  type: ConversationType = 'FROM_MEMBERS',
  maxMessages = 150
): Promise<ConversationThread> {
  const id = encodeURIComponent(conversationId)
  let first: (Raw & { messages?: Raw[]; total?: number }) | null = null
  const messages: Message[] = []
  for (let offset = 0; messages.length < maxMessages; ) {
    const data = await restRequest<Raw & { messages?: Raw[]; total?: number }>(ctx, 'GET', `${BASE}/conversation/${id}`, {
      family: 'commerce.message',
      query: { conversation_type: type, limit: PAGE_MAX, offset }
    })
    first ??= data
    const batch = (data?.messages ?? []).map(normalizeMessage).filter((m): m is Message => m !== null)
    messages.push(...batch)
    offset += batch.length
    if (batch.length < PAGE_MAX || (typeof data?.total === 'number' && offset >= data.total)) break
  }
  messages.sort((a, b) => (Date.parse(a.date) || 0) - (Date.parse(b.date) || 0))
  const kept = messages.slice(-maxMessages)
  const base = normalizeConversation(first ?? {}, kept)
  return {
    ...base,
    conversationId: base.conversationId || conversationId,
    type,
    latest: kept[kept.length - 1] ?? base.latest,
    lastDate: kept[kept.length - 1]?.date || base.lastDate,
    messages: kept,
    total: num(first?.total) ?? kept.length
  }
}

/** Réponse dans une conversation existante. */
export async function sendMessage(ctx: EbayContext, conversationId: string, text: string): Promise<{ messageId: string | null }> {
  const data = await restRequest<Raw>(ctx, 'POST', `${BASE}/send_message`, {
    family: 'commerce.message',
    body: { conversationId, messageText: text }
  })
  return { messageId: str(data?.messageId ?? data?.message_id) }
}

/** Marque la conversation comme lue (ou non lue). */
export async function markConversationRead(ctx: EbayContext, conversationId: string, type: ConversationType, read = true): Promise<void> {
  await restRequest(ctx, 'POST', `${BASE}/update_conversation`, {
    family: 'commerce.message',
    body: { conversationId, conversationType: type, read }
  })
}
