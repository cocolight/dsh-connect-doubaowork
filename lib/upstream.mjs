/**
 * Fast-path HTTP/SSE upstream client.
 *
 * Fixes compared to older plugins:
 *  - Strict same-origin headers via `identity.mjs` (no unofficial UA suffix, no x-ttnet-bypass-decompression).
 *  - Independent `idleTimeoutMs` (default 45s) separate from total `timeoutMs` (default 120s).
 *  - Normalizes Node/undici mid-stream drops (`terminated`, `ECONNRESET`, `UND_ERR_*`, `fetch failed`)
 *    into `UpstreamError(..., { code: 'network_error' })` so the host treats them as retryable TRANSPORT.
 */
import { randomUUID } from 'node:crypto'
import { buildIdentityHeaders, buildIdentityQuery } from './identity.mjs'
import { parseSetCookieUpdates } from './auth-renewal.mjs'

export const DEFAULT_BASE_URL = 'https://www.doubao.com'
export const DEFAULT_BOT_ID = '7338286299411103781'
export const DEFAULT_TIMEOUT_MS = 120_000
export const DEFAULT_IDLE_TIMEOUT_MS = 45_000

const AUTH_CODES = new Set(['401', '710012001'])
const RISK_CODES = new Set(['710022004'])
const CHALLENGE_CODES = new Set(['403', '412', '710010702', '710022002', '712010702'])
const INVALID_PARAM_CODES = new Set(['710020202'])
const RATE_CODES = new Set(['429', '710022005', '710022006'])
const STREAM_ERROR_EVENTS = new Set(['STREAM_ERROR', 'SSE_ERROR', 'STREAM_MSG_ERROR', 'SSE_STREAM_ERROR'])

export class UpstreamError extends Error {
  constructor(message, { code = 'upstream_error', status, kind = 'error', local = false } = {}) {
    super(message)
    this.name = 'UpstreamError'
    this.code = code
    this.status = status
    this.kind = kind
    this.local = Boolean(local)
  }
}

export function classify(code) {
  const s = String(code ?? '')
  if (AUTH_CODES.has(s)) return 'auth'
  if (RISK_CODES.has(s)) return 'risk'
  if (CHALLENGE_CODES.has(s)) return 'challenge'
  if (INVALID_PARAM_CODES.has(s)) return 'invalid-param'
  if (RATE_CODES.has(s)) return 'rate-limit'
  return 'error'
}

export const isRiskError = (e) => e instanceof UpstreamError && e.kind === 'risk'
export const isAuthError = (e) => e instanceof UpstreamError && e.kind === 'auth'
export const isChallengeError = (e) => e instanceof UpstreamError && e.kind === 'challenge'
export const isRateLimitError = (e) => e instanceof UpstreamError && e.kind === 'rate-limit'
export const isInvalidParamError = (e) => e instanceof UpstreamError && e.code === '710020202'

async function notifyCookieRotation(response, options) {
  if (typeof options?.onResponseCookies !== 'function') return
  try {
    const updates = parseSetCookieUpdates(response, Date.now())
    if (updates.length) await options.onResponseCookies(updates)
  } catch { /* login maintenance must never break the actual response */ }
}

/** True when an error is a dropped/terminated TCP/HTTP stream from Node fetch / undici. */
export function isTransportDrop(error) {
  const msg = String(error?.message ?? '')
  const code = String(error?.code ?? error?.cause?.code ?? '')
  if (/\bterminated\b|fetch failed|socket hang up|ECONNRESET|EPIPE|ETIMEDOUT|EAI_AGAIN/i.test(msg)) return true
  if (/^(ECONNRESET|EPIPE|ETIMEDOUT|UND_ERR_)/i.test(code)) return true
  return false
}

export function messageFor(kind, code, fallback = '') {
  if (kind === 'auth') return '豆包登录已失效，请重新登录并刷新身份快照。'
  if (kind === 'risk') return `豆包触发风控（${code}，滑块验证）。已停止重试并启动本地熔断，请在浏览器/客户端手动验证。`
  if (kind === 'challenge') return '豆包要求人工验证，请先完成验证后再继续。'
  if (kind === 'rate-limit') return '豆包对当前账号限流了，请稍后再试。'
  if (kind === 'invalid-param') return `豆包拒绝了请求参数（${code}），可能是线程已过期或提示词超过 256 KiB。`
  return fallback || `豆包上游返回错误 ${code}。`
}

export function conversationIdOf(data) {
  const id = data?.ack_client_meta?.conversation_id
  return typeof id === 'string' && id ? id : undefined
}

