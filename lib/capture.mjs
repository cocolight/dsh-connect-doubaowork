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
import { existsSync } from 'node:fs'
import { CdpClient, DEFAULT_CDP_PORT, DEFAULT_CHAT_URL, findBrowserExecutable, defaultBrowserProfileDir } from './relay.mjs'
import { createStateStore } from './store.mjs'
import { accountIdOf, sanitizeQuery, validateIdentity } from './identity.mjs'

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
 * Capture cookies + same-origin identity snapshot from a live Chromium session.
 *
 * If no debuggable browser is running on `port`, launches one with the plugin's
 * dedicated profile dir (user scans QR / completes login once). Then reloads the
 * page once (no inference request is sent) and reads the page's own request
 * identity from Network.requestWillBeSent.
 */
export async function captureFromBrowser({ port = DEFAULT_CDP_PORT, profileDir = defaultBrowserProfileDir(), browserExecutable = findBrowserExecutable(), timeoutMs = 25_000 } = {}) {
  let targets = []
  try { targets = await listTargets(port) } catch { /* not running */ }
  let page = targets.find((t) => t.type === 'page' && String(t.url || '').includes('doubao.com'))
  if (!page) {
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

  const cdp = await CdpClient.open(page.webSocketDebuggerUrl)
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
    return account
  } finally {
    cdp.close()
  }
}

/** Validate and persist a captured account into the plugin's private state file. */
export async function saveCapturedAccount(account, { store } = {}) {
  const check = validateIdentity(account)
  if (!check.ok) throw new Error(check.reason)
  const targetStore = store ?? createStateStore()
  const id = accountIdOf(account)
  await targetStore.update((draft) => { draft.account = account; return draft })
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
  return { cookies: {}, identity }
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
  return { cookies: cookies && typeof cookies === 'object' ? cookies : {}, identity: base.identity }
}

/**
 * Open the dedicated Edge/Chrome profile to the Doubao login page so the user
 * can scan the QR code / log in manually. Resolves after the browser stops or
 * timeout (does not block forever).
 */
export async function openLoginBrowser({ port = DEFAULT_CDP_PORT, profileDir = defaultBrowserProfileDir(), browserExecutable = findBrowserExecutable(), waitMs = 180_000 } = {}) {
  if (!browserExecutable) throw new Error('找不到 Chrome 或 Edge。')
  const { spawn } = await import('node:child_process')
  const proc = spawn(browserExecutable, [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profileDir}`,
    '--no-first-run', '--no-default-browser-check', DEFAULT_CHAT_URL,
  ], { stdio: 'ignore' })
  proc.unref?.()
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
