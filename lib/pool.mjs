/**
 * Account pool with per-account device isolation and health tracking.
 *
 * Inspired by workbuddy's account-pool + device-profile isolation:
 *  - Each account has its own cookie jar, same-origin identity snapshot, and
 *    deterministically derived device identifiers (never shared across accounts).
 *  - Preferred account is the one that owns the conversation thread.
 *  - Account-specific failures (auth / risk / challenge / rate-limit) cool down
 *    that account and allow failover to the next healthy member for THAT turn.
 *  - Network/resource failures are NOT account-specific and do not burn the pool.
 */
import { accountIdOf, buildIdentityQuery, deriveDeviceId } from './identity.mjs'
import { isAuthError, isChallengeError, isRateLimitError, isRiskError } from './upstream.mjs'

export const COOLDOWN_MS = {
  auth: 12 * 60 * 60 * 1000,
  challenge: 30 * 60 * 1000,
  'rate-limit': 3 * 60 * 1000,
  risk: 6 * 60 * 60 * 1000,
}

/** Build per-account query string using that account's isolated device IDs. */
export function queryForAccount(account, localSalt) {
  const id = accountIdOf(account)
  const base = { ...(account.identity?.query || {}) }
  if (!base.device_id && localSalt) base.device_id = deriveDeviceId(localSalt, id, 'device')
  if (!base.tea_uuid && base.device_id) base.tea_uuid = base.device_id
  if (!base.web_id && localSalt) base.web_id = deriveDeviceId(localSalt, id, 'web')
  if (!base.fp && account.cookies?.s_v_web_id) base.fp = account.cookies.s_v_web_id
  return new URLSearchParams(Object.entries(base).sort()).toString()
}

export function isAccountSpecific(error) {
  return isAuthError(error) || isChallengeError(error) || isRateLimitError(error) || isRiskError(error)
}

/** List candidate accounts to try for one turn, preferred first. */
export function candidateAccounts(state, preferredId, isCooling = () => false) {
  const list = []
  if (Array.isArray(state.accounts) && state.accounts.length) {
    const members = state.pool?.members ?? state.accounts.map((a) => accountIdOf(a))
    const usable = state.accounts.filter((a) => !a.disabled && members.includes(accountIdOf(a)) && !isCooling(accountIdOf(a)))
    const pref = usable.find((a) => accountIdOf(a) === preferredId)
    if (pref) list.push(pref)
    for (const a of usable) if (a !== pref) list.push(a)
  } else if (state.account) {
    const id = accountIdOf(state.account)
    if (!isCooling(id)) list.push(state.account)
  }
  return list
}

const runtime = new Map()

function slotOf(accountId) {
  let slot = runtime.get(accountId)
  if (!slot) { slot = { cooldownUntil: 0, reason: '' }; runtime.set(accountId, slot) }
  return slot
}

export function cooldownOf(accountId) {
  const slot = slotOf(accountId)
  if (slot.cooldownUntil <= Date.now()) return undefined
  return { until: slot.cooldownUntil, reason: slot.reason }
}

export function markSuccess(accountId) {
  const slot = slotOf(accountId)
  slot.cooldownUntil = 0
  slot.reason = ''
}

export function markFailure(accountId, error) {
  if (!isAccountSpecific(error)) return
  const slot = slotOf(accountId)
  if (isAuthError(error)) { slot.cooldownUntil = Date.now() + COOLDOWN_MS.auth; slot.reason = '登录已失效'; return }
  if (isRiskError(error)) { slot.cooldownUntil = Date.now() + COOLDOWN_MS.risk; slot.reason = '风控 710022004'; return }
  if (isChallengeError(error)) { slot.cooldownUntil = Date.now() + COOLDOWN_MS.challenge; slot.reason = '要求人工验证'; return }
  if (isRateLimitError(error)) { slot.cooldownUntil = Date.now() + COOLDOWN_MS['rate-limit']; slot.reason = '上游限流'; return }
}

export function poolSnapshot(state, circuitStatuses = {}) {
  const accounts = state.accounts ?? (state.account ? [state.account] : [])
  return accounts.map((a) => {
    const id = accountIdOf(a)
    return {
      id: id.slice(0, 8),
      source: a.identity?.source ?? '',
      disabled: Boolean(a.disabled),
      cooldown: cooldownOf(id) ?? circuitStatuses[id] ?? null,
    }
  })
}

export function clearAllCooldowns() {
  runtime.clear()
}