export function createDeadline(ms, outerSignal) {
  const controller = new AbortController()
  const timeout = Number.isFinite(Number(ms)) && Number(ms) > 0 ? Math.min(3_600_000, Math.trunc(Number(ms))) : 0
  let timer
  let timedOut = false
  if (timeout > 0) timer = setTimeout(() => { timedOut = true; controller.abort() }, timeout)
  const forward = () => controller.abort()
  if (outerSignal) {
    if (outerSignal.aborted) controller.abort()
    else outerSignal.addEventListener('abort', forward, { once: true })
  }
  return {
    signal: controller.signal,
    get timedOut() { return timedOut },
    abort() { timedOut = true; controller.abort() },
    dispose() {
      if (timer) clearTimeout(timer)
      timer = undefined
      outerSignal?.removeEventListener?.('abort', forward)
    },
  }
}

export async function openCompletion(account, request, options = {}) {
  const baseUrl = options.baseUrl || DEFAULT_BASE_URL
  const localMessageId = randomUUID()
  const deepThink = options.deepThink === true
  const payload = {
    client_meta: {
      local_conversation_id: `local_${randomUUID().replace(/-/g, '').slice(0, 16)}`,
      conversation_id: request.conversationId || '',
      bot_id: request.botId || DEFAULT_BOT_ID,
      last_section_id: '',
      last_message_index: null,
    },
    messages: [{
      local_message_id: localMessageId,
      content_block: [{
        block_type: 10000,
        content: { text_block: { text: request.prompt, icon_url: '', icon_url_dark: '', summary: '' }, pc_event_block: '' },
        block_id: randomUUID(),
        parent_id: '',
      }],
      message_status: 0,
    }],
    option: {
      create_time_ms: Date.now(),
      need_deep_think: options.taskMode ? 10001 : (deepThink ? 10001 : 0),
      need_create_conversation: request.continueConversation !== true,
      unique_key: randomUUID(),
      sse_recv_event_options: { support_chunk_delta: true },
      model_config: {
        model_item_key: request.modelKey,
        ...(request.effortLevel ? { reasoning_effort: Number(request.effortLevel) } : {}),
      },
    },
    ext: {
      use_deep_think: options.taskMode ? '10001' : (deepThink ? '10001' : '0'),
      agent_mode: '1',
      ...(options.taskParam ? { general_task_param: JSON.stringify(options.taskParam) } : {}),
    },
  }

  const qs = buildIdentityQuery(account, options.localSalt || '')
  const url = `${baseUrl}/chat/completion${qs ? `?${qs}` : ''}`
  const headers = buildIdentityHeaders(account, {
    Accept: 'text/event-stream',
    'Content-Type': 'application/json',
    'x-request-id': randomUUID(),
  })

  const timeoutMs = Number.isFinite(options.timeoutMs) ? options.timeoutMs : DEFAULT_TIMEOUT_MS
  const idleTimeoutMs = Number.isFinite(options.idleTimeoutMs) ? options.idleTimeoutMs : DEFAULT_IDLE_TIMEOUT_MS
  const deadline = createDeadline(timeoutMs, options.signal)
  const fetchImpl = options.fetchImpl || globalThis.fetch

  try {
    const response = await fetchImpl(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: deadline.signal,
      redirect: 'manual',
    })
    if (response.status === 0 || (response.status >= 300 && response.status < 400)) {
      throw new UpstreamError(messageFor('auth', String(response.status || 401)), { code: '401', kind: 'auth', status: response.status || 401 })
    }
    if (!response.ok) {
      const text = await response.text().catch(() => '')
      let body
      try { body = JSON.parse(text) } catch { body = undefined }
      const bizCode = String(body?.error_code ?? body?.code ?? response.status)
      const kind = classify(bizCode)
      throw new UpstreamError(messageFor(kind, bizCode, `豆包返回 HTTP ${response.status}`), { code: bizCode, status: response.status, kind })
    }
    await notifyCookieRotation(response, options)
    const ct = response.headers.get('content-type') || ''
    if (!ct.includes('text/event-stream')) {
      throw new UpstreamError('豆包没有返回事件流（text/event-stream）。', { code: 'not_sse' })
    }
    return {
      transport: 'direct',
      frames: readSse(response, {
        signal: deadline.signal,
        idleTimeoutMs,
        onIdle: () => deadline.abort(),
      }),
      dispose: () => deadline.dispose(),
    }
  } catch (error) {
    deadline.dispose()
    if (options.signal?.aborted) throw error
    if (deadline.timedOut) throw new UpstreamError(`等待豆包响应超时（${Math.round(timeoutMs / 1000)}s）。`, { code: 'upstream_timeout' })
    if (error instanceof UpstreamError) throw error
    if (error?.name === 'AbortError') throw error
    if (isTransportDrop(error)) {
      throw new UpstreamError(`豆包连接中断（${error?.message || 'network_error'}）`, { code: 'network_error' })
    }
    throw new UpstreamError(`连接豆包失败：${error?.message ?? '网络错误'}`, { code: 'network_error' })
  }
}

