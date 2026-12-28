import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import vm from 'node:vm'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const API = '/plugins/dsh-connect-doubaowork'

function loadClientModule() {
  const code = readFileSync(join(root, 'client.js'), 'utf8')
  let loaded = null
  const win = globalThis.window && typeof globalThis.window.addEventListener === 'function'
    ? globalThis.window
    : {}
  win.__ModuleLoader__ = { load(spec) { loaded = spec } }
  const sandbox = {
    window: win,
    console,
    fetch: globalThis.fetch,
    setInterval: globalThis.setInterval,
    clearInterval: globalThis.clearInterval,
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
  }
  vm.runInNewContext(code, sandbox, { filename: 'client.js' })
  assert.ok(loaded, 'module loader was not invoked')
  assert.equal(loaded.id, 'dsh-connect-doubaowork')
  assert.equal(typeof loaded.factory, 'function')
  return loaded
}

function createLocaleService(locale = 'zh') {
  const dicts = {}
  return {
    locale,
    registered: null,
    register(ns, pair) { dicts[ns] = pair; this.registered = pair; return () => {} },
    bind(ns) { return (key) => dicts[ns]?.[this.locale]?.[key] ?? key },
  }
}

function createSlotContext(localeService, options) {
  const modelDirectories = options && options.modelDirectories
  const slots = new Map()
  let effectCleanup = null
  const ctx = {
    locale: localeService,
    modelDirectories,
    slots: {
      register(meta, component) { slots.set(meta.name, { meta, component }); return () => {} },
      inject(name, fn) { fn(); return () => {} },
    },
    effect(fn) { effectCleanup = fn(); return () => {} },
  }
  return { ctx, getSlot: (name) => slots.get(name), cleanup: () => effectCleanup?.() }
}

