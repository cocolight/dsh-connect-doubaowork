/**
 * Same-origin identity binding & per-account derived device IDs.
 *
 * Design rule:
 *  - Cookie source (`web` or `desktop`) must match User-Agent, Referer, and query platform.
 *  - Never hardcode shared global device_id / tea_uuid / web_id / fp constants.
 *  - Derive stable per-account identifiers from sha256(namespace + localSalt + purpose + uid).
 */
import { createHash, randomBytes } from 'node:crypto'

const NAMESPACE = 'dsh-connect-doubaowork:v1'
const ONE_TIME_QUERY_KEYS = new Set(['msToken', 'a_bogus', 'X-Bogus', 'web_tab_id', '_signature'])

/** Generate a random local salt persisted once in the user's private state. */
export function createLocalSalt() {
  return randomBytes(16).toString('hex')
}

/** Stable numeric-like device id derived per account without sharing global constants. */
export function deriveDeviceId(localSalt, accountKey, purpose = 'device') {
  const hash = createHash('sha256')
    .update(`${NAMESPACE}\u0000${String(localSalt || '')}\u0000${purpose}\u0000${String(accountKey || '')}`)
    .digest()
  // Build an 18-digit positive decimal id matching Doubao's numeric id shape.
  const num = hash.readBigUInt64BE(0) % 900_000_000_000_000_000n + 100_000_000_000_000_000n
  return num.toString()
}

/** Stable account id from upstream uid (fallback to session hash). */
export function accountIdOf(account) {
  const uid = String(account?.cookies?.uid_tt || account?.cookies?.uid_tt_ss || '')
  const seed = uid
    ? `uid:${uid}`
    : `session:${account?.cookies?.sessionid || account?.cookies?.sessionid_ss || account?.id || ''}`
  return createHash('sha256').update(seed).digest('hex').slice(0, 16)
}

/** Strip one-time signed parameters so they are never persisted or replayed. */
export function sanitizeQuery(query) {
  const out = {}
  if (!query || typeof query !== 'object') return out
  for (const [k, v] of Object.entries(query)) {
    if (ONE_TIME_QUERY_KEYS.has(k)) continue
    if (v === undefined || v === null || v === '') continue
    out[k] = String(v)
  }
  return out
}

/**
 * Validate that an account's identity snapshot matches its cookie origin.
 * Returns `{ ok: true }` or `{ ok: false, reason }`.
 */
export function validateIdentity(account) {
  const snap = account?.identity
  if (!snap || typeof snap !== 'object') {
    return { ok: false, reason: '缺少同源身份快照（identity），请先从登录客户端或浏览器抓取。' }
  }
  const source = snap.source === 'desktop' ? 'desktop' : snap.source === 'web' ? 'web' : ''
  if (!source) {
    return { ok: false, reason: 'identity.source 必须是 web 或 desktop。' }
  }
  const ua = String(snap.userAgent || '')
  const referer = String(snap.referer || '')
  if (!ua || !referer) {
    return { ok: false, reason: 'identity 缺少 userAgent 或 referer。' }
  }
  // Catch the exact web-cookie + desktop-header mismatch that triggers 710022004.
  const uaLooksDesktop = /SamanthaDoubao/i.test(ua)
  const refLooksDesktop = /^chrome:\/\/doubao/i.test(referer)
  const queryPlatform = String(snap.query?.client_platform || snap.query?.doubao_device_platform || '').toLowerCase()
  if (source === 'web' && (uaLooksDesktop || refLooksDesktop || queryPlatform === 'pc_client' || queryPlatform === 'desktop')) {
    return { ok: false, reason: '检测到身份错配：web 登录态混用了桌面端 UA/Referer/platform（易触发 710022004）。' }
  }
  if (source === 'desktop' && !uaLooksDesktop && !refLooksDesktop) {
    return { ok: false, reason: '检测到身份错配：desktop 登录态缺少对应的桌面端 UA 或 Referer。' }
  }
  return { ok: true, source }
}

/**
 * Build outbound headers strictly from the bound identity snapshot.
 * Deliberately omits unofficial UA suffixes and unnecessary desktop-only headers.
 */
export function buildIdentityHeaders(account, extra = {}) {
  const check = validateIdentity(account)
  if (!check.ok) {
    const error = new Error(check.reason)
    error.code = 'IDENTITY_MISMATCH'
    error.local = true
    throw error
  }
  const snap = account.identity
  const cookie = Object.entries(account.cookies ?? {})
    .filter(([, v]) => typeof v === 'string' && v && !/[^\x20-\x7e]/.test(v))
    .map(([k, v]) => `${k}=${v}`)
    .join('; ')
  const csrf = account.cookies?.passport_csrf_token || account.cookies?.passport_csrf_token_default || ''
  const headers = {
    'User-Agent': snap.userAgent,
    Origin: snap.origin || 'https://www.doubao.com',
    Referer: snap.referer,
    cookie,
    ...extra,
  }
  if (snap.secChUa) headers['sec-ch-ua'] = snap.secChUa
  if (snap.secChUaMobile) headers['sec-ch-ua-mobile'] = snap.secChUaMobile
  if (snap.secChUaPlatform) headers['sec-ch-ua-platform'] = snap.secChUaPlatform
  if (csrf) headers['x-tt-passport-csrf-token'] = csrf
  return headers
}

/**
 * Build query string from the account's sanitized identity snapshot.
 * Missing device identifiers are derived deterministically per account.
 */
export function buildIdentityQuery(account, localSalt = '') {
  const base = sanitizeQuery(account?.identity?.query)
  const id = accountIdOf(account)
  if (!base.device_id && localSalt) base.device_id = deriveDeviceId(localSalt, id, 'device')
  if (!base.tea_uuid && base.device_id) base.tea_uuid = base.device_id
  if (!base.web_id && localSalt) base.web_id = deriveDeviceId(localSalt, id, 'web')
  if (!base.fp && account?.cookies?.s_v_web_id) base.fp = account.cookies.s_v_web_id
  return new URLSearchParams(Object.entries(base).sort()).toString()
}
