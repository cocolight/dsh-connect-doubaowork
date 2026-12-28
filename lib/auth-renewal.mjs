/**
 * Login-state lifecycle: cookie expiry facts, passive rotation and best-effort
 * proactive renewal. Values stay in the credential store; only non-secret
 * facts and health states leave this module.
 */
import { accountIdOf } from './identity.mjs'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
export const RENEW_LEAD_MIN_MS = 10 * MINUTE
export const RENEW_LEAD_MAX_MS = 24 * HOUR
export const RENEW_RETRY_BASE_MS = 15 * MINUTE
export const RENEW_RETRY_MAX_MS = 6 * HOUR
export const RENEW_MIN_SUCCESS_GAP_MS = 6 * HOUR

/** Only login cookies may be rotated. Device, tracking and one-time cookies stay untouched. */
export const RENEWABLE_AUTH_COOKIES = new Set([
  'sessionid', 'sessionid_ss', 'uid_tt', 'uid_tt_ss',
  'passport_csrf_token', 'passport_csrf_token_default',
])

/** Extract expiry facts from CDP cookies without retaining values. */
export function cookieFactsFromCdp(cookies, now = Date.now()) {
  const facts = {}
  for (const c of Array.isArray(cookies) ? cookies : []) {
    if (!c || typeof c.name !== 'string' || !RENEWABLE_AUTH_COOKIES.has(c.name)) continue
    const domain = String(c.domain || '')
    if (domain && !domain.includes('doubao.com')) continue
    const expires = Number(c.expires)
    const session = c.session === true || !Number.isFinite(expires) || expires <= 0
    facts[c.name] = {
      expiresAt: session ? null : Math.round(expires * 1000),
      session,
    }
  }
  return { version: 1, origin: 'browser', observedAt: now, cookies: facts }
}

/** Parse Set-Cookie headers into internal updates. The values never leave this module/store. */
export function parseSetCookieUpdates(response, now = Date.now()) {
  let headers = []
  try {
    if (typeof response?.headers?.getSetCookie === 'function') headers = response.headers.getSetCookie()
    else {
      const raw = response?.headers?.get?.('set-cookie') || ''
      if (raw) headers = [raw]
    }
  } catch { return [] }
  const updates = []
  for (const header of Array.isArray(headers) ? headers : []) {
    const parts = String(header || '').split(';')
    const first = parts.shift() || ''
    const eq = first.indexOf('=')
    if (eq <= 0) continue
    const name = first.slice(0, eq).trim()
    if (!RENEWABLE_AUTH_COOKIES.has(name)) continue
    const value = first.slice(eq + 1).trim()
    let expiresAt = null
    let maxAge
    let deleted = value === ''
    let sawExpiry = false
    for (const raw of parts) {
      const part = raw.trim()
      if (!part) continue
      const [k, ...rest] = part.split('=')
      const key = k.trim().toLowerCase()
      const val = rest.join('=').trim()
      if (key === 'max-age') {
        const seconds = Number(val)
        if (Number.isFinite(seconds)) {
          maxAge = seconds
          sawExpiry = true
          if (seconds <= 0) deleted = true
          else expiresAt = now + seconds * 1000
        }
      } else if (key === 'expires') {
        const ts = Date.parse(val)
        if (Number.isFinite(ts)) {
          sawExpiry = true
          if (ts <= now) deleted = true
          else if (maxAge === undefined) expiresAt = ts
        }
      }
    }
    updates.push({ name, value, expiresAt, session: !sawExpiry, deleted })
  }
  return updates
}

/** Normalize one account's earliest known auth-cookie expiry. */
export function expiryOf(account) {
  const facts = account?.auth?.cookies
  if (!facts || typeof facts !== 'object') return null
  let earliest = null
  for (const fact of Object.values(facts)) {
    const at = Number(fact?.expiresAt)
    if (!Number.isFinite(at) || at <= 0) continue
    if (earliest === null || at < earliest) earliest = at
  }
  return earliest
}

export function renewalDueAt(account) {
  const expiresAt = expiryOf(account)
  if (expiresAt === null) return null
  const observed = Number(account?.auth?.observedAt) || expiresAt
  const lifetime = Math.max(0, expiresAt - observed)
  const lead = Math.min(RENEW_LEAD_MAX_MS, Math.max(RENEW_LEAD_MIN_MS, lifetime * 0.2))
  return expiresAt - lead
}

/**
 * Merge server-rotated login cookies into an account snapshot.
 * Refuses to clobber a newer value written by a concurrent response.
 */
