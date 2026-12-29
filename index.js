/**
 * DSH host half of dsh-connect-doubaowork.
 *
 * Registers one `llm` provider route, exposes loopback JSON API + settings panel
 * on the host web server, supports multi-account pool, read-only quota/points/menu
 * refresh, and persistent risk circuit control.
 */
import { readFileSync } from 'node:fs'
import { DoubaoWorkAdapter } from './lib/adapter.mjs'
import { Config, EDITABLE_CONFIG_KEYS, readConfig as parseConfig } from './lib/config.mjs'
import { createHostCredentialBackend } from './lib/credentials.mjs'
import { createChannel } from './lib/channel.mjs'
import { createCircuitBreaker } from './lib/circuit.mjs'
import { awaitFreshBrowserLogin, captureFromBrowser, completeBrowserLogin, saveCapturedAccount, startLoginBrowser } from './lib/capture.mjs'
import { importLocalAccounts } from './lib/desktop-import.mjs'
import { accountIdOf, validateIdentity } from './lib/identity.mjs'
import { clearAllCooldowns, clearCooldown, poolSnapshot } from './lib/pool.mjs'
import { createAuthLifecycle } from './lib/auth-renewal.mjs'
import { ModelPreferenceError, modelPreferenceView, normalizeModelPreference } from './lib/model-preferences.mjs'
import { invalidateReadings, readMenu, readPoints, readQuota, readingSnapshot } from './lib/readings.mjs'
import { relayAvailability } from './lib/relay.mjs'
import { createStateStore } from './lib/store.mjs'

export const name = 'dsh-connect-doubaowork'
export const PROVIDER = 'doubaowork-v2'
export const PROVIDER_NAME = '豆包工作'
export const API_PREFIX = '/plugins/dsh-connect-doubaowork'
export const inject = ['llm', 'webServer', 'credentials', 'configEditor']

const EDITABLE_SETTINGS = new Set(EDITABLE_CONFIG_KEYS)

const PACKAGE_VERSION = (() => {
  try { return String(JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version || '') } catch { return '' }
})()

const ACCOUNT_ID_PATTERN = /^[0-9a-f]{16}$/
const NICKNAME_MAX_CHARS = 32
const NICKNAME_CONTROL_CHARS = /[\u0000-\u001f\u007f]/u

/** Local display names live in non-sensitive state, never in the credential record. */
function accountNicknameView(state, account, id) {
  const aliases = state?.settings?.accountNicknames
  const custom = aliases && typeof aliases === 'object' && !Array.isArray(aliases) && typeof aliases[id] === 'string'
    ? aliases[id].trim()
    : ''
  const upstream = typeof account?.nickname === 'string' ? account.nickname.trim() : ''
  return { nickname: custom || upstream, customNickname: Boolean(custom) }
}

function normalizeNicknameInput(value) {
  if (typeof value !== 'string') return { ok: false, error: '昵称必须是字符串。' }
  if (NICKNAME_CONTROL_CHARS.test(value)) return { ok: false, error: '昵称不能包含控制字符。' }
  const nickname = value.trim()
  if (Array.from(nickname).length > NICKNAME_MAX_CHARS) return { ok: false, error: `昵称不能超过 ${NICKNAME_MAX_CHARS} 个字符。` }
  return { ok: true, nickname }
}

