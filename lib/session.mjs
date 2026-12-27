/**
 * Conversation continuity table keyed by sessionId (with first-user fallback).
 */
import { createHash } from 'node:crypto'

export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000
export const SESSION_MAX_ENTRIES = 256

function textOf(message) {
  const content = message?.content
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((b) => (b?.type === 'text' && typeof b.text === 'string' ? b.text : ''))
    .filter(Boolean)
    .join('\n')
    .trim()
}

export function threadKeyOf({ sessionId, messages } = {}) {
  if (typeof sessionId === 'string' && sessionId.trim()) {
    return createHash('sha256').update(`session\u0000${sessionId.trim()}`).digest('hex').slice(0, 32)
  }
  if (!Array.isArray(messages) || !messages.length) return undefined
  const opening = messages.find((m) => m?.role === 'user') ?? messages[0]
  const text = textOf(opening)
  if (!text) return undefined
  return createHash('sha256').update(`${opening?.role ?? 'user'}\u0000${text}`).digest('hex').slice(0, 32)
}

export function instructionsFingerprint({ system, tools }) {
  const toolPart = (tools ?? [])
    .map((t) => `${t?.name ?? ''}:${JSON.stringify(t?.parameters ?? {})}`)
    .join('\u0001')
  return createHash('sha256')
    .update(`${typeof system === 'string' ? system : ''}\u0002${toolPart}`)
    .digest('hex')
    .slice(0, 32)
}

function isFresh(entry, now) {
  return Number.isFinite(entry?.at)
    && now - entry.at <= SESSION_TTL_MS
    && typeof entry.conversationId === 'string'
    && entry.conversationId !== ''
}

export function sessionFor(state, key, now = Date.now()) {
  if (!key) return undefined
  const entry = state?.sessions?.[key]
  return isFresh(entry, now) ? entry : undefined
}

export function isContinuation(messages, entry, fingerprint) {
  if (!entry || !Array.isArray(messages)) return false
  if (messages.length <= entry.messageCount) return false
  if (entry.instructions && fingerprint && entry.instructions !== fingerprint) return false
  return true
}

export function continuationDelta(messages, entry) {
  if (!Array.isArray(messages) || !entry) return []
  const from = Math.min(Math.max(Number(entry.messageCount) || 0, 0), messages.length)
  return messages.slice(from)
}

export function rememberSession(sessions, key, { conversationId, messageCount, instructions, accountId, now = Date.now() }) {
  if (!key || !conversationId) return sessions
  const table = sessions && typeof sessions === 'object' ? { ...sessions } : {}
  table[key] = {
    conversationId,
    messageCount: Number(messageCount) || 0,
    instructions: instructions ?? '',
    accountId: typeof accountId === 'string' ? accountId : '',
    at: now,
  }
  const kept = Object.entries(table)
    .filter(([, e]) => isFresh(e, now))
    .sort((a, b) => (b[1].at || 0) - (a[1].at || 0))
    .slice(0, SESSION_MAX_ENTRIES)
  return Object.fromEntries(kept)
}

export function forgetSession(sessions, key) {
  if (!sessions || typeof sessions !== 'object' || !key) return sessions
  const next = { ...sessions }
  delete next[key]
  return next
}
