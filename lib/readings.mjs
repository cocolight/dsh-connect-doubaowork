/**
 * TTL-cached read-only readings: quota, points, and model catalog.
 *
 * Design rule: stale-but-valid reading beats blank; failures keep previous
 * value and record the error reason instead of wiping UI.
 */
import { fetchMetadata, fetchPoints, fetchQuota } from './upstream.mjs'

const slots = new Map()
const TTL_MS = { quota: 90_000, points: 90_000, menu: 30 * 60_000 }

function slotFor(kind, accountId) {
  const key = `${kind}:${accountId}`
  let entry = slots.get(key)
  if (!entry) { entry = { at: 0, value: undefined, error: '', pending: undefined, ttlMs: TTL_MS[kind] ?? 90_000 }; slots.set(key, entry) }
  return entry
}

function isFresh(entry, now = Date.now()) {
  return entry.at > 0 && now - entry.at < entry.ttlMs
}

async function load(kind, accountId, loader, force = false) {
  const entry = slotFor(kind, accountId)
  if (force) entry.at = 0
  if (isFresh(entry)) return entry.value
  if (entry.pending) return entry.pending
  const run = (async () => {
    try {
      const value = await loader()
      entry.value = value
      entry.error = ''
      entry.at = Date.now()
      return value
    } catch (error) {
      entry.error = error?.message ?? '未知错误'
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
    const htmlUrl = `${opts.baseUrl || 'https://www.doubao.com'}/chat/`
    const res = await (opts.fetchImpl || globalThis.fetch)(htmlUrl, { headers: { 'User-Agent': account.identity?.userAgent || '', Referer: account.identity?.referer || htmlUrl } })
    const html = await res.text()
    const { parseChatPageModels } = await import('./upstream.mjs')
    return parseChatPageModels(html) ?? []
  }, Boolean(opts.force))
}

export function readingSnapshot(accountId) {
  const out = {}
  for (const kind of ['quota', 'points', 'menu']) {
    const entry = slots.get(`${kind}:${accountId}`)
    if (entry) out[kind] = { value: entry.value ?? null, error: entry.error, at: entry.at }
  }
  return out
}

export function invalidateReadings(accountId) {
  for (const [key, entry] of slots) {
    if (accountId && !key.endsWith(`:${accountId}`)) continue
    entry.at = 0; entry.value = undefined; entry.error = ''; entry.pending = undefined
  }
}