export async function* readSse(response, { signal, idleTimeoutMs = DEFAULT_IDLE_TIMEOUT_MS, onIdle } = {}) {
  const decoder = new TextDecoder()
  let buffer = ''
  let event = ''
  let data = []
  let received = false
  let idleTimer
  let idled = false
  const idleMs = Number.isFinite(Number(idleTimeoutMs)) && Number(idleTimeoutMs) > 0 ? Math.trunc(Number(idleTimeoutMs)) : 0

  const armIdle = () => {
    if (!idleMs) return
    if (idleTimer) clearTimeout(idleTimer)
    idleTimer = setTimeout(() => {
      idled = true
      try { onIdle?.() } catch { /* ignore */ }
    }, idleMs)
  }
  const disarm = () => {
    if (idleTimer) clearTimeout(idleTimer)
    idleTimer = undefined
  }

  function parseFrame(frameEvent, raw) {
    if (!raw) return undefined
    if (raw === '[DONE]') { received = true; return 'done' }
    let parsed
    try { parsed = JSON.parse(raw) } catch {
      if (STREAM_ERROR_EVENTS.has(frameEvent)) {
        throw new UpstreamError(`豆包流内报错（无法解析）：${raw.slice(0, 160)}`, { code: 'stream_error', kind: 'stream_error' })
      }
      return undefined
    }
    if (!parsed || typeof parsed !== 'object') return undefined
    received = true
    if (STREAM_ERROR_EVENTS.has(frameEvent)) {
      const code = String(parsed.error_code ?? parsed.code ?? parsed.status_code ?? 'stream_error')
      const kind = classify(code)
      throw new UpstreamError(messageFor(kind, code, String(parsed.error_msg ?? parsed.message ?? '')), { code, kind })
    }
    return { event: frameEvent, data: parsed }
  }

  // Wrap a pending read so external abort also breaks out of a silent stream.
  const makeAbortRead = (reader) => () => {
    if (!signal) return reader.read()
    return new Promise((resolve, reject) => {
      if (signal.aborted) return reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
      const onAbort = () => {
        signal.removeEventListener('abort', onAbort)
        try { reader.cancel().catch(() => {}) } catch { /* ignore */ }
        reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
      }
      signal.addEventListener('abort', onAbort, { once: true })
      reader.read().then(
        (res) => { signal.removeEventListener('abort', onAbort); resolve(res) },
        (err) => { signal.removeEventListener('abort', onAbort); reject(err) },
      )
    })
  }

  let reader
  try {
    armIdle()
    if (!response.body?.getReader) {
      throw new UpstreamError('响应不支持流式读取。', { code: 'not_sse' })
    }
    reader = response.body.getReader()
    const nextChunk = makeAbortRead(reader)
    for (;;) {
      const { done, value: part } = await nextChunk()
      if (done) break
      armIdle()
      if (signal?.aborted) return
      buffer += decoder.decode(part, { stream: true })
      let idx
      while ((idx = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, idx).replace(/\r$/, '')
        buffer = buffer.slice(idx + 1)
        if (line.startsWith('event:')) { event = line.slice(6).trim(); continue }
        if (line.startsWith('data:')) { data.push(line.slice(5).replace(/^ /, '')); continue }
        if (line !== '') continue
        const raw = data.join('\n').trim()
        data = []
        const fe = event
        event = ''
        if (!raw) continue
        const frame = parseFrame(fe, raw)
        if (frame === 'done') { yield { event: 'SSE_DONE', data: {} }; return }
        if (!frame) continue
        yield frame
        if (frame.event === 'SSE_REPLY_END' && [1, '1'].includes(frame.data.end_type)) return
      }
    }
    if (!received) {
      throw new UpstreamError('豆包事件流在收到任何内容前就结束了。', { code: 'upstream_empty' })
    }
  } catch (error) {
    if (idled) {
      throw new UpstreamError(`豆包响应空闲超时（${Math.round(idleMs / 1000)}s 没有收到新内容）。`, { code: 'upstream_timeout' })
    }
    if (error instanceof UpstreamError) throw error
    if (error?.name === 'AbortError') throw error
    // Key fix: never leak raw undici `TypeError: terminated` as unretryable `upstream_error`.
    if (isTransportDrop(error)) {
      throw new UpstreamError(`豆包事件流中断（${error?.message || 'terminated'}）。`, { code: 'network_error' })
    }
    throw error
  } finally {
    disarm()
    try { reader?.releaseLock?.() } catch { /* ignore */ }
  }
}
/**
 * Read-only metadata and catalog helpers (quota / points / menu).
 * Uses the account's bound same-origin headers & query.
 */
