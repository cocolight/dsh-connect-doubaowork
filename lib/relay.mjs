/**
 * Browser CDP relay fallback (稳轨).
 *
 * When the direct fast path encounters `710022004` (shark slider verification),
 * this module submits the prompt through the official Doubao web page via Chrome
 * DevTools Protocol so the browser itself signs and sends the request with a
 * real TLS / HTTP2 / a_bogus fingerprint.
 *
 * Design notes:
 *  - Serialized queue: one official page never submits two turns at once.
 *  - Reuses a persistent dedicated browser profile under ~/.dsh/ so user
 *    cookies and DyCache stay warm (faster subsequent turns).
 *  - Streams SSE chunks from CDP `Fetch.takeResponseBodyAsStream` + `IO.read`
 *    into a synthetic Response that `readSse` parses identically to direct mode.
 *  - Normalizes mid-stream `Network.loadingFailed` into a `terminated` error so
 *    it flows through the same retryable TRANSPORT path.
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { appendFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { classify, messageFor, readSse, UpstreamError, DEFAULT_IDLE_TIMEOUT_MS } from './upstream.mjs'
import { accountIdOf } from './identity.mjs'

export const DEFAULT_CDP_PORT = 9333
export const DEFAULT_CHAT_URL = 'https://www.doubao.com/chat/'
export const DEFAULT_RELAY_TIMEOUT_MS = 120_000

export function defaultBrowserProfileDir() {
  return join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'doubaowork-browser-profile')
}

export function debugLog(message) {
  if (process.env.DOUBAOWORK_RELAY_DEBUG !== '1') return
  try {
    const dir = process.env.DSH_HOME || join(homedir(), '.dsh')
    appendFileSync(join(dir, 'doubaowork-relay-debug.log'), `${new Date().toISOString()} ${message}\n`)
  } catch { /* diagnostics never break a turn */ }
}

/** Locate a Chromium-family browser executable for the relay profile. */
export function findBrowserExecutable() {
  const candidates = []
  if (process.env.DOUBAOWORK_BROWSER_EXE) candidates.push(process.env.DOUBAOWORK_BROWSER_EXE)
  if (process.platform === 'win32') {
    const pf = process.env.ProgramFiles || 'C:\\Program Files'
    const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)'
    const local = process.env.LOCALAPPDATA || ''
    candidates.push(
      join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      local ? join(local, 'Google', 'Chrome', 'Application', 'chrome.exe') : '',
      join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    )
  } else if (process.platform === 'darwin') {
    candidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    )
  } else {
    candidates.push('/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge')
  }
  return candidates.find((p) => p && existsSync(p))
}

export function relayAvailability({ profileDir = defaultBrowserProfileDir(), browserExecutable = findBrowserExecutable(), port = DEFAULT_CDP_PORT } = {}) {
  const hasCookies = existsSync(join(profileDir, 'Default', 'Network', 'Cookies'))
    || existsSync(join(profileDir, 'Default', 'Cookies'))
  return {
    available: Boolean(hasCookies),
    hasCookies,
    hasBrowser: Boolean(browserExecutable),
    browserExecutable: browserExecutable || '',
    profileDir,
    port,
  }
}


/**
 * Verify that the dedicated browser profile belongs to the account a relay turn is for.
 * Pure over CDP cookie rows so the binding rule can be tested without launching a browser.
 */
export function relayIdentityCheck(account, cookies) {
  const expectedId = accountIdOf(account)
  const jar = {}
  for (const c of Array.isArray(cookies) ? cookies : []) {
    if (!c || typeof c.name !== 'string' || typeof c.value !== 'string') continue
    const domain = String(c.domain || '')
    if (domain && !domain.includes('doubao.com')) continue
    jar[c.name] = c.value
  }
  const hasSession = Boolean(jar.sessionid || jar.sessionid_ss)
  const ownerId = hasSession ? accountIdOf({ cookies: jar }) : ''
  return { ok: Boolean(hasSession && ownerId && ownerId === expectedId), expectedId, ownerId, hasSession }
}

export class CdpClient {
  constructor(socket) {
    this.socket = socket
    this.nextId = 1
    this.pending = new Map()
    this.listeners = new Map()
    socket.addEventListener('message', (event) => {
      const raw = typeof event?.data === 'string' ? event.data : ''
      if (!raw) return
      let msg
      try { msg = JSON.parse(raw) } catch { return }
      if (msg.id !== undefined) {
        const waiter = this.pending.get(msg.id)
        if (!waiter) return
        this.pending.delete(msg.id)
        if (msg.error) waiter.reject(new Error(msg.error.message || 'CDP error'))
        else waiter.resolve(msg.result || {})
        return
      }
      if (!msg.method) return
      for (const listener of this.listeners.get(msg.method) || []) {
        try { listener(msg.params || {}) } catch { /* ignore listener errors */ }
      }
    })
    socket.addEventListener('close', () => {
      for (const w of this.pending.values()) w.reject(new Error('CDP connection closed'))
      this.pending.clear()
    })
    socket.addEventListener('error', () => {
      for (const w of this.pending.values()) w.reject(new Error('CDP socket error'))
      this.pending.clear()
    })
  }

