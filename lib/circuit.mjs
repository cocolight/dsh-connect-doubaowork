/**
 * Persistent risk-control circuit breaker (for 710022004).
 *
 * Key principle:
 *  - 710022004 is a device-level shark slider challenge, NOT a rate limit.
 *  - Retrying in place makes the flag stricter, so we open a persistent cooldown
 *    and mark subsequent skipped turns as `local: true`.
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

export const DEFAULT_RISK_COOLDOWN_MS = 60 * 60 * 1000

export function defaultCircuitPath() {
  return join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'doubaowork-risk-circuit.json')
}

export function createCircuitBreaker({ filePath = defaultCircuitPath(), cooldownMs = DEFAULT_RISK_COOLDOWN_MS } = {}) {
  const readCooldown = () => {
    const v = typeof cooldownMs === 'function' ? cooldownMs() : cooldownMs
    const n = Number(v)
    return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : DEFAULT_RISK_COOLDOWN_MS
  }

  async function readState() {
    try {
      const raw = await readFile(filePath, 'utf8')
      const parsed = JSON.parse(raw)
      return parsed && typeof parsed === 'object' ? parsed : {}
    } catch {
      return {}
    }
  }

  async function writeState(data) {
    await mkdir(dirname(filePath), { recursive: true })
    const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`
    await writeFile(tmp, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 })
    await rename(tmp, filePath)
  }

  async function status(accountId = 'default', now = Date.now()) {
    const state = await readState()
    const entry = state[accountId]
    if (!entry || !Number.isFinite(entry.until) || entry.until <= now) {
      return { open: false, until: 0, remainingMs: 0, reason: '' }
    }
    return {
      open: true,
      until: entry.until,
      remainingMs: entry.until - now,
      reason: String(entry.reason || '710022004'),
    }
  }

  async function trip(accountId = 'default', reason = '710022004', now = Date.now()) {
    const ms = readCooldown()
    if (ms <= 0) return { open: false, until: 0, remainingMs: 0, reason }
    const state = await readState()
    const until = now + ms
    state[accountId] = { until, reason, openedAt: now }
    await writeState(state)
    return { open: true, until, remainingMs: ms, reason }
  }

  async function resume(accountId = 'default') {
    const state = await readState()
    if (accountId === '*') {
      await writeState({})
      return
    }
    delete state[accountId]
    await writeState(state)
  }

  return { filePath, status, trip, resume }
}