function sameDeps(a, b) {
  if (!a || !b || a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false
  return true
}

/** Small synchronous React hook renderer: components render into host nodes, effects run after commit. */
function createRenderer() {
  const roots = new Map()
  let activeInst = null
  let activeInstances = null
  let hookIndex = 0
  let pendingEffects = []
  let seen = null
  const React = {
    createElement(type, props, ...children) { return { el: true, type, props: props || {}, children } },
    useState(initial) {
      const inst = activeInst
      const i = hookIndex++
      if (!(i in inst.states)) inst.states[i] = typeof initial === 'function' ? initial() : initial
      return [inst.states[i], (value) => { inst.states[i] = typeof value === 'function' ? value(inst.states[i]) : value }]
    },
    useRef(initial) {
      const inst = activeInst
      const i = hookIndex++
      if (!(i in inst.refs)) inst.refs[i] = { current: initial }
      return inst.refs[i]
    },
    useCallback(fn, deps) {
      const inst = activeInst
      const i = hookIndex++
      const prev = inst.callbacks[i]
      if (prev && sameDeps(prev.deps, deps)) return prev.fn
      inst.callbacks[i] = { fn, deps }
      return fn
    },
    useEffect(fn, deps) {
      const inst = activeInst
      const i = hookIndex++
      const prev = inst.effects[i]
      if (!prev || !sameDeps(prev.deps, deps)) {
        inst.effects[i] = { fn, deps, cleanup: prev ? prev.cleanup : undefined }
        pendingEffects.push({ inst, i })
      }
    },
  }

  function expand(node) {
    if (node === null || node === undefined || typeof node === 'boolean') return null
    if (typeof node === 'string' || typeof node === 'number') return node
    if (Array.isArray(node)) return node.map(expand).filter((item) => item !== null)
    if (!node || !node.el) return node
    const { type, props, children } = node
    if (typeof type === 'function') {
      let inst = activeInstances.get(type)
      if (!inst) { inst = { states: [], refs: [], callbacks: [], effects: [] }; activeInstances.set(type, inst) }
      seen.add(type)
      const previousInst = activeInst
      const previousHook = hookIndex
      activeInst = inst
      hookIndex = 0
      let output
      try {
        output = type({ ...props, children: children.length > 1 ? children : children[0] })
      } finally {
        activeInst = previousInst
        hookIndex = previousHook
      }
      return expand(output)
    }
    const flat = []
    const add = (child) => {
      if (Array.isArray(child)) child.forEach(add)
      else if (child !== null && child !== undefined && child !== false && child !== true) flat.push(expand(child))
    }
    children.forEach(add)
    return { tag: type, props, children: flat }
  }

  function render(rootId, component, props = {}) {
    let root = roots.get(rootId)
    if (!root) { root = { instances: new Map() }; roots.set(rootId, root) }
    activeInstances = root.instances
    seen = new Set()
    pendingEffects = []
    const tree = expand(React.createElement(component, props))
    for (const [type, inst] of [...root.instances]) {
      if (seen.has(type)) continue
      for (const effect of inst.effects) {
        if (effect && typeof effect.cleanup === 'function') { try { effect.cleanup() } catch { /* ignore */ } effect.cleanup = undefined }
      }
      root.instances.delete(type)
    }
    for (const { inst, i } of pendingEffects) {
      const effect = inst.effects[i]
      if (!effect) continue
      if (typeof effect.cleanup === 'function') { try { effect.cleanup() } catch { /* ignore */ } effect.cleanup = undefined }
      const cleanup = effect.fn()
      effect.cleanup = typeof cleanup === 'function' ? cleanup : undefined
    }
    pendingEffects = []
    activeInstances = null
    seen = null
    return tree
  }

  function unmount(rootId) {
    const root = roots.get(rootId)
    if (!root) return
    for (const inst of root.instances.values()) {
      for (const effect of inst.effects) {
        if (effect && typeof effect.cleanup === 'function') { try { effect.cleanup() } catch { /* ignore */ } effect.cleanup = undefined }
      }
    }
    roots.delete(rootId)
  }

  return { React, render, unmount }
}

function collectTexts(node, out = []) {
  if (node === null || node === undefined || typeof node === 'boolean') return out
  if (typeof node === 'string' || typeof node === 'number') { out.push(String(node)); return out }
  if (Array.isArray(node)) { node.forEach((child) => collectTexts(child, out)); return out }
  if (node.children) node.children.forEach((child) => collectTexts(child, out))
  return out
}

function textOf(node) { return collectTexts(node).join(' ') }

function findHost(node, predicate, out = []) {
  if (!node || Array.isArray(node) || typeof node !== 'object') return out
  if (node.tag && predicate(node)) out.push(node)
  if (node.children) for (const child of node.children) findHost(child, predicate, out)
  return out
}

function countNodes(node) {
  if (!node || Array.isArray(node) || typeof node !== 'object') return 0
  let count = node.tag ? 1 : 0
  if (node.children) for (const child of node.children) count += countNodes(child)
  return count
}

function deepestWithText(tree, tag, text) {
  const nodes = findHost(tree, (node) => node.tag === tag && textOf(node).includes(text)
    && (findHost(node, (child) => child.tag === 'input' || child.tag === 'select').length > 0))
  nodes.sort((a, b) => countNodes(a) - countNodes(b))
  return nodes[0]
}

function findButton(tree, label) {
  return findHost(tree, (node) => node.tag === 'button' && textOf(node).includes(label))[0]
}

function tab(tree, label) {
  return findHost(tree, (node) => node.tag === 'button' && node.props.role === 'tab' && textOf(node).includes(label))[0]
}

const sleepTick = () => new Promise((resolve) => setImmediate(resolve))
async function flush(rounds = 4) { for (let i = 0; i < rounds; i++) await sleepTick() }

function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

function makeModelDirectories(initialVisible) {
  const visible = { ...initialVisible }
  const calls = []
  let snapshot = { status: 'idle', error: null, value: null }
  const publish = () => {
    snapshot = {
      status: 'ready',
      error: null,
      value: { groups: [{ id: 'doubaowork-v2', name: '豆包工作', models: Object.entries(visible)
        .filter(([, shown]) => shown).map(([id]) => ({ id, name: id })) }] },
    }
  }
  return {
    visible, calls,
    directories: {
      refreshCatalog() { calls.push('refresh'); publish(); return Promise.resolve() },
      catalogState: { getSnapshot: () => snapshot },
    },
  }
}

function makeWindow() {
  const listeners = new Map()
  class FakeCustomEvent {
    constructor(type, options) { this.type = type; this.detail = options?.detail }
  }
  return {
    CustomEvent: FakeCustomEvent,
    addEventListener(type, fn) { listeners.set(type, fn) },
    removeEventListener(type) { listeners.delete(type) },
    dispatchEvent(ev) { listeners.get(ev.type)?.(ev) },
  }
}

function makeFixtures() {
  const status = {
    hasAccount: true,
    config: {
      maxConcurrent: 1, minIntervalMs: 1500, jitterMs: 500, idleTimeoutSeconds: 45, requestTimeoutSeconds: 120,
      defaultEffort: 'medium', deepThink: false, autoRelayFallback: true, estimateUsage: true,
    },
    circuit: { open: false }, readings: {
      quota: { value: { remainingAmount: 6705, totalAmount: null, windows: [{ name: '活动赠送额度', windowType: '3', total: 6900, used: 195, remaining: 6705, percent: 2, endTime: 1799389430754 }] } },
      points: { value: { available: true, count: 4, pointsCount: 0, connectorsCount: 4, status: 'complete' } },
    },
    pool: [
      {
        id: 'abcd1234ef567890', source: 'web', disabled: false, cooldown: null, active: true,
        readings: {
          quota: { value: { remainingAmount: 6705, totalAmount: null, windows: [{ name: '活动赠送额度', windowType: '3', total: 6900, used: 195, remaining: 6705, percent: 2, endTime: 1799389430754 }], fetchedAt: 1700000000000 }, error: '', at: 1700000000000, errorAt: 0 },
          points: { value: { available: true, count: 4, pointsCount: 0, connectorsCount: 4, status: 'complete' }, error: '', at: 1700000000000, errorAt: 0 },
        },
      },
      {
        id: '0123456789abcdef', source: 'desktop', disabled: true, cooldown: null, active: false,
        readings: {
          quota: { value: { remainingAmount: 2100, totalAmount: 2100, windows: [{ name: '每日额度', total: 2100, used: 0, remaining: 2100, percent: 0, endTime: 1799389430754 }], fetchedAt: 1700000001000 }, error: '', at: 1700000001000, errorAt: 0 },
          points: { value: { available: true, count: 7, pointsCount: 3, connectorsCount: 4, status: 'complete' }, error: '点数读取暂时失败', at: 1700000001000, errorAt: 1700000002000 },
        },
      },
      {
        id: 'fedcba9876543210', source: 'web', disabled: false, cooldown: null, active: false,
        readings: {
          quota: { value: { remainingAmount: null, totalAmount: null, windows: [], fetchedAt: 1700000003000 }, error: '', at: 1700000003000, errorAt: 0 },
          points: { value: { available: false, count: 0 }, error: '', at: 1700000003000, errorAt: 0 },
        },
      },
      {
        id: '0011223344556677', source: 'desktop', disabled: false, cooldown: null, active: false,
        readings: { quota: null, points: { value: null, error: '点数接口返回 HTTP 429', at: 0, errorAt: 1700000004000 } },
      },
      {
        id: '8899aabbccddeeff', source: 'web', disabled: false, cooldown: null, active: false,
        readings: {
          quota: { value: { remainingAmount: null, totalAmount: null, windows: [{ name: '每日赠送', total: null, used: null, remaining: 850, percent: null, endTime: null }], fetchedAt: 1700000005000 }, error: '', at: 1700000005000, errorAt: 0 },
          points: { value: { available: true, count: 4, pointsCount: null, connectorsCount: 4, points: [], connectors: [{}, {}, {}, {}], status: 'complete' }, error: '', at: 1700000005000, errorAt: 0 },
        },
      },
    ],
    modelCount: 2,
    models: [{ name: 'Alpha' }, { name: 'Beta' }],
  }
  const models = {
    ok: true,
    provider: 'doubaowork-v2',
    catalog: [
      { key: 'alpha', name: 'Alpha', window: 128000, rateText: 'fast', levels: ['low', 'medium', 'high'], defaultEffort: 'high' },
      { key: 'beta', name: 'Beta', window: 0, rateText: '', levels: ['low', 'medium', 'high', 'xhigh', 'max'] },
    ],
    effective: {
      alpha: { key: 'alpha', visible: true, supportsImages: false, deepThink: false, efforts: ['low', 'medium', 'high'], defaultEffort: 'high' },
      beta: { key: 'beta', visible: true, supportsImages: false, deepThink: false, efforts: ['low', 'medium', 'high', 'xhigh', 'max'], defaultEffort: 'medium' },
    },
    globalDefaultEffort: 'medium',
    inheritedDeepThink: false,
  }
  const diagnostics = {
    ok: true, provider: 'doubaowork-v2', version: '0.1.0', registered: true,
    hasAccount: true, identity: { ok: true },
    channel: { started: 3, completed: 2, queued: 1, busyRefusals: 0, throttledMs: 1500 },
    circuit: { open: false }, relay: { available: false, hasBrowser: true, hasCookies: false },
    lastTurn: { account: 'abcd1234', transport: 'direct', continuation: true, bytes: 42, ttftMs: 100, totalMs: 250, reason: 'stop' },
    sessions: { active: 2 },
    config: status.config,
    readings: {
      quota: { value: {}, error: '', at: 1700000000000 },
      points: { value: null, error: '读取点数失败', at: 0 },
      menu: { value: [{ key: 'alpha' }], error: '', at: 1700000000000 },
    },
  }
  const version = {
    ok: true, plugin: 'dsh-connect-doubaowork', version: '0.1.0', provider: 'doubaowork-v2', apiPrefix: API,
    capabilities: ['auth.browser', 'auth.import-existing', 'pool', 'readings', 'relay.cdp-fallback', 'continuation.incremental', 'tools.bridged', 'model.preferences', 'diagnostics', 'sdk.info'],
  }
  return { status, models, diagnostics, version }
}

async function withClient(locale, options, run) {
  const fixtures = makeFixtures()
  const calls = []
  const fakeWindow = makeWindow()
  const respond = (data, status = 200) => ({ status, text: async () => JSON.stringify(data) })
  let catalogSnapshot = { status: 'idle', error: null, value: null }
  const defaultModelDirectories = {
    async refreshCatalog() {
      catalogSnapshot = {
        status: 'ready',
        error: null,
        value: { groups: [{ id: 'doubaowork-v2', name: '豆包工作', models: fixtures.models.catalog
          .filter((model) => !fixtures.models.effective[model.key] || fixtures.models.effective[model.key].visible !== false)
          .map((model) => ({ id: model.key, name: model.name })) }] },
      }
    },
    catalogState: { getSnapshot: () => catalogSnapshot },
  }
  const hasCustomDirectories = options && Object.prototype.hasOwnProperty.call(options, 'modelDirectories')
  const effectiveOptions = { ...(options || {}), modelDirectories: hasCustomDirectories ? options.modelDirectories : defaultModelDirectories }
  const fetchImpl = async (url, opts = {}) => {
    const method = opts.method || 'GET'
    const body = opts.body ? JSON.parse(opts.body) : undefined
    const suffix = String(url).replace(API, '')
    calls.push({ suffix, method, body })
    if (options?.fetch) {
      const handled = await options.fetch({ suffix, method, body, fixtures, calls })
      if (handled) return handled
    }
    if (suffix === '/status') return respond(fixtures.status)
    if (suffix === '/models') return respond({ ok: true, provider: fixtures.models.provider, ...fixtures.models })
    if (suffix === '/model-preferences' && method === 'POST') {
      fixtures.models.effective[body.key] = { key: body.key, ...body.preference }
      return respond({ ok: true, provider: fixtures.models.provider, ...fixtures.models })
    }
    if (suffix === '/settings' && method === 'POST') {
      fixtures.status.config = { ...fixtures.status.config, ...body }
      if (body.defaultEffort) {
        fixtures.models.globalDefaultEffort = body.defaultEffort
        fixtures.models.effective.beta = { ...fixtures.models.effective.beta, defaultEffort: body.defaultEffort }
      }
      return respond({ ok: true, config: fixtures.status.config })
    }
    if (suffix === '/diagnostics') return respond(fixtures.diagnostics)
    if (suffix === '/version') return respond(fixtures.version)
    if (suffix === '/circuit/resume' && method === 'POST') {
      fixtures.diagnostics.circuit = { open: false }
      return respond({ ok: true, resumed: 'default' })
    }
    if (suffix === '/readings/points' && method === 'GET') return respond({ ok: true, reading: { value: { count: 4, pointsCount: 4, connectorsCount: 0 }, error: '' } })
    if (suffix === '/readings/menu' && method === 'POST') return respond({ ok: true, kind: 'menu', value: [] })
    return respond({ ok: true })
  }
  const prev = { window: globalThis.window, fetch: globalThis.fetch }
  globalThis.window = fakeWindow
  globalThis.fetch = fetchImpl
  try {
    const loaded = loadClientModule()
    const renderer = createRenderer()
    const plugin = loaded.factory((id) => {
      if (id === 'react') return renderer.React
      throw new Error('unexpected require: ' + id)
    })
    const localeService = createLocaleService(locale)
    const { ctx, getSlot, cleanup } = createSlotContext(localeService, effectiveOptions)
    plugin.apply(ctx)
    const settingsSlot = getSlot('settings.section')
    const renderSettings = () => renderer.render('settings', settingsSlot.component, settingsSlot.meta.inject())
    const switchTo = async (label) => {
      let tree = renderSettings()
      const button = tab(tree, label)
      assert.ok(button, 'tab not found: ' + label)
      button.props.onClick()
      tree = renderSettings()
      await flush()
      return renderSettings()
    }
    try {
      await run({ fixtures, calls, renderer, renderSettings, switchTo, localeService, settingsSlot })
    } finally {
      renderer.unmount('settings')
      cleanup()
    }
  } finally {
    globalThis.window = prev.window
    globalThis.fetch = prev.fetch
  }
}

test('client.js loads via window.__ModuleLoader__ and registers localized settings.section', () => {
  const loaded = loadClientModule()
  const locale = createLocaleService('zh')
  const plugin = loaded.factory((id) => {
    if (id === 'react') return createRenderer().React
    throw new Error('unexpected require: ' + id)
  })
  assert.equal(plugin.name, 'dsh-connect-doubaowork-client')
  assert.deepEqual(Array.from(plugin.inject), ['slots', 'locale', 'modelDirectories'])

  const { ctx, getSlot, cleanup } = createSlotContext(locale)
  plugin.apply(ctx)
  const slot = getSlot('settings.section')
  assert.ok(slot, 'settings.section was not registered')
  assert.equal(slot.meta.name, 'settings.section')
  assert.equal(slot.meta.id, 'dsh-connect-doubaowork')
  assert.equal(slot.meta.locale, 'dsh-connect-doubaowork')
  assert.equal(slot.meta.label(), '豆包工作')
  assert.equal(typeof slot.meta.inject, 'function')
  assert.equal(slot.meta.inject().t('title'), '豆包工作')
  assert.equal(locale.registered.en.title, 'Doubao Work')
  assert.equal(locale.registered.zh.cookieHint, undefined)
  assert.equal(locale.registered.en.saveCookie, undefined)
  assert.equal(typeof slot.component, 'function')
  assert.equal(getSlot('conversation.composer.dock'), undefined, 'removed capsule must not register a composer slot')
  assert.equal(locale.registered.en.pointsCapsule, undefined)
  assert.equal(locale.registered.zh.pointsCapsule, undefined)
  cleanup()
})

test('settings page exposes five localized tabs and keeps account functions under Account', async () => {
  for (const [localeId, labels, expected] of [
    ['zh', ['账号', '模型', '能力', '诊断', 'SDK'], {
      login: '账号登录与身份认证', browser: '唤醒浏览器扫码登录', pool: '账号池', quota: '剩余额度：6,705', current: '当前账号',
      models: '支持图片', diagnostics: '上一轮请求', sdk: 'CLI 命令', imageNotice: '仅向宿主声明模型能力',
    }],
    ['en', ['Account', 'Models', 'Capabilities', 'Diagnostics', 'SDK'], {
      login: 'Account sign-in and identity', browser: 'Open browser QR login', pool: 'Account pool', quota: 'Remaining quota: 6,705', current: 'Current account',
      models: 'Allow image attachments', diagnostics: 'Last request', sdk: 'CLI commands', imageNotice: 'only declares model capability',
    }],
  ]) {
    await withClient(localeId, null, async ({ renderSettings, switchTo }) => {
      let tree = renderSettings()
      const tabs = findHost(tree, (node) => node.props.role === 'tab')
      assert.deepEqual(tabs.map((node) => textOf(node)), labels)
      assert.equal(tabs[0].props['aria-selected'], 'true')
      assert.equal(tabs[1].props['aria-selected'], 'false')
      assert.ok(findHost(tree, (node) => node.props.role === 'tablist')[0].props['aria-label'])
      await flush()
      tree = renderSettings()
      let text = textOf(tree)
      assert.ok(text.includes(expected.login), localeId + ': ' + text.slice(0, 300))
      assert.ok(text.includes(expected.browser))
      assert.ok(text.includes(expected.pool))
      assert.ok(text.includes(expected.quota))
      assert.ok(text.includes(expected.current))
      assert.equal(findHost(tree, (node) => node.tag === 'input' && node.props.type === 'checkbox').length, 0, 'Account must not render the retired capsule toggle')
      assert.equal(text.includes(localeId === 'zh' ? '积分胶囊' : 'points capsule'), false)
      assert.equal(text.includes(expected.diagnostics), false, 'diagnostics content must not render in Account')
      assert.equal(text.includes(expected.sdk), false, 'SDK content must not render in Account')
      assert.equal(text.includes(expected.models), false, 'Models content must not render in Account')

      tree = await switchTo(labels[1])
      text = textOf(tree)
      assert.ok(text.includes('Alpha') && text.includes('Beta'))
      assert.ok(text.includes(expected.models))
      assert.ok(text.includes(expected.imageNotice))
      assert.ok(findHost(tree, (node) => node.props.role === 'tabpanel').length === 1)
      assert.equal(text.includes(expected.login), false, 'Account content must not render in Models')

      tree = await switchTo(labels[2])
      text = textOf(tree)
      assert.ok(text.includes(localeId === 'zh' ? '已接入能力' : 'Implemented capabilities'))
      assert.ok(text.includes(localeId === 'zh' ? '浏览器扫码登录' : 'Browser QR sign-in'))
      assert.ok(text.includes(localeId === 'zh' ? '没有实际的图片上传' : 'no actual image upload'))

      tree = await switchTo(labels[3])
      text = textOf(tree)
      assert.ok(text.includes(expected.diagnostics))
      assert.ok(text.includes(localeId === 'zh' ? '解除本地风控熔断' : 'Resume local risk circuit'))
      assert.ok(text.includes('direct'))
      assert.ok(text.includes(localeId === 'zh' ? '真增量续接' : 'incremental continuation'))
      assert.ok(text.includes('读取点数失败'))

      tree = await switchTo(labels[4])
      text = textOf(tree)
      assert.ok(text.includes(expected.sdk))
      assert.ok(text.includes('doubaowork-v2'))
      assert.ok(text.includes('/model-preferences'))
      assert.ok(text.includes('node scripts/capture-identity.mjs --login'))
      assert.equal(text.includes('sessionid'), false)
    })
  }
})

test('Account pool shows each account own quota and points, refreshes only its target, and keeps stale values on failure', async () => {
  const idA = 'abcd1234ef567890'
  const idB = '0123456789abcdef'
  const idC = 'fedcba9876543210'
  const gates = []
  const readingPosts = []
  await withClient('zh', {
    fetch: async ({ suffix, method, body, fixtures }) => {
      if (method === 'POST' && suffix === '/readings/quota' && body.accountId === idB) {
        readingPosts.push({ suffix, body })
        const gate = deferred()
        gates.push(gate)
        const result = await gate.promise
        if (!result) return null
        const parsed = JSON.parse(await result.text())
        fixtures.status.pool.find((row) => row.id === idB).readings.quota = {
          value: parsed.value, error: '', at: 1700000010000, errorAt: 0,
        }
        return result
      }
      if (method === 'POST' && suffix === '/readings/points' && body.accountId === idB) {
        readingPosts.push({ suffix, body })
        fixtures.status.pool.find((row) => row.id === idB).readings.points.error = '点数刷新失败：上游限流'
        return { status: 200, text: async () => JSON.stringify({ ok: false, error: '点数刷新失败：上游限流' }) }
      }
      return null
    },
  }, async ({ renderSettings, calls, fixtures }) => {
    const cardOf = (tree, short) => {
      const nodes = findHost(tree, (node) => node.tag === 'div' && textOf(node).includes(short) && findHost(node, (child) => child.tag === 'button').length >= 4)
      nodes.sort((a, b) => countNodes(a) - countNodes(b))
      return nodes[0]
    }
    let tree = renderSettings()
    await flush()
    tree = renderSettings()
    let text = textOf(tree)
    assert.equal(calls.filter((call) => call.suffix.startsWith('/readings/')).length, 0, 'opening Account must use cached readings, not contact upstream accounts')

    let cardA = cardOf(tree, 'abcd1234')
    let cardB = cardOf(tree, '01234567')
    let cardC = cardOf(tree, 'fedcba98')
    let cardD = cardOf(tree, '00112233')
    let cardE = cardOf(tree, '8899aabb')
    assert.ok(cardA && cardB && cardC && cardD && cardE, 'each account must have its own card')
    const textA = textOf(cardA)
    const textB = textOf(cardB)
    const textC = textOf(cardC)
    const textD = textOf(cardD)
    const textE = textOf(cardE)
    assert.ok(textA.includes('当前账号'))
    assert.ok(textA.includes('剩余额度：6,705'))
    assert.ok(!textA.includes('套餐剩余'), 'gift/other quota must not be mislabeled as a plan balance')
    assert.ok(textA.includes('额度窗口（1）'))
    assert.ok(textA.includes('活动赠送额度: 剩余 6,705 · 总额 6,900 · 已用 195 · 上游比例 2% · 到期 '))
    assert.ok(textA.includes('点数记录：0 条 · 技能/连接器：4 个'))
    assert.ok(textA.includes('读取于 '))
    assert.equal(textA.includes('更新于'), false, 'the timestamp is when the host read the snapshot, not an upstream update')
    assert.equal(textA.includes('当前账号') && textOf(tree).split('当前账号').length - 1, 1, 'only the active account is marked current')
    assert.ok(!textB.includes('当前账号'), 'reading values or active state must not leak from A to B')
    assert.ok(!textB.includes('6,705') && !textB.includes('点数记录：0 条'))
    assert.ok(!textA.includes('2,100'))
    assert.ok(textB.includes('（禁用）'))
    assert.ok(textB.includes('剩余额度：2,100'))
    assert.ok(textB.includes('每日额度: 剩余 2,100 · 总额 2,100 · 已用 0 · 上游比例 0%'))
    assert.ok(textB.includes('点数记录：3 条 · 技能/连接器：4 个'))
    assert.ok(textB.includes('⚠ 读取失败：点数读取暂时失败'), 'stale points must stay visible together with their error')

    // A successful snapshot with absent upstream fields is not "not refreshed".
    assert.ok(textC.includes('剩余额度：上游未返回'))
    assert.ok(textC.includes('点数记录：上游未返回 · 技能/连接器：上游未返回'))
    assert.ok(textC.includes('读取于 '))
    assert.equal(textC.includes('未刷新'), false, 'a successful response with missing fields must say upstream did not return them')
    assert.equal(textC.includes('暂无可用数据'), false)

    // No snapshot is unrefreshed; an error without an old value is unavailable, with its actual error.
    assert.ok(textD.includes('额度：未刷新，点击「刷新额度」读取。'))
    assert.ok(textD.includes('暂无可用数据'))
    assert.ok(textD.includes('⚠ 读取失败：点数接口返回 HTTP 429'))
    assert.equal(textD.includes('点数记录：'), false, 'a failed read without a value must not fabricate zero counts')

    // Missing subfields are omitted rather than zero-filled; a lone window can supply its own remaining value.
    assert.ok(textE.includes('剩余额度：850'))
    assert.ok(textE.includes('每日赠送: 剩余 850'))
    assert.equal(textE.includes('总额'), false)
    assert.equal(textE.includes('已用'), false)
    assert.equal(textE.includes('上游比例'), false)
    assert.equal(textE.includes('到期'), false)
    assert.ok(textE.includes('点数记录：上游未返回 · 技能/连接器：4 个'), 'an explicit missing count must not fall back to the empty compatibility array')
    assert.equal(textOf(tree).includes('只读额度与点数'), false, 'the old aggregate quota/points card must be removed')
    for (const card of [cardA, cardB, cardC, cardD, cardE]) {
      assert.equal(findHost(card, (node) => node.tag === 'button' && textOf(node) === '刷新额度').length, 1)
      assert.equal(findHost(card, (node) => node.tag === 'button' && textOf(node) === '刷新点数').length, 1)
    }

    // Refresh only B quota; while pending the operation is labeled and other rows wait, then only B updates.
    findButton(cardB, '刷新额度').props.onClick()
    await flush(1)
    assert.equal(gates.length, 1)
    assert.deepEqual(readingPosts.at(-1), { suffix: '/readings/quota', body: { force: true, accountId: idB } })
    tree = renderSettings()
    cardB = cardOf(tree, '01234567')
    const pendingButtons = findHost(cardB, (node) => node.tag === 'button')
    assert.ok(pendingButtons.some((node) => textOf(node) === '刷新中…'))
    assert.ok(pendingButtons.every((node) => node.props.disabled), 'the targeted row shows pending and cannot be double-submitted')
    cardA = cardOf(tree, 'abcd1234')
    assert.ok(findHost(cardA, (node) => node.tag === 'button').every((node) => node.props.disabled), 'other account operations wait for the in-flight refresh')
    gates[0].resolve({ status: 200, text: async () => JSON.stringify({ ok: true, kind: 'quota', accountId: idB, value: { remainingAmount: 1900, totalAmount: 2000, windows: [{ name: '每日额度', total: 2000, used: 100, remaining: 1900, percent: 5, endTime: 1799389430754 }] } }) })
    await flush()
    tree = renderSettings()
    cardA = cardOf(tree, 'abcd1234')
    cardB = cardOf(tree, '01234567')
    assert.ok(textOf(cardB).includes('剩余额度：1,900'))
    assert.ok(textOf(cardB).includes('每日额度: 剩余 1,900 · 总额 2,000 · 已用 100 · 上游比例 5% · 到期 '))
    assert.ok(textOf(cardB).includes('点数记录：3 条 · 技能/连接器：4 个'))
    assert.ok(textOf(cardA).includes('剩余额度：6,705'), 'refreshing B must leave A cached reading untouched')
    assert.ok(textOf(tree).includes('已完成'))
    assert.equal(calls.filter((call) => call.suffix === '/status' && call.method === 'GET').length >= 2, true)

    // A failed points refresh keeps B's last successful value and shows the scoped error; A is untouched.
    findButton(cardB, '刷新点数').props.onClick()
    await flush()
    assert.deepEqual(readingPosts.at(-1), { suffix: '/readings/points', body: { force: true, accountId: idB } })
    tree = renderSettings()
    cardA = cardOf(tree, 'abcd1234')
    cardB = cardOf(tree, '01234567')
    assert.ok(textOf(cardB).includes('点数记录：3 条 · 技能/连接器：4 个'))
    assert.ok(textOf(cardB).includes('⚠ 读取失败：点数刷新失败：上游限流'))
    assert.ok(textOf(cardA).includes('点数记录：0 条 · 技能/连接器：4 个'))
    assert.equal(textOf(cardA).includes('上游限流'), false)
    assert.equal(textOf(tree).includes('点数刷新失败：上游限流'), true, 'the failed operation is also reported')
    assert.equal(fixtures.status.pool.find((row) => row.id === idB).readings.points.value.count, 7)
    assert.equal(fixtures.status.pool.find((row) => row.id === idB).readings.points.value.pointsCount, 3)

    // Switch/remove actions carry the full opaque account id rather than a display prefix.
    findButton(cardB, '设为当前').props.onClick()
    await flush()
    assert.deepEqual(calls.filter((call) => call.suffix === '/account/active').at(-1).body, { id: idB })
    tree = renderSettings()
    cardC = cardOf(tree, 'fedcba98')
    findButton(cardC, '移除').props.onClick()
    await flush()
    assert.deepEqual(calls.filter((call) => call.suffix === '/accounts' && call.method === 'DELETE').at(-1).body, { id: idC })
  })
})

test('Models tab saves visibility, image declaration, per-model deepThink, efforts and default while hidden options stay preserved', async () => {
  await withClient('zh', null, async ({ renderSettings, switchTo, calls, fixtures }) => {
    renderSettings()
    await flush()
    let tree = await switchTo('模型')
    let row = deepestWithText(tree, 'div', '模型标识：alpha')
    assert.ok(row, 'alpha model row missing')
    let checkboxes = findHost(row, (node) => node.tag === 'input' && node.props.type === 'checkbox')
    assert.deepEqual(checkboxes.map((n) => n.props.checked), [true, false, false, true, true, true])
    assert.ok(textOf(row).includes('支持图片'))
    assert.ok(textOf(row).includes('仅声明'))
    assert.ok(textOf(row).includes('深度思考'))
    const imageLabel = findHost(row, (n) => n.tag === 'label' && textOf(n).includes('支持图片'))[0]
    assert.equal(imageLabel.props.title, '仅能力声明，当前不发送图片')
    const deepLabel = findHost(row, (n) => n.tag === 'label' && textOf(n).trim() === '深度思考')[0]
    assert.ok(deepLabel, 'per-model deepThink checkbox missing')
    assert.equal(deepLabel.props.title, '深度思考按模型独立保存，只影响使用该模型的请求；实际效果取决于上游是否支持。')
    assert.ok(textOf(tree).includes('深度思考按模型独立保存'))
    assert.ok(textOf(tree).includes('图片不会被上传'))

    // Hide alpha; beta remains the only visible model and its visibility checkbox must lock.
    checkboxes[0].props.onChange({ target: { checked: false } })
    await flush()
    tree = renderSettings()
    let post = calls.filter((c) => c.suffix === '/model-preferences').at(-1)
    assert.deepEqual(post.body, { key: 'alpha', preference: { visible: false, supportsImages: false, deepThink: false, efforts: ['low', 'medium', 'high'], defaultEffort: 'high' } })
    row = deepestWithText(tree, 'div', '模型标识：alpha')
    checkboxes = findHost(row, (node) => node.tag === 'input' && node.props.type === 'checkbox')
    assert.deepEqual(checkboxes.map((n) => n.props.checked), [false, false, false, true, true, true], 'hidden model values are preserved')
    assert.equal(checkboxes[0].props.disabled, false, 'a non-last hidden model can be shown again')
    assert.ok(checkboxes.slice(1).every((node) => node.props.disabled), 'all other alpha controls are natively disabled')
    let select = findHost(row, (node) => node.tag === 'select')[0]
    assert.equal(select.props.disabled, true)
    assert.equal(select.props.value, 'high')
    const disabledGroup = findHost(row, (node) => node.props && node.props['aria-disabled'] === 'true')[0]
    assert.ok(disabledGroup, 'disabled options expose their disabled group state')
    assert.deepEqual(findHost(disabledGroup, (node) => node.tag === 'input').map((node) => node.props.checked), [false, false, true, true, true])
    assert.ok(textOf(row).includes('已从对话框隐藏；重新显示后可编辑其他选项。'))

    let betaRow = deepestWithText(tree, 'div', '模型标识：beta')
    let betaInputs = findHost(betaRow, (node) => node.tag === 'input' && node.props.type === 'checkbox')
    assert.equal(betaInputs[0].props.checked, true)
    assert.equal(betaInputs[0].props.disabled, true, 'the last visible model cannot be hidden')
    assert.ok(betaInputs.slice(1).every((node) => !node.props.disabled), 'last-visible guard does not disable beta other options')
    assert.equal(findHost(betaRow, (node) => node.tag === 'select')[0].props.disabled, false)
    assert.equal(findHost(betaRow, (node) => node.props && node.props['aria-disabled'] === 'true').length, 0)

    // Show alpha again: its preserved options become editable after the save confirms.
    checkboxes[0].props.onChange({ target: { checked: true } })
    await flush()
    tree = renderSettings()
    post = calls.filter((c) => c.suffix === '/model-preferences').at(-1)
    assert.equal(post.body.key, 'alpha')
    assert.equal(post.body.preference.visible, true)
    row = deepestWithText(tree, 'div', '模型标识：alpha')
    checkboxes = findHost(row, (node) => node.tag === 'input' && node.props.type === 'checkbox')
    assert.deepEqual(checkboxes.map((n) => n.props.checked), [true, false, false, true, true, true])
    assert.ok(checkboxes.every((node) => !node.props.disabled))
    assert.equal(findHost(row, (node) => node.tag === 'select')[0].props.disabled, false)
    assert.equal(textOf(row).includes('已从对话框隐藏'), false)

    // Enable only alpha's image declaration.
    checkboxes[1].props.onChange({ target: { checked: true } })
    await flush()
    tree = renderSettings()
    post = calls.filter((c) => c.suffix === '/model-preferences').at(-1)
    assert.equal(post.body.key, 'alpha')
    assert.equal(post.body.preference.supportsImages, true)
    assert.equal(post.body.preference.visible, true)
    assert.equal(post.body.preference.deepThink, false)
    row = deepestWithText(tree, 'div', '模型标识：alpha')
    checkboxes = findHost(row, (node) => node.tag === 'input' && node.props.type === 'checkbox')
    assert.equal(checkboxes[1].props.checked, true)

    // Enable deep thinking on alpha only; beta remains off and fixtures only saw alpha writes.
    checkboxes[2].props.onChange({ target: { checked: true } })
    await flush()
    tree = renderSettings()
    post = calls.filter((c) => c.suffix === '/model-preferences').at(-1)
    assert.deepEqual(post.body, { key: 'alpha', preference: { visible: true, supportsImages: true, deepThink: true, efforts: ['low', 'medium', 'high'], defaultEffort: 'high' } })
    assert.ok(calls.filter((c) => c.suffix === '/model-preferences').every((c) => c.body.key === 'alpha'))
    assert.equal(fixtures.models.effective.beta.deepThink, false, 'toggling alpha must not enable beta deepThink')
    row = deepestWithText(tree, 'div', '模型标识：alpha')
    checkboxes = findHost(row, (node) => node.tag === 'input' && node.props.type === 'checkbox')
    assert.deepEqual(checkboxes.map((n) => n.props.checked), [true, true, true, true, true, true])
    betaRow = deepestWithText(tree, 'div', '模型标识：beta')
    betaInputs = findHost(betaRow, (node) => node.tag === 'input' && node.props.type === 'checkbox')
    assert.equal(betaInputs[2].props.checked, false)

    // Disable high (current default) from alpha's allowed efforts; default must fall back to low.
    checkboxes[5].props.onChange({ target: { checked: false } })
    await flush()
    tree = renderSettings()
    post = calls.filter((c) => c.suffix === '/model-preferences').at(-1)
    assert.deepEqual(post.body.preference, { visible: true, supportsImages: true, deepThink: true, efforts: ['low', 'medium'], defaultEffort: 'low' })
    row = deepestWithText(tree, 'div', '模型标识：alpha')
    checkboxes = findHost(row, (node) => node.tag === 'input' && node.props.type === 'checkbox')
    assert.deepEqual(checkboxes.slice(3).map((n) => n.props.checked), [true, true, false])
    select = findHost(row, (node) => node.tag === 'select')[0]
    assert.equal(select.props.value, 'low')
    assert.deepEqual(findHost(select, (n) => n.tag === 'option').map((n) => n.props.value), ['low', 'medium'])

    // Change alpha's default explicitly via the select.
    select.props.onChange({ target: { value: 'medium' } })
    await flush()
    post = calls.filter((c) => c.suffix === '/model-preferences').at(-1)
    assert.equal(post.body.preference.defaultEffort, 'medium')
    assert.equal(post.body.preference.deepThink, true)
    // Uncheck medium: only low remains, so its checkbox must lock.
    tree = renderSettings()
    row = deepestWithText(tree, 'div', '模型标识：alpha')
    checkboxes = findHost(row, (node) => node.tag === 'input' && node.props.type === 'checkbox')
    checkboxes[4].props.onChange({ target: { checked: false } })
    await flush()
    tree = renderSettings()
    row = deepestWithText(tree, 'div', '模型标识：alpha')
    checkboxes = findHost(row, (node) => node.tag === 'input' && node.props.type === 'checkbox')
    assert.equal(checkboxes[3].props.checked, true)
    assert.equal(checkboxes[3].props.disabled, true)
    assert.equal(checkboxes[4].props.checked, false)
    assert.equal(checkboxes[4].props.disabled, false)
    assert.equal(checkboxes[2].props.checked, true, 'deepThink remains independent from effort selection')
  })
})

test('Models tab saves optimistically per row and rolls back only the failed model', async () => {
  const replies = []
  const directory = makeModelDirectories({ alpha: true, beta: true })
  await withClient('zh', {
    modelDirectories: directory.directories,
    fetch: async ({ suffix, method }) => {
      if (suffix !== '/model-preferences' || method !== 'POST') return null
      const gate = deferred()
      replies.push({ gate })
      return (await gate.promise) ?? null
    },
  }, async ({ renderSettings, switchTo, calls }) => {
    renderSettings()
    await flush()
    let tree = await switchTo('模型')
    let row = deepestWithText(tree, 'div', '模型标识：alpha')
    let checkboxes = findHost(row, (node) => node.tag === 'input' && node.props.type === 'checkbox')

    // The clicked value must update in the same render; only alpha becomes busy.
    checkboxes[1].props.onChange({ target: { checked: true } })
    await flush(1)
    assert.equal(replies.length, 1, 'image declaration request should be pending')
    tree = renderSettings()
    row = deepestWithText(tree, 'div', '模型标识：alpha')
    checkboxes = findHost(row, (node) => node.tag === 'input' && node.props.type === 'checkbox')
    assert.equal(checkboxes[1].props.checked, true, 'optimistic value must not snap back while saving')
    assert.equal(row.props['aria-busy'], 'true')
    assert.ok(checkboxes.every((node) => node.props.disabled), 'all controls in the saving row are locked')
    assert.equal(findHost(row, (node) => node.tag === 'select')[0].props.disabled, true)
    let betaRow = deepestWithText(tree, 'div', '模型标识：beta')
    let betaInputs = findHost(betaRow, (node) => node.tag === 'input' && node.props.type === 'checkbox')
    assert.ok(betaInputs.every((node) => !node.props.disabled), 'another model row must remain interactive')
    assert.deepEqual(betaInputs.map((node) => node.props.checked), [true, false, false, true, true, true, true, true])
    assert.equal(findButton(tree, '刷新模型目录').props.disabled, true, 'whole-table actions wait for pending rows')

    replies[0].gate.resolve({ status: 200, text: async () => JSON.stringify({ ok: false, error: '模拟保存失败' }) })
    await flush()
    tree = renderSettings()
    row = deepestWithText(tree, 'div', '模型标识：alpha')
    checkboxes = findHost(row, (node) => node.tag === 'input' && node.props.type === 'checkbox')
    assert.equal(checkboxes[1].props.checked, false, 'failed save rolls back its optimistic value')
    assert.equal(row.props['aria-busy'], undefined)
    assert.ok(checkboxes.every((node) => !node.props.disabled), 'failed row unlocks after rollback')
    assert.ok(textOf(tree).includes('模拟保存失败'))
    assert.equal(directory.calls.length, 1, 'a failed save must not add a catalog refresh beyond the initial sync')
    betaRow = deepestWithText(tree, 'div', '模型标识：beta')
    betaInputs = findHost(betaRow, (node) => node.tag === 'input' && node.props.type === 'checkbox')
    assert.ok(betaInputs.every((node) => !node.props.disabled))
    assert.equal(betaInputs[1].props.checked, false, 'failure of alpha must not touch beta')
    assert.equal(calls.filter((call) => call.suffix === '/model-preferences').length, 1)

    // Hiding alpha is also optimistic; beta remains visible and editable except for its last-visible guard.
    checkboxes[0].props.onChange({ target: { checked: false } })
    await flush(1)
    assert.equal(replies.length, 2)
    tree = renderSettings()
    row = deepestWithText(tree, 'div', '模型标识：alpha')
    checkboxes = findHost(row, (node) => node.tag === 'input' && node.props.type === 'checkbox')
    assert.equal(checkboxes[0].props.checked, false)
    assert.equal(row.props['aria-busy'], 'true')
    assert.ok(checkboxes.every((node) => node.props.disabled), 'saving a hide keeps every alpha control locked')
    betaRow = deepestWithText(tree, 'div', '模型标识：beta')
    assert.equal(findHost(betaRow, (node) => node.tag === 'input' && node.props.type === 'checkbox')[1].props.disabled, false)
    assert.equal(findHost(betaRow, (node) => node.tag === 'select')[0].props.disabled, false)

    directory.visible.alpha = false
    replies[1].gate.resolve(null)
    await flush()
    tree = renderSettings()
    row = deepestWithText(tree, 'div', '模型标识：alpha')
    checkboxes = findHost(row, (node) => node.tag === 'input' && node.props.type === 'checkbox')
    assert.equal(checkboxes[0].props.checked, false)
    assert.equal(row.props['aria-busy'], undefined)
    assert.equal(checkboxes[0].props.disabled, false, 'the saved hidden row can still be shown again')
    assert.ok(checkboxes.slice(1).every((node) => node.props.disabled), 'saved hidden options stay disabled')
    assert.ok(textOf(row).includes('已从对话框隐藏'))
    assert.ok(textOf(tree).includes('已完成'))
    assert.equal(directory.calls.length, 2, 'a successful save refreshes the current shared catalog exactly once after initial sync')

    // Showing again remains locked until the server confirms, then preserves the saved values.
    checkboxes[0].props.onChange({ target: { checked: true } })
    await flush(1)
    assert.equal(replies.length, 3)
    tree = renderSettings()
    row = deepestWithText(tree, 'div', '模型标识：alpha')
    checkboxes = findHost(row, (node) => node.tag === 'input' && node.props.type === 'checkbox')
    assert.equal(checkboxes[0].props.checked, true)
    assert.equal(row.props['aria-busy'], 'true')
    assert.ok(checkboxes.every((node) => node.props.disabled), 'options stay disabled while showing is pending')
    assert.deepEqual(checkboxes.map((node) => node.props.checked), [true, false, false, true, true, true])
    assert.equal(findHost(row, (node) => node.tag === 'select')[0].props.disabled, true)
    directory.visible.alpha = true
    replies[2].gate.resolve(null)
    await flush()
    tree = renderSettings()
    row = deepestWithText(tree, 'div', '模型标识：alpha')
    checkboxes = findHost(row, (node) => node.tag === 'input' && node.props.type === 'checkbox')
    assert.equal(row.props['aria-busy'], undefined)
    assert.ok(checkboxes.every((node) => !node.props.disabled))
    assert.deepEqual(checkboxes.map((node) => node.props.checked), [true, false, false, true, true, true])
    assert.equal(findHost(row, (node) => node.tag === 'select')[0].props.disabled, false)
    assert.equal(directory.calls.length, 3)

    // A failed hide rolls back to visible and re-enables every option without losing values.
    checkboxes[0].props.onChange({ target: { checked: false } })
    await flush(1)
    assert.equal(replies.length, 4)
    tree = renderSettings()
    row = deepestWithText(tree, 'div', '模型标识：alpha')
    assert.equal(row.props['aria-busy'], 'true')
    replies[3].gate.resolve({ status: 200, text: async () => JSON.stringify({ ok: false, error: '模拟隐藏失败' }) })
    await flush()
    tree = renderSettings()
    row = deepestWithText(tree, 'div', '模型标识：alpha')
    checkboxes = findHost(row, (node) => node.tag === 'input' && node.props.type === 'checkbox')
    assert.equal(row.props['aria-busy'], undefined)
    assert.ok(checkboxes.every((node) => !node.props.disabled), 'rollback from hidden to visible unlocks all options')
    assert.deepEqual(checkboxes.map((node) => node.props.checked), [true, false, false, true, true, true])
    assert.equal(findHost(row, (node) => node.tag === 'select')[0].props.disabled, false)
    assert.ok(textOf(tree).includes('模拟隐藏失败'))
    assert.equal(directory.calls.length, 3, 'a failed hide must not refresh or discard existing options')
  })
})

test('Models tab allows concurrent model saves and merges out-of-order replies by key', async () => {
  const gates = []
  const directory = makeModelDirectories({ alpha: true, beta: true })
  await withClient('zh', {
    modelDirectories: directory.directories,
    fetch: async ({ suffix, method, body }) => {
      if (suffix !== '/model-preferences' || method !== 'POST') return null
      const gate = deferred()
      gates.push({ key: body.key, gate })
      return (await gate.promise) ?? null
    },
  }, async ({ renderSettings, switchTo }) => {
    renderSettings()
    await flush()
    let tree = await switchTo('模型')
    let alphaRow = deepestWithText(tree, 'div', '模型标识：alpha')
    findHost(alphaRow, (node) => node.tag === 'input' && node.props.type === 'checkbox')[1].props.onChange({ target: { checked: true } })
    await flush(1)
    assert.equal(gates.length, 1)

    tree = renderSettings()
    let betaRow = deepestWithText(tree, 'div', '模型标识：beta')
    const betaInputs = findHost(betaRow, (node) => node.tag === 'input' && node.props.type === 'checkbox')
    assert.ok(betaInputs.every((node) => !node.props.disabled), 'saving alpha must not lock beta controls')
    const betaSelect = findHost(betaRow, (node) => node.tag === 'select')[0]
    assert.equal(betaSelect.props.disabled, false)
    betaSelect.props.onChange({ target: { value: 'low' } })
    await flush(1)
    assert.deepEqual(gates.map((entry) => entry.key), ['alpha', 'beta'])

    tree = renderSettings()
    alphaRow = deepestWithText(tree, 'div', '模型标识：alpha')
    betaRow = deepestWithText(tree, 'div', '模型标识：beta')
    assert.equal(findHost(alphaRow, (node) => node.tag === 'input' && node.props.type === 'checkbox')[1].props.checked, true)
    assert.equal(alphaRow.props['aria-busy'], 'true')
    assert.equal(findHost(betaRow, (node) => node.tag === 'select')[0].props.value, 'low')
    assert.equal(betaRow.props['aria-busy'], 'true')
    assert.equal(findHost(tree, (node) => node.tag === 'select')[0].props.disabled, true)

    // Beta finishes first. Its full response still contains alpha's old image value; only beta may be merged.
    gates.find((entry) => entry.key === 'beta').gate.resolve(null)
    await flush()
    tree = renderSettings()
    alphaRow = deepestWithText(tree, 'div', '模型标识：alpha')
    betaRow = deepestWithText(tree, 'div', '模型标识：beta')
    assert.equal(findHost(alphaRow, (node) => node.tag === 'input' && node.props.type === 'checkbox')[1].props.checked, true, 'older reply for beta must not overwrite alpha optimistic state')
    assert.equal(alphaRow.props['aria-busy'], 'true')
    assert.equal(betaRow.props['aria-busy'], undefined)
    assert.equal(findHost(betaRow, (node) => node.tag === 'select')[0].props.value, 'low')
    assert.equal(findHost(tree, (node) => node.tag === 'select')[0].props.disabled, true, 'whole-table actions still wait for alpha')
    assert.equal(directory.calls.length, 2, 'initial sync plus the beta save refresh')

    gates.find((entry) => entry.key === 'alpha').gate.resolve(null)
    await flush()
    tree = renderSettings()
    alphaRow = deepestWithText(tree, 'div', '模型标识：alpha')
    betaRow = deepestWithText(tree, 'div', '模型标识：beta')
    assert.equal(findHost(alphaRow, (node) => node.tag === 'input' && node.props.type === 'checkbox')[1].props.checked, true)
    assert.equal(findHost(betaRow, (node) => node.tag === 'select')[0].props.value, 'low')
    assert.equal(alphaRow.props['aria-busy'], undefined)
    assert.equal(betaRow.props['aria-busy'], undefined)
    assert.equal(findHost(tree, (node) => node.tag === 'select')[0].props.disabled, false)
    assert.equal(directory.calls.length, 3, 'initial sync plus one refresh for each concurrent save')
  })
})

test('Models tab verifies the shared catalog, retries a stale read, and warns after bounded refresh failures', async () => {
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  let refreshCalls = 0
  let mode = 'ok'
  let staleSkipped = false
  const visible = { alpha: true, beta: true }
  let snapshot = { status: 'idle', error: null, value: null }
  const publish = () => {
    snapshot = {
      status: 'ready', error: null,
      value: { groups: [{ id: 'doubaowork-v2', name: '豆包工作', models: Object.entries(visible)
        .filter(([, shown]) => shown).map(([id]) => ({ id, name: id })) }] },
    }
  }
  const modelDirectories = {
    refreshCatalog() {
      refreshCalls++
      if (mode === 'reject') return Promise.reject(new Error('目录刷新失败'))
      if (mode === 'throw') throw new Error('目录刷新同步异常')
      if (mode === 'staleOnce' && !staleSkipped) { staleSkipped = true; return Promise.resolve() }
      publish()
      return Promise.resolve()
    },
    catalogState: { getSnapshot: () => snapshot },
  }
  await withClient('zh', { modelDirectories }, async ({ renderSettings, switchTo }) => {
    renderSettings()
    await flush()
    let tree = await switchTo('模型')
    await flush()
    assert.equal(refreshCalls, 1, 'opening Models tab synchronizes the existing shared catalog')

    let row = deepestWithText(tree, 'div', '模型标识：alpha')
    findHost(row, (node) => node.tag === 'input' && node.props.type === 'checkbox')[1].props.onChange({ target: { checked: true } })
    await flush()
    assert.equal(refreshCalls, 2, 'preference save verifies the refreshed shared catalog')

    tree = renderSettings()
    const globalSelect = findHost(tree, (node) => node.tag === 'select')[0]
    globalSelect.props.onChange({ target: { value: 'high' } })
    await flush()
    assert.equal(refreshCalls, 3, 'global default save verifies the refreshed shared catalog')

    tree = renderSettings()
    findButton(tree, '刷新模型目录').props.onClick()
    await flush()
    assert.equal(refreshCalls, 4, 'catalog refresh also updates and verifies DSH model selectors')

    // The first refresh resolves successfully but still exposes a model that was just hidden.
    mode = 'staleOnce'
    visible.alpha = false
    tree = renderSettings()
    row = deepestWithText(tree, 'div', '模型标识：alpha')
    findHost(row, (node) => node.tag === 'input' && node.props.type === 'checkbox')[0].props.onChange({ target: { checked: false } })
    await wait(120)
    await flush()
    assert.equal(refreshCalls, 6, 'a stale catalog read must trigger exactly one corrective retry')
    tree = renderSettings()
    row = deepestWithText(tree, 'div', '模型标识：alpha')
    assert.equal(findHost(row, (node) => node.tag === 'input' && node.props.type === 'checkbox')[0].props.checked, false)
    assert.ok(textOf(tree).includes('已完成'))
    assert.equal(textOf(tree).includes('对话模型列表尚未同步'), false)

    // Persistent rejection is isolated, retried three times, and never rolls back the saved preference.
    mode = 'reject'
    visible.alpha = true
    tree = renderSettings()
    row = deepestWithText(tree, 'div', '模型标识：alpha')
    findHost(row, (node) => node.tag === 'input' && node.props.type === 'checkbox')[0].props.onChange({ target: { checked: true } })
    await wait(260)
    await flush()
    assert.equal(refreshCalls, 9, 'rejected refresh is bounded to three attempts')
    tree = renderSettings()
    row = deepestWithText(tree, 'div', '模型标识：alpha')
    assert.equal(findHost(row, (node) => node.tag === 'input' && node.props.type === 'checkbox')[0].props.checked, true)
    assert.ok(textOf(tree).includes('模型设置已保存，但对话模型列表尚未同步'))

    // A synchronous throw is also contained and reported without undoing the successful save.
    mode = 'throw'
    visible.alpha = false
    tree = renderSettings()
    row = deepestWithText(tree, 'div', '模型标识：alpha')
    findHost(row, (node) => node.tag === 'input' && node.props.type === 'checkbox')[0].props.onChange({ target: { checked: false } })
    await wait(260)
    await flush()
    assert.equal(refreshCalls, 12, 'synchronous refresh failures are also bounded to three attempts')
    tree = renderSettings()
    row = deepestWithText(tree, 'div', '模型标识：alpha')
    assert.equal(findHost(row, (node) => node.tag === 'input' && node.props.type === 'checkbox')[0].props.checked, false)
    assert.ok(textOf(tree).includes('模型设置已保存，但对话模型列表尚未同步'))
  })
})

test('Models tab updates the global fallback default and refreshes catalog', async () => {
  await withClient('zh', null, async ({ renderSettings, switchTo, calls }) => {
    renderSettings()
    await flush()
    let tree = await switchTo('模型')
    const globalSelect = findHost(tree, (n) => n.tag === 'select')[0]
    assert.equal(globalSelect.props.value, 'medium')
    globalSelect.props.onChange({ target: { value: 'high' } })
    await flush()
    const setting = calls.filter((c) => c.suffix === '/settings' && c.method === 'POST').at(-1)
    assert.deepEqual(setting.body, { defaultEffort: 'high' })
    tree = renderSettings()
    assert.equal(findHost(tree, (n) => n.tag === 'select')[0].props.value, 'high')

    const refresh = findButton(tree, '刷新模型目录')
    refresh.props.onClick()
    await flush()
    assert.ok(calls.some((c) => c.suffix === '/readings/menu' && c.method === 'POST' && c.body.force === true))
  })
})

test('Capabilities toggles, diagnostics actions and SDK reference work in their own tabs', async () => {
  await withClient('zh', null, async ({ renderSettings, switchTo, calls }) => {
    renderSettings()
    await flush()
    let tree = await switchTo('能力')
    let text = textOf(tree)
    assert.ok(text.includes('估算用量'))
    assert.equal(findHost(tree, (n) => n.tag === 'label' && textOf(n).trim() === '深度思考').length, 0, 'deepThink is no longer a global capability control')
    const estimateLabel = findHost(tree, (n) => n.tag === 'label' && textOf(n).includes('估算用量'))[0]
    const estimateToggle = findHost(estimateLabel, (n) => n.tag === 'input')[0]
    assert.equal(estimateToggle.props.checked, true)
    estimateToggle.props.onChange({ target: { checked: false } })
    await flush()
    let setting = calls.filter((c) => c.suffix === '/settings' && c.method === 'POST').at(-1)
    assert.deepEqual(setting.body, { estimateUsage: false })
    tree = renderSettings()
    const updatedEstimate = findHost(findHost(tree, (n) => n.tag === 'label' && textOf(n).includes('估算用量'))[0], (n) => n.tag === 'input')[0]
    assert.equal(updatedEstimate.props.checked, false)
    const relayLabel = findHost(tree, (n) => n.tag === 'label' && textOf(n).includes('风控时自动切换 CDP 中继'))[0]
    findHost(relayLabel, (n) => n.tag === 'input')[0].props.onChange({ target: { checked: false } })
    await flush()
    setting = calls.filter((c) => c.suffix === '/settings' && c.method === 'POST').at(-1)
    assert.deepEqual(setting.body, { autoRelayFallback: false })

    tree = await switchTo('诊断')
    text = textOf(tree)
    assert.ok(text.includes('Provider doubaowork-v2'))
    assert.ok(text.includes('运行 3'))
    assert.ok(text.includes('总耗时 250ms'))
    assert.ok(text.includes('读取点数失败'))
    const resume = findButton(tree, '解除本地风控熔断')
    resume.props.onClick()
    await flush()
    assert.ok(calls.some((c) => c.suffix === '/circuit/resume' && c.method === 'POST'))
    tree = renderSettings()
    assert.ok(textOf(tree).includes('已完成'))

    tree = await switchTo('SDK')
    text = textOf(tree)
    assert.ok(text.includes('接入信息与命令参考'))
    assert.ok(text.includes('0.1.0'))
    assert.ok(text.includes('doubaowork-v2'))
    assert.ok(text.includes('GET       /plugins/dsh-connect-doubaowork/models'))
    assert.ok(text.includes('node scripts/capture-identity.mjs --status'))
    assert.ok(text.includes('model.preferences'))
  })
})
