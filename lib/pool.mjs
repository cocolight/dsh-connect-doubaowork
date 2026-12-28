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

export function activeAccountIdOf(state) {
  if (state.account) return accountIdOf(state.account)
  const first = Array.isArray(state.accounts) ? state.accounts[0] : undefined
  return first ? accountIdOf(first) : ''
}

/** Accounts that belong to the pool and are not administratively disabled. */
function eligibleMembers(state) {
  if (!Array.isArray(state.accounts) || !state.accounts.length) return state.account ? [state.account] : []
  const members = Array.isArray(state.pool?.members) ? state.pool.members : state.accounts.map((a) => accountIdOf(a))
  return state.accounts.filter((a) => !a.disabled && members.includes(accountIdOf(a)))
}

/**
 * Ordered routing candidates for one turn.
 *
 * Tier order: thread owner -> user's default account -> remaining pool members.
 * When automatic switching is disabled only the primary (thread owner, or the
 * default account for a new thread) is eligible; no standby is borrowed.
 */
export function selectCandidates(state, { threadAccountId, activeAccountId, isUnavailable = () => false } = {}) {
  const poolDisabled = state.pool?.enabled === false
  const candidates = eligibleMembers(state).filter((a) => !isUnavailable(accountIdOf(a)))
  const ordered = []
  const take = (id) => {
    if (!id) return
    const found = candidates.find((a) => accountIdOf(a) === id)
    if (found && !ordered.includes(found)) ordered.push(found)
  }
  take(threadAccountId)
  if (poolDisabled) {
    if (!threadAccountId) take(activeAccountId)
    return ordered.slice(0, 1)
  }
  take(activeAccountId)
  for (const a of candidates) if (!ordered.includes(a)) ordered.push(a)
  return ordered
}

/** List candidate accounts to try for one turn, preferred first (compatibility wrapper). */
export function candidateAccounts(state, preferredId, isCooling = () => false) {
  return selectCandidates(state, {
    threadAccountId: preferredId,
    activeAccountId: activeAccountIdOf(state),
    isUnavailable: isCooling,
  })
}

const runtime = new Map()

function slotOf(accountId) {
  let slot = runtime.get(accountId)
  if (!slot) { slot = { cooldownUntil: 0, reason: '', kind: '' }; runtime.set(accountId, slot) }
  return slot
}

export function cooldownOf(accountId) {
  const slot = slotOf(accountId)
  if (slot.cooldownUntil <= Date.now()) return undefined
  return { until: slot.cooldownUntil, reason: slot.reason, kind: slot.kind || 'cooldown' }
}

export function markSuccess(accountId) {
  const slot = slotOf(accountId)
  slot.cooldownUntil = 0
  slot.reason = ''
  slot.kind = ''
}

export function markFailure(accountId, error) {
  if (!isAccountSpecific(error)) return
  const slot = slotOf(accountId)
  // Authentication failures are sticky and owned by the login lifecycle, not
  // a timed cooldown: retrying after twelve hours with the same dead cookie is
  // never useful.
  if (isAuthError(error)) return
  if (isRiskError(error)) { slot.cooldownUntil = Date.now() + COOLDOWN_MS.risk; slot.reason = '风控 710022004'; slot.kind = 'risk'; return }
  if (isChallengeError(error)) { slot.cooldownUntil = Date.now() + COOLDOWN_MS.challenge; slot.reason = '要求人工验证'; slot.kind = 'challenge'; return }
  if (isRateLimitError(error)) { slot.cooldownUntil = Date.now() + COOLDOWN_MS['rate-limit']; slot.reason = '上游限流'; slot.kind = 'rate-limit'; return }
}

export function poolSnapshot(state, circuitStatuses = {}) {
  const accounts = state.accounts ?? (state.account ? [state.account] : [])
  return accounts.map((a) => {
    const id = accountIdOf(a)
    return {
      id,
      source: a.identity?.source ?? '',
      disabled: Boolean(a.disabled),
      cooldown: cooldownOf(id) ?? (circuitStatuses[id]?.open ? circuitStatuses[id] : null),
    }
  })
}

export function clearCooldown(accountId) {
  const slot = runtime.get(accountId)
  if (slot) { slot.cooldownUntil = 0; slot.reason = ''; slot.kind = '' }
}

export function clearAllCooldowns() {
  runtime.clear()
}
