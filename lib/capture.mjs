/**
 * Same-origin identity & credential capture.
 *
 * Why this exists:
 *  - 710022004 is triggered primarily by mixing cookie origin (web vs desktop)
 *    with mismatched request identity (UA / Referer / query platform).
 *  - This module captures the browser's own cookie jar AND the exact request
 *    identity (User-Agent, Referer, sec-ch-ua, query) from the same live page,
 *    guaranteeing same-origin consistency by construction.
 *  - One-time signed parameters (msToken / a_bogus / web_tab_id) are stripped
 *    before persistence so they are never replayed.
 */
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { CdpClient, DEFAULT_CDP_PORT, DEFAULT_CHAT_URL, findBrowserExecutable, defaultBrowserProfileDir } from './relay.mjs'
import { createStateStore } from './store.mjs'
import { accountIdOf, sanitizeQuery, validateIdentity } from './identity.mjs'
import { cookieFactsFromCdp, mergeRotatedCookies } from './auth-renewal.mjs'
import { fetchQuota, quotaHasUsableEntitlement, UpstreamError } from './upstream.mjs'

export const LOGIN_VERIFY_TIMEOUT_MS = 30_000
export const LOGIN_VERIFY_RETRY_MS = 1_500
export const LOGIN_RESET_TIMEOUT_MS = 15_000
export const LOGIN_RESET_POLL_MS = 250
const LOGIN_RESET_ORIGINS = ['https://www.doubao.com', 'https://doubao.com']
const NON_AUTH_UPSTREAM_KINDS = new Set(['risk', 'challenge', 'rate-limit', 'invalid-param'])

/** A typed failure for a closed dedicated browser. No connection details are kept. */
export function browserSessionGoneError(cause) {
  const err = new Error('专用登录浏览器已关闭，无法完成登录态校验。本次登录未保存；请重新扫码并保持浏览器窗口打开，直到界面提示登录成功。')
  err.code = 'BROWSER_GONE'
  if (cause) err.cause = cause
  return err
}

/** Recognize a browser that vanished before or during CDP capture. */
export function isBrowserSessionGone(err) {
  if (err?.code === 'BROWSER_GONE') return true
  return /CDP connection closed|CDP socket error|无法连接 CDP WebSocket/i.test(String(err?.message || ''))
}

function loginCancelledError() {
  const err = new Error('登录已取消，本次登录未保存。')
  err.code = 'LOGIN_CANCELLED'
  return err
}

function loginValidationError(timeoutMs, failure) {
  const seconds = Math.max(1, Math.round(timeoutMs / 1000))
  const reason = failure === 'auth'
    ? '豆包仍判定登录已失效'
    : failure === 'rotation_conflict'
      ? '登录凭据在轮换期间出现身份冲突'
      : failure === 'capture'
        ? '未能从浏览器采集到完整登录身份'
        : '暂时无法完成额度探测'
  const err = new Error(`登录态校验未通过（${seconds} 秒）：${reason}。本次登录未保存；请重新扫码并保持浏览器窗口打开，直到界面提示登录成功。`)
  err.code = 'LOGIN_VALIDATION_FAILED'
  return err
}

function loginNoEntitlementError() {
  const err = new Error('该账号已登录，但上游没有返回任何可用订阅或额度窗口（剩余额度为 0）。本次登录未保存；请确认扫码登录的是有可用订阅或赠送额度的账号后重试。')
  err.code = 'LOGIN_NO_ENTITLEMENT'
  return err
}

function loginResetError(cause) {
  const err = new Error('无法清除专用登录浏览器中的已有豆包登录态，本次未进入扫码登录，也没有保存账号。请确认专用 Edge/Chrome 窗口可正常操作后重试。')
  err.code = 'LOGIN_RESET_FAILED'
  if (cause) err.cause = cause
  return err
}

/** Parse a `Cookie: a=1; b=2` header or raw cookie string into a plain object. */
export function parseCookieHeader(raw) {
  const out = {}
  if (typeof raw !== 'string') return out
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=')
    if (idx <= 0) continue
    const key = part.slice(0, idx).trim()
    const val = part.slice(idx + 1).trim()
    if (key && val) out[key] = val
  }
  return out
}