export async function fetchMetadata(account, path, { localSalt = '', baseUrl = DEFAULT_BASE_URL, body = {}, fetchImpl = globalThis.fetch, signal, onResponseCookies } = {}) {
  const qs = buildIdentityQuery(account, localSalt)
  const url = `${baseUrl}${path}${qs ? `?${qs}` : ''}`
  const headers = buildIdentityHeaders(account, { Accept: 'application/json', 'Content-Type': 'application/json' })
  const res = await fetchImpl(url, { method: 'POST', headers, body: JSON.stringify(body), signal, redirect: 'manual' })
  if (res.status === 0 || (res.status >= 300 && res.status < 400)) {
    throw new UpstreamError('登录已失效（元数据接口重定向）。', { code: String(res.status || 401), kind: 'auth' })
  }
  if (!res.ok) {
    const code = String(res.status)
    const kind = classify(code)
    throw new UpstreamError(messageFor(kind, code, `元数据接口返回 HTTP ${res.status}。`), { code, status: res.status, kind })
  }
  await notifyCookieRotation(res, { onResponseCookies })
  const data = await res.json()
  const code = String(data?.error_code ?? data?.code ?? data?.status_code ?? '')
  if (code !== '' && code !== '0' && code !== '200') {
    const kind = classify(code)
    throw new UpstreamError(messageFor(kind, code), { code, kind })
  }
  return data
}

/** Parse upstream amounts, which may be comma-grouped decimal strings such as "6,705". */
function amountNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value !== 'string') return null
  const normalized = value.trim().replace(/[,\uFF0C\s]/g, '')
  if (!/^(\d+(?:\.\d*)?|\.\d+)$/.test(normalized)) return null
  const number = Number(normalized)
  return Number.isFinite(number) ? number : null
}

/** Normalize /alice/commerce/sale/subscription/quota/summary/ payload for read-only display. */
export function normalizeQuota(payload) {
  const data = payload?.data ?? {}
  const windows = []
  const walk = (value, depth) => {
    if (depth > 12 || !value || typeof value !== 'object') return
    if (Array.isArray(value)) { for (const item of value.slice(0, 100)) walk(item, depth + 1); return }
    const limits = Array.isArray(value.window_limits) ? value.window_limits : []
    for (const row of limits) {
      if (!row || typeof row !== 'object') continue
      const total = amountNumber(row.total_amount)
      const used = amountNumber(row.used_amount)
      windows.push({
        name: String(value.feature_group_name || value.title || value.feature_group || '额度'),
        windowType: String(row.window_type ?? ''),
        total,
        used,
        remaining: total !== null && used !== null ? Math.max(0, total - used) : null,
        percent: amountNumber(row.used_percent),
        endTime: amountNumber(row.end_time),
      })
    }
    for (const child of Object.values(value)) {
      if (child && typeof child === 'object') walk(child, depth + 1)
    }
  }
  walk(data, 0)
  return {
    remainingAmount: amountNumber(data.quota_remaining_amount),
    totalAmount: amountNumber(data.quota_total_amount),
    windows,
    fetchedAt: Date.now(),
  }
}

/**
 * Whether a normalized quota response indicates an actually entitled account.
 * A zero balance is usable when at least one quota window still exists (the
 * account is merely exhausted); no windows and no positive balance means the
 * login is valid but the account has no usable subscription/gift entitlement.
 */
export function quotaHasUsableEntitlement(quota) {
  if (!quota || typeof quota !== 'object') return false
  if (Array.isArray(quota.windows) && quota.windows.some((window) => window && typeof window === 'object')) return true
  const remaining = Number(quota.remainingAmount)
  return Number.isFinite(remaining) && remaining > 0
}

export async function fetchQuota(account, options = {}) {
  const payload = await fetchMetadata(account, '/alice/commerce/sale/subscription/quota/summary/', options)
  return normalizeQuota(payload)
}