export function mergeRotatedCookies(account, sentCookies = {}, updates = [], now = Date.now()) {
  if (!account || !Array.isArray(updates) || !updates.length) return { changed: false }
  const current = account.cookies && typeof account.cookies === 'object' ? account.cookies : {}
  const nextCookies = { ...current }
  const auth = account.auth && typeof account.auth === 'object' ? account.auth : { version: 1, origin: 'unknown', observedAt: now, cookies: {} }
  const facts = { ...(auth.cookies || {}) }
  let changed = false
  let deletedAuth = false
  let conflict = false
  let uidChanged = false
  for (const update of updates) {
    if (!update || !RENEWABLE_AUTH_COOKIES.has(update.name)) continue
    const name = update.name
    const sent = sentCookies?.[name]
    const existing = current[name]
    if (update.deleted || update.value === '') {
      if (existing === undefined) continue
      if (existing !== sent) { conflict = true; continue }
      delete nextCookies[name]
      delete facts[name]
      changed = true
      if (name === 'sessionid' || name === 'sessionid_ss') deletedAuth = true
      continue
    }
    if (existing !== sent && update.value !== existing) { conflict = true; continue }
    if (update.value === existing) {
      // A duplicate rotation may still refresh expiry facts.
      if (Number.isFinite(update.expiresAt) && update.expiresAt !== facts[name]?.expiresAt) {
        facts[name] = { expiresAt: update.expiresAt, session: false }
        changed = true
      }
      continue
    }
    nextCookies[name] = update.value
    changed = true
    if ((name === 'uid_tt' || name === 'uid_tt_ss') && existing !== undefined && update.value !== existing) uidChanged = true
    const prev = facts[name] || {}
    facts[name] = {
      expiresAt: Number.isFinite(update.expiresAt) && update.expiresAt > 0 ? update.expiresAt : (prev.expiresAt ?? null),
      session: update.session === true && !prev.expiresAt,
    }
  }
  if (!changed) return { changed: false, conflict, deletedAuth, uidChanged }
  const nextAuth = { ...auth, version: 1, cookies: facts, observedAt: auth.observedAt || now, lastRotatedAt: now }
  if (deletedAuth) nextAuth.invalid = 'cookie_removed'
  else delete nextAuth.invalid
  const next = {
    ...account,
    cookies: nextCookies,
    auth: nextAuth,
  }
  if (uidChanged || accountIdOf(next) !== accountIdOf(account)) return { changed: false, conflict, deletedAuth, uidChanged: true }
  return { changed: true, account: next, conflict, deletedAuth, uidChanged: false }
}