/** Convert CDP Network.getAllCookies entries into a simple name->value map. */
export function cookiesFromCdp(cookies) {
  const out = {}
  for (const c of Array.isArray(cookies) ? cookies : []) {
    if (!c || typeof c.name !== 'string' || !c.name) continue
    const domain = String(c.domain || '')
    if (domain && !domain.includes('doubao.com')) continue
    if (typeof c.value === 'string') out[c.name] = c.value
  }
  return out
}

/** Keep only the query keys that belong to same-origin identity. */
export function pickIdentityQuery(raw) {
  const keep = new Set([
    'aid', 'real_aid', 'device_id', 'tea_uuid', 'web_id', 'fp',
    'device_platform', 'doubao_device_platform', 'client_platform',
    'pc_version', 'doubao_pc_version', 'version_code', 'pkg_type',
    'runtime', 'runtime_version', 'samantha_web', 'web_platform',
    'language', 'region', 'sys_region', 'channel', 'tz_name', 'chromium_version',
  ])
  const cleaned = sanitizeQuery(raw)
  const out = {}
  for (const [k, v] of Object.entries(cleaned)) {
    if (keep.has(k)) out[k] = v
  }
  return out
}

/**
 * Build a stash of cookies + identity snapshot from one captured network request.
 * Pure function so it is easy to unit test without a live browser.
 */
export function buildAccountFromSnapshot({ cookies, requestUrl, requestHeaders = {}, source = 'web' }) {
  const url = new URL(requestUrl)
  const query = {}
  for (const [k, v] of url.searchParams.entries()) query[k] = v
  const headers = {}
  for (const [k, v] of Object.entries(requestHeaders)) headers[k.toLowerCase()] = String(v)
  const ua = headers['user-agent'] || ''
  const uaLower = ua.toLowerCase()
  const looksDesktop = /samanthadoubao/i.test(ua) || uaLower.includes('doubaowork') || uaLower.includes('doubao-work')
  const referer = headers['referer'] || headers[':referer'] || url.origin + '/chat/'
  const secChUa = headers['sec-ch-ua'] || ''
  const secChUaMobile = headers['sec-ch-ua-mobile'] || ''
  const secChUaPlatform = headers['sec-ch-ua-platform'] || ''
  const identity = {
    source: looksDesktop ? 'desktop' : (source === 'desktop' ? 'desktop' : 'web'),
    userAgent: ua,
    referer,
    origin: url.origin,
    secChUa,
    secChUaMobile,
    secChUaPlatform: secChUaPlatform || undefined,
    query: pickIdentityQuery(query),
  }
  // Clean undefined so JSON stays lossless.
  if (!identity.secChUaMobile) delete identity.secChUaMobile
  if (!identity.secChUa) delete identity.secChUa
  if (!identity.secChUaPlatform) delete identity.secChUaPlatform
  return { cookies, identity }
}

async function launchCaptureBrowser({ port, profileDir, browserExecutable }) {
  const { spawn } = await import('node:child_process')
  const proc = spawn(browserExecutable, [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    DEFAULT_CHAT_URL,
  ], { stdio: 'ignore' })
  proc.unref?.()
}

async function listTargets(port) {
  const res = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1500) })
  if (!res.ok) throw new Error(`CDP target list failed: HTTP ${res.status}`)
  return await res.json()
}

/**
 * Log the dedicated profile out before a deliberate QR login. Existing login
 * cookies and Doubao origin storage are removed through CDP, then the chat page
 * is reloaded and verified to have no auth session left. This never touches the
 * user's normal browser or saved plugin credentials.
 */