export { Config }
export function apply(ctx, rawConfig = {}) {
  const config = parseConfig(rawConfig)
  const store = createStateStore(undefined, { credentials: createHostCredentialBackend(ctx) ?? undefined })
  const logger = ctx?.logger ?? console
  const channel = createChannel({
    maxConcurrent: () => config.maxConcurrent,
    minIntervalMs: () => config.minIntervalMs,
    jitterMs: () => config.jitterMs,
  })
  const circuit = createCircuitBreaker({ cooldownMs: () => config.riskCooldownMinutes * 60_000 })
  const browserRenewer = async ({ account, accountId }) => {
    if (account?.identity?.source !== 'web' || account?.auth?.origin !== 'browser') {
      return { status: 'unavailable', reasonCode: 'not_browser_backed' }
    }
    try {
      // Never launch a browser from a background renewal. Reuse only the
      // already-running dedicated login profile, and verify it still belongs
      // to the same account before accepting its cookies.
      const fresh = await captureFromBrowser({ port: config.cdpPort, launchIfMissing: false })
      if (accountIdOf(fresh) !== accountId) return { status: 'mismatch' }
      return { status: 'renewed', account: fresh }
    } catch (err) {
      const message = String(err?.message || '')
      if (/未找到豆包登录|未观察到带 aid|确认已在浏览器中登录/.test(message)) return { status: 'logged-out' }
      return { status: 'unavailable', reasonCode: 'browser_unavailable' }
    }
  }
  const auth = createAuthLifecycle({ store, browserRenewer, isBusy: (id) => Number(channel.snapshot().keys?.[`chat:${id}`] || 0) > 0 })
  const adapter = new DoubaoWorkAdapter({ store, channel, circuit, config, auth })

  const publicJob = (job) => ({ status: job.status, accountId: job.accountId, error: job.error, startedAt: job.startedAt })
  let stopped = false
  let refreshTimer
  const routeDisposers = []
  const disposeRoutes = () => {
    while (routeDisposers.length) {
      const dispose = routeDisposers.pop()
      try { dispose?.() } catch { /* route may already be gone after a host reset */ }
    }
  }
  if (typeof ctx?.effect === 'function') {
    ctx.effect(() => () => {
      stopped = true
      if (refreshTimer) clearTimeout(refreshTimer)
      auth.dispose()
      disposeRoutes()
      channel.dispose()
    }, 'dsh-connect-doubaowork: resources')
  }
  if (ctx?.llm?.registerAdapter) ctx.llm.registerAdapter([PROVIDER], adapter)

  const emitModelsUpdated = () => {
    try { ctx?.emit?.('llm/models-updated', PROVIDER) } catch { /* catalog refresh is best-effort */ }
  }

  const json = (res, status, body) => {
    const text = JSON.stringify(body)
    res.writeHead?.(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(text) })
    res.end?.(text)
  }
  const html = (res, status, body) => {
    res.writeHead?.(status, { 'content-type': 'text/html; charset=utf-8' })
    res.end?.(body)
  }
  const readBody = async (req) => {
    const chunks = []
    for await (const chunk of req) chunks.push(Buffer.from(chunk))
    if (!chunks.length) return {}
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { return {} }
  }

  // Active account helper: activeAccountId -> state.account -> first of pool.
  const activeAccountOf = (state) => {
    if (state.account) return state.account
    if (Array.isArray(state.accounts) && state.accounts.length) return state.accounts[0]
    return null
  }
  const accountsOf = (state) => state.accounts ?? (state.account ? [state.account] : [])
  const rememberSaved = (id, account) => {
    clearCooldown(id)
    auth.noteAccountSaved(id, account)
  }

  const register = (path, handler) => {
    if (!ctx?.webServer?.register) return
    try {
      const dispose = ctx.webServer.register({
        kind: 'exact', path: `${API_PREFIX}${path}`, auth: 'required',
        handler: async (req, res) => {
          try { await handler(req, res) } catch (err) { json(res, 500, { ok: false, error: err?.message ?? String(err) }) }
        },
      })
      if (typeof dispose === 'function') routeDisposers.push(dispose)
    } catch (err) {
      disposeRoutes()
      throw err
    }
  }

  // --- Settings panel UI (self-contained HTML) ---
  register('/panel', async (req, res) => {
    if ((req.method || 'GET') !== 'GET') return json(res, 405, { ok: false, error: 'method not allowed' })
    const state = await store.read()
    const acc = activeAccountOf(state)
    const accId = acc ? accountIdOf(acc) : 'default'
    const snap = readingSnapshot(accId)
    const pool = state.accounts ?? (state.account ? [state.account] : [])
    const page = buildPanelHtml({ config, state, pool, circuit: await circuit.status(accId), readings: snap, channel: channel.snapshot() })
    return html(res, 200, page)
  })

  // --- Multi-account pool management ---
  register('/accounts', async (req, res) => {
    const method = req.method || 'GET'
    if (method === 'GET') {
      const state = await store.read()
      const activeId = activeAccountOf(state) ? accountIdOf(activeAccountOf(state)) : ''
      const list = (state.accounts ?? (state.account ? [state.account] : [])).map((a) => ({
        id: accountIdOf(a), source: a.identity?.source ?? '', disabled: Boolean(a.disabled), active: activeId === accountIdOf(a),
      }))
      return json(res, 200, { ok: true, accounts: list, pool: state.pool ?? { enabled: true } })
    }
    if (method === 'POST') {
      const body = await readBody(req)
      const account = body?.account
      if (!account || typeof account !== 'object') return json(res, 400, { ok: false, error: 'missing account object' })
      const check = validateIdentity(account)
      if (!check.ok) return json(res, 400, { ok: false, error: check.reason })
      const id = accountIdOf(account)
      await store.update((draft) => {
        draft.accounts = Array.isArray(draft.accounts) ? draft.accounts : []
        const idx = draft.accounts.findIndex((a) => accountIdOf(a) === id)
        if (idx >= 0) draft.accounts[idx] = account; else draft.accounts.push(account)
        if (!draft.account) draft.account = account
        draft.pool = draft.pool || { enabled: true, members: [] }
        draft.pool.members = Array.isArray(draft.pool.members) ? draft.pool.members : []
        if (!draft.pool.members.includes(id)) draft.pool.members.push(id)
        return draft
      })
      rememberSaved(id, account)
      return json(res, 200, { ok: true, accountId: id })
    }
    if (method === 'DELETE') {
      const body = await readBody(req)
      const id = String(body?.id || '')
      if (!id) return json(res, 400, { ok: false, error: 'missing account id' })
      await store.update((draft) => {
        draft.accounts = (draft.accounts ?? []).filter((a) => accountIdOf(a) !== id)
        if (draft.pool?.members) draft.pool.members = draft.pool.members.filter((m) => m !== id)
        if (draft.account && accountIdOf(draft.account) === id) draft.account = draft.accounts[0] ?? null
        if (draft.settings?.accountNicknames && Object.prototype.hasOwnProperty.call(draft.settings.accountNicknames, id)) {
          const aliases = { ...draft.settings.accountNicknames }
          delete aliases[id]
          draft.settings = { ...draft.settings, accountNicknames: aliases }
        }
        return draft
      })
      invalidateReadings(id)
      clearCooldown(id)
      auth.forget(id)
      return json(res, 200, { ok: true, removed: id })
    }
    return json(res, 405, { ok: false, error: 'method not allowed' })
  })

  register('/accounts/rename', async (req, res) => {
    if ((req.method || 'GET') !== 'POST') return json(res, 405, { ok: false, error: 'method not allowed' })
    const body = await readBody(req)
    const id = typeof body?.id === 'string' ? body.id : ''
    if (!ACCOUNT_ID_PATTERN.test(id)) return json(res, 400, { ok: false, error: '账号 ID 无效。' })
    const normalized = normalizeNicknameInput(body?.nickname)
    if (!normalized.ok) return json(res, 400, { ok: false, error: normalized.error })
    const before = await store.read()
    if (!accountsOf(before).some((account) => accountIdOf(account) === id)) return json(res, 404, { ok: false, error: '账号不存在或已被移除。' })
    let found = false
    await store.update((draft) => {
      found = accountsOf(draft).some((account) => accountIdOf(account) === id)
      if (!found) return draft
      const settings = draft.settings && typeof draft.settings === 'object' && !Array.isArray(draft.settings) ? draft.settings : {}
      const current = settings.accountNicknames && typeof settings.accountNicknames === 'object' && !Array.isArray(settings.accountNicknames)
        ? { ...settings.accountNicknames }
        : {}
      if (normalized.nickname) current[id] = normalized.nickname
      else delete current[id]
      draft.settings = { ...settings, accountNicknames: current }
      return draft
    })
    if (!found) return json(res, 404, { ok: false, error: '账号不存在或已被移除。' })
    return json(res, 200, { ok: true, accountId: id, nickname: normalized.nickname })
  })

  register('/account/active', async (req, res) => {
    if ((req.method || 'GET') !== 'POST') return json(res, 405, { ok: false, error: 'method not allowed' })
    const body = await readBody(req)
    const id = String(body?.id || '')
    const state = await store.read()
    const found = (state.accounts ?? []).find((a) => accountIdOf(a) === id)
    if (!found) return json(res, 404, { ok: false, error: 'account not found' })
    await store.update((draft) => {
      const canonical = (draft.accounts ?? []).find((a) => accountIdOf(a) === id) ?? draft.accounts?.[0]
      if (canonical) draft.account = canonical
      draft.pool = draft.pool && typeof draft.pool === 'object' ? draft.pool : { enabled: true, members: [] }
      draft.pool.members = Array.isArray(draft.pool.members) ? draft.pool.members : []
      if (!draft.pool.members.includes(id)) draft.pool.members.push(id)
      return draft
    })
    return json(res, 200, { ok: true, active: id })
  })

  register('/pool/auto-switch', async (req, res) => {
    if ((req.method || 'GET') !== 'POST') return json(res, 405, { ok: false, error: 'method not allowed' })
    const body = await readBody(req)
    if (typeof body?.enabled !== 'boolean') return json(res, 400, { ok: false, error: 'enabled 必须是布尔值。' })
    await store.update((draft) => {
      draft.pool = draft.pool && typeof draft.pool === 'object' ? draft.pool : { members: [] }
      draft.pool.enabled = body.enabled
      return draft
    })
    return json(res, 200, { ok: true, enabled: body.enabled })
  })

  // --- In-settings authentication: browser QR login / cookie paste / existing import ---
  let authJob = { status: 'idle', accountId: '', error: '', startedAt: 0, cancelled: false }

  register('/auth/browser/start', async (req, res) => {
    if ((req.method || 'GET') !== 'POST') return json(res, 405, { ok: false, error: 'method not allowed' })
    if (authJob.status === 'waiting' || authJob.status === 'capturing') {
      return json(res, 200, { ok: true, running: true, job: publicJob(authJob) })
    }
    const job = { status: 'waiting', accountId: '', error: '', startedAt: Date.now(), cancelled: false }
    authJob = job
    try {
      await startLoginBrowser({ port: config.cdpPort })
    } catch (err) {
      job.status = 'error'
      job.error = err?.message ?? String(err)
      return json(res, 200, { ok: false, error: job.error, job: publicJob(job) })
    }
    ;(async () => {
      try {
        // A deliberate QR login always starts logged out; reset failure never
        // falls through to waiting for or capturing an older account.
        const login = await awaitFreshBrowserLogin({ port: config.cdpPort, waitMs: 180_000, shouldStop: () => job.cancelled })
        if (job.cancelled) { job.status = 'idle'; return }
        if (!login.loggedIn) { job.status = 'error'; job.error = '等待浏览器登录超时（180 秒），请重试并在浏览器窗口中完成扫码。'; return }
        const state = await store.read()
        // Keep the browser open and re-read its cookie jar until the upstream
        // accepts the session. completeBrowserLogin is the only save point.
        await completeBrowserLogin({
          job, store, port: config.cdpPort, localSalt: state.localSalt ?? '',
          onSaved: rememberSaved,
        })
      } catch (err) {
        if (job.cancelled) { job.status = 'idle'; return }
        job.status = 'error'
        job.error = err?.message ?? String(err)
      }
    })()
    return json(res, 200, { ok: true, job: publicJob(job) })
  })

  register('/auth/browser/status', async (req, res) => {
    if ((req.method || 'GET') !== 'GET') return json(res, 405, { ok: false, error: 'method not allowed' })
    return json(res, 200, { ok: true, job: publicJob(authJob) })
  })

  register('/auth/browser/cancel', async (req, res) => {
    if ((req.method || 'GET') !== 'POST') return json(res, 405, { ok: false, error: 'method not allowed' })
    authJob.cancelled = true
    if (authJob.status === 'waiting' || authJob.status === 'capturing') authJob.status = 'idle'
    return json(res, 200, { ok: true, job: publicJob(authJob) })
  })

  register('/auth/import-existing', async (req, res) => {
    if ((req.method || 'GET') !== 'POST') return json(res, 405, { ok: false, error: 'method not allowed' })
    try {
      const result = await importLocalAccounts({ store, onSaved: rememberSaved })
      return json(res, 200, result)
    } catch (err) {
      return json(res, 400, { ok: false, error: err?.message ?? String(err) })
    }
  })

  // --- Read-only quota / points / menu refresh ---
  const normalizeReadAccountId = (value) => {
    if (value === undefined || value === null) return undefined
    if (typeof value !== 'string' || !/^[0-9a-f]{16}$/.test(value)) {
      throw Object.assign(new Error('accountId 格式无效。'), { status: 400 })
    }
    return value
  }

  const doRead = async (kind, force, requestedAccountId) => {
    const target = normalizeReadAccountId(requestedAccountId)
    if (target !== undefined && kind === 'menu') {
      throw Object.assign(new Error('模型目录刷新仅支持当前账号，不接受 accountId。'), { status: 400 })
    }
    const state = await store.read()
    let acc
    if (target !== undefined) {
      acc = accountsOf(state).find((account) => accountIdOf(account) === target)
      if (!acc) throw Object.assign(new Error('账号不存在或已被移除。'), { status: 404 })
    } else {
      acc = activeAccountOf(state)
      if (!acc) throw new Error('尚未配置账号')
    }
    const id = accountIdOf(acc)
    const sentCookies = { ...(acc.cookies ?? {}) }
    const opts = {
      localSalt: state.localSalt, force, fetchImpl: adapter.fetchImpl, baseUrl: adapter.baseUrl,
      onResponseCookies: (updates) => auth.applyResponseCookies(id, sentCookies, updates),
    }
    try {
      if (kind === 'quota') return { kind, accountId: id, value: await readQuota(acc, id, opts) }
      if (kind === 'points') return { kind, accountId: id, value: await readPoints(acc, id, opts) }
      if (kind === 'menu') {
        const models = await readMenu(acc, id, opts)
        await store.update((draft) => { draft.models = models; return draft })
        emitModelsUpdated()
        return { kind, accountId: id, value: models }
      }
      throw new Error(`unknown reading kind: ${kind}`)
    } catch (err) {
      // An explicit upstream auth rejection from any metadata call is enough
      // to stop routing to this credential; transient errors stay transient.
      if (err?.kind === 'auth') auth.noteAuthFailure(id)
      throw err
    }
  }

  for (const kind of ['quota', 'points', 'menu']) {
    register(`/readings/${kind}`, async (req, res) => {
      const method = req.method || 'GET'
      if (method === 'GET') {
        const state = await store.read()
        let target
        try {
          let requested
          if (req.url) {
            try { requested = new URL(req.url, 'http://localhost').searchParams.get('accountId') ?? undefined } catch { requested = undefined }
          }
          target = normalizeReadAccountId(requested)
        } catch (err) {
          return json(res, err?.status || 400, { ok: false, error: err?.message ?? String(err) })
        }
        if (target !== undefined && kind === 'menu') return json(res, 400, { ok: false, error: '模型目录刷新仅支持当前账号，不接受 accountId。' })
        const acc = target !== undefined ? accountsOf(state).find((account) => accountIdOf(account) === target) : activeAccountOf(state)
        if (target !== undefined && !acc) return json(res, 404, { ok: false, error: '账号不存在或已被移除。' })
        const id = target ?? (acc ? accountIdOf(acc) : 'default')
        let snap = readingSnapshot(id)[kind] || null
        if (acc) {
          try {
            const result = await doRead(kind, false, target)
            snap = { value: result.value, error: '', at: Date.now(), errorAt: 0 }
          } catch (err) {
            snap = { value: snap?.value ?? null, error: err?.message ?? String(err), at: snap?.at ?? 0, errorAt: Date.now() }
          }
        }
        return json(res, 200, { ok: true, accountId: id, reading: snap })
      }
      if (method === 'POST') {
        const body = await readBody(req)
        try {
          const result = await doRead(kind, Boolean(body?.force), body?.accountId)
          return json(res, 200, { ok: true, ...result })
        } catch (err) {
          return json(res, err?.status || 200, { ok: false, error: err?.message ?? String(err) })
        }
      }
      return json(res, 405, { ok: false, error: 'method not allowed' })
    })
  }

  // --- Legacy account + circuit + status/diagnostics ---
  register('/account', async (req, res) => {
    const method = req.method || 'GET'
    if (method === 'GET') {
      const state = await store.read()
      const acc = activeAccountOf(state)
      if (!acc) return json(res, 200, { ok: true, configured: false })
      const check = validateIdentity(acc)
      return json(res, 200, { ok: true, configured: true, accountId: accountIdOf(acc), identityValid: check.ok, identityReason: check.ok ? '' : check.reason, identitySource: acc.identity?.source ?? '', cookieKeys: Object.keys(acc.cookies ?? {}) })
    }
    if (method === 'POST') {
      const body = await readBody(req)
      const account = body?.account
      if (!account || typeof account !== 'object') return json(res, 400, { ok: false, error: 'missing account object' })
      const check = validateIdentity(account)
      if (!check.ok) return json(res, 400, { ok: false, error: check.reason })
      const id = accountIdOf(account)
      await store.update((draft) => {
        draft.account = account
        draft.accounts = Array.isArray(draft.accounts) ? draft.accounts : []
        const idx = draft.accounts.findIndex((a) => accountIdOf(a) === id)
        if (idx >= 0) draft.accounts[idx] = account; else draft.accounts.push(account)
        draft.pool = draft.pool || { enabled: true, members: [] }
        if (!draft.pool.members.includes(id)) draft.pool.members.push(id)
        return draft
      })
      rememberSaved(id, account)
      return json(res, 200, { ok: true, accountId: id })
    }
    return json(res, 405, { ok: false, error: 'method not allowed' })
  })

  register('/circuit/resume', async (req, res) => {
    if ((req.method || 'GET') !== 'POST') return json(res, 405, { ok: false, error: 'method not allowed' })
    const body = await readBody(req).catch(() => ({}))
    if (body?.all === true) { await circuit.resume('*'); clearAllCooldowns(); return json(res, 200, { ok: true, resumed: '*' }) }
    const state = await store.read()
    const id = body?.id || (activeAccountOf(state) ? accountIdOf(activeAccountOf(state)) : 'default')
    await circuit.resume(id); clearCooldown(id)
    return json(res, 200, { ok: true, resumed: id })
  })

  register('/models', async (req, res) => {
    if ((req.method || 'GET') !== 'GET') return json(res, 405, { ok: false, error: 'method not allowed' })
    const state = await store.read()
    return json(res, 200, { ok: true, provider: PROVIDER, ...modelPreferenceView(state, config.defaultEffort || 'medium', config.deepThink === true) })
  })

  register('/model-preferences', async (req, res) => {
    if ((req.method || 'GET') !== 'POST') return json(res, 405, { ok: false, error: 'method not allowed' })
    const body = await readBody(req)
    try {
      await store.update((draft) => {
        const preference = normalizeModelPreference(draft, body?.key, body?.preference, config.defaultEffort || 'medium', config.deepThink === true)
        const settings = draft.settings && typeof draft.settings === 'object' && !Array.isArray(draft.settings) ? draft.settings : {}
        const current = settings.modelPreferences && typeof settings.modelPreferences === 'object' && !Array.isArray(settings.modelPreferences) ? settings.modelPreferences : {}
        draft.settings = { ...settings, modelPreferences: { ...current, [body.key]: preference } }
        return draft
      })
      emitModelsUpdated()
      const state = await store.read()
      return json(res, 200, { ok: true, provider: PROVIDER, ...modelPreferenceView(state, config.defaultEffort || 'medium', config.deepThink === true) })
    } catch (err) {
      if (err instanceof ModelPreferenceError || err?.name === 'ModelPreferenceError') return json(res, 400, { ok: false, error: err.message })
      throw err
    }
  })

  register('/settings', async (req, res) => {
    if ((req.method || 'GET') === 'GET') return json(res, 200, { ok: true, config })
    if ((req.method || 'GET') === 'POST') {
      let editor = ctx?.configEditor
      if (!editor && typeof ctx?.get === 'function') {
        try { editor = ctx.get('configEditor') } catch { editor = null }
      }
      const entry = ctx?.fiber?.entry
      if (!editor || entry === undefined) {
        return json(res, 501, { ok: false, error: '当前宿主不支持持久化插件配置（configEditor 不可用）。' })
      }
      const body = await readBody(req)
      try {
        const withoutRetired = (value) => {
          if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
          const { showPointsCapsule: _capsule, autoRelayFallback: _fallback, ...rest } = value
          return rest
        }
        const patchBody = withoutRetired(body)
        const blocked = Object.keys(patchBody).find((key) => !EDITABLE_SETTINGS.has(key))
        if (blocked) return json(res, 400, { ok: false, error: `配置项 ${blocked} 不支持在设置页修改。` })
        // Validate the full merged candidate before touching persisted config.
        const next = parseConfig({ ...withoutRetired(config), ...patchBody })
        const persistedPatch = {}
        for (const key of Object.keys(patchBody)) persistedPatch[key] = next[key]
        await editor.edit(entry, (current) => ({ ...withoutRetired(current), ...persistedPatch }))
        Object.assign(config, next)
        invalidateReadings()
        emitModelsUpdated()
        return json(res, 200, { ok: true, config: next })
      } catch (err) {
        return json(res, 400, { ok: false, error: err?.message ?? String(err) })
      }
    }
    return json(res, 405, { ok: false, error: 'method not allowed' })
  })

  register('/version', async (req, res) => {
    if ((req.method || 'GET') !== 'GET') return json(res, 405, { ok: false, error: 'method not allowed' })
    return json(res, 200, {
      ok: true, plugin: 'dsh-connect-doubaowork', version: PACKAGE_VERSION, provider: PROVIDER, apiPrefix: API_PREFIX,
      capabilities: [
        'auth.browser', 'auth.import-existing', 'pool', 'readings',
        'relay.cdp-fallback', 'continuation.incremental', 'tools.bridged',
        'model.preferences', 'diagnostics', 'sdk.info',
      ],
    })
  })

  register('/status', async (req, res) => {
    if ((req.method || 'GET') !== 'GET') return json(res, 405, { ok: false, error: 'method not allowed' })
    const state = await store.read()
    const acc = activeAccountOf(state)
    const accId = acc ? accountIdOf(acc) : 'default'
    const list = state.accounts ?? (state.account ? [state.account] : [])
    const byId = new Map(list.map((a) => [accountIdOf(a), a]))
    const members = Array.isArray(state.pool?.members) ? state.pool.members : list.map((a) => accountIdOf(a))
    const circMap = {}
    for (const a of list) { const id = accountIdOf(a); circMap[id] = await circuit.status(id) }
    const pool = poolSnapshot(state, circMap).map((entry) => {
      const snap = readingSnapshot(entry.id)
      const account = byId.get(entry.id)
      const login = auth.describe(account)
      const rawCooldown = entry.cooldown
      const until = Number(rawCooldown?.until || 0)
      const cooldown = rawCooldown ? {
        kind: rawCooldown.kind || (rawCooldown.open ? 'risk' : 'cooldown'),
        until,
        remainingMs: Math.max(0, until - Date.now()),
        reason: String(rawCooldown.reason || ''),
      } : null
      const active = entry.id === accId
      const inPool = members.includes(entry.id)
      let code = 'standby'
      if (entry.disabled) code = 'disabled'
      else if (login.state === 'rejected') code = 'login-invalid'
      else if (login.state === 'expired') code = 'login-expired'
      else if (cooldown) code = 'cooling'
      else if (login.state === 'renewing') code = 'renewing'
      else if (active) code = 'active'
      else if (!inPool) code = 'out-of-pool'
      return {
        ...entry,
        ...accountNicknameView(state, account, entry.id),
        active,
        inPool,
        cooldown,
        login,
        eligible: !entry.disabled && inPool && !cooldown && login.state !== 'rejected' && login.state !== 'expired',
        status: { code, reasonCode: login.reasonCode || cooldown?.reason || '' },
        readings: { quota: snap.quota ?? null, points: snap.points ?? null },
      }
    })
    return json(res, 200, {
      ok: true, provider: PROVIDER, registered: Boolean(ctx?.llm?.registerAdapter),
      hasAccount: Boolean(acc), identity: acc ? validateIdentity(acc) : { ok: false, reason: '未配置账号' },
      channel: channel.snapshot(), circuit: await circuit.status(accId), pool,
      poolEnabled: state.pool?.enabled !== false,
      login: acc ? auth.describe(acc) : null,
      relay: relayAvailability({ port: config.cdpPort }), lastTurn: adapter.lastTurn, traffic: adapter.trafficSnapshot(), config,
      readings: readingSnapshot(accId),
      modelCount: Array.isArray(state.models) ? state.models.length : 0,
      models: Array.isArray(state.models) ? state.models.slice(0, 12).map((m) => ({ key: m.key, name: m.name, window: m.window, rateText: m.rateText })) : [],
    })
  })

  register('/diagnostics', async (req, res) => {
    if ((req.method || 'GET') !== 'GET') return json(res, 405, { ok: false, error: 'method not allowed' })
    const state = await store.read()
    const acc = activeAccountOf(state)
    const accId = acc ? accountIdOf(acc) : 'default'
    return json(res, 200, {
      ok: true, provider: PROVIDER, version: PACKAGE_VERSION, registered: Boolean(ctx?.llm?.registerAdapter),
      hasAccount: Boolean(acc), identity: acc ? validateIdentity(acc) : { ok: false, reason: '未配置账号' },
      channel: channel.snapshot(), circuit: await circuit.status(accId),
      pool: poolSnapshot(state).map((entry) => {
        const account = (state.accounts ?? []).find((a) => accountIdOf(a) === entry.id)
        return { ...entry, login: account ? auth.describe(account) : null }
      }),
      relay: relayAvailability({ port: config.cdpPort }),
      lastTurn: adapter.lastTurn, traffic: adapter.trafficSnapshot(), sessions: await adapter.conversationStats(), config,
      readings: readingSnapshot(accId),
    })
  })

  // Optional background catalog refresh (0 disables).
  const armRefresh = () => {
    if (refreshTimer) clearTimeout(refreshTimer)
    refreshTimer = undefined
    if (stopped || config.autoRefreshMinutes <= 0) return
    refreshTimer = setTimeout(async () => {
      try { await doRead('quota', false).catch(() => {}) } finally { armRefresh() }
    }, config.autoRefreshMinutes * 60_000)
    refreshTimer.unref?.()
  }
  armRefresh()

  void store.read().then(() => auth.schedule()).catch((err) => logger.warn?.('dsh-connect-doubaowork: state read failed', err))

  return { adapter, store, channel, circuit, auth, config }
}