export async function fetchPoints(account, options = {}) {
  const payload = await fetchMetadata(account, '/alice/office/skills/points/get', { ...options, body: { entrypoint_types: ['global', 'thread'] } })
  const data = payload?.data ?? {}
  const hasPoints = Array.isArray(data.points)
  const hasConnectors = Array.isArray(data.connectors)
  const points = hasPoints ? data.points : []
  const connectors = hasConnectors ? data.connectors : []
  return { available: hasPoints || hasConnectors, count: points.length + connectors.length, pointsCount: hasPoints ? points.length : null, connectorsCount: hasConnectors ? connectors.length : null, points, connectors, status: data.status ?? '', fetchedAt: Date.now() }
}

/** Parse model menu out of server-rendered /chat/?<query> HTML. */
/** Balanced JSON array/object extractor starting at the opening bracket. */
function readBalancedJson(source, start) {
  const open = source[start]
  const close = open === '[' ? ']' : '}'
  let depth = 0, inStr = false, escaped = false
  for (let i = start; i < source.length; i++) {
    const ch = source[i]
    if (escaped) { escaped = false; continue }
    if (inStr && ch === '\\') { escaped = true; continue }
    if (ch === '"') { inStr = !inStr; continue }
    if (inStr) continue
    if (ch === open) depth++
    else if (ch === close && --depth === 0) return source.slice(start, i + 1)
  }
  return ''
}

function extractMenuItems(html) {
  // New structure: modeModelMenu JSON blob containing config.modeSelectConfig.menu_item_list
  const marker = html.indexOf('modeModelMenu')
  if (marker >= 0) {
    const listKey = html.indexOf('"menu_item_list"', marker)
    if (listKey >= 0) {
      const arrStart = html.indexOf('[', listKey)
      if (arrStart >= 0) {
        const raw = readBalancedJson(html, arrStart)
        if (raw) {
          try {
            const arr = JSON.parse(raw)
            if (Array.isArray(arr) && arr.length) return arr
          } catch { /* fall through to old format */ }
        }
      }
    }
  }
  // Old structure: modeSelectData JSON object with menuConfV2.mode_list.item_list
  const oldMarker = '"modeSelectData"'
  const oldAt = html.indexOf(oldMarker)
  if (oldAt >= 0) {
    const objStart = html.indexOf('{', oldAt + oldMarker.length)
    if (objStart >= 0) {
      const raw = readBalancedJson(html, objStart)
      if (raw) {
        try {
          const data = JSON.parse(raw)
          const modes = data?.menuConfV2?.mode_list?.item_list ?? data?.menuConf?.mode_list?.item_list
          if (Array.isArray(modes)) {
            const items = []
            for (const mode of modes) {
              for (const item of mode?.model_list?.item_list ?? []) {
                items.push({ ...item, default_mode: item.default_mode ?? mode?.mode_id })
              }
            }
            if (items.length) return items
          }
        } catch { /* ignore */ }
      }
    }
  }
  return []
}

function modelEntryFromMenuItem(item) {
  const key = String(item?.model_item_key ?? '')
  if (!key) return null
  const name = String(item?.name || key)
  const extra = item?.model_extra_params ?? {}
  const window = Number(extra.total_window_size ?? item?.context_window ?? 0) || 0
  const tags = Array.isArray(item?.tag_list) ? item.tag_list : []
  const rateText = tags.map((t) => String(t?.tag_text ?? t?.text ?? t?.tag_content ?? t?.title ?? t?.name ?? '')).filter(Boolean).join(' · ')
  const levels = []
  const EFFORT_BY_LEVEL = { 3: 'low', 4: 'medium', 5: 'high', 6: 'xhigh', 7: 'max' }
  for (const row of Array.isArray(item?.reasoning_effort_config?.option_list) ? item.reasoning_effort_config.option_list : []) {
    const eff = EFFORT_BY_LEVEL[String(row?.level ?? row?.value ?? '')]
    if (eff && !levels.includes(eff)) levels.push(eff)
  }
  const defaultEffort = EFFORT_BY_LEVEL[String(item?.reasoning_effort_config?.default_level ?? '')]
  return {
    key, name,
    modeId: String(item?.default_mode ?? ''),
    window,
    rateText,
    levels,
    ...(defaultEffort && levels.includes(defaultEffort) ? { defaultEffort } : {}),
    ...(item?.need_login === true ? { needLogin: true } : {}),
  }
}

/** Parse model menu out of server-rendered /chat/?<query> HTML (supports both new modeModelMenu and legacy modeSelectData). */
export function parseChatPageModels(html) {
  if (typeof html !== 'string' || !html) return null
  const items = extractMenuItems(html)
  if (!items.length) return null
  const models = []
  for (const item of items) {
    const entry = modelEntryFromMenuItem(item)
    if (entry) models.push(entry)
  }
  return models.length ? models : null
}