  static open(url) {
    return new Promise((resolve, reject) => {
      const ws = new globalThis.WebSocket(url)
      const onOpen = () => { ws.removeEventListener?.('error', onError); resolve(new CdpClient(ws)) }
      const onError = () => { ws.removeEventListener?.('open', onOpen); reject(new Error('无法连接 CDP WebSocket')) }
      ws.addEventListener('open', onOpen, { once: true })
      ws.addEventListener('error', onError, { once: true })
    })
  }

  call(method, params = {}) {
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      try {
        this.socket.send(JSON.stringify({ id, method, params }))
      } catch (err) {
        this.pending.delete(id)
        reject(err)
      }
    })
  }

  on(method, listener) {
    let set = this.listeners.get(method)
    if (!set) { set = new Set(); this.listeners.set(method, set) }
    set.add(listener)
    return () => set.delete(listener)
  }

  close() {
    try { this.socket.close() } catch { /* ignore */ }
    this.listeners.clear()
    this.pending.clear()
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function listTargets(port) {
  const res = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1500) })
  if (!res.ok) throw new Error(`CDP target list failed: HTTP ${res.status}`)
  return await res.json()
}

let relayBrowserProcess

async function ensureChatTarget({ port, profileDir, browserExecutable }) {
  const find = async () => {
    const targets = await listTargets(port)
    return targets.find((t) => t.type === 'page' && typeof t.url === 'string' && t.url.includes('doubao.com'))
  }
  try {
    const existing = await find()
    if (existing?.webSocketDebuggerUrl) return existing
  } catch { /* not running yet */ }

  if (relayBrowserProcess === undefined) {
    if (!browserExecutable) {
      throw new UpstreamError('找不到 Chrome 或 Edge，无法启动浏览器 CDP 中继。', { code: 'RELAY_UNAVAILABLE', kind: 'risk', local: true })
    }
    relayBrowserProcess = spawn(browserExecutable, [
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profileDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      DEFAULT_CHAT_URL,
    ], { stdio: 'ignore' })
    relayBrowserProcess.on?.('exit', () => { relayBrowserProcess = undefined })
    relayBrowserProcess.unref?.()
  }

  const deadline = Date.now() + 20_000
  while (Date.now() < deadline) {
    try {
      const t = await find()
      if (t?.webSocketDebuggerUrl) return t
    } catch { /* still starting */ }
    await sleep(400)
  }
  throw new UpstreamError('浏览器 CDP 调试端口未就绪。', { code: 'RELAY_UNAVAILABLE', kind: 'risk', local: true })
}

async function waitForComposer(cdp, timeoutMs) {
  const deadline = Date.now() + Math.min(timeoutMs, 20_000)
  while (Date.now() < deadline) {
    const r = await cdp.call('Runtime.evaluate', {
      expression: `(() => { const el = document.querySelector('.ProseMirror') || document.querySelector('[contenteditable="true"]'); if (!el) return false; el.focus(); return true })()`,
      returnByValue: true,
    }).catch(() => undefined)
    if (r?.result?.value === true) return
    await sleep(400)
  }
  throw new UpstreamError('官方页面没有找到对话输入框，可能尚未登录或页面结构已变化。', { code: 'RELAY_UNAVAILABLE', kind: 'risk', local: true })
}

let relayQueue = Promise.resolve()

