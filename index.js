/**
 * DSH host half of dsh-connect-doubaowork.
 *
 * Registers one `llm` provider route, exposes loopback JSON diagnostics/control
 * routes on the host web server, and keeps settings + session table in the
 * plugin's own atomic state store.
 */
import { DoubaoWorkAdapter } from './lib/adapter.mjs'
import { createChannel } from './lib/channel.mjs'
import { createCircuitBreaker } from './lib/circuit.mjs'
import { accountIdOf, validateIdentity } from './lib/identity.mjs'
import { openRelayCompletion, relayAvailability } from './lib/relay.mjs'
import { createStateStore } from './lib/store.mjs'

export const name = 'dsh-connect-doubaowork'
export const PROVIDER = 'doubaowork'
export const PROVIDER_NAME = '豆包工作'
export const API_PREFIX = '/plugins/dsh-connect-doubaowork'
export const inject = ['llm']

function readConfig(raw) {
  const value = raw && typeof raw === 'object' ? raw : {}
  const num = (v, fb, min, max) => {
    const n = Number(v)
    if (!Number.isFinite(n)) return fb
    return Math.min(max, Math.max(min, Math.trunc(n)))
  }
  return {
    maxConcurrent: num(value.maxConcurrent, 1, 1, 4),
    minIntervalMs: num(value.minIntervalMs, 1500, 0, 60_000),
    jitterMs: num(value.jitterMs, 500, 0, 15_000),
    idleTimeoutSeconds: num(value.idleTimeoutSeconds, 45, 5, 600),
    requestTimeoutSeconds: num(value.requestTimeoutSeconds, 120, 10, 1800),
    riskCooldownMinutes: num(value.riskCooldownMinutes, 60, 1, 1440),
    autoRelayFallback: value.autoRelayFallback !== false,
    deepThink: value.deepThink === true,
    defaultEffort: ['low', 'medium', 'high', 'xhigh', 'max'].includes(value.defaultEffort) ? value.defaultEffort : 'medium',
    cdpPort: num(value.cdpPort, 9333, 1024, 65535),
  }
}

export function apply(ctx, rawConfig = {}) {
  const config = readConfig(rawConfig)
  const store = createStateStore()
  const logger = ctx?.logger ?? console
  const channel = createChannel({
    maxConcurrent: () => config.maxConcurrent,
    minIntervalMs: () => config.minIntervalMs,
    jitterMs: () => config.jitterMs,
  })
  const circuit = createCircuitBreaker({
    cooldownMs: () => config.riskCooldownMinutes * 60_000,
  })
  const adapter = new DoubaoWorkAdapter({ store, channel, circuit, config })

  const routes = []
  let releaseAdapter = () => {}
  let stopped = false
  if (typeof ctx?.effect === 'function') {
    ctx.effect(() => () => {
      stopped = true
      for (const dispose of routes) { try { dispose() } catch { /* gone */ } }
      try { releaseAdapter() } catch { /* gone */ }
      channel.dispose()
    }, 'dsh-connect-doubaowork: resources')
  }

  if (ctx?.llm?.registerAdapter) {
    releaseAdapter = ctx.llm.registerAdapter([PROVIDER], adapter)
  }

  const json = (res, status, body) => {
    const text = JSON.stringify(body)
    res.writeHead?.(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(text) })
    res.end?.(text)
  }
  const readBody = async (req) => {
    const chunks = []
    for await (const chunk of req) chunks.push(Buffer.from(chunk))
    if (!chunks.length) return {}
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { return {} }
  }

  const register = (path, handler) => {
    if (!ctx?.webServer?.register) return
    routes.push(ctx.webServer.register({
      kind: 'exact',
      path: `${API_PREFIX}${path}`,
      auth: 'required',
      handler: async (req, res) => {
        try { await handler(req, res) } catch (err) { json(res, 500, { ok: false, error: err?.message ?? String(err) }) }
      },
    }))
  }

  register('/status', async (req, res) => {
    if ((req.method || 'GET') !== 'GET') return json(res, 405, { ok: false, error: 'method not allowed' })
    const state = await store.read()
    const account = state.account
    const accountId = account ? accountIdOf(account) : 'default'
    return json(res, 200, {
      ok: true,
      provider: PROVIDER,
      registered: Boolean(ctx?.llm?.registerAdapter),
      hasAccount: Boolean(account),
      identity: account ? validateIdentity(account) : { ok: false, reason: '未配置账号' },
      channel: channel.snapshot(),
      circuit: await circuit.status(accountId),
      relay: relayAvailability({ port: config.cdpPort }),
      lastTurn: adapter.lastTurn,
      config,
    })
  })

  register('/account', async (req, res) => {
    if ((req.method || 'GET') === 'GET') {
      const state = await store.read()
      if (!state.account) return json(res, 200, { ok: true, configured: false })
      const check = validateIdentity(state.account)
      return json(res, 200, {
        ok: true,
        configured: true,
        accountId: accountIdOf(state.account),
        identityValid: check.ok,
        identityReason: check.ok ? '' : check.reason,
        identitySource: state.account.identity?.source ?? '',
        cookieKeys: Object.keys(state.account.cookies ?? {}),
      })
    }
    if ((req.method || 'GET') === 'POST') {
      const body = await readBody(req)
      const account = body?.account
      if (!account || typeof account !== 'object') return json(res, 400, { ok: false, error: 'missing account object' })
      const check = validateIdentity(account)
      if (!check.ok) return json(res, 400, { ok: false, error: check.reason })
      await store.update((draft) => { draft.account = account; return draft })
      return json(res, 200, { ok: true, accountId: accountIdOf(account) })
    }
    return json(res, 405, { ok: false, error: 'method not allowed' })
  })

  register('/circuit/resume', async (req, res) => {
    if ((req.method || 'GET') !== 'POST') return json(res, 405, { ok: false, error: 'method not allowed' })
    const state = await store.read()
    const id = state.account ? accountIdOf(state.account) : 'default'
    await circuit.resume(id)
    return json(res, 200, { ok: true, resumed: id })
  })

  register('/diagnostics', async (req, res) => {
    if ((req.method || 'GET') !== 'GET') return json(res, 405, { ok: false, error: 'method not allowed' })
    const state = await store.read()
    const account = state.account
    const accountId = account ? accountIdOf(account) : 'default'
    return json(res, 200, {
      ok: true,
      provider: PROVIDER,
      channel: channel.snapshot(),
      circuit: await circuit.status(accountId),
      relay: relayAvailability({ port: config.cdpPort }),
      lastTurn: adapter.lastTurn,
      sessions: await adapter.conversationStats(),
      config,
    })
  })

  void store.read().catch((err) => logger.warn?.('dsh-connect-doubaowork: state read failed', err))

  return { adapter, store, channel, circuit, config, routes }
}

export { DoubaoWorkAdapter, createChannel, createCircuitBreaker, createStateStore }