export async function resetLoginBrowserSession({
  port = DEFAULT_CDP_PORT,
  timeoutMs = LOGIN_RESET_TIMEOUT_MS,
  pollMs = LOGIN_RESET_POLL_MS,
  targetsImpl,
  openImpl,
  sleepImpl,
  now = Date.now,
  shouldStop,
} = {}) {
  const list = targetsImpl ?? (() => listTargets(port))
  const open = openImpl ?? ((url) => CdpClient.open(url))
  const sleep = sleepImpl ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
  const deadline = now() + Math.max(0, timeoutMs)
  let page

  while (!page?.webSocketDebuggerUrl) {
    if (typeof shouldStop === 'function' && shouldStop()) throw loginCancelledError()
    try {
      const targets = await list()
      page = (Array.isArray(targets) ? targets : []).find((t) => t.type === 'page' && String(t.url || '').includes('doubao.com'))
    } catch { /* browser still starting */ }
    if (page?.webSocketDebuggerUrl) break
    if (now() >= deadline) throw loginResetError()
    await sleep(Math.min(pollMs, Math.max(0, deadline - now())))
  }

  let cdp
  try { cdp = await open(page.webSocketDebuggerUrl) } catch (err) { throw loginResetError(err) }
  try {
    try {
      await cdp.call('Network.enable')
      await cdp.call('Page.enable')
    } catch (err) {
      throw loginResetError(err)
    }

    let clears = 0
    while (clears < 2) {
      if (typeof shouldStop === 'function' && shouldStop()) throw loginCancelledError()
      clears += 1
      try {
        await cdp.call('Network.clearBrowserCookies')
        for (const origin of LOGIN_RESET_ORIGINS) {
          await cdp.call('Storage.clearDataForOrigin', { origin, storageTypes: 'all' })
        }
        await cdp.call('Page.navigate', { url: DEFAULT_CHAT_URL })
      } catch (err) {
        throw loginResetError(err)
      }

      let stableEmptyPolls = 0
      while (true) {
        if (typeof shouldStop === 'function' && shouldStop()) throw loginCancelledError()
        let ready = false
        let cookies = null
        try {
          const state = await cdp.call('Runtime.evaluate', { expression: 'document.readyState', returnByValue: true })
          const all = await cdp.call('Network.getAllCookies')
          ready = state?.result?.value === 'complete'
          cookies = Array.isArray(all?.cookies) ? all.cookies : null
        } catch { /* navigation may still be replacing the execution context */ }

        if (cookies) {
          const jar = cookiesFromCdp(cookies)
          if (jar.sessionid || jar.sessionid_ss) {
            stableEmptyPolls = 0
            break
          }
          if (ready) {
            stableEmptyPolls += 1
            if (stableEmptyPolls >= 2) return { ok: true, port, clears }
          } else {
            stableEmptyPolls = 0
          }
        }

        if (now() >= deadline) throw loginResetError()
        await sleep(Math.min(pollMs, Math.max(0, deadline - now())))
      }
      if (now() >= deadline) throw loginResetError()
    }
    throw loginResetError()
  } finally {
    cdp.close()
  }
}

/**
 * Capture cookies + same-origin identity snapshot from a live Chromium session.
 *
 * If no debuggable browser is running on `port`, launches one with the plugin's
 * dedicated profile dir (user scans QR / completes login once). Then reloads the
 * page once (no inference request is sent) and reads the page's own request
 * identity from Network.requestWillBeSent.
 */