async function relayOnce(prompt, options = {}) {
  const port = options.port ?? DEFAULT_CDP_PORT
  const profileDir = options.profileDir ?? defaultBrowserProfileDir()
  const browserExecutable = options.browserExecutable ?? findBrowserExecutable()
  const timeoutMs = options.timeoutMs ?? DEFAULT_RELAY_TIMEOUT_MS
  const idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS

  const target = await ensureChatTarget({ port, profileDir, browserExecutable })
  const cdp = await CdpClient.open(target.webSocketDebuggerUrl)
  let connectTimer
  let abortListener
  let streamController
  let streamClosed = false
  let settled = false
  let responseRequestId

  function finishError(err) {
    if (streamClosed) return
    streamClosed = true
    try { streamController?.error(err) } catch { /* ignore */ }
  }

  try {
    await cdp.call('Page.enable')
    await cdp.call('Network.enable')
    if (options.account) {
      const cookieResult = await cdp.call('Network.getAllCookies')
      const binding = relayIdentityCheck(options.account, cookieResult?.cookies)
      if (!binding.ok) {
        throw new UpstreamError('中继浏览器尚未登录，或当前登录账号与目标账号不一致；已拒绝发送。请用目标账号重新扫码登录专用浏览器，或关闭“优先使用受控浏览器中继”改用直连。', { code: 'RELAY_ACCOUNT_MISMATCH', kind: 'local', local: true })
      }
    }

    const responsePromise = new Promise((resolve, reject) => {
      const failConnect = (err) => {
        if (settled) return
        settled = true
        reject(err)
      }
      const offPaused = cdp.on('Fetch.requestPaused', (params) => {
        if (responseRequestId !== undefined) return
        responseRequestId = String(params.requestId || '')
        const status = typeof params.responseStatusCode === 'number' ? params.responseStatusCode : 200
        if (status !== 200) {
          const kind = classify(status)
          failConnect(new UpstreamError(messageFor(kind, String(status), `官方浏览器返回 HTTP ${status}`), { code: String(status), status, kind }))
          return
        }
        settled = true
        resolve(new Response(new ReadableStream({
          start(controller) {
            streamController = controller
            if (options.signal?.aborted) {
              finishError(Object.assign(new Error('aborted'), { name: 'AbortError' }))
              return
            }
            ;(async () => {
              let handle
              let tail = ''
              try {
                const res = await cdp.call('Fetch.takeResponseBodyAsStream', { requestId: responseRequestId })
                handle = typeof res.stream === 'string' ? res.stream : undefined
                if (!handle) throw new Error('CDP 未返回响应流句柄')
                for (;;) {
                  if (streamClosed) break
                  const chunk = await cdp.call('IO.read', { handle, size: 65_536 })
                  const data = typeof chunk.data === 'string' ? chunk.data : ''
                  const bytes = Buffer.from(data, chunk.base64Encoded === true ? 'base64' : 'utf8')
                  if (bytes.length && !streamClosed) {
                    streamController.enqueue(new Uint8Array(bytes))
                    tail = (tail + bytes.toString('utf8')).slice(-500)
                  }
                  const terminal = chunk.eof === true || /event:\s*(?:SSE_REPLY_END|STREAM_ERROR)/.test(tail)
                  if (terminal) {
                    await cdp.call('IO.close', { handle }).catch(() => {})
                    if (!streamClosed) { streamClosed = true; try { streamController.close() } catch { /* ignore */ } }
                    break
                  }
                }
              } catch (err) {
                finishError(err)
              }
            })()
          },
        }), { status: 200, headers: { 'content-type': 'text/event-stream' } }))
      })
      const offFailed = cdp.on('Network.loadingFailed', (params) => {
        if (responseRequestId && String(params.requestId || '') === responseRequestId) {
          finishError(new TypeError('terminated'))
        }
      })
      cdp.call('Fetch.enable', {
        patterns: [{ urlPattern: '*://www.doubao.com/chat/completion*', requestStage: 'Response' }],
      }).catch(failConnect)
      connectTimer = setTimeout(() => failConnect(new UpstreamError('官方浏览器回复超时。', { code: 'upstream_timeout' })), timeoutMs)
      if (options.signal) {
        abortListener = () => {
          const e = new Error('aborted'); e.name = 'AbortError'
          failConnect(e)
          finishError(e)
        }
        options.signal.addEventListener('abort', abortListener, { once: true })
      }
      ;(async () => {
        try {
          const loc = await cdp.call('Runtime.evaluate', { expression: 'location.href', returnByValue: true }).catch(() => undefined)
          if (!String(loc?.result?.value || '').startsWith(DEFAULT_CHAT_URL)) {
            await cdp.call('Page.navigate', { url: DEFAULT_CHAT_URL })
          }
          await waitForComposer(cdp, timeoutMs)
          await cdp.call('Input.insertText', { text: prompt })
          for (const type of ['keyDown', 'keyUp']) {
            await cdp.call('Input.dispatchKeyEvent', {
              type, key: 'Enter', code: 'Enter',
              windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13,
              text: type === 'keyDown' ? '\r' : '',
            })
          }
        } catch (err) { failConnect(err) }
      })()
      void offPaused
      void offFailed
    })

    const response = await responsePromise
    return {
      transport: 'relay',
      frames: readSse(response, { signal: options.signal, idleTimeoutMs }),
      dispose: () => {
        if (connectTimer) clearTimeout(connectTimer)
        finishError(Object.assign(new Error('disposed'), { name: 'AbortError' }))
        cdp.close()
      },
    }
  } catch (error) {
    if (connectTimer) clearTimeout(connectTimer)
    cdp.close()
    throw error
  } finally {
    if (abortListener && options.signal) options.signal.removeEventListener('abort', abortListener)
  }
}

/** Public entry used by the adapter when direct path hits 710022004. */
export async function openRelayCompletion(_account, request, options = {}) {
  if (typeof options.relayImpl === 'function') {
    const res = await options.relayImpl(_account, request, options)
    return { ...res, transport: 'relay' }
  }
  const relayOptions = _account ? { ...options, account: _account } : options
  const run = relayQueue.then(
    () => relayOnce(request.prompt, relayOptions),
    () => relayOnce(request.prompt, relayOptions),
  )
  relayQueue = run.catch(() => {})
  return await run
}
