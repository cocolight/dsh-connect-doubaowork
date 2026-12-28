/**
 * TTL-cached read-only readings: quota, points, and model catalog.
 *
 * Design rule: stale-but-valid reading beats blank; failures keep previous
 * value and record the error reason instead of wiping UI.
 */
import { buildIdentityHeaders, buildIdentityQuery } from './identity.mjs'
import { fetchMetadata, fetchPoints, fetchQuota, parseChatPageModels } from './upstream.mjs'
import { parseSetCookieUpdates } from './auth-renewal.mjs'

const slots = new Map()
const TTL_MS = { quota: 90_000, points: 90_000, menu: 30 * 60_000 }
const ERROR_BACKOFF_MS = 60_000

function slotFor(kind, accountId) {
  const key = `${kind}:${accountId}`
  let entry = slots.get(key)
  if (!entry) { entry = { at: 0, value: undefined, error: '', errorAt: 0, pending: undefined, generation: 0, ttlMs: TTL_MS[kind] ?? 90_000 }; slots.set(key, entry) }
  return entry
}

function isFresh(entry, now = Date.now()) {
  return entry.at > 0 && now - entry.at < entry.ttlMs
}

async function load(kind, accountId, loader, force = false) {
  const entry = slotFor(kind, accountId)
  if (force) { entry.at = 0; entry.errorAt = 0 }
  if (isFresh(entry)) return entry.value
  if (!force && entry.errorAt && Date.now() - entry.errorAt < ERROR_BACKOFF_MS) return entry.value
  if (entry.pending) return entry.pending
  const generation = entry.generation
  const run = (async () => {
    try {
      const value = await loader()
      // An invalidate may happen while a read is in flight. Never publish that
      // older result back into the cleared slot (or over a newer read).
      if (entry.generation === generation) {
        entry.value = value
        entry.error = ''
        entry.errorAt = 0
        entry.at = Date.now()
      }
      return value
    } catch (error) {
      if (entry.generation === generation) {
        entry.error = error?.message ?? '未知错误'
        entry.errorAt = Date.now()
      }
      throw error
    } finally {
      if (entry.pending === run) entry.pending = undefined
    }
  })()
  entry.pending = run
  return run
}

export async function readQuota(account, accountId, opts = {}) {
  return load('quota', accountId, () => fetchQuota(account, opts), Boolean(opts.force))
}

export async function readPoints(account, accountId, opts = {}) {
  return load('points', accountId, () => fetchPoints(account, opts), Boolean(opts.force))
}

export async function readMenu(account, accountId, opts = {}) {
  return load('menu', accountId, async () => {
    const baseUrl = opts.baseUrl || 'https://www.doubao.com'
    const qs = buildIdentityQuery(account, opts.localSalt || '')
    const htmlUrl = `${baseUrl}/chat/${qs ? `?${qs}` : ''}`
    const headers = buildIdentityHeaders(account, { Accept: 'text/html,application/xhtml+xml' })
    const res = await (opts.fetchImpl || globalThis.fetch)(htmlUrl, { headers, signal: opts.signal })
    if (!res.ok) throw new Error(`读取模型目录页面失败：HTTP ${res.status}`)
    if (typeof opts.onResponseCookies === 'function') {
      try {
        const updates = parseSetCookieUpdates(res, Date.now())
        if (updates.length) await opts.onResponseCookies(updates)
      } catch { /* login maintenance must never break catalog reads */ }
    }
    const html = await res.text()
    const models = parseChatPageModels(html)
    if (!models) throw new Error('未能从对话页解析出模型目录（页面结构可能已变化，或账号登录态已失效）。')
    return models
  }, Boolean(opts.force))
}

export function readingSnapshot(accountId) {
  const out = {}
  for (const kind of ['quota', 'points', 'menu']) {
    const entry = slots.get(`${kind}:${accountId}`)
    if (entry) out[kind] = { value: entry.value ?? null, error: entry.error, at: entry.at, errorAt: entry.errorAt }
  }
  return out
}

export function invalidateReadings(accountId) {
  for (const [key, entry] of slots) {
    if (accountId && !key.endsWith(`:${accountId}`)) continue
    entry.generation += 1
    entry.at = 0; entry.value = undefined; entry.error = ''; entry.errorAt = 0; entry.pending = undefined
  }
}