export async function captureFromBrowser({ port = DEFAULT_CDP_PORT, profileDir = defaultBrowserProfileDir(), browserExecutable = findBrowserExecutable(), timeoutMs = 25_000, launchIfMissing = true } = {}) {
  let targets = []
  try { targets = await listTargets(port) } catch { /* not running */ }
  let page = targets.find((t) => t.type === 'page' && String(t.url || '').includes('doubao.com'))
  if (!page) {
    if (!launchIfMissing) throw browserSessionGoneError()
    if (!existsSync(profileDir) || !browserExecutable) {
      throw new Error('找不到可用的浏览器实例或 Chrome/Edge 可执行文件。')
    }
    await launchCaptureBrowser({ port, profileDir, browserExecutable })
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline && !page) {
      await new Promise((r) => setTimeout(r, 400))
      try { targets = await listTargets(port) } catch { continue }
      page = targets.find((t) => t.type === 'page' && String(t.url || '').includes('doubao.com'))
    }
  }
  if (!page?.webSocketDebuggerUrl) throw new Error('浏览器 CDP 调试端口未就绪。')

  let cdp
  try { cdp = await CdpClient.open(page.webSocketDebuggerUrl) } catch (err) { throw browserSessionGoneError(err) }
  try {
    await cdp.call('Network.enable')
    await cdp.call('Page.enable')

    let captured = null
    const tryCapture = (params) => {
      const url = String(params?.request?.url || '')
      if (captured || !url.includes('www.doubao.com')) return
      if (!/[?&]aid=/.test(url)) return
      const requestHeaders = params?.request?.headers || {}
      if (!requestHeaders['user-agent'] && !requestHeaders['User-Agent']) return
      captured = { requestUrl: url, requestHeaders }
    }
    const offReq = cdp.on('Network.requestWillBeSent', tryCapture)
    const offResp = cdp.on('Network.responseReceived', (params) => tryCapture({ request: { url: params?.response?.url, headers: {} } }))

    // Reload once to observe the page's own request identity. No chat message is sent.
    await cdp.call('Page.reload', { ignoreCache: false })
    const deadline = Date.now() + timeoutMs
    while (!captured && Date.now() < deadline) await new Promise((r) => setTimeout(r, 150))
    if (!captured) {
      // Fallback: read values directly from the live page via Runtime.evaluate.
      try {
        const evalRes = await cdp.call('Runtime.evaluate', {
          expression: 'JSON.stringify({ ua: navigator.userAgent, href: location.href, cookie: document.cookie, scua: navigator.userAgentData?.brands ? navigator.userAgentData.brands.map(b => `"${b.brand}";v="${b.version}"`).join(", ") : "" })',
          returnByValue: true,
        })
        const val = evalRes?.result?.value
        if (typeof val === 'string') {
          const info = JSON.parse(val)
          if (info.ua) {
            captured = {
              requestUrl: 'https://www.doubao.com/chat/?aid=497858',
              requestHeaders: { 'User-Agent': info.ua, Referer: info.href || 'https://www.doubao.com/chat/', 'sec-ch-ua': info.scua || '' },
            }
          }
        }
      } catch { /* ignore fallback errors */ }
    }
    const off = () => { offReq(); offResp() }
    off()
    if (!captured) throw new Error('页面重载后未观察到带 aid 的请求，请确认已在浏览器中登录豆包。')

    const { cookies } = await cdp.call('Network.getAllCookies')
    const jar = cookiesFromCdp(cookies)
    if (!jar.sessionid && !jar.sessionid_ss) {
      throw new Error('浏览器中未找到豆包登录 Cookie（sessionid），请先在该浏览器中完成登录。')
    }
    const account = buildAccountFromSnapshot({
      cookies: jar,
      requestUrl: captured.requestUrl,
      requestHeaders: captured.requestHeaders,
      source: 'web',
    })
    account.auth = cookieFactsFromCdp(cookies, Date.now())
    return account
  } catch (err) {
    if (isBrowserSessionGone(err)) throw browserSessionGoneError(err)
    throw err
  } finally {
    cdp.close()
  }
}

/**
 * Capture a fresh browser snapshot and only return it after a read-only quota
 * probe accepts its login session. A QR login can rotate cookies moments after
 * sessionid first appears; retrying from the live browser lets those values land
 * before anything is persisted. Auth failures are never returned as candidates.
 */