export function createAuthLifecycle({ store, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout, browserRenewer, isBusy = () => false, onStateChange } = {}) {
  const runtime = new Map()
  let disposed = false
  let timer
  let checking
  let generation = 0
  let scheduleSeq = 0

  function slotOf(id) {
    let slot = runtime.get(id)
    if (!slot) {
      slot = {
        state: '', reasonCode: '', lastVerifiedAt: 0, lastCheckedAt: 0, lastRenewedAt: 0,
        nextAttemptAt: 0, attempts: 0, lastErrorAt: 0, priorState: '',
      }
      runtime.set(id, slot)
    }
    return slot
  }

  const browserCapable = (account) => Boolean(browserRenewer) && account?.identity?.source === 'web' && account?.auth?.origin === 'browser'

  function derivedState(account) {
    const id = accountIdOf(account)
    const slot = runtime.get(id)
    if (slot?.state === 'renewing') return { state: 'renewing', reasonCode: '' }
    if (slot?.state === 'rejected') return { state: 'rejected', reasonCode: slot.reasonCode }
    if (slot?.state === 'expired') return { state: 'expired', reasonCode: slot.reasonCode }
    if (account?.auth?.invalid === 'cookie_removed') return { state: 'expired', reasonCode: 'cookie_removed' }
    const expiry = expiryOf(account)
    if (expiry !== null && expiry <= now()) return { state: 'expired', reasonCode: 'cookie_expiry' }
    if (slot?.state) return { state: slot.state, reasonCode: slot.reasonCode }
    return { state: 'unknown', reasonCode: '' }
  }

  function describe(account) {
    if (!account) return null
    const id = accountIdOf(account)
    const slot = runtime.get(id)
    const derived = derivedState(account)
    return {
      state: derived.state,
      reasonCode: derived.reasonCode,
      expiresAt: expiryOf(account),
      proactive: browserCapable(account),
      browserBacked: account?.auth?.origin === 'browser',
      lastVerifiedAt: slot?.lastVerifiedAt || 0,
      lastCheckedAt: slot?.lastCheckedAt || 0,
      lastRenewedAt: slot?.lastRenewedAt || Number(account?.auth?.lastRotatedAt) || 0,
      nextAttemptAt: slot?.nextAttemptAt || 0,
    }
  }

  function isRoutable(account) {
    if (!account) return false
    const derived = derivedState(account)
    return derived.state !== 'rejected' && derived.state !== 'expired'
  }

  function notify() {
    try { onStateChange?.() } catch { /* observers must never break auth maintenance */ }
  }

  function arm(delayMs) {
    if (disposed) return
    const token = ++generation
    if (timer !== undefined) { try { clearTimer(timer) } catch { /* ignore */ } timer = undefined }
    const ms = Math.max(1000, Math.min(24 * HOUR, Math.ceil(Number(delayMs) || 0)))
    timer = setTimer(async () => {
      timer = undefined
      if (disposed || token !== generation) return
      try { await checkNow() } catch { /* lifecycle errors must not reach requests */ }
      if (!disposed && token === generation) schedule()
    }, ms)
    timer?.unref?.()
  }

  function schedule() {
    if (disposed || !browserRenewer) return
    const seq = ++scheduleSeq
    const promise = store.read().then((state) => {
      if (disposed || seq !== scheduleSeq) return
      const accounts = state.accounts ?? (state.account ? [state.account] : [])
      let earliest = Infinity
      const at = now()
      for (const account of accounts) {
        if (!browserCapable(account)) continue
        const id = accountIdOf(account)
        const slot = runtime.get(id)
        if (slot?.state === 'renewing') continue
        const due = renewalDueAt(account)
        const rejected = derivedState(account).state === 'rejected' || derivedState(account).state === 'expired'
        if (due === null && !rejected) continue
        let target = due === null ? at : due
        if (slot?.nextAttemptAt && slot.nextAttemptAt > target) target = slot.nextAttemptAt
        if (target < at) target = at
        if (target < earliest) earliest = target
      }
      if (!Number.isFinite(earliest)) return
      arm(earliest === at ? 0 : earliest - at)
    }).catch(() => {})
    return promise
  }

  function recordFailure(id, priorState, reasonCode, retry = true) {
    const slot = slotOf(id)
    slot.state = priorState === 'rejected' || priorState === 'expired' ? priorState : (priorState && priorState !== 'renewing' ? priorState : 'unknown')
    slot.reasonCode = reasonCode
    slot.lastCheckedAt = now()
    slot.lastErrorAt = now()
    if (retry) {
      slot.attempts += 1
      const backoff = Math.min(RENEW_RETRY_MAX_MS, RENEW_RETRY_BASE_MS * 2 ** Math.max(0, slot.attempts - 1))
      slot.nextAttemptAt = now() + backoff
    }
  }

  async function renew(account, priorState) {
    const id = accountIdOf(account)
    const slot = slotOf(id)
    slot.state = 'renewing'
    slot.reasonCode = ''
    notify()
    try {
      const result = await browserRenewer({ account, accountId: id, isBusy })
      slot.lastCheckedAt = now()
      if (result?.status === 'renewed' && result.account) {
        if (accountIdOf(result.account) !== id) { recordFailure(id, priorState, 'browser_account_mismatch'); return }
        let saved = false
        await store.update((draft) => {
          const list = Array.isArray(draft.accounts) ? draft.accounts : []
          const index = list.findIndex((a) => accountIdOf(a) === id)
          if (index < 0) return draft
          list[index] = { ...list[index], cookies: result.account.cookies, identity: result.account.identity, auth: result.account.auth }
          draft.accounts = list
          if (draft.account && accountIdOf(draft.account) === id) draft.account = list[index]
          saved = true
          return draft
        })
        if (!saved) { slot.state = ''; return }
        slot.state = 'valid'; slot.reasonCode = ''; slot.attempts = 0; slot.nextAttemptAt = 0
        slot.lastVerifiedAt = now(); slot.lastRenewedAt = now(); slot.lastErrorAt = 0
        notify(); return
      }
      if (result?.status === 'mismatch') { recordFailure(id, priorState, 'browser_account_mismatch'); return }
      if (result?.status === 'logged-out') { recordFailure(id, priorState, 'browser_logged_out'); return }
      recordFailure(id, priorState, result?.reasonCode || 'browser_unavailable')
    } catch {
      recordFailure(id, priorState, 'browser_unavailable')
    }
  }

  async function checkNow() {
    if (disposed) return
    if (!browserRenewer) return
    if (checking) return checking
    checking = (async () => {
      const state = await store.read()
      const accounts = state.accounts ?? (state.account ? [state.account] : [])
      const at = now()
      for (const account of accounts) {
        if (disposed) return
        if (!browserCapable(account)) continue
        const id = accountIdOf(account)
        const da = derivedState(account)
        const due = renewalDueAt(account)
        const elapsed = da.state === 'rejected' || da.state === 'expired' ? true : due !== null && due <= at
        if (!elapsed) continue
        const slot = slotOf(id)
        if (slot.state === 'renewing') continue
        if (slot.nextAttemptAt && slot.nextAttemptAt > at) continue
        if (slot.lastRenewedAt && at - slot.lastRenewedAt < RENEW_MIN_SUCCESS_GAP_MS) continue
        if (isBusy(id)) { slot.nextAttemptAt = at + 5 * MINUTE; continue }
        const priorState = da.state === 'renewing' ? 'unknown' : da.state
        await renew(account, priorState)
        notify()
      }
    })().finally(() => { checking = undefined })
    return checking
  }

  function applyResponseCookies(accountId, sentCookies, updates) {
    if (!Array.isArray(updates) || !updates.length) return Promise.resolve({ changed: false })
    let outcome = { changed: false }
    const run = store.update((draft) => {
      const list = Array.isArray(draft.accounts) ? draft.accounts : []
      const index = list.findIndex((a) => accountIdOf(a) === accountId)
      if (index < 0) return draft
      const merged = mergeRotatedCookies(list[index], sentCookies, updates, now())
      outcome = merged
      if (!merged.changed) return draft
      list[index] = merged.account
      draft.accounts = list
      if (draft.account && accountIdOf(draft.account) === accountId) draft.account = merged.account
      return draft
    }).then(() => {
      const slot = slotOf(accountId)
      const stamp = now()
      slot.lastCheckedAt = stamp
      if (outcome.uidChanged) { slot.state = 'rejected'; slot.reasonCode = 'identity_changed'; slot.lastErrorAt = stamp }
      else if (outcome.deletedAuth) { slot.state = 'expired'; slot.reasonCode = 'cookie_removed'; slot.lastErrorAt = stamp }
      else if (outcome.conflict) { slot.state = 'unknown'; slot.reasonCode = 'rotation_conflict'; slot.lastErrorAt = stamp }
      else if (outcome.changed) {
        slot.state = 'valid'; slot.reasonCode = ''; slot.attempts = 0; slot.nextAttemptAt = 0
        slot.lastRenewedAt = stamp; slot.lastVerifiedAt = stamp; slot.lastErrorAt = 0
      }
      if (outcome.changed || outcome.conflict || outcome.deletedAuth || outcome.uidChanged) notify()
      schedule()
      return outcome
    }).catch(() => ({ changed: false }))
    return run
  }

  function noteSuccess(accountId) {
    if (disposed) return
    const slot = slotOf(accountId)
    slot.state = 'valid'; slot.reasonCode = ''; slot.lastVerifiedAt = now(); slot.lastErrorAt = 0
    slot.attempts = 0; slot.nextAttemptAt = 0
    notify()
  }

  function noteAuthFailure(accountId) {
    const slot = slotOf(accountId)
    slot.state = 'rejected'; slot.reasonCode = 'auth'; slot.lastCheckedAt = now(); slot.lastErrorAt = now()
    notify(); schedule()
  }

  function noteAccountSaved(accountId, account) {
    const slot = slotOf(accountId)
    slot.state = 'valid'; slot.reasonCode = ''; slot.lastVerifiedAt = now(); slot.lastCheckedAt = now(); slot.lastErrorAt = 0
    slot.attempts = 0; slot.nextAttemptAt = 0
    if (account) slot.lastRenewedAt = Number(account.auth?.lastRotatedAt) || slot.lastRenewedAt || 0
    notify(); schedule()
  }

  function forget(accountId) { runtime.delete(accountId); schedule() }
  function dispose() { disposed = true; generation += 1; if (timer !== undefined) { try { clearTimer(timer) } catch { /* ignore */ } timer = undefined } }

  return {
    describe, isRoutable, applyResponseCookies, noteSuccess, noteAuthFailure,
    noteAccountSaved, forget, checkNow, schedule, dispose,
    get busy() { return Boolean(checking) },
  }
}