function buildPanelHtml({ config, state, pool, circuit, readings, channel }) {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  const quota = readings?.quota?.value
  const points = readings?.points?.value
  const rows = pool.map((a, i) => `<tr><td>${i + 1}</td><td>${esc(a.identity?.source || 'unknown')}</td><td>${a.disabled ? 'disabled' : 'enabled'}</td></tr>`).join('')
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>豆包工作面板</title><style>body{font:14px/1.6 system-ui,sans-serif;max-width:780px;margin:24px auto;padding:0 16px;color:#1f2328}h1{font-size:20px}h2{font-size:16px;margin-top:24px}table{border-collapse:collapse;width:100%}td,th{border:1px solid #d0d7de;padding:6px 8px;text-align:left}button{cursor:pointer;padding:6px 12px;margin-right:6px}#msg{margin-top:8px;color:#57606a}</style></head><body>` +
    `<h1>dsh-connect-doubaowork 豆包工作面板</h1>` +
    `<p>账号池：${pool.length} 个 | 并发：${esc(JSON.stringify(channel))} | 熔断：${circuit.open ? '冷却中 ' + Math.ceil(circuit.remainingMs / 60000) + ' 分钟' : '正常'}</p>` +
    `<h2>账号登录与身份认证</h2>` +
    `<p><button onclick="startLogin()">唤醒浏览器扫码登录</button><button onclick="importExisting()">从本机已有登录态导入</button><span id="login-status"></span></p>` +
    `<div id="msg"></div>` +
    `<h2>账号池（按账号独立设备指纹隔离）</h2><table><thead><tr><th>#</th><th>身份来源</th><th>状态</th></tr></thead><tbody>${rows || '<tr><td colspan="3">尚未配置账号</td></tr>'}</tbody></table>` +
    `<h2>只读额度与点数</h2><p>套餐剩余：${quota?.remainingAmount ?? '（未刷新）'} / 总额：${quota?.totalAmount ?? '（未刷新）'} | 点数条数：${points?.count ?? '（未刷新）'}</p><p><button onclick="refreshReading('quota')">刷新额度</button><button onclick="refreshReading('points')">刷新点数</button><button onclick="refreshReading('menu')">刷新模型目录</button><button onclick="resumeCircuit()">解除本地风控熔断</button></p>` +
    `<h2>设置</h2><p>maxConcurrent=${config.maxConcurrent} · minIntervalMs=${config.minIntervalMs} · jitterMs=${config.jitterMs} · idleTimeout=${config.idleTimeoutSeconds}s · requestTimeout=${config.requestTimeoutSeconds}s · deepThink=${config.deepThink} · defaultEffort=${esc(config.defaultEffort)}</p>` +
    `<script>` +
    `const API='/plugins/dsh-connect-doubaowork';` +
    `const msg=(t)=>document.getElementById('msg').textContent=t;` +
    `async function post(p,b={}){const r=await fetch(API+p,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(b)});return r.json();}` +
    `async function startLogin(){const j=await post('/auth/browser/start');document.getElementById('login-status').textContent=' 等待浏览器登录…';const t=setInterval(async()=>{const s=await (await fetch(API+'/auth/browser/status')).json();const job=s.job||{};document.getElementById('login-status').textContent=' '+job.status;if(job.status==='done'){clearInterval(t);location.reload();}else if(job.status==='error'){clearInterval(t);msg(job.error||'登录失败');}},1500);}` +
    `async function importExisting(){const r=await post('/auth/import-existing');if(r.ok)location.reload();else msg(r.error||'导入失败');}` +
    `async function refreshReading(k){const r=await post('/readings/'+k,{force:true});if(r.ok)location.reload();else msg(r.error||'刷新失败');}` +
    `async function resumeCircuit(){const r=await post('/circuit/resume',{});if(r.ok)location.reload();else msg(r.error||'操作失败');}` +
    `</script>` +
    `</body></html>`
}

export { DoubaoWorkAdapter, createChannel, createCircuitBreaker, createStateStore }
export { candidateAccounts, cooldownOf, markFailure, markSuccess } from './lib/pool.mjs'