export async function captureVerifiedAccount({
  port = DEFAULT_CDP_PORT,
  localSalt = '',
  timeoutMs = LOGIN_VERIFY_TIMEOUT_MS,
  retryMs = LOGIN_VERIFY_RETRY_MS,
  captureImpl,
  probeImpl,
  sleepImpl,
  now = Date.now,
  shouldStop,
} = {}) {
  const capture = captureImpl ?? (() => captureFromBrowser({ port, launchIfMissing: false }))
  const sleep = sleepImpl ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
  const deadline = now() + Math.max(0, timeoutMs)
  let attempts = 0
  let lastFailure = ''

  while (true) {
    if (typeof shouldStop === 'function' && shouldStop()) throw loginCancelledError()
    if (attempts > 0 && now() >= deadline) throw loginValidationError(timeoutMs, lastFailure)
    attempts += 1

    let account = null
    try {
      account = await capture()
    } catch (err) {
      if (isBrowserSessionGone(err)) throw browserSessionGoneError(err)
      if (err?.code === 'LOGIN_CANCELLED') throw err
      lastFailure = 'capture'
    }

    if (account) {
      let candidate = account
      let rotationConflict = false
      const remainingMs = Math.max(1, deadline - now())
      const signal = AbortSignal.timeout(remainingMs)
      const probe = probeImpl ?? ((acc, options) => fetchQuota(acc, { localSalt, ...options }))
      try {
        const quota = await probe(account, {
          localSalt,
          signal,
          onResponseCookies: async (updates) => {
            // A response may refresh renewable cookies; later responses must be
            // merged against the latest candidate, not the pre-probe snapshot.
            const sentCookies = candidate.cookies || {}
            const merged = mergeRotatedCookies(candidate, sentCookies, updates, now())
            if (merged.account) candidate = merged.account
            if (merged.conflict || merged.uidChanged) rotationConflict = true
          },
        })
        if (rotationConflict) {
          lastFailure = 'rotation_conflict'
        } else if (!quotaHasUsableEntitlement(quota)) {
          throw loginNoEntitlementError()
        } else {
          return { account: candidate, verification: 'quota', attempts }
        }
      } catch (err) {
        if (err?.code === 'LOGIN_NO_ENTITLEMENT') throw err
        if (isBrowserSessionGone(err)) throw browserSessionGoneError(err)
        if (err?.code === 'LOGIN_CANCELLED') throw err
        if (err instanceof UpstreamError) {
          if (err.kind === 'auth' || String(err.code) === '401' || String(err.code) === '710012001') {
            lastFailure = 'auth'
          } else if (NON_AUTH_UPSTREAM_KINDS.has(err.kind)) {
            // The upstream answered with a non-auth business code (risk,
            // throttling, challenge): the session was not rejected as expired.
            return { account: candidate, verification: `upstream-${err.kind}`, warning: err.message, attempts }
          } else {
            lastFailure = 'upstream'
          }
        } else {
          // Network failures / local timeouts are transient: retry within the
          // verification budget instead of persisting an unverified snapshot.
          lastFailure = 'network'
        }
      }
    }

    if (now() >= deadline) throw loginValidationError(timeoutMs, lastFailure)
    await sleep(Math.min(retryMs, deadline - now()))
  }
}

/**
 * Run the capture/verify/save tail of a browser-login job. This is the only
 * place that persists a login candidate, and only after verification succeeds.
 */
export async function completeBrowserLogin({
  job,
  store,
  port = DEFAULT_CDP_PORT,
  localSalt = '',
  timeoutMs,
  retryMs,
  verifyImpl = captureVerifiedAccount,
  saveImpl = saveCapturedAccount,
  onSaved = () => {},
} = {}) {
  if (!job || typeof job !== 'object') throw new TypeError('缺少浏览器登录任务。')
  job.status = 'capturing'
  job.error = ''
  try {
    const result = await verifyImpl({
      port,
      localSalt,
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
      ...(retryMs === undefined ? {} : { retryMs }),
      shouldStop: () => Boolean(job.cancelled),
    })
    if (job.cancelled) {
      job.status = 'idle'
      return { saved: false, cancelled: true }
    }
    if (!result?.account) throw new Error('登录态校验未返回凭据，本次登录未保存。')
    const saved = await saveImpl(result.account, { store })
    job.accountId = saved.accountId
    job.status = 'done'
    onSaved(saved.accountId, result.account)
    return { saved: true, accountId: saved.accountId, verification: result.verification, attempts: result.attempts }
  } catch (err) {
    if (job.cancelled) {
      job.status = 'idle'
      return { saved: false, cancelled: true }
    }
    job.status = 'error'
    job.error = err?.message ?? String(err)
    return { saved: false, error: job.error, code: err?.code || '' }
  }
}

/** Validate and persist a captured account into the plugin's private state file. */
export async function saveCapturedAccount(account, { store, activate = true } = {}) {
  const check = validateIdentity(account)
  if (!check.ok) throw new Error(check.reason)
  const targetStore = store ?? createStateStore()
  const id = accountIdOf(account)
  await targetStore.update((draft) => {
    draft.accounts = Array.isArray(draft.accounts) ? draft.accounts : []
    const idx = draft.accounts.findIndex((a) => accountIdOf(a) === id)
    const existing = idx >= 0 ? draft.accounts[idx] : null
    const next = account.auth || !existing?.auth ? account : { ...account, auth: existing.auth }
    if (idx >= 0) draft.accounts[idx] = next
    else draft.accounts.push(next)
    const activeId = draft.account ? (draft.account.cookies ? accountIdOf(draft.account) : draft.account.id) : ''
    if (activate || !draft.account || activeId === id) draft.account = next
    draft.pool = draft.pool && typeof draft.pool === 'object' ? draft.pool : { enabled: true, members: [] }
    draft.pool.members = Array.isArray(draft.pool.members) ? draft.pool.members : []
    if (!draft.pool.members.includes(id)) draft.pool.members.push(id)
    return draft
  })
  return { accountId: id, source: check.source, cookieKeys: Object.keys(account.cookies ?? {}) }
}

/**
 * Import a previously captured browser fingerprint JSON (same-origin web identity).
 * Used to adopt an existing logged-in browser identity without cancelling it.
 */
export function accountFromFingerprint(fingerprint) {
  if (!fingerprint || typeof fingerprint !== 'object') throw new Error('无效的指纹文件')
  const userAgent = String(fingerprint.userAgent || fingerprint['user-agent'] || '')
  const referer = String(fingerprint.referer || fingerprint['referer'] || 'https://www.doubao.com/chat/')
  const secChUa = fingerprint.secChUa || fingerprint['sec-ch-ua'] || ''
  const query = {}
  for (const [k, v] of Object.entries(fingerprint.query || {})) {
    if (typeof v === 'string' || typeof v === 'number') query[k] = String(v)
  }
  const identity = {
    source: /SamanthaDoubao/i.test(userAgent) ? 'desktop' : 'web',
    userAgent,
    referer,
    origin: 'https://www.doubao.com',
    query: pickIdentityQuery(query),
  }
  if (secChUa) identity.secChUa = secChUa
  if (fingerprint.secChUaMobile) identity.secChUaMobile = fingerprint.secChUaMobile
  if (fingerprint.secChUaPlatform) identity.secChUaPlatform = fingerprint.secChUaPlatform
  return { cookies: {}, identity, auth: { version: 1, origin: 'imported', observedAt: Date.now(), cookies: {} } }
}

/**
 * Decrypt a Windows DPAPI sealed base64/JSON credential blob using PowerShell.
 * File format is a JSON envelope or raw base64 payload; returns parsed object.
 */
export async function decryptDpapiCredential(filePath) {
  const { readFile } = await import('node:fs/promises')
  const { execFile } = await import('node:child_process')
  const { promisify } = await import('node:util')
  const run = promisify(execFile)
  const raw = await readFile(filePath)
  // Try JSON envelope with base64 ciphertext, or raw bytes sealed by DPAPI.
  let cipherText = ''
  let json = null
  try { json = JSON.parse(raw.toString('utf8')) } catch { /* raw binary */ }
  if (json && typeof json === 'object') {
    const b64 = json.dpapi || json.ciphertext || json.data || json.blob
    if (typeof b64 === 'string' && b64) cipherText = b64
    else if (typeof json.plain === 'string') return JSON.parse(json.plain)
  } else if (raw.length > 0) {
    // Try raw DPAPI bytes directly via PowerShell ProtectedData.Unprotect.
    cipherText = raw.toString('base64')
  }
  if (!cipherText) throw new Error('无法从 DPAPI 文件读取密文')
  const ps = [
    'Add-Type -AssemblyName System.Security;',
    '$b=[Convert]::FromBase64String($env:DBW_DPAPI_CIPHER);',
    '$p=[System.Security.Cryptography.ProtectedData]::Unprotect($b,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser);',
    '[System.Text.Encoding]::UTF8.GetString($p)',
  ].join(' ')
  const { stdout } = await run('powershell', ['-NoProfile', '-Command', ps], { env: { ...process.env, DBW_DPAPI_CIPHER: cipherText }, maxBuffer: 2 * 1024 * 1024 })
  return JSON.parse(stdout.trim())
}

/** Import same-origin account from a fingerprint file + decrypted cookie jar. */
export function accountFromFingerprintAndCookies(fingerprint, cookies) {
  const base = accountFromFingerprint(fingerprint)
  return { cookies: cookies && typeof cookies === 'object' ? cookies : {}, identity: base.identity, auth: base.auth }
}

/**
 * Open the dedicated Edge/Chrome profile to the Doubao login page so the user
 * can scan the QR code / log in manually. Resolves after the browser stops or
 * timeout (does not block forever).
 */
export async function openLoginBrowser({ port = DEFAULT_CDP_PORT, profileDir = defaultBrowserProfileDir(), browserExecutable = findBrowserExecutable(), waitMs = 180_000, fresh = false, resetTimeoutMs = LOGIN_RESET_TIMEOUT_MS } = {}) {
  if (!browserExecutable) throw new Error('找不到 Chrome 或 Edge。')
  const { spawn } = await import('node:child_process')
  const proc = spawn(browserExecutable, [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profileDir}`,
    '--no-first-run', '--no-default-browser-check', DEFAULT_CHAT_URL,
  ], { stdio: 'ignore' })
  proc.unref?.()
  if (fresh) await resetLoginBrowserSession({ port, timeoutMs: resetTimeoutMs })
  const deadline = Date.now() + waitMs
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 2000))
    try {
      const targets = await listTargets(port)
      const page = targets.find((t) => t.type === 'page' && String(t.url || '').includes('doubao.com'))
      if (page) {
        // Check whether sessionid cookie already exists after login.
        const cdp = await CdpClient.open(page.webSocketDebuggerUrl)
        try {
          await cdp.call('Network.enable')
          const { cookies } = await cdp.call('Network.getAllCookies')
          const jar = cookiesFromCdp(cookies)
          if (jar.sessionid || jar.sessionid_ss) return { loggedIn: true }
        } finally { cdp.close() }
      }
    } catch { /* wait */ }
  }
  return { loggedIn: false }
}

/**
 * Non-blocking launch of the dedicated browser profile to the Doubao page.
 * Unlike `openLoginBrowser`, this returns immediately so the host route can
 * report progress and let the settings UI poll for login completion.
 */
export async function startLoginBrowser({ port = DEFAULT_CDP_PORT, profileDir = defaultBrowserProfileDir(), browserExecutable = findBrowserExecutable() } = {}) {
  if (!browserExecutable) throw new Error('找不到 Chrome 或 Edge，无法启动登录浏览器。')
  const { spawn } = await import('node:child_process')
  const proc = spawn(browserExecutable, [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profileDir}`,
    '--no-first-run', '--no-default-browser-check', DEFAULT_CHAT_URL,
  ], { stdio: 'ignore' })
  proc.on?.('exit', () => {})
  proc.unref?.()
  return { port, profileDir, browserExecutable }
}

/**
 * Poll the dedicated browser until a Doubao login cookie appears or timeout.
 * Does not capture identity yet; caller runs `captureFromBrowser` afterwards.
 */
export async function waitForBrowserLogin({ port = DEFAULT_CDP_PORT, waitMs = 180_000, pollMs = 1500, shouldStop } = {}) {
  const deadline = Date.now() + waitMs
  while (Date.now() < deadline) {
    if (typeof shouldStop === 'function' && shouldStop()) return { loggedIn: false, cancelled: true }
    await new Promise((r) => setTimeout(r, pollMs))
    try {
      const targets = await listTargets(port)
      const page = targets.find((t) => t.type === 'page' && String(t.url || '').includes('doubao.com'))
      if (!page?.webSocketDebuggerUrl) continue
      const cdp = await CdpClient.open(page.webSocketDebuggerUrl)
      try {
        await cdp.call('Network.enable')
        const { cookies } = await cdp.call('Network.getAllCookies')
        const jar = cookiesFromCdp(cookies)
        if (jar.sessionid || jar.sessionid_ss) return { loggedIn: true }
      } finally {
        cdp.close()
      }
    } catch { /* browser still starting or page reloading */ }
  }
  return { loggedIn: false }
}

/**
 * Deliberate login journey: force the dedicated browser logged out, then wait
 * for the newly scanned session. Reset failure never falls through to waiting
 * or capturing an older account.
 */
export async function awaitFreshBrowserLogin({
  port = DEFAULT_CDP_PORT,
  waitMs = 180_000,
  pollMs = 1500,
  resetImpl = resetLoginBrowserSession,
  waitImpl = waitForBrowserLogin,
  shouldStop,
} = {}) {
  if (typeof shouldStop === 'function' && shouldStop()) return { loggedIn: false, cancelled: true }
  await resetImpl({ port, shouldStop })
  if (typeof shouldStop === 'function' && shouldStop()) return { loggedIn: false, cancelled: true }
  return await waitImpl({ port, waitMs, pollMs, shouldStop })
}

/**
 * Build a same-origin account from a pasted Cookie header plus optional
 * browser-like defaults. Throws clear errors when sessionid is missing.
 */
export function accountFromPastedCookie({ cookie, userAgent, referer, source = 'web', secChUa, secChUaMobile, secChUaPlatform } = {}) {
  const raw = String(cookie ?? '').trim()
  if (!raw) throw new Error('请先粘贴完整 Cookie（至少包含 sessionid）。')
  const cookies = parseCookieHeader(raw)
  if (!cookies.sessionid && !cookies.sessionid_ss) {
    throw new Error('Cookie 中缺少 sessionid 或 sessionid_ss，请从已登录豆包的页面复制完整 Cookie。')
  }
  const src = source === 'desktop' ? 'desktop' : 'web'
  const ua = String(userAgent || (src === 'desktop'
    ? 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.7727.149 Safari/537.36 SamanthaDoubaoWork/2.37.16'
    : 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36')).trim()
  const ref = String(referer || (src === 'desktop' ? 'chrome://doubao-chat/' : 'https://www.doubao.com/chat/')).trim()
  const identity = {
    source: src,
    userAgent: ua,
    referer: ref,
    origin: 'https://www.doubao.com',
    query: pickIdentityQuery({ aid: '497858' }),
  }
  if (secChUa) identity.secChUa = String(secChUa)
  if (secChUaMobile) identity.secChUaMobile = String(secChUaMobile)
  if (secChUaPlatform) identity.secChUaPlatform = String(secChUaPlatform)
  const account = { cookies, identity, auth: { version: 1, origin: 'cookie', observedAt: Date.now(), cookies: {} } }
  const check = validateIdentity(account)
  if (!check.ok) throw new Error(check.reason)
  return account
}

/**
 * Import the machine's existing Doubao browser fingerprint + DPAPI cookie jar.
 * Mirrors the CLI `--import-existing` flow.
 */
export async function importExistingAccount({ dshHome = process.env.DSH_HOME || join(homedir(), '.dsh'), store } = {}) {
  const fpPath = join(dshHome, 'doubao-browser-fingerprint.json')
  const dpapiPath = join(dshHome, 'doubao-credentials-browser.dpapi')
  if (!existsSync(fpPath)) throw new Error('找不到本机已有指纹文件：' + fpPath)
  if (!existsSync(dpapiPath)) throw new Error('找不到本机已有凭据文件：' + dpapiPath)
  const fingerprint = JSON.parse(readFileSync(fpPath, 'utf8'))
  const creds = await decryptDpapiCredential(dpapiPath)
  let cookies = creds?.cookies || creds?.cookieJar || creds?.jar || null
  if (!cookies && Array.isArray(creds?.pairs)) {
    cookies = {}
    for (const pair of creds.pairs) {
      if (Array.isArray(pair) && pair.length >= 2 && typeof pair[0] === 'string') cookies[pair[0]] = String(pair[1])
    }
  }
  if (!cookies && typeof creds?.header === 'string') cookies = parseCookieHeader(creds.header)
  if (!cookies || typeof cookies !== 'object') cookies = {}
  const account = accountFromFingerprintAndCookies(fingerprint, cookies)
  return await saveCapturedAccount(account, { store })
}
