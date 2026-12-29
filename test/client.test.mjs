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

function modelCard(tree, key) {
  const cards = findHost(tree, (node) => node.tag === 'div' && node.props['data-model-key'] === key)
  assert.equal(cards.length, 1, 'expected exactly one model card for ' + key)
  return cards[0]
}

function settingsParts(tree) {
  assert.equal(tree.children.length, 3, 'settings layout has a header, tabs and the active panel')
  const [header, tablist, panel] = tree.children
  assert.equal(header.tag, 'div')
  assert.equal(header.children.length, 2, 'the settings header holds the title and reserved feedback slot')
  assert.equal(tablist.props.role, 'tablist')
  assert.equal(panel.props.role, 'tabpanel')
  return { header, title: header.children[0], slot: header.children[1], tablist, panel }
}

function runtimeForm(tree) {
  const forms = findHost(tree, (node) => node.tag === 'details' && node.props['data-runtime-form'] === 'true')
  assert.equal(forms.length, 1, 'expected exactly one advanced runtime settings form')
  return forms[0]
}

function runtimeInputs(tree) {
  return findHost(runtimeForm(tree), (node) => node.tag === 'input' && node.props.type === 'number' && node.props['data-runtime-key'])
}

function runtimeInput(tree, key) {
  const input = runtimeInputs(tree).find((node) => node.props['data-runtime-key'] === key)
  assert.ok(input, 'runtime input not found: ' + key)
  return input
}

function submitRuntime(tree) {
  const forms = findHost(runtimeForm(tree), (node) => node.tag === 'form')
  assert.equal(forms.length, 1, 'runtime settings form element missing')
  forms[0].props.onSubmit({ preventDefault() {} })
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
  const futureExpiry = Date.now() + 30 * 24 * 60 * 60 * 1000
  const status = {
    hasAccount: true,
    config: {
      maxConcurrent: 1, minIntervalMs: 1500, jitterMs: 500, idleTimeoutSeconds: 45, requestTimeoutSeconds: 120,
      defaultEffort: 'medium', deepThink: false, preferRelay: false, autoSwitchOnRisk: false, estimateUsage: true,
    },
    circuit: { open: false }, readings: {
      quota: { value: { remainingAmount: 6705, totalAmount: null, windows: [{ name: '活动赠送额度', windowType: '3', total: 6900, used: 195, remaining: 6705, percent: 2, endTime: futureExpiry }] } },
      points: { value: { available: true, count: 4, pointsCount: 0, connectorsCount: 4, status: 'complete' } },
    },
    pool: [
      {
        id: 'abcd1234ef567890', source: 'web', disabled: false, cooldown: null, active: true,
        inPool: true, eligible: true, poolEnabled: true,
        status: { code: 'active', reasonCode: '' },
        login: { state: 'valid', reasonCode: '', expiresAt: futureExpiry, proactive: true, browserBacked: true, lastVerifiedAt: 1700000000000, lastRenewedAt: 1700000000000 },
        readings: {
          quota: { value: { remainingAmount: 6705, totalAmount: null, windows: [{ name: '活动赠送额度', windowType: '3', total: 6900, used: 195, remaining: 6705, percent: 2, endTime: futureExpiry }], fetchedAt: 1700000000000 }, error: '', at: 1700000000000, errorAt: 0 },
          points: { value: { available: true, count: 4, pointsCount: 0, connectorsCount: 4, status: 'complete' }, error: '', at: 1700000000000, errorAt: 0 },
        },
      },
      {
        id: '0123456789abcdef', source: 'desktop', disabled: true, cooldown: null, active: false,
        inPool: true, eligible: false,
        status: { code: 'disabled', reasonCode: '' },
        login: { state: 'valid', reasonCode: '', expiresAt: null, proactive: false, browserBacked: false },
        readings: {
          quota: { value: { remainingAmount: 2100, totalAmount: 2100, windows: [{ name: '每日额度', total: 2100, used: 0, remaining: 2100, percent: 0, endTime: futureExpiry }], fetchedAt: 1700000001000 }, error: '', at: 1700000001000, errorAt: 0 },
          points: { value: { available: true, count: 7, pointsCount: 3, connectorsCount: 4, status: 'complete' }, error: '点数读取暂时失败', at: 1700000001000, errorAt: 1700000002000 },
        },
      },
      {
        id: 'fedcba9876543210', source: 'web', disabled: false, cooldown: null, active: false,
        inPool: true, eligible: true,
        status: { code: 'standby', reasonCode: '' },
        login: { state: 'valid', reasonCode: '', expiresAt: null, proactive: false, browserBacked: false },
        readings: {
          quota: { value: { remainingAmount: null, totalAmount: null, windows: [], fetchedAt: 1700000003000 }, error: '', at: 1700000003000, errorAt: 0 },
          points: { value: { available: false, count: 0 }, error: '', at: 1700000003000, errorAt: 0 },
        },
      },
      {
        id: '0011223344556677', source: 'desktop', disabled: false, cooldown: null, active: false,
        inPool: true, eligible: true,
        status: { code: 'standby', reasonCode: '' },
        login: { state: 'valid', reasonCode: '', expiresAt: null, proactive: false, browserBacked: false },
        readings: { quota: null, points: { value: null, error: '点数接口返回 HTTP 429', at: 0, errorAt: 1700000004000 } },
      },
      {
        id: '8899aabbccddeeff', source: 'web', disabled: false, cooldown: null, active: false,
        inPool: true, eligible: true,
        status: { code: 'standby', reasonCode: '' },
        login: { state: 'valid', reasonCode: '', expiresAt: null, proactive: false, browserBacked: false },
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
    traffic: [
      { account: 'abcd1234ef567890', transport: 'direct', attempts: 4, successes: 3, risks: 1, otherFailures: 0, successRate: 75, riskRate: 25 },
      { account: '0011223344556677', transport: 'relay', attempts: 2, successes: 2, risks: 0, otherFailures: 0, successRate: 100, riskRate: 0 },
    ],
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
      fixtures.diagnostics.config = fixtures.status.config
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
    if (suffix === '/accounts/rename' && method === 'POST') {
      const row = fixtures.status.pool.find((account) => account.id === body.id)
      if (row) { row.nickname = body.nickname || ''; row.customNickname = Boolean(body.nickname) }
      return respond({ ok: true, accountId: body.id, nickname: body.nickname || '' })
    }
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
      login: '账号登录与身份认证', browser: '唤醒浏览器扫码登录', pool: '账号池', quota: '剩余总额度',
      models: '支持图片', diagnostics: '上一轮请求', sdk: 'CLI 命令', imageNotice: '仅向宿主声明模型能力',
    }],
    ['en', ['Account', 'Models', 'Capabilities', 'Diagnostics', 'SDK'], {
      login: 'Account sign-in and identity', browser: 'Open browser QR login', pool: 'Account pool', quota: 'Total remaining',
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
      assert.ok(text.includes(localeId === 'zh' ? '会先退出专用 Edge/Chrome 窗口里已有的豆包登录态' : 'log the dedicated Edge/Chrome window out'))
      assert.ok(text.includes(localeId === 'zh' ? '仅登录但没有可用额度的账号会报错且不保存' : 'a signed-in account with no usable entitlement is rejected'))
      assert.ok(text.includes(expected.pool))
      assert.equal(text.includes(expected.quota), false, 'no visible quota label; the accessible name still carries it')
      assert.equal(findHost(tree, (node) => node.props['data-metric'] === 'quota')[0].props['aria-label'], expected.quota)
      assert.ok(text.includes('6,705'))
      assert.equal(text.includes(localeId === 'zh' ? '当前激活' : 'Active now'), false, 'the standalone active badge is gone')
      assert.equal(text.includes(localeId === 'zh' ? '设为默认' : 'Set as default'), false, 'switching uses the type icon instead of a footer button')
      const accountSwitches = findHost(tree, (node) => node.tag === 'button' && node.props.role === 'switch')
      assert.equal(accountSwitches.length, 1, 'Account renders only the pool auto-switch control')
      assert.equal(accountSwitches[0].props['aria-checked'], 'true')
      assert.equal(text.includes(localeId === 'zh' ? '自动切换' : 'Auto switch'), true)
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

test('local desktop import reports multi-account, partial, empty, and legacy summaries', async () => {
  const cases = [
    { body: { ok: true, mode: 'desktop', scanned: 3, saved: 3, skipped: 0, failed: 0 }, expected: '已从本机豆包工作导入 3 个账号' },
    { body: { ok: true, mode: 'desktop', scanned: 4, saved: 1, skipped: 2, failed: 1 }, expected: '已从本机豆包工作导入 1 个账号；跳过 2 个，失败 1 个' },
    { body: { ok: true, mode: 'desktop', scanned: 4, saved: 0, skipped: 3, failed: 1 }, expected: '未找到可导入的有效账号（跳过 3 个，失败 1 个）' },
    { body: { ok: true, mode: 'legacy', accountId: 'abcdef1234567890' }, expected: '已导入账号 abcdef12…' },
  ]
  let index = 0
  await withClient('zh', {
    fetch: async ({ suffix, method }) => {
      if (suffix === '/auth/import-existing' && method === 'POST') {
        const body = cases[index].body
        index += 1
        return { status: 200, text: async () => JSON.stringify(body) }
      }
      return null
    },
  }, async ({ renderSettings }) => {
    let tree = renderSettings()
    await flush()
    for (const { expected } of cases) {
      tree = renderSettings()
      const button = findButton(tree, '从本机已有登录态导入')
      assert.ok(button, 'local import button missing')
      button.props.onClick()
      await flush(6)
      tree = renderSettings()
      assert.ok(textOf(tree).includes(expected), 'missing feedback: ' + expected + '\n' + textOf(tree).slice(0, 600))
    }
  })
})

test('settings title is enlarged and operation feedback uses the reserved slot above tabs', async () => {
  await withClient('zh', {
    fetch: async ({ suffix, method }) => {
      if (suffix === '/model-preferences' && method === 'POST') {
        return { status: 200, text: async () => JSON.stringify({ ok: false, error: '模拟保存失败' }) }
      }
      return null
    },
  }, async ({ renderSettings, switchTo }) => {
    let tree = renderSettings()
    let parts = settingsParts(tree)
    assert.equal(parts.header.props.style.flexDirection, 'column')
    assert.equal(parts.title.tag, 'strong')
    assert.equal(textOf(parts.title), '豆包工作')
    assert.equal(parts.title.props.style.fontSize, 20)
    assert.ok(parts.title.props.style.fontSize > 13, 'the settings title is larger than body copy')
    assert.equal(parts.title.props.style.fontWeight, 700)
    assert.equal(parts.title.props.style.margin, 0)
    assert.equal(parts.slot.props.role, 'status')
    assert.equal(parts.slot.props['aria-live'], 'polite')
    assert.equal(parts.slot.props['aria-atomic'], 'true')
    assert.equal(parts.slot.props['data-feedback'], 'empty')
    assert.ok(parts.slot.props.style.minHeight >= 32, 'the empty feedback slot keeps its baseline height')
    assert.equal(textOf(parts.slot).trim(), '')
    assert.ok(findHost(tree, (node) => node === parts.tablist || (node.tag === 'div' && node.props.role === 'tablist'))[0], 'the tablist follows the header')

    await flush()
    tree = renderSettings()
    parts = settingsParts(tree)
    assert.equal(parts.slot.props['data-feedback'], 'empty')
    assert.equal(textOf(parts.slot).trim(), '', 'loading the active tab does not fabricate a status message')

    tree = await switchTo('模型')
    parts = settingsParts(tree)
    assert.equal(parts.slot.props['data-feedback'], 'empty', 'feedback starts empty on the newly active tab')
    findButton(tree, '刷新模型目录').props.onClick()
    await flush()
    tree = renderSettings()
    parts = settingsParts(tree)
    assert.equal(parts.slot.props['data-feedback'], 'success')
    assert.equal(parts.slot.props.role, 'status')
    assert.equal(parts.slot.props['aria-live'], 'polite')
    assert.ok(textOf(parts.slot).includes('已完成'))
    assert.equal(textOf(parts.panel).includes('已完成'), false, 'success feedback lives only in the header slot')
    assert.equal(findHost(parts.slot, (node) => node.tag === 'svg' && node.props['aria-hidden'] === 'true').length, 1, 'status icons are decorative')

    const row = modelCard(tree, 'alpha')
    findHost(row, (node) => node.tag === 'input' && node.props.type === 'checkbox')[1].props.onChange({ target: { checked: true } })
    await flush()
    tree = renderSettings()
    parts = settingsParts(tree)
    assert.equal(parts.slot.props['data-feedback'], 'error')
    assert.equal(parts.slot.props.role, 'alert')
    assert.equal(parts.slot.props['aria-live'], 'assertive')
    assert.ok(textOf(parts.slot).includes('模拟保存失败'))
    assert.equal(textOf(parts.panel).includes('模拟保存失败'), false, 'failure feedback lives only in the header slot')

    tree = await switchTo('能力')
    parts = settingsParts(tree)
    assert.equal(parts.slot.props['data-feedback'], 'empty', 'changing tabs clears the previous tab feedback')
    assert.equal(textOf(parts.slot).trim(), '')
    assert.equal(textOf(parts.panel).includes('模拟保存失败'), false)
  })
})

test('feedback from an inactive tab cannot overwrite current tab feedback', async () => {
  const gate = deferred()
  await withClient('zh', {
    fetch: async ({ suffix, method }) => {
      if (suffix === '/model-preferences' && method === 'POST') return (await gate.promise) ?? null
      return null
    },
  }, async ({ renderSettings, switchTo }) => {
    renderSettings()
    await flush()
    let tree = await switchTo('模型')
    let parts = settingsParts(tree)
    assert.equal(parts.slot.props['data-feedback'], 'empty')
    const row = modelCard(tree, 'alpha')
    findHost(row, (node) => node.tag === 'input' && node.props.type === 'checkbox')[1].props.onChange({ target: { checked: true } })
    await flush(1)
    assert.equal(settingsParts(tree).slot.props['data-feedback'], 'empty', 'the pending save reports no result yet')

    tree = await switchTo('能力')
    parts = settingsParts(tree)
    assert.equal(parts.slot.props['data-feedback'], 'empty')
    const estimateLabel = findHost(tree, (node) => node.tag === 'label' && textOf(node).includes('估算用量'))[0]
    findHost(estimateLabel, (node) => node.tag === 'input')[0].props.onChange({ target: { checked: false } })
    await flush()
    tree = renderSettings()
    parts = settingsParts(tree)
    assert.equal(parts.slot.props['data-feedback'], 'success')
    assert.ok(textOf(parts.slot).includes('已完成'))

    gate.resolve({ status: 200, text: async () => JSON.stringify({ ok: false, error: '迟到的模型失败' }) })
    await flush()
    tree = renderSettings()
    parts = settingsParts(tree)
    assert.equal(parts.slot.props['data-feedback'], 'success', 'the old tab failure is ignored while another tab is active')
    assert.equal(parts.slot.props.role, 'status')
    assert.ok(textOf(parts.slot).includes('已完成'))
    assert.equal(textOf(parts.slot).includes('迟到的模型失败'), false)
    assert.equal(textOf(tree).includes('迟到的模型失败'), false)

    tree = await switchTo('模型')
    parts = settingsParts(tree)
    assert.equal(parts.slot.props['data-feedback'], 'empty', 'returning to the original tab starts without stale feedback')
  })
})

test('SDK version failure is announced in the shared feedback slot', async () => {
  await withClient('zh', {
    fetch: async ({ suffix }) => {
      if (suffix === '/version') return { status: 200, text: async () => JSON.stringify({ ok: false, error: '版本读取失败' }) }
      return null
    },
  }, async ({ renderSettings, switchTo }) => {
    renderSettings()
    await flush()
    const tree = await switchTo('SDK')
    const parts = settingsParts(tree)
    assert.equal(parts.slot.props['data-feedback'], 'error')
    assert.equal(parts.slot.props.role, 'alert')
    assert.ok(textOf(parts.slot).includes('版本读取失败'))
    assert.equal(textOf(parts.panel).includes('版本读取失败'), false, 'the SDK panel no longer duplicates the error')
    assert.equal(textOf(parts.panel).trim(), '', 'no stale loading text is shown after the SDK request failed')
  })
})

function accountCard(tree, id) {
  const cards = findHost(tree, (node) => node.tag === 'article' && String(node.props.className || '').split(/\s+/).includes('dbw-acc-card')
    && findHost(node, (child) => child.tag === 'button' && String(child.props['aria-label'] || '') === '刷新额度 · ' + id).length === 1)
  assert.equal(cards.length, 1, 'expected exactly one card for ' + id)
  return cards[0]
}

function buttonByAria(root, label) {
  const buttons = findHost(root, (node) => node.tag === 'button' && node.props['aria-label'] === label)
  assert.equal(buttons.length, 1, 'expected exactly one button labelled ' + label)
  return buttons[0]
}

test('Account cards show switchable state-colored icons, full IDs, header total quotas and burn bars while points stay hidden', async () => {
  const ids = {
    A: 'abcd1234ef567890', B: '0123456789abcdef', C: 'fedcba9876543210', D: '0011223344556677', E: '8899aabbccddeeff',
  }
  const tokens = (node) => String(node.props && node.props.className || '').split(/\s+/)
  await withClient('zh', null, async ({ renderSettings, calls }) => {
    renderSettings()
    await flush()
    const tree = renderSettings()
    assert.equal(calls.filter((call) => call.suffix.startsWith('/readings/')).length, 0, 'opening Account uses cached readings, not upstream')
    const cardA = accountCard(tree, ids.A)
    const cardB = accountCard(tree, ids.B)
    const cardC = accountCard(tree, ids.C)
    const cardD = accountCard(tree, ids.D)
    const cardE = accountCard(tree, ids.E)
    const textA = textOf(cardA)
    const textB = textOf(cardB)
    const textC = textOf(cardC)
    const textD = textOf(cardD)
    const textE = textOf(cardE)

    // Header: the type icon itself is a state-colored switch button, with the full id beneath the editable nickname.
    const avatarA = findHost(cardA, (node) => tokens(node).includes('dbw-acc-avatar'))[0]
    assert.equal(avatarA.tag, 'button')
    assert.equal(avatarA.props.type, 'button')
    assert.equal(avatarA.props['data-source'], 'web')
    assert.equal(avatarA.props['data-active'], 'true')
    assert.equal(avatarA.props['aria-current'], 'true')
    assert.equal(avatarA.props['aria-label'], '当前账号 · 网页登录')
    assert.equal(avatarA.props.title, '当前账号 · 网页登录')
    assert.equal(avatarA.props.disabled, true, 'the already active account icon cannot issue another switch')
    assert.equal(typeof avatarA.props.onClick, 'function')
    assert.ok(findHost(avatarA, (node) => node.tag === 'circle').length >= 1 && findHost(avatarA, (node) => node.tag === 'path').length >= 1, 'web keeps the globe icon')
    const avatarB = findHost(cardB, (node) => tokens(node).includes('dbw-acc-avatar'))[0]
    assert.equal(avatarB.tag, 'button')
    assert.equal(avatarB.props['data-source'], 'desktop')
    assert.equal(avatarB.props['data-active'], 'false')
    assert.equal(avatarB.props['aria-current'], undefined)
    assert.equal(avatarB.props['aria-label'], '当前状态暂不可切换 · 桌面端')
    assert.equal(avatarB.props.title, '当前状态暂不可切换 · 桌面端')
    assert.equal(avatarB.props.disabled, true, 'disabled accounts keep a visible but disabled gray icon')
    assert.equal(findHost(avatarB, (node) => node.tag === 'rect').length, 1, 'desktop keeps the monitor icon with stand')
    assert.equal(findHost(avatarB, (node) => node.tag === 'path').length, 2)
    const avatarC = findHost(cardC, (node) => tokens(node).includes('dbw-acc-avatar'))[0]
    assert.equal(avatarC.props['data-active'], 'false')
    assert.equal(avatarC.props['aria-label'], '切换为当前账号 · 网页登录 · ' + ids.C)
    assert.equal(avatarC.props.title, '切换为当前账号 · 网页登录 · ' + ids.C)
    assert.equal(avatarC.props.disabled, false, 'an eligible standby web account is switchable through its globe icon')
    const avatarD = findHost(cardD, (node) => tokens(node).includes('dbw-acc-avatar'))[0]
    assert.equal(avatarD.props['data-source'], 'desktop')
    assert.equal(avatarD.props['aria-label'], '切换为当前账号 · 桌面端 · ' + ids.D)
    assert.equal(avatarD.props.disabled, false, 'an eligible standby desktop account is switchable through its monitor icon')
    for (const [id, card] of [[ids.A, cardA], [ids.B, cardB], [ids.C, cardC], [ids.D, cardD], [ids.E, cardE]]) {
      const full = findHost(card, (node) => tokens(node).includes('dbw-acc-real-id'))[0]
      assert.equal(textOf(full), id, 'the full 16-character account id is shown in small type')
      assert.equal(full.props.title, id)
      assert.equal(card.props['aria-label'].endsWith(' · ' + id), true)
    }
    assert.equal(textA.includes('设置昵称'), true)
    assert.equal(buttonByAria(cardA, '设置昵称 · ' + ids.A).props.title, '设置昵称 · ' + ids.A)
    assert.equal(findHost(tree, (node) => tokens(node).includes('dbw-acc-status')).length, 0, 'the standalone active badge is removed')
    assert.equal(textOf(tree).includes('当前激活'), false)
    assert.equal(findHost(tree, (node) => node.tag === 'button' && String(node.props['aria-label'] || '').includes('设为默认')).length, 0, 'the footer set-default button is removed')

    // Total remaining quota is the last block on the right side of each title row.
    const headerA = findHost(cardA, (node) => node.tag === 'header')[0]
    assert.equal(headerA.children.length, 2, 'title row contains the identity group and the trailing total quota')
    assert.ok(tokens(headerA.children[0]).includes('dbw-acc-ident'))
    const mainA = headerA.children[1]
    assert.equal(mainA, findHost(cardA, (node) => node.props['data-metric'] === 'quota')[0])
    assert.ok(tokens(mainA).includes('dbw-acc-head-quota'))
    assert.equal(mainA.props.role, 'group')
    assert.equal(mainA.props['aria-label'], '剩余总额度')
    assert.equal(textOf(mainA).includes('剩余总额度'), false, 'the visible quota label is removed')
    assert.equal(mainA.children[0], findHost(mainA, (node) => tokens(node).includes('dbw-acc-quota-value'))[0], 'the total value is now the first visible header item')
    assert.equal(findHost(mainA, (node) => tokens(node).includes('dbw-acc-quota-label')).length, 0)
    assert.ok(textOf(mainA).includes('6,705'))
    assert.equal(tokens(mainA).includes('is-empty'), false)
    assert.equal(findHost(mainA, (node) => tokens(node).includes('dbw-acc-metric-time')).length, 1, 'reading time stays beside the total in secondary type')
    assert.ok(textA.includes('读取于 '))
    assert.equal(findHost(tree, (node) => tokens(node).includes('dbw-acc-quota-main')).length, 0, 'the old large quota metric block is removed')

    // Source quota windows remain the first-row bars with independent numbers, expiry and used percentages.
    const sourceA = findHost(cardA, (node) => tokens(node).includes('dbw-acc-quota-source'))[0]
    assert.equal(sourceA.props['data-source'], 'gift')
    assert.equal(sourceA.props['data-tone'], 'ok')
    assert.ok(textOf(sourceA).includes('赠送') && textOf(sourceA).includes('6,705'))
    const quotaSectionA = findHost(cardA, (node) => tokens(node).includes('dbw-acc-quota') && !tokens(node).includes('dbw-acc-quota-source'))[0]
    assert.ok(quotaSectionA && findHost(quotaSectionA, (node) => node.props['data-metric'] === 'quota').length === 0, 'the total is no longer inside the source quota section')
    const barA = findHost(sourceA, (node) => node.props.role === 'progressbar')[0]
    assert.equal(barA.props['aria-label'], '赠送剩余额度比例')
    assert.equal(barA.props['aria-valuemin'], 0)
    assert.equal(barA.props['aria-valuemax'], 100)
    assert.equal(barA.props['aria-valuenow'], 97)
    assert.equal(barA.props['aria-valuetext'], '97%')
    const fillStyleA = findHost(barA, (node) => node.props.className === 'dbw-acc-burn-fill')[0].props.style
    assert.equal(fillStyleA.width, '97%')
    assert.deepEqual(Object.keys(fillStyleA), ['width'])
    assert.ok(textOf(sourceA).includes('到期 '))
    assert.ok(textOf(sourceA).includes('已用 2%'))
    assert.ok(textA.includes('额度窗口（1）'))
    assert.ok(textA.includes('活动赠送额度 剩余 6,705 总额 6,900 已用 195 上游比例 2% 到期 '))
    assert.equal(textA.includes('套餐剩余'), false)

    const mainB = findHost(cardB, (node) => node.props['data-metric'] === 'quota')[0]
    assert.ok(tokens(mainB).includes('dbw-acc-head-quota') && !textOf(mainB).includes('剩余总额度') && textOf(mainB).includes('2,100'))
    const sourceB = findHost(cardB, (node) => tokens(node).includes('dbw-acc-quota-source'))[0]
    assert.equal(sourceB.props['data-source'], 'daily')
    assert.equal(sourceB.props['data-tone'], 'ok')
    assert.ok(textOf(sourceB).includes('每日额度') && textOf(sourceB).includes('已用 0%'))
    assert.equal(findHost(sourceB, (node) => node.props.role === 'progressbar')[0].props['aria-valuenow'], 100)

    // Missing readings are honest placeholders in the header; accounts without windows get no empty source block.
    const mainC = findHost(cardC, (node) => node.props['data-metric'] === 'quota')[0]
    assert.ok(tokens(mainC).includes('dbw-acc-head-quota') && tokens(mainC).includes('is-empty'))
    assert.ok(!textOf(mainC).includes('剩余总额度') && textOf(mainC).includes('未返回'))
    assert.equal(textC.includes('未刷新'), false)
    assert.equal(textC.includes('暂无可用数据'), false)
    assert.equal(findHost(cardC, (node) => tokens(node).includes('dbw-acc-quota-source')).length, 0)
    assert.equal(findHost(cardC, (node) => tokens(node).includes('dbw-acc-quota')).length, 0, 'no empty bordered quota section without windows')
    const mainD = findHost(cardD, (node) => node.props['data-metric'] === 'quota')[0]
    assert.ok(tokens(mainD).includes('dbw-acc-head-quota') && tokens(mainD).includes('is-empty'))
    assert.ok(!textOf(mainD).includes('剩余总额度') && textOf(mainD).includes('未刷新'))
    assert.equal(findHost(cardD, (node) => tokens(node).includes('dbw-acc-quota')).length, 0)
    assert.equal(textD.includes('暂无可用数据'), false, 'a hidden points failure must not label the quota as unavailable')
    assert.equal(textD.includes('读取失败'), false)
    assert.equal(textD.includes('点数接口返回'), false)
    const mainE = findHost(cardE, (node) => node.props['data-metric'] === 'quota')[0]
    assert.ok(tokens(mainE).includes('dbw-acc-head-quota') && !textOf(mainE).includes('剩余总额度') && textOf(mainE).includes('850'))
    const sourceE = findHost(cardE, (node) => tokens(node).includes('dbw-acc-quota-source'))[0]
    assert.equal(sourceE.props['data-source'], 'gift')
    assert.equal(sourceE.props['data-tone'], 'error', 'missing ratios cannot be healthy green')
    assert.ok(textOf(sourceE).includes('赠送') && textOf(sourceE).includes('850'))
    assert.ok(textOf(sourceE).includes('到期时间未知'))
    assert.equal(textOf(sourceE).includes('已用'), false)
    const barE = findHost(sourceE, (node) => node.props.role === 'progressbar')[0]
    assert.equal(barE.props['aria-valuenow'], undefined)
    assert.equal(barE.props['aria-valuetext'], '未返回余额')
    assert.equal(findHost(barE, (node) => node.props.className === 'dbw-acc-burn-fill')[0].props.style.width, '0%')
    assert.equal(textOf(sourceE).includes('总额'), false, 'missing per-window total stays omitted now that the header label legitimately contains the word 总额')

    // Points and check-in related UI remain entirely dormant.
    for (const text of [textOf(tree), textA, textB, textC, textD, textE]) {
      for (const hidden of ['点数/技能', '点数记录', '刷新点数', '技能/连接器', '最近到期积分', '今日签到', '使用进度']) {
        assert.equal(text.includes(hidden), false, 'hidden points UI leaked: ' + hidden)
      }
    }
    assert.equal(textB.includes('点数读取暂时失败'), false)

    // Header has no delete; every card keeps a collapsed details area whose danger zone owns the refresh-independent remove action.
    for (const [id, card] of [[ids.A, cardA], [ids.B, cardB], [ids.C, cardC], [ids.D, cardD], [ids.E, cardE]]) {
      const header = findHost(card, (node) => node.tag === 'header')[0]
      assert.equal(findHost(header, (node) => tokens(node).includes('dbw-acc-delete') || tokens(node).includes('dbw-acc-head-actions')).length, 0)
      assert.equal(findHost(header, (node) => node.tag === 'button' && String(node.props['aria-label'] || '').startsWith('移除')).length, 0)
      const details = findHost(card, (node) => node.tag === 'details')
      assert.equal(details.length, 1, 'details always exist so removal remains reachable')
      assert.equal(details[0].children[0].props.open, undefined)
      const detailBody = findHost(details[0], (node) => tokens(node).includes('dbw-acc-detail-body'))[0]
      const danger = findHost(detailBody, (node) => tokens(node).includes('dbw-acc-danger-zone'))
      assert.equal(danger.length, 1)
      assert.equal(danger[0].props.role, 'group')
      assert.equal(danger[0].props['aria-label'], '移除账号')
      const remove = buttonByAria(danger[0], '移除 · ' + id)
      assert.equal(textOf(remove), '移除')
      assert.ok(tokens(remove).includes('dbw-acc-btn') && tokens(remove).includes('dbw-acc-btn-danger'))
      assert.equal(tokens(remove).includes('dbw-acc-delete'), false)
      assert.equal(findHost(remove, (node) => node.tag === 'svg').length, 1)
      const refresh = buttonByAria(card, '刷新额度 · ' + id)
      assert.equal(textOf(refresh), '刷新额度')
      assert.ok(tokens(refresh).includes('dbw-acc-btn'))
      const footerActions = findHost(card, (node) => tokens(node).includes('dbw-acc-actions'))[0]
      assert.deepEqual(findHost(footerActions, (node) => node.tag === 'button').map((node) => node.props['aria-label']), ['刷新额度 · ' + id], 'the second-row actions contain only the scoped refresh control')
      assert.equal(findHost(card, (node) => node.tag === 'button' && textOf(node).includes('刷新点数')).length, 0)
      assert.equal(findHost(card, (node) => node.tag === 'button' && textOf(node).includes('设为默认')).length, 0)
    }
  })
})


test('clicking an eligible non-active type icon switches the current account, while active and unavailable icons never send a request', async () => {
  const ids = { A: 'abcd1234ef567890', B: '0123456789abcdef', D: '0011223344556677' }
  const tokens = (node) => String(node.props && node.props.className || '').split(/\s+/)
  const gate = deferred()
  const requests = []
  await withClient('zh', {
    fetch: async ({ suffix, method, body, fixtures }) => {
      if (suffix === '/account/active' && method === 'POST') {
        requests.push(body.id)
        const result = await gate.promise
        for (const row of fixtures.status.pool) {
          row.active = row.id === body.id
          if (row.active) row.status = { code: 'active', reasonCode: '' }
          else if (row.disabled) row.status = { code: 'disabled', reasonCode: '' }
          else if (row.status && row.status.code === 'active') { row.status = { code: 'standby', reasonCode: '' }; row.eligible = true }
        }
        return result
      }
      return null
    },
  }, async ({ renderSettings, calls, fixtures }) => {
    renderSettings()
    await flush()
    let tree = renderSettings()
    let cardD = accountCard(tree, ids.D)
    let iconD = findHost(cardD, (node) => tokens(node).includes('dbw-acc-avatar'))[0]
    assert.equal(iconD.props['data-source'], 'desktop')
    assert.equal(iconD.props['data-active'], 'false')
    assert.equal(iconD.props.disabled, false)
    assert.equal(iconD.props['aria-label'], '切换为当前账号 · 桌面端 · ' + ids.D)
    iconD.props.onClick()
    await flush(1)
    assert.deepEqual(requests, [ids.D], 'clicking sends only the full target account id')

    // While switching, only this icon is disabled and marked busy; quota refresh remains independent.
    tree = renderSettings()
    cardD = accountCard(tree, ids.D)
    iconD = findHost(cardD, (node) => tokens(node).includes('dbw-acc-avatar'))[0]
    assert.equal(iconD.props.disabled, true, 'a pending switch blocks its own duplicate click')
    assert.equal(iconD.props['aria-busy'], 'true')
    assert.equal(iconD.props['data-active'], 'false')
    assert.equal(iconD.props['aria-label'], '切换为当前账号 · 桌面端 · ' + ids.D, 'the label stays stable until status confirms the switch')
    assert.equal(buttonByAria(cardD, '刷新额度 · ' + ids.D).props.disabled, false)
    iconD.props.onClick()
    await flush(1)
    assert.deepEqual(requests, [ids.D], 'repeated click while pending is deduplicated')
    const cardA = accountCard(tree, ids.A)
    const cardB = accountCard(tree, ids.B)
    findHost(cardA, (node) => tokens(node).includes('dbw-acc-avatar'))[0].props.onClick()
    findHost(cardB, (node) => tokens(node).includes('dbw-acc-avatar'))[0].props.onClick()
    await flush(1)
    assert.deepEqual(requests, [ids.D], 'active and disabled account icons never call the switch endpoint')

    gate.resolve({ status: 200, text: async () => JSON.stringify({ ok: true, active: ids.D }) })
    await flush(6)
    assert.deepEqual(calls.filter((call) => call.suffix === '/account/active').map((call) => call.body), [{ id: ids.D }])
    tree = renderSettings()
    cardD = accountCard(tree, ids.D)
    iconD = findHost(cardD, (node) => tokens(node).includes('dbw-acc-avatar'))[0]
    assert.equal(cardD.props['data-default'], 'true')
    assert.equal(cardD.props['data-status'], 'active')
    assert.equal(iconD.props['data-active'], 'true', 'the newly active desktop icon now uses the green active state')
    assert.equal(iconD.props['data-source'], 'desktop')
    assert.equal(iconD.props['aria-current'], 'true')
    assert.equal(iconD.props['aria-label'], '当前账号 · 桌面端')
    assert.equal(iconD.props['aria-busy'], undefined)
    assert.equal(iconD.props.disabled, true)
    const cardAAfter = accountCard(tree, ids.A)
    const iconAAfter = findHost(cardAAfter, (node) => tokens(node).includes('dbw-acc-avatar'))[0]
    assert.equal(cardAAfter.props['data-default'], 'false')
    assert.equal(cardAAfter.props['data-status'], 'standby')
    assert.equal(iconAAfter.props['data-active'], 'false', 'the previously active web globe turns gray')
    assert.equal(iconAAfter.props['aria-current'], undefined)
    assert.equal(iconAAfter.props['aria-label'], '切换为当前账号 · 网页登录 · ' + ids.A)
    assert.equal(iconAAfter.props.disabled, false)
    const cardBAfter = accountCard(tree, ids.B)
    assert.equal(findHost(cardBAfter, (node) => tokens(node).includes('dbw-acc-avatar'))[0].props.disabled, true)
    assert.equal(findHost(tree, (node) => tokens(node).includes('dbw-acc-status')).length, 0)
    assert.equal(textOf(tree).includes('设为默认'), false)
    assert.ok(textOf(tree).includes('已切换当前账号'))
  })
})

test('Account nickname is edited inline, trimmed and persisted, and handles cancel, clear, limits and failure', async () => {
  const id = 'abcd1234ef567890'
  await withClient('zh', {
    fetch: async ({ suffix, method, body }) => {
      if (suffix === '/accounts/rename' && method === 'POST' && body.nickname === '会失败的名字') {
        return { status: 500, text: async () => JSON.stringify({ ok: false, error: '模拟重命名失败' }) }
      }
      return null
    },
  }, async ({ renderSettings, calls, fixtures }) => {
    renderSettings()
    await flush()
    let tree = renderSettings()
    let card = accountCard(tree, id)
    const renameCalls = () => calls.filter((call) => call.suffix === '/accounts/rename' && call.method === 'POST')
    buttonByAria(card, '设置昵称 · ' + id).props.onClick()
    tree = renderSettings()
    card = accountCard(tree, id)
    let input = findHost(card, (node) => node.tag === 'input')[0]
    assert.ok(input, 'clicking the placeholder opens an inline input')
    assert.equal(input.props.value, '')
    assert.equal(input.props['aria-label'], '账号昵称')
    assert.equal(input.props.placeholder, '输入昵称（最多 32 个字符）')
    assert.equal(input.props.maxLength, 32)
    assert.equal(input.props.autoFocus, true, 'opening the editor focuses the input immediately')
    assert.equal(input.props.disabled, false)
    input.props.onChange({ target: { value: '  临时名字  ' } })
    tree = renderSettings()
    card = accountCard(tree, id)
    input = findHost(card, (node) => node.tag === 'input')[0]
    assert.equal(input.props.value, '  临时名字  ')
    input.props.onKeyDown({ key: 'Escape', preventDefault() {} })
    tree = renderSettings()
    card = accountCard(tree, id)
    assert.equal(findHost(card, (node) => node.tag === 'input').length, 0)
    assert.equal(buttonByAria(card, '设置昵称 · ' + id).props.title, '设置昵称 · ' + id)
    assert.equal(renameCalls().length, 0, 'Escape cancels without a request')

    // Too long input is rejected locally without posting.
    buttonByAria(card, '设置昵称 · ' + id).props.onClick()
    tree = renderSettings()
    card = accountCard(tree, id)
    input = findHost(card, (node) => node.tag === 'input')[0]
    input.props.onChange({ target: { value: 'a'.repeat(33) } })
    tree = renderSettings()
    card = accountCard(tree, id)
    let form = findHost(card, (node) => node.tag === 'form')[0]
    assert.ok(form)
    form.props.onSubmit({ preventDefault() {} })
    await flush(1)
    tree = renderSettings()
    card = accountCard(tree, id)
    assert.equal(renameCalls().length, 0)
    const tooLong = findHost(card, (node) => node.props.role === 'alert')[0]
    assert.ok(tooLong && textOf(tooLong).includes('昵称不能超过 32 个字符'))
    assert.ok(findHost(card, (node) => node.tag === 'input')[0].props['aria-invalid'] === 'true')

    // Save trims whitespace, posts the full opaque id and displays the returned nickname.
    input = findHost(card, (node) => node.tag === 'input')[0]
    input.props.onChange({ target: { value: '  我的主号  ' } })
    tree = renderSettings()
    card = accountCard(tree, id)
    form = findHost(card, (node) => node.tag === 'form')[0]
    form.props.onSubmit({ preventDefault() {} })
    await flush()
    assert.deepEqual(renameCalls().at(-1).body, { id, nickname: '我的主号' })
    tree = renderSettings()
    card = accountCard(tree, id)
    assert.equal(findHost(card, (node) => node.tag === 'input').length, 0)
    assert.equal(buttonByAria(card, '编辑昵称 · ' + id).props.title, '编辑昵称 · ' + id)
    assert.ok(textOf(card).includes('我的主号'))
    assert.equal(findHost(card, (node) => String(node.props.className || '').split(/\s+/).includes('dbw-acc-real-id'))[0].children[0], id)
    assert.equal(fixtures.status.pool.find((row) => row.id === id).nickname, '我的主号')
    assert.ok(textOf(tree).includes('昵称已保存'))
    assert.equal(card.props['aria-label'], '我的主号 · ' + id)

    // Editing again starts with the saved nickname; submitting blank clears the custom alias.
    buttonByAria(card, '编辑昵称 · ' + id).props.onClick()
    tree = renderSettings()
    card = accountCard(tree, id)
    input = findHost(card, (node) => node.tag === 'input')[0]
    assert.equal(input.props.value, '我的主号')
    input.props.onChange({ target: { value: '   ' } })
    tree = renderSettings()
    card = accountCard(tree, id)
    form = findHost(card, (node) => node.tag === 'form')[0]
    form.props.onSubmit({ preventDefault() {} })
    await flush()
    assert.deepEqual(renameCalls().at(-1).body, { id, nickname: '' })
    tree = renderSettings()
    card = accountCard(tree, id)
    assert.equal(buttonByAria(card, '设置昵称 · ' + id).props.title, '设置昵称 · ' + id)
    assert.equal(findHost(card, (node) => String(node.props.className || '').split(/\s+/).includes('dbw-acc-real-id'))[0].children[0], id)
    assert.equal(textOf(card).includes('已清除昵称'), false, 'operation feedback stays in the shared header slot')
    assert.ok(textOf(tree).includes('已清除昵称'))

    // A rejected rename preserves the draft and exposes the error instead of pretending success.
    buttonByAria(card, '设置昵称 · ' + id).props.onClick()
    tree = renderSettings()
    card = accountCard(tree, id)
    input = findHost(card, (node) => node.tag === 'input')[0]
    input.props.onChange({ target: { value: '会失败的名字' } })
    tree = renderSettings()
    card = accountCard(tree, id)
    form = findHost(card, (node) => node.tag === 'form')[0]
    form.props.onSubmit({ preventDefault() {} })
    await flush()
    tree = renderSettings()
    card = accountCard(tree, id)
    input = findHost(card, (node) => node.tag === 'input')[0]
    assert.ok(input, 'failed save keeps the inline editor open')
    assert.equal(input.props.value, '会失败的名字')
    const failure = findHost(card, (node) => node.props.role === 'alert')[0]
    assert.ok(failure && textOf(failure).includes('模拟重命名失败'))
    assert.equal(fixtures.status.pool.find((row) => row.id === id).nickname, '')
    assert.ok(textOf(tree).includes('模拟重命名失败'))
  })
})

test('quota refreshes stay scoped per account, run concurrently and ignore a stale status snapshot', async () => {
  const idA = 'abcd1234ef567890'
  const idB = '0123456789abcdef'
  const futureExpiry = Date.now() + 30 * 24 * 60 * 60 * 1000
  const gateQuotaA = deferred()
  const gateQuotaB = deferred()
  const gateStaleStatus = deferred()
  const requested = []
  let statusGets = 0
  let staleSnapshot = null
  const ok = (accountId, value) => ({ status: 200, text: async () => JSON.stringify({ ok: true, kind: 'quota', accountId, value }) })
  await withClient('zh', {
    fetch: async ({ suffix, method, body, fixtures }) => {
      if (method === 'GET' && suffix === '/status') {
        statusGets += 1
        if (statusGets === 2) {
          staleSnapshot = JSON.parse(JSON.stringify(fixtures.status))
          await gateStaleStatus.promise
          return { status: 200, text: async () => JSON.stringify(staleSnapshot) }
        }
        return null
      }
      if (method === 'POST' && suffix === '/readings/quota' && body.accountId === idB) {
        requested.push('quotaB')
        const result = await gateQuotaB.promise
        const value = JSON.parse(await result.text()).value
        fixtures.status.pool.find((row) => row.id === idB).readings.quota = { value, error: '', at: 1700000020000, errorAt: 0 }
        return result
      }
      if (method === 'POST' && suffix === '/readings/quota' && body.accountId === idA) {
        requested.push('quotaA')
        const result = await gateQuotaA.promise
        const value = JSON.parse(await result.text()).value
        fixtures.status.pool.find((row) => row.id === idA).readings.quota = { value, error: '', at: 1700000022000, errorAt: 0 }
        return result
      }
      return null
    },
  }, async ({ renderSettings, calls }) => {
    renderSettings()
    await flush()
    assert.equal(statusGets, 1, 'mount reads status once')
    let tree = renderSettings()
    let cardB = accountCard(tree, idB)
    buttonByAria(cardB, '刷新额度 · ' + idB).props.onClick()
    await flush(1)
    assert.deepEqual(requested, ['quotaB'])
    tree = renderSettings()
    let cardA = accountCard(tree, idA)
    cardB = accountCard(tree, idB)
    assert.equal(buttonByAria(cardB, '刷新额度 · ' + idB).props.disabled, true)
    assert.equal(textOf(buttonByAria(cardB, '刷新额度 · ' + idB)), '刷新中…')
    assert.equal(buttonByAria(cardA, '刷新额度 · ' + idA).props.disabled, false)

    // While B is still pending, A refreshes through its own button; repeating that pending click is deduplicated.
    buttonByAria(cardA, '刷新额度 · ' + idA).props.onClick()
    await flush(1)
    assert.deepEqual(requested, ['quotaB', 'quotaA'])
    tree = renderSettings()
    cardA = accountCard(tree, idA)
    cardB = accountCard(tree, idB)
    assert.equal(textOf(buttonByAria(cardA, '刷新额度 · ' + idA)), '刷新中…')
    assert.equal(buttonByAria(cardB, '刷新额度 · ' + idB).props.disabled, true)
    // The previous render already shows A busy; click its current handler with the same pending key.
    tree = renderSettings()
    cardA = accountCard(tree, idA)
    buttonByAria(cardA, '刷新额度 · ' + idA).props.onClick()
    await flush(1)
    assert.deepEqual(requested, ['quotaB', 'quotaA'])
    assert.equal(calls.filter((call) => call.suffix === '/readings/points' && call.method === 'POST').length, 0)
    assert.equal(calls.filter((call) => call.suffix === '/readings/quota' && call.method === 'POST').length, 2)

    // B finishes first; its status refresh is held, and only B's own control is released immediately.
    gateQuotaB.resolve(ok(idB, { remainingAmount: 1234, totalAmount: 2000, windows: [{ name: '每日额度', total: 2000, used: 766, remaining: 1234, percent: 38.3, endTime: futureExpiry }] }))
    await flush(2)
    assert.equal(statusGets, 2)
    tree = renderSettings()
    cardA = accountCard(tree, idA)
    cardB = accountCard(tree, idB)
    assert.equal(buttonByAria(cardB, '刷新额度 · ' + idB).props.disabled, false)
    assert.equal(textOf(buttonByAria(cardB, '刷新额度 · ' + idB)), '刷新额度')
    assert.ok(textOf(cardB).includes('2,100'), 'held status has not repainted the cached value yet')
    assert.equal(buttonByAria(cardA, '刷新额度 · ' + idA).props.disabled, true)

    // A finishes; its newer status response is accepted immediately.
    gateQuotaA.resolve(ok(idA, { remainingAmount: 777, totalAmount: 1000, windows: [{ name: '活动赠送额度', windowType: '3', total: 1000, used: 223, remaining: 777, percent: 22.3, endTime: futureExpiry }] }))
    await flush(6)
    assert.equal(statusGets, 3)
    tree = renderSettings()
    cardA = accountCard(tree, idA)
    cardB = accountCard(tree, idB)
    assert.equal(buttonByAria(cardA, '刷新额度 · ' + idA).props.disabled, false)
    assert.equal(textOf(buttonByAria(cardA, '刷新额度 · ' + idA)), '刷新额度')
    assert.ok(textOf(cardA).includes('777'))
    assert.ok(textOf(cardB).includes('1,234'))
    assert.equal(staleSnapshot.pool.find((row) => row.id === idA).readings.quota.value.remainingAmount, 6705)

    // The earlier snapshot arriving last must not roll the UI back.
    gateStaleStatus.resolve()
    await flush()
    tree = renderSettings()
    cardA = accountCard(tree, idA)
    cardB = accountCard(tree, idB)
    assert.ok(textOf(cardA).includes('777'))
    assert.ok(textOf(cardB).includes('1,234'))
    assert.ok(textOf(tree).includes('已完成'))
    assert.equal(findHost(tree, (node) => node.tag === 'button' && String(node.props['aria-label'] || '').startsWith('刷新点数')).length, 0)
  })
})

test('Account cards keep routing warnings, restrict icon switching to eligible accounts, keep removal in collapsible details and persist auto-switch changes', async () => {
  const ids = { A: 'abcd1234ef567890', B: '0123456789abcdef', C: 'fedcba9876543210', D: '0011223344556677', E: '8899aabbccddeeff' }
  await withClient('zh', {
    fetch: async ({ suffix, method, body, fixtures }) => {
      if (suffix === '/pool/auto-switch' && method === 'POST') {
        fixtures.status.poolEnabled = body.enabled
        return { status: 200, text: async () => JSON.stringify({ ok: true, enabled: body.enabled }) }
      }
      if (suffix === '/accounts' && method === 'DELETE') {
        return { status: 200, text: async () => JSON.stringify({ ok: true, removed: body.id }) }
      }
      return null
    },
  }, async ({ renderSettings, calls, fixtures }) => {
    const pool = fixtures.status.pool
    const futureExpiry = Date.now() + 30 * 24 * 60 * 60 * 1000
    pool[1].disabled = false
    pool[1].status = { code: 'login-invalid', reasonCode: 'auth' }
    pool[1].login = { state: 'rejected', reasonCode: 'auth', expiresAt: null, proactive: false, browserBacked: false }
    pool[2].status = { code: 'cooling', reasonCode: 'rate-limit' }
    pool[2].cooldown = { kind: 'rate-limit', until: Date.now() + 180000, remainingMs: 180000 }
    pool[2].eligible = false
    pool[3].status = { code: 'renewing', reasonCode: '' }
    pool[3].login = { state: 'renewing', reasonCode: '', expiresAt: futureExpiry, proactive: true, browserBacked: true }
    pool[0].login.reasonCode = 'browser_unavailable'
    renderSettings()
    await flush()
    let tree = renderSettings()
    const cardA = accountCard(tree, ids.A); const cardB = accountCard(tree, ids.B); const cardC = accountCard(tree, ids.C); const cardD = accountCard(tree, ids.D)
    const text = textOf(tree)
    const summary = findHost(tree, (node) => node.props.role === 'group' && String(node.props['aria-label'] || '').startsWith('可用 3'))[0]
    assert.ok(summary, 'summary exposes an accessible overview')
    assert.deepEqual(findHost(summary, (node) => String(node.props.className || '').split(/\s+/).includes('dbw-acc-count')).map((node) => textOf(node)), ['可用 3', '待处理 1', '冷却 1', '禁用 0'])
    assert.deepEqual(findHost(summary, (node) => node.props['data-kind']).map((node) => node.props['data-zero']), [undefined, undefined, undefined, 'true'])
    assert.ok(text.includes('自动切换 · 已开启'))

    // Warnings remain visible outside the collapsed details; icon availability mirrors routing eligibility.
    assert.ok(textOf(cardB).includes('登录已失效，请重新登录后再试。'))
    assert.equal(textOf(cardB).includes('已禁用'), false)
    assert.ok(textOf(cardB).includes('2,100'), 'cached quota remains visible beside an auth warning')
    assert.ok(textOf(cardC).includes('上游限流，约剩 3 分钟。'))
    assert.equal(cardC.props['data-status'], 'cooling')
    assert.equal(cardA.props['data-status'], 'active')
    assert.equal(cardA.props['data-default'], 'true')
    assert.equal(cardB.props['data-default'], 'false')
    assert.equal(findHost(tree, (node) => String(node.props.className || '').split(/\s+/).includes('dbw-acc-status')).length, 0, 'no standalone active badge exists on any card')
    const classTokens = (node) => String(node.props && node.props.className || '').split(/\s+/)
    const avatarOf = (card) => findHost(card, (node) => classTokens(node).includes('dbw-acc-avatar'))[0]
    assert.equal(avatarOf(cardA).props['data-active'], 'true')
    assert.equal(avatarOf(cardA).props.disabled, true)
    assert.equal(avatarOf(cardA).props['aria-label'], '当前账号 · 网页登录')
    assert.equal(avatarOf(cardB).props['data-active'], 'false')
    assert.equal(avatarOf(cardB).props.disabled, true, 'login-invalid accounts cannot be switched to')
    assert.equal(avatarOf(cardB).props['aria-label'], '当前状态暂不可切换 · 桌面端')
    assert.equal(avatarOf(cardC).props['data-active'], 'false')
    assert.equal(avatarOf(cardC).props.disabled, true, 'cooling accounts cannot be switched to')
    assert.equal(avatarOf(cardC).props['aria-label'], '当前状态暂不可切换 · 网页登录')
    assert.equal(avatarOf(cardD).props['data-active'], 'false')
    assert.equal(avatarOf(cardD).props.disabled, false, 'a renewing but still eligible standby can be switched to')
    assert.equal(avatarOf(cardD).props['aria-label'], '切换为当前账号 · 桌面端 · ' + ids.D)
    for (const card of [cardA, cardB, cardC, cardD]) {
      const header = findHost(card, (node) => node.tag === 'header')[0]
      assert.equal(findHost(header, (node) => node.tag === 'button' && String(node.props['aria-label'] || '').startsWith('移除')).length, 0)
    }
    // Direct handler invocation confirms the guard, not only the native disabled attribute.
    avatarOf(cardA).props.onClick()
    avatarOf(cardB).props.onClick()
    avatarOf(cardC).props.onClick()
    await flush(1)
    assert.equal(calls.filter((call) => call.suffix === '/account/active').length, 0, 'active, login-invalid and cooling icons never POST a switch request')
    assert.ok(textOf(cardD).includes('可提前续期（复用已打开的专用登录浏览器）'))
    assert.ok(textOf(cardD).includes('预计到期：'))
    assert.ok(textOf(cardD).includes('登录过期时间：'))
    assert.equal(textOf(cardD).includes('登录过期时间未知'), false)
    assert.ok(textOf(cardA).includes('登录过期时间：'))
    assert.ok(textOf(cardB).includes('登录过期时间未知'))
    assert.ok(textOf(cardA).includes('续期提示：专用登录浏览器当前不可用，稍后自动重试。'))

    // Quota total is the last header block; details stay native/collapsed and own the removal danger zone.
    assert.equal(findHost(cardA, (node) => node.tag === 'details').length, 1)
    assert.equal(findHost(cardA, (node) => node.tag === 'details')[0].children[0].props.open, undefined)
    assert.equal(textOf(findHost(cardA, (node) => node.tag === 'summary')[0]), '更多明细')
    const metricTiles = findHost(cardA, (node) => node.tag === 'div' && String(node.props.className || '').split(/\s+/).includes('dbw-acc-metric'))
    assert.equal(metricTiles.length, 0, 'the old two-metric layout is gone')
    const main = findHost(cardA, (node) => node.props['data-metric'] === 'quota')[0]
    assert.ok(classTokens(main).includes('dbw-acc-head-quota') && !textOf(main).includes('剩余总额度') && textOf(main).includes('6,705'))
    assert.equal(findHost(cardA, (node) => node.props['data-metric'] === 'points').length, 0)
    const detailBody = findHost(cardA, (node) => String(node.props.className || '').split(/\s+/).includes('dbw-acc-detail-body'))[0]
    assert.ok(detailBody && textOf(detailBody).includes('总额 6,900'))
    assert.equal(textOf(detailBody).includes('点数记录'), false)
    const danger = findHost(detailBody, (node) => classTokens(node).includes('dbw-acc-danger-zone'))
    assert.equal(danger.length, 1)
    assert.equal(danger[0].props.role, 'group')
    assert.equal(danger[0].props['aria-label'], '移除账号')
    assert.ok(textOf(danger[0]).includes('移除账号') && textOf(danger[0]).includes('移除后该账号的缓存额度与点数会被清除。'))
    const removeA = buttonByAria(danger[0], '移除 · ' + ids.A)
    assert.ok(classTokens(removeA).includes('dbw-acc-btn-danger'))
    assert.equal(textOf(removeA), '移除')

    // No footer set-default buttons exist; only the eligible standby icons are enabled switch controls.
    for (const card of [cardA, cardB, cardC, cardD]) {
      const footerActions = findHost(card, (node) => classTokens(node).includes('dbw-acc-actions'))[0]
      assert.deepEqual(findHost(footerActions, (node) => node.tag === 'button').map((node) => textOf(node)), ['刷新额度'])
      assert.equal(findHost(card, (node) => node.tag === 'button' && (textOf(node).includes('设为默认') || String(node.props['aria-label'] || '').startsWith('设为默认'))).length, 0)
    }
    assert.equal(findHost(cardD, (node) => node.tag === 'button' && classTokens(node).includes('dbw-acc-avatar'))[0].props.disabled, false)
    assert.equal(findHost(cardB, (node) => node.tag === 'button' && classTokens(node).includes('dbw-acc-avatar'))[0].props.disabled, true)
    assert.equal(findHost(cardC, (node) => node.tag === 'button' && classTokens(node).includes('dbw-acc-avatar'))[0].props.disabled, true)

    const checkbox = findHost(tree, (node) => node.tag === 'button' && node.props.role === 'switch')[0]
    assert.equal(checkbox.props['aria-checked'], 'true')
    checkbox.props.onClick()
    await flush()
    tree = renderSettings()
    assert.deepEqual(calls.filter((call) => call.suffix === '/pool/auto-switch').at(-1).body, { enabled: false })
    assert.equal(fixtures.status.poolEnabled, false)
    assert.ok(textOf(tree).includes('自动切换 · 已关闭'))
    assert.equal(findHost(tree, (node) => node.tag === 'button' && node.props.role === 'switch')[0].props['aria-checked'], 'false')

    // Removal is a two-step action inside details, carrying the complete id.
    let refreshedCardC = accountCard(tree, ids.C)
    buttonByAria(refreshedCardC, '移除 · ' + ids.C).props.onClick()
    await flush(1)
    tree = renderSettings()
    refreshedCardC = accountCard(tree, ids.C)
    assert.equal(calls.filter((call) => call.suffix === '/accounts' && call.method === 'DELETE').length, 0, 'first click only arms confirmation')
    const armed = buttonByAria(refreshedCardC, '再次点击确认移除 · ' + ids.C)
    assert.ok(String(armed.props.className).includes('is-armed'))
    assert.equal(textOf(armed), '再次点击确认移除')
    assert.ok(classTokens(armed).includes('dbw-acc-btn-danger'))
    armed.props.onClick()
    await flush()
    assert.deepEqual(calls.filter((call) => call.suffix === '/accounts' && call.method === 'DELETE').at(-1).body, { id: ids.C })
  })
})

test('quota burn bars apply the 30 percent and 24 hour thresholds and derive percentage-only windows honestly', async () => {
  const DAY = 24 * 60 * 60 * 1000
  const now = Date.now()
  const future = now + 2 * DAY
  const near = now + DAY - 60000
  const make = (id, index, window) => ({
    id, source: index % 2 ? 'desktop' : 'web', disabled: false, cooldown: null, active: index === 0,
    inPool: true, eligible: true, status: { code: index === 0 ? 'active' : 'standby', reasonCode: '' },
    login: { state: 'valid', reasonCode: '', expiresAt: null, proactive: false, browserBacked: false },
    readings: {
      quota: { value: { remainingAmount: null, totalAmount: null, windows: [window] }, error: '', at: 1700000000000, errorAt: 0 },
      points: { value: { available: true, pointsCount: 99, connectorsCount: 99 }, error: '', at: 1700000000000, errorAt: 0 },
    },
  })
  const cases = [
    { id: '1000000000000001', window: { name: '月度额度', windowType: '4', total: 1000, remaining: 300, percent: 70, endTime: future }, source: 'monthly', tone: 'ok', now: 30, width: '30%', label: '月度额度', remaining: '300' },
    { id: '1000000000000002', window: { name: '活动赠送额度', windowType: '3', total: 1000, remaining: 290, percent: 71, endTime: future }, source: 'gift', tone: 'error', now: 29, width: '29%', label: '赠送', remaining: '290' },
    { id: '1000000000000003', window: { name: '每日额度', total: 1000, remaining: 500, percent: 50, endTime: near }, source: 'daily', tone: 'error', now: 50, width: '50%', label: '每日额度', remaining: '500' },
    { id: '1000000000000004', window: { name: 'monthly_quota', windowType: '4', total: 1000, remaining: 0, percent: 100, endTime: future }, source: 'monthly', tone: 'error', now: 0, width: '0%', label: '月度额度', remaining: '0' },
    { id: '1000000000000005', window: { name: '活动赠送额度', windowType: '3', total: null, remaining: null, percent: null, endTime: future }, source: 'gift', tone: 'error', now: undefined, width: '0%', label: '赠送', remaining: '未返回' },
    { id: '1000000000000006', window: { name: 'monthly_quota', windowType: '4', total: null, remaining: null, percent: 19, endTime: future }, source: 'monthly', tone: 'ok', now: 81, width: '81%', label: '月度额度', remaining: '未返回' },
    { id: '1000000000000007', window: { name: 'monthly_quota', windowType: '4', total: 1000, remaining: 600, percent: 40, endTime: null }, source: 'monthly', tone: 'error', now: 60, width: '60%', label: '月度额度', remaining: '600' },
    { id: '1000000000000008', window: { name: '年度福利', total: 1000, remaining: 500, percent: 50, endTime: future }, source: 'other', tone: 'ok', now: 50, width: '50%', label: '年度福利', remaining: '500' },
  ]
  await withClient('zh', null, async ({ renderSettings, fixtures }) => {
    fixtures.status.pool = cases.map((entry, index) => make(entry.id, index, entry.window))
    renderSettings()
    await flush()
    const tree = renderSettings()
    for (const entry of cases) {
      const card = accountCard(tree, entry.id)
      const text = textOf(card)
      const source = findHost(card, (node) => String(node.props.className || '').split(/\s+/).includes('dbw-acc-quota-source'))[0]
      assert.ok(source, entry.id + ' has a quota source')
      assert.equal(source.props['data-source'], entry.source, entry.id + ' source mapping')
      assert.equal(source.props['data-tone'], entry.tone, entry.id + ' tone')
      assert.ok(text.includes(entry.label), entry.id + ' source label')
      assert.ok(text.includes(entry.remaining), entry.id + ' remaining display')
      const bar = findHost(source, (node) => node.props.role === 'progressbar')[0]
      assert.equal(bar.props['aria-label'], entry.label + '剩余额度比例')
      assert.equal(bar.props['aria-valuenow'], entry.now, entry.id + ' aria-valuenow')
      const fill = findHost(bar, (node) => node.props.className === 'dbw-acc-burn-fill')[0]
      assert.equal(fill.props.style.width, entry.width, entry.id + ' fill width')
      assert.deepEqual(Object.keys(fill.props.style), ['width'], entry.id + ' only dynamic width is inline')
      if (entry.now === undefined) assert.equal(bar.props['aria-valuetext'], '未返回余额')
      else assert.equal(bar.props['aria-valuetext'], entry.now + '%')
      if (entry.id === '1000000000000006') {
        const main = findHost(card, (node) => node.props['data-metric'] === 'quota')[0]
        assert.equal(String(main.props.className).includes('is-empty'), false, 'a single percentage-only window yields a real remaining percentage rather than a muted placeholder')
        assert.ok(textOf(main).includes('81%') && !textOf(main).includes('未返回'))
        assert.equal(bar.props['aria-valuenow'], 81, 'header percentage and burn bar agree')
        assert.ok(text.includes('未返回'), 'the source row still reports the missing absolute balance')
        assert.ok(text.includes('已用 19%'))
        assert.ok(text.includes('到期 '))
      }
      if (entry.id === '1000000000000007') assert.ok(text.includes('到期时间未知'))
      assert.equal(text.includes('点数/技能') || text.includes('点数记录') || text.includes('刷新点数'), false, 'points metrics stay hidden even though removal hint mentions cached points')
    }
  })
})

test('header shows a remaining percentage only for one valid percentage-only window and preserves numeric balances and ambiguous missing states', async () => {
  const monthly = (percent, extra = {}) => ({ name: '月度额度', windowType: '4', total: null, used: null, remaining: null, percent, endTime: null, ...extra })
  const cases = [
    { id: '2000000000000001', label: 'used 19 percent', quota: { remainingAmount: null, totalAmount: null, windows: [monthly(19)] }, shown: '81%', muted: false },
    { id: '2000000000000002', label: 'used 0 percent', quota: { remainingAmount: null, totalAmount: null, windows: [monthly(0)] }, shown: '100%', muted: false },
    { id: '2000000000000003', label: 'used 100 percent', quota: { remainingAmount: null, totalAmount: null, windows: [monthly(100)] }, shown: '0%', muted: false },
    { id: '2000000000000004', label: 'decimal rounds up', quota: { remainingAmount: null, totalAmount: null, windows: [monthly(19.4)] }, shown: '81%', muted: false },
    { id: '2000000000000005', label: 'decimal rounds down', quota: { remainingAmount: null, totalAmount: null, windows: [monthly(19.6)] }, shown: '80%', muted: false },
    { id: '2000000000000006', label: 'missing percent', quota: { remainingAmount: null, totalAmount: null, windows: [monthly(null)] }, shown: '未返回', muted: true },
    { id: '2000000000000007', label: 'negative percent', quota: { remainingAmount: null, totalAmount: null, windows: [monthly(-1)] }, shown: '未返回', muted: true },
    { id: '2000000000000008', label: 'percent above 100', quota: { remainingAmount: null, totalAmount: null, windows: [monthly(100.1)] }, shown: '未返回', muted: true },
    { id: '2000000000000009', label: 'no windows', quota: { remainingAmount: null, totalAmount: null, windows: [] }, shown: '未返回', muted: true },
    { id: '2000000000000010', label: 'two percentage windows', quota: { remainingAmount: null, totalAmount: null, windows: [monthly(19), { ...monthly(20), name: '每日额度', windowType: '' }] }, shown: '未返回', muted: true },
    { id: '2000000000000011', label: 'two windows only one valid percent', quota: { remainingAmount: null, totalAmount: null, windows: [monthly(19), monthly(null)] }, shown: '未返回', muted: true },
    { id: '2000000000000012', label: 'absolute balance plus percent', quota: { remainingAmount: 500, totalAmount: 1000, windows: [monthly(50, { total: 1000, used: 500, remaining: 500 })] }, shown: '500', muted: false, numeric: true },
    { id: '2000000000000013', label: 'zero absolute balance stays numeric zero', quota: { remainingAmount: 0, totalAmount: 1000, windows: [monthly(100, { total: 1000, used: 1000, remaining: 0 })] }, shown: '0', muted: false, numeric: true },
    { id: '2000000000000014', label: 'absolute balances sum across windows', quota: { remainingAmount: null, totalAmount: null, windows: [monthly(70, { total: 1000, used: 700, remaining: 300 }), { ...monthly(80, { total: 1000, used: 800, remaining: 200 }), name: '每日额度' }] }, shown: '500', muted: false, numeric: true },
  ]
  await withClient('zh', null, async ({ renderSettings, fixtures }) => {
    fixtures.status.pool = cases.map((entry, index) => ({
      id: entry.id, source: index % 2 ? 'desktop' : 'web', disabled: false, cooldown: null, active: index === 0,
      inPool: true, eligible: true, status: { code: index === 0 ? 'active' : 'standby', reasonCode: '' },
      login: { state: 'valid', reasonCode: '', expiresAt: null, proactive: false, browserBacked: false },
      readings: {
        quota: { value: { ...entry.quota, fetchedAt: 1700000000000 }, error: '', at: 1700000000000, errorAt: 0 },
        points: null,
      },
    }))
    renderSettings()
    await flush()
    const tree = renderSettings()
    const tokens = (node) => String(node.props && node.props.className || '').split(/\s+/)
    for (const entry of cases) {
      const card = accountCard(tree, entry.id)
      const header = findHost(card, (node) => node.props['data-metric'] === 'quota')[0]
      const text = textOf(header)
      assert.ok(tokens(header).includes('dbw-acc-head-quota'), entry.label + ': header quota block')
      assert.equal(header.props.role, 'group', entry.label)
      assert.equal(header.props['aria-label'], '剩余总额度', entry.label + ': accessible name stays even without a visible label')
      assert.equal(findHost(header, (node) => tokens(node).includes('dbw-acc-quota-label')).length, 0, entry.label + ': no visible label returns')
      const valueNode = findHost(header, (node) => tokens(node).includes('dbw-acc-quota-value'))[0]
      assert.equal(textOf(valueNode), entry.shown, entry.label + ': exact header value')
      assert.equal(tokens(header).includes('is-empty'), entry.muted, entry.label + ': muted only without a usable value')
      assert.ok(text.includes('读取于 '), entry.label + ': reading time remains')
      assert.equal(text.includes('剩余总额度'), false, entry.label + ': the label text itself stays hidden')
      if (entry.numeric) assert.equal(text.includes('%'), false, entry.label + ': absolute balances never switch to a percentage')
      if (entry.muted) assert.ok(text.includes('未返回'), entry.label)
      if (entry.quota.windows.length === 0) {
        assert.equal(findHost(card, (node) => tokens(node).includes('dbw-acc-quota-source')).length, 0, entry.label + ': no empty source row appears')
        continue
      }
      const source = findHost(card, (node) => tokens(node).includes('dbw-acc-quota-source'))[0]
      assert.ok(source, entry.label + ': the window detail remains visible')
      if (entry.id === '2000000000000001') {
        assert.ok(textOf(source).includes('未返回'), 'source details keep the upstream missing absolute balance')
        assert.ok(textOf(source).includes('已用 19%'))
        const bar = findHost(source, (node) => node.props.role === 'progressbar')[0]
        assert.equal(bar.props['aria-valuenow'], 81, 'header and bar both express 81 percent remaining')
        assert.equal(bar.props['aria-valuetext'], '81%')
      }
    }
  })
})

test('Account presentation uses scoped theme tokens, green active and gray inactive icons, right-aligned header totals, accessible danger controls and responsive compact rules', async () => {
  await withClient('zh', null, async ({ renderSettings, fixtures }) => {
    const futureExpiry = Date.now() + 30 * 24 * 60 * 60 * 1000
    fixtures.status.pool[3].readings.quota = {
      value: { remainingAmount: 500, totalAmount: 1000, windows: [{ name: 'monthly_quota', windowType: '4', total: 1000, remaining: 500, percent: 50, endTime: futureExpiry }] },
      error: '额度刷新失败：上游限流', at: 1700000004000, errorAt: 1700000005000,
    }
    renderSettings()
    await flush()
    const tree = renderSettings()
    const classTokens = (node) => String(node.props && node.props.className || '').split(/\s+/)
    const rootNode = findHost(tree, (node) => classTokens(node).includes('dbw-acc-root'))[0]
    assert.ok(rootNode, 'account tab uses a scoped theme root')
    const styleNode = findHost(rootNode, (node) => node.tag === 'style')[0]
    assert.equal(findHost(rootNode, (node) => node.tag === 'style').length, 1, 'one scoped stylesheet is rendered')
    const css = styleNode.children.map(String).join('')
    const ruleBody = (selector, source = css) => {
      const escaped = selector.replace(/[.*+?^$\{\}()|[\]\\]/g, '\\$&')
      const match = source.match(new RegExp('(?:^|\\n)\\s*' + escaped + '\\s*\\{([^}]*)\\}'))
      return match ? match[1].replace(/\s+/g, ' ').trim() : ''
    }
    for (const token of [
      '--dsw-alias-settings-card-fill', '--dsw-alias-settings-card-stroke', '--dsw-alias-label-primary', '--dsw-alias-label-secondary',
      '--dsw-alias-label-tertiary', '--dsw-alias-interactive-bg-hover', '--dsw-alias-border-l1', '--dsw-alias-state-business-primary',
      '--dsw-alias-state-error-primary', '--dsw-alias-state-warn-label', '--dsw-alias-button-primary-fill', '--dsw-radius-xl',
    ]) assert.ok(css.includes('var(' + token), 'missing theme-aware token ' + token)
    for (const oldColor of ['#0969da', '#d0d7de', '#f6f8fa', '#dafbe1', '#ddf4ff', '#ffebe9', '#fff8c5', '#eaeef2']) {
      assert.equal(css.toLowerCase().includes(oldColor), false, 'legacy hard-coded palette leaked into account styles: ' + oldColor)
    }
    assert.ok(css.includes('.dbw-acc-card') && css.includes('.dbw-acc-btn-primary') && css.includes('.dbw-acc-switch-control'))
    assert.ok(css.includes('.dbw-acc-rename-input') && css.includes('.dbw-acc-head-quota') && css.includes('.dbw-acc-quota-source') && css.includes('.dbw-acc-burn-fill'))
    for (const obsolete of ['.dbw-acc-status', '.dbw-acc-delete', '.dbw-acc-head-actions', '.dbw-acc-quota-main', '.dbw-acc-avatar[data-source=']) {
      assert.equal(css.includes(obsolete), false, 'obsolete card selector remains in CSS: ' + obsolete)
    }
    assert.ok(css.includes(':focus-visible') && css.includes('prefers-reduced-motion: reduce'), 'keyboard focus and reduced-motion safeguards are declared')
    assert.ok(css.includes('@media (hover: hover)') && css.includes('grid-template-columns: repeat(auto-fit, minmax(min(100%, 320px), 1fr));'), 'hover states and an adaptive multi-column grid are declared')
    assert.ok(ruleBody('.dbw-acc-grid').includes('gap: 12px'))
    const cardRule = ruleBody('.dbw-acc-card')
    for (const declaration of ['gap: 10px', 'padding: 14px', 'border-radius: 14px']) {
      assert.ok(cardRule.includes(declaration), 'account card is missing declaration: ' + declaration)
    }
    const avatarRule = ruleBody('.dbw-acc-avatar')
    for (const declaration of ['width: 36px', 'height: 36px', 'padding: 0', 'border: 0', 'cursor: pointer', 'color: var(--dbw-text-3)']) {
      assert.ok(avatarRule.includes(declaration), 'switchable avatar is missing declaration: ' + declaration)
    }
    const activeAvatarRule = ruleBody('.dbw-acc-avatar[data-active="true"]')
    assert.ok(activeAvatarRule.includes('color: var(--dbw-success)'), 'active web/desktop/unknown icons all use the green success token')
    assert.ok(activeAvatarRule.includes('background: color-mix(in srgb, var(--dbw-success) 10%'), 'active icon gets only a subtle green-tinted background')
    assert.ok(ruleBody('.dbw-acc-avatar[data-active="false"]:hover:not(:disabled)').includes('color: var(--dbw-text-2)'))
    assert.ok(ruleBody('.dbw-acc-avatar[data-active="false"]:active:not(:disabled)').includes('background: var(--dbw-active)'))
    assert.ok(ruleBody('.dbw-acc-avatar[data-active="false"]:disabled').includes('opacity: .5'), 'unavailable inactive icons are still gray but muted')
    assert.ok(ruleBody('.dbw-acc-avatar:focus-visible').includes('outline: 2px solid'))
    const headerRule = ruleBody('.dbw-acc-head')
    assert.ok(headerRule.includes('justify-content: space-between') && headerRule.includes('gap: 10px'))
    const headQuotaRule = ruleBody('.dbw-acc-head-quota')
    for (const declaration of ['flex: 0 0 auto', 'max-width: 48%', 'flex-direction: column', 'align-items: flex-end', 'text-align: right']) {
      assert.ok(headQuotaRule.includes(declaration), 'header total quota is missing declaration: ' + declaration)
    }
    assert.equal(css.includes('.dbw-acc-quota-label'), false, 'obsolete visible quota label styles are removed')
    assert.ok(ruleBody('.dbw-acc-avatar').includes('width: 36px') && ruleBody('.dbw-acc-real-id').includes('font-family: ui-monospace'))
    assert.ok(ruleBody('.dbw-acc-quota-value').includes('font-size: 24px'), 'header remaining total uses the prominent 24px size')
    assert.ok(ruleBody('.dbw-acc-head-quota.is-empty .dbw-acc-quota-value').includes('font-size: 12px'), 'missing quota collapses into a low-noise header placeholder')
    assert.ok(ruleBody('.dbw-acc-quota-source').includes('--dbw-tone: var(--dbw-success)'), 'healthy bars use the success token')
    assert.ok(ruleBody('.dbw-acc-quota-source[data-tone="error"]').includes('--dbw-tone: var(--dbw-error)'), 'urgent bars use the error token')
    assert.ok(ruleBody('.dbw-acc-burn-fill').includes('background: var(--dbw-tone)') && ruleBody('.dbw-acc-burn-fill').includes('height: 100%'))
    assert.ok(ruleBody('.dbw-acc-btn').includes('height: 28px'), 'card action buttons keep a compact height')
    assert.ok(ruleBody('.dbw-acc-btn-refresh').includes('background: var(--dbw-subtle)'))
    assert.ok(ruleBody('.dbw-acc-btn-danger').includes('height: 28px') && ruleBody('.dbw-acc-btn-danger').includes('color: var(--dbw-error)'))
    assert.ok(ruleBody('.dbw-acc-btn:active:not(:disabled)').includes('background: var(--dbw-active)'))
    assert.ok(ruleBody('.dbw-acc-btn-danger:hover:not(:disabled)').includes('color: var(--dbw-error)'))
    assert.ok(ruleBody('.dbw-acc-btn-danger:active:not(:disabled)').includes('color: var(--dbw-error)'))
    assert.ok(ruleBody('.dbw-acc-btn-danger.is-armed').includes('font-weight: 600'))
    assert.ok(ruleBody('.dbw-acc-danger-zone').includes('border-top: 1px solid var(--dbw-hairline)'))
    assert.ok(ruleBody('.dbw-acc-danger-hint').includes('color: var(--dbw-text-3)'))
    assert.ok(ruleBody('.dbw-acc-foot').includes('justify-content: space-between'))
    assert.ok(ruleBody('.dbw-acc-actions').includes('justify-content: flex-end'))
    const narrowCss = css.slice(css.indexOf('@media (max-width: 460px)'))
    assert.ok(narrowCss.length > 0 && narrowCss.length < css.length, 'narrow-screen overrides are declared')
    assert.ok(ruleBody('.dbw-acc-card', narrowCss).includes('padding: 12px'), 'narrow screens keep the compact card padding')
    assert.ok(ruleBody('.dbw-acc-quota-value', narrowCss).includes('font-size: 22px'), 'narrow screens scale the header total down to 22px')
    assert.ok(ruleBody('.dbw-acc-avatar', narrowCss).includes('width: 34px'))
    assert.ok(css.includes('@keyframes dbw-acc-spin') && !/(?:scale|ripple)\(/.test(css), 'only the target button spinner animates, with no press scale or ripple')
    assert.ok(ruleBody('.dbw-acc-btn:focus-visible, .dbw-acc-btn-primary:focus-visible, .dbw-acc-btn-outline:focus-visible').includes('outline: 2px solid'))
    assert.ok(ruleBody('.dbw-acc-rename-input').includes('font-family: inherit'), 'rename input inherits the host font')

    const grid = findHost(rootNode, (node) => classTokens(node).includes('dbw-acc-grid'))[0]
    const cards = findHost(grid, (node) => node.tag === 'article' && classTokens(node).includes('dbw-acc-card'))
    assert.equal(cards.length, 5)
    assert.deepEqual(cards.map((card) => card.props['data-status']), ['active', 'disabled', 'standby', 'standby', 'standby'])
    assert.deepEqual(cards.map((card) => card.props['data-default']), ['true', 'false', 'false', 'false', 'false'])
    const cardA = cards[0]
    assert.equal(cardA.props['aria-label'], '网页登录 · abcd1234ef567890')
    assert.ok(textOf(cardA).includes('abcd1234ef567890') && textOf(cardA).includes('设置昵称'))
    assert.equal(textOf(cardA).includes('豆包账号 · abcd1234'), false)
    assert.equal(findHost(rootNode, (node) => classTokens(node).includes('dbw-acc-status')).length, 0, 'active badge is completely removed from DOM')
    assert.equal(textOf(rootNode).includes('当前激活'), false)
    const avatarA = findHost(cardA, (node) => node.tag === 'button' && classTokens(node).includes('dbw-acc-avatar'))[0]
    assert.ok(avatarA, 'the type icon is a native button')
    assert.equal(avatarA.props['data-active'], 'true')
    assert.equal(avatarA.props['aria-label'], '当前账号 · 网页登录')
    assert.equal(avatarA.props.disabled, true)
    assert.equal(findHost(cardA, (node) => node.props.role === 'img').length, 0, 'icons no longer use the old decorative img role')
    const avatarB = findHost(cards[1], (node) => node.tag === 'button' && classTokens(node).includes('dbw-acc-avatar'))[0]
    assert.equal(avatarB.props['data-source'], 'desktop')
    assert.equal(avatarB.props['data-active'], 'false')
    assert.equal(avatarB.props['aria-label'], '当前状态暂不可切换 · 桌面端')
    assert.equal(avatarB.props.disabled, true)
    const avatarD = findHost(cards[3], (node) => node.tag === 'button' && classTokens(node).includes('dbw-acc-avatar'))[0]
    assert.equal(avatarD.props['data-active'], 'false')
    assert.equal(avatarD.props.disabled, false)
    assert.equal(avatarD.props['aria-label'], '切换为当前账号 · 桌面端 · 0011223344556677')
    const allSvg = findHost(cardA, (node) => node.tag === 'svg')
    assert.ok(allSvg.length >= 6 && allSvg.every((node) => node.props['aria-hidden'] === 'true'), 'decorative icons never pollute accessible names')
    const headerA = findHost(cardA, (node) => node.tag === 'header')[0]
    assert.equal(headerA.children[0], findHost(cardA, (node) => classTokens(node).includes('dbw-acc-ident'))[0])
    const mainA = headerA.children[1]
    assert.equal(mainA, findHost(cardA, (node) => node.props['data-metric'] === 'quota')[0])
    assert.ok(classTokens(mainA).includes('dbw-acc-head-quota') && !textOf(mainA).includes('剩余总额度') && textOf(mainA).includes('6,705'))
    assert.equal(mainA.props['aria-label'], '剩余总额度', 'screen readers keep an explicit group name even without a visible label')
    assert.ok(findHost(mainA, (node) => classTokens(node).includes('dbw-acc-metric-time')).length === 1, 'reading timestamp is secondary metadata under the header total')
    assert.equal(findHost(cardA, (node) => node.tag === 'div' && classTokens(node).includes('dbw-acc-metric')).length, 0)
    const emptyMain = findHost(cards[2], (node) => node.props['data-metric'] === 'quota')[0]
    assert.ok(classTokens(emptyMain).includes('dbw-acc-head-quota') && classTokens(emptyMain).includes('is-empty'))
    const staleError = findHost(cards[3], (node) => classTokens(node).includes('dbw-acc-reading-error'))[0]
    assert.ok(staleError && staleError.props.role === 'status' && findHost(staleError, (node) => node.tag === 'svg').length === 1)
    assert.equal(headerA.children.some((node) => node === staleError), false, 'quota read errors sit below the header instead of squeezing the total')
    assert.ok(textOf(cards[3]).includes('额度刷新失败：上游限流') && textOf(cards[3]).includes('500'))
    assert.equal(textOf(tree).includes('⚠'), false, 'warning icon is rendered as an accessible decorative SVG, not emoji')

    // Only dynamic burn-bar widths are inline; every color still comes from scoped classes/tokens.
    const inlineStyled = findHost(rootNode, (node) => node.props && node.props.style)
    assert.ok(inlineStyled.length >= 3, 'burn fills expose their proportional width')
    assert.ok(inlineStyled.every((node) => Object.keys(node.props.style).join(',') === 'width'), 'inline style is limited to dynamic progress width')
    assert.ok(inlineStyled.every((node) => classTokens(node).includes('dbw-acc-burn-fill')))
    assert.equal(inlineStyled.length, 4, 'only accounts with a returned quota window render a burn fill')

    const summary = findHost(rootNode, (node) => node.props.role === 'group' && node.props['aria-label'] === '可用 4 · 待处理 0 · 冷却 0 · 禁用 1')[0]
    assert.ok(summary)
    assert.deepEqual(findHost(summary, (node) => node.tag === 'span' && classTokens(node).includes('dbw-acc-count')).map((node) => textOf(node)), ['可用 4', '待处理 0', '冷却 0', '禁用 1'])
    assert.deepEqual(findHost(summary, (node) => classTokens(node).includes('dbw-acc-count')).map((node) => node.props['data-zero']), [undefined, 'true', 'true', undefined])
    assert.equal(findHost(rootNode, (node) => node.tag === 'input').length, 0, 'idle cards use native buttons until nickname editing starts')
    const switchControl = findHost(rootNode, (node) => node.tag === 'button' && node.props.role === 'switch')[0]
    assert.equal(switchControl.props['aria-checked'], 'true')
    assert.ok(textOf(switchControl).includes('自动切换 · 已开启') && findHost(switchControl, (node) => classTokens(node).includes('dbw-acc-switch')).length === 1)
    const summaryNode = findHost(cardA, (node) => node.tag === 'summary')[0]
    assert.equal(textOf(summaryNode), '更多明细')
    assert.ok(findHost(summaryNode, (node) => classTokens(node).includes('dbw-acc-chevron')).length === 1)
    const details = findHost(cardA, (node) => node.tag === 'details')[0]
    assert.equal(details.props.open, undefined, 'details stay collapsed by default')
    const detailBody = findHost(details, (node) => classTokens(node).includes('dbw-acc-detail-body'))[0]
    assert.ok(detailBody && detailBody.props.open === undefined)
    const windowBlocks = findHost(detailBody, (node) => classTokens(node).includes('dbw-acc-window'))
    assert.equal(windowBlocks.length, 1)
    assert.deepEqual(findHost(windowBlocks[0], (node) => classTokens(node).includes('dbw-acc-window-meta')).length, 1)
    assert.ok(findHost(windowBlocks[0], (node) => classTokens(node).includes('dbw-acc-window-remaining')).length === 1)
    const danger = findHost(detailBody, (node) => classTokens(node).includes('dbw-acc-danger-zone'))
    assert.equal(danger.length, 1, 'remove action lives inside the collapsible details body')
    assert.equal(danger[0].props.role, 'group')
    const removeA = buttonByAria(danger[0], '移除 · abcd1234ef567890')
    assert.ok(classTokens(removeA).includes('dbw-acc-btn-danger'))
    assert.equal(textOf(removeA), '移除')
    assert.equal(findHost(headerA, (node) => node.tag === 'button' && String(node.props['aria-label'] || '').startsWith('移除')).length, 0, 'no remove control remains in the header')
    assert.equal(findHost(cardA, (node) => node.props.role === 'progressbar').length, 1)
    assert.equal(findHost(cardA, (node) => node.props['aria-label'] === '赠送剩余额度比例').length, 1)
    for (const card of cards) {
      const buttons = findHost(card, (node) => node.tag === 'button')
      assert.ok(buttons.length >= 4)
      assert.ok(buttons.every((node) => ['dbw-acc-btn', 'dbw-acc-avatar', 'dbw-acc-nickname'].some((name) => classTokens(node).includes(name)) && !node.props.style), 'every card control uses a scoped button style')
      assert.equal(findHost(card, (node) => node.tag === 'button' && textOf(node).includes('设为默认')).length, 0, 'no footer set-default button is rendered')
    }
    assert.ok(findHost(cards[0], (node) => node.props['aria-current'] === 'true').length === 1, 'only the active account icon is marked current')
    assert.equal(findHost(cards[3], (node) => node.props['aria-current'] === 'true').length, 0)
  })
})


test('Models tab saves visibility, image declaration, per-model deepThink, efforts and default while hidden options stay preserved', async () => {
  await withClient('zh', null, async ({ renderSettings, switchTo, calls, fixtures }) => {
    renderSettings()
    await flush()
    let tree = await switchTo('模型')
    let row = modelCard(tree, 'alpha')
    assert.ok(row, 'alpha model row missing')
    assert.equal(row.children.length, 2, 'each model card is a two-row layout')
    const [primaryRow, optionsRow] = row.children
    assert.equal(primaryRow.props.style.display, 'flex')
    assert.equal(primaryRow.props.style.flexWrap, 'wrap', 'the first row can wrap on narrow screens')
    assert.equal(optionsRow.props.style.display, 'flex')
    assert.equal(optionsRow.props.style.flexWrap, 'wrap', 'the second row can wrap on narrow screens')
    assert.deepEqual(primaryRow.children.map((n) => n.tag), ['label', 'strong', 'label', 'label'])
    assert.deepEqual(optionsRow.children.map((n) => n.tag), ['div', 'label'])

    let checkboxes = findHost(row, (node) => node.tag === 'input' && node.props.type === 'checkbox')
    assert.deepEqual(checkboxes.map((n) => n.props.checked), [true, false, false, true, true, true])
    const visibilityLabel = primaryRow.children[0]
    assert.equal(textOf(visibilityLabel).trim(), '', 'the visibility checkbox has no visible label text')
    assert.equal(checkboxes[0].props['aria-label'], '显示到对话框')
    assert.equal(visibilityLabel.props.title, '显示到对话框')
    const name = primaryRow.children[1]
    assert.equal(textOf(name), 'Alpha')
    assert.equal(name.props.title, '模型标识：alpha · fast · 上下文 128000')
    const primaryText = textOf(primaryRow)
    assert.ok(primaryText.includes('支持图片'))
    assert.ok(primaryText.includes('深度思考'))
    for (const hiddenText of ['显示到对话框', '仅声明', '模型标识', '上下文', 'fast']) {
      assert.equal(primaryText.includes(hiddenText), false, 'secondary text stays out of the first row: ' + hiddenText)
    }
    const imageLabel = findHost(row, (n) => n.tag === 'label' && textOf(n).includes('支持图片'))[0]
    assert.equal(imageLabel.props.title, '仅能力声明，当前不发送图片')
    const deepLabel = findHost(row, (n) => n.tag === 'label' && textOf(n).trim() === '深度思考')[0]
    assert.ok(deepLabel, 'per-model deepThink checkbox missing')
    assert.equal(deepLabel.props.title, '深度思考按模型独立保存，只影响使用该模型的请求；实际效果取决于上游是否支持。')
    assert.ok(textOf(optionsRow).includes('可用推理强度'))
    assert.ok(textOf(optionsRow).includes('默认强度'))
    assert.equal(findHost(optionsRow, (n) => n.tag === 'select')[0].props.value, 'high')
    assert.ok(textOf(tree).includes('深度思考按模型独立保存'))
    assert.ok(textOf(tree).includes('图片不会被上传'))
    assert.ok(textOf(tree).includes('模型目录：2 个 · 显示到对话框 2 个'), 'summary copy outside the cards is unchanged')

    // Hide alpha; beta remains the only visible model and its visibility checkbox must lock.
    checkboxes[0].props.onChange({ target: { checked: false } })
    await flush()
    tree = renderSettings()
    let post = calls.filter((c) => c.suffix === '/model-preferences').at(-1)
    assert.deepEqual(post.body, { key: 'alpha', preference: { visible: false, supportsImages: false, deepThink: false, efforts: ['low', 'medium', 'high'], defaultEffort: 'high' } })
    row = modelCard(tree, 'alpha')
    checkboxes = findHost(row, (node) => node.tag === 'input' && node.props.type === 'checkbox')
    assert.deepEqual(checkboxes.map((n) => n.props.checked), [false, false, false, true, true, true], 'hidden model values are preserved')
    assert.equal(checkboxes[0].props.disabled, false, 'a non-last hidden model can be shown again')
    assert.ok(checkboxes.slice(1).every((node) => node.props.disabled), 'all other alpha controls are natively disabled')
    let select = findHost(row, (node) => node.tag === 'select')[0]
    assert.equal(select.props.disabled, true)
    assert.equal(select.props.value, 'high')
    const disabledGroup = findHost(row, (node) => node.props && node.props['aria-disabled'] === 'true')[0]
    assert.ok(disabledGroup, 'disabled options expose their disabled group state')
    assert.equal(disabledGroup, row.children[1], 'only the second row is marked disabled')
    assert.deepEqual(findHost(disabledGroup, (node) => node.tag === 'input').map((node) => node.props.checked), [true, true, true])
    assert.equal(disabledGroup.props.title, '已从对话框隐藏；重新显示后可编辑其他选项。')
    assert.equal(textOf(row).includes('已从对话框隐藏'), false, 'the hidden hint moves to a tooltip instead of adding a third row')
    assert.equal(findHost(row, (n) => n.tag === 'label' && textOf(n).includes('支持图片'))[0].props.title, '仅能力声明，当前不发送图片 · 已从对话框隐藏；重新显示后可编辑其他选项。')

    let betaRow = modelCard(tree, 'beta')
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
    row = modelCard(tree, 'alpha')
    checkboxes = findHost(row, (node) => node.tag === 'input' && node.props.type === 'checkbox')
    assert.deepEqual(checkboxes.map((n) => n.props.checked), [true, false, false, true, true, true])
    assert.ok(checkboxes.every((node) => !node.props.disabled))
    assert.equal(findHost(row, (node) => node.tag === 'select')[0].props.disabled, false)
    assert.equal(textOf(row).includes('已从对话框隐藏'), false)
    assert.equal(findHost(row, (node) => node.props && node.props['aria-disabled'] === 'true').length, 0)
    assert.equal(findHost(row, (n) => n.tag === 'label' && textOf(n).includes('支持图片'))[0].props.title, '仅能力声明，当前不发送图片')

    // Enable only alpha's image declaration.
    checkboxes[1].props.onChange({ target: { checked: true } })
    await flush()
    tree = renderSettings()
    post = calls.filter((c) => c.suffix === '/model-preferences').at(-1)
    assert.equal(post.body.key, 'alpha')
    assert.equal(post.body.preference.supportsImages, true)
    assert.equal(post.body.preference.visible, true)
    assert.equal(post.body.preference.deepThink, false)
    row = modelCard(tree, 'alpha')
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
    row = modelCard(tree, 'alpha')
    checkboxes = findHost(row, (node) => node.tag === 'input' && node.props.type === 'checkbox')
    assert.deepEqual(checkboxes.map((n) => n.props.checked), [true, true, true, true, true, true])
    betaRow = modelCard(tree, 'beta')
    betaInputs = findHost(betaRow, (node) => node.tag === 'input' && node.props.type === 'checkbox')
    assert.equal(betaInputs[2].props.checked, false)

    // Disable high (current default) from alpha's allowed efforts; default must fall back to low.
    checkboxes[5].props.onChange({ target: { checked: false } })
    await flush()
    tree = renderSettings()
    post = calls.filter((c) => c.suffix === '/model-preferences').at(-1)
    assert.deepEqual(post.body.preference, { visible: true, supportsImages: true, deepThink: true, efforts: ['low', 'medium'], defaultEffort: 'low' })
    row = modelCard(tree, 'alpha')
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
    row = modelCard(tree, 'alpha')
    checkboxes = findHost(row, (node) => node.tag === 'input' && node.props.type === 'checkbox')
    checkboxes[4].props.onChange({ target: { checked: false } })
    await flush()
    tree = renderSettings()
    row = modelCard(tree, 'alpha')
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
    let row = modelCard(tree, 'alpha')
    let checkboxes = findHost(row, (node) => node.tag === 'input' && node.props.type === 'checkbox')

    // The clicked value must update in the same render; only alpha becomes busy.
    checkboxes[1].props.onChange({ target: { checked: true } })
    await flush(1)
    assert.equal(replies.length, 1, 'image declaration request should be pending')
    tree = renderSettings()
    row = modelCard(tree, 'alpha')
    checkboxes = findHost(row, (node) => node.tag === 'input' && node.props.type === 'checkbox')
    assert.equal(checkboxes[1].props.checked, true, 'optimistic value must not snap back while saving')
    assert.equal(row.props['aria-busy'], 'true')
    assert.ok(checkboxes.every((node) => node.props.disabled), 'all controls in the saving row are locked')
    assert.equal(findHost(row, (node) => node.tag === 'select')[0].props.disabled, true)
    let betaRow = modelCard(tree, 'beta')
    let betaInputs = findHost(betaRow, (node) => node.tag === 'input' && node.props.type === 'checkbox')
    assert.ok(betaInputs.every((node) => !node.props.disabled), 'another model row must remain interactive')
    assert.deepEqual(betaInputs.map((node) => node.props.checked), [true, false, false, true, true, true, true, true])
    assert.equal(findButton(tree, '刷新模型目录').props.disabled, true, 'whole-table actions wait for pending rows')

    replies[0].gate.resolve({ status: 200, text: async () => JSON.stringify({ ok: false, error: '模拟保存失败' }) })
    await flush()
    tree = renderSettings()
    row = modelCard(tree, 'alpha')
    checkboxes = findHost(row, (node) => node.tag === 'input' && node.props.type === 'checkbox')
    assert.equal(checkboxes[1].props.checked, false, 'failed save rolls back its optimistic value')
    assert.equal(row.props['aria-busy'], undefined)
    assert.ok(checkboxes.every((node) => !node.props.disabled), 'failed row unlocks after rollback')
    assert.ok(textOf(tree).includes('模拟保存失败'))
    assert.equal(directory.calls.length, 1, 'a failed save must not add a catalog refresh beyond the initial sync')
    betaRow = modelCard(tree, 'beta')
    betaInputs = findHost(betaRow, (node) => node.tag === 'input' && node.props.type === 'checkbox')
    assert.ok(betaInputs.every((node) => !node.props.disabled))
    assert.equal(betaInputs[1].props.checked, false, 'failure of alpha must not touch beta')
    assert.equal(calls.filter((call) => call.suffix === '/model-preferences').length, 1)

    // Hiding alpha is also optimistic; beta remains visible and editable except for its last-visible guard.
    checkboxes[0].props.onChange({ target: { checked: false } })
    await flush(1)
    assert.equal(replies.length, 2)
    tree = renderSettings()
    row = modelCard(tree, 'alpha')
    checkboxes = findHost(row, (node) => node.tag === 'input' && node.props.type === 'checkbox')
    assert.equal(checkboxes[0].props.checked, false)
    assert.equal(row.props['aria-busy'], 'true')
    assert.ok(checkboxes.every((node) => node.props.disabled), 'saving a hide keeps every alpha control locked')
    betaRow = modelCard(tree, 'beta')
    assert.equal(findHost(betaRow, (node) => node.tag === 'input' && node.props.type === 'checkbox')[1].props.disabled, false)
    assert.equal(findHost(betaRow, (node) => node.tag === 'select')[0].props.disabled, false)

    directory.visible.alpha = false
    replies[1].gate.resolve(null)
    await flush()
    tree = renderSettings()
    row = modelCard(tree, 'alpha')
    checkboxes = findHost(row, (node) => node.tag === 'input' && node.props.type === 'checkbox')
    assert.equal(checkboxes[0].props.checked, false)
    assert.equal(row.props['aria-busy'], undefined)
    assert.equal(checkboxes[0].props.disabled, false, 'the saved hidden row can still be shown again')
    assert.ok(checkboxes.slice(1).every((node) => node.props.disabled), 'saved hidden options stay disabled')
    assert.equal(textOf(row).includes('已从对话框隐藏'), false)
    assert.equal(findHost(row, (node) => node.props && node.props['aria-disabled'] === 'true')[0].props.title, '已从对话框隐藏；重新显示后可编辑其他选项。')
    assert.ok(textOf(tree).includes('已完成'))
    assert.equal(directory.calls.length, 2, 'a successful save refreshes the current shared catalog exactly once after initial sync')

    // Showing again remains locked until the server confirms, then preserves the saved values.
    checkboxes[0].props.onChange({ target: { checked: true } })
    await flush(1)
    assert.equal(replies.length, 3)
    tree = renderSettings()
    row = modelCard(tree, 'alpha')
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
    row = modelCard(tree, 'alpha')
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
    row = modelCard(tree, 'alpha')
    assert.equal(row.props['aria-busy'], 'true')
    replies[3].gate.resolve({ status: 200, text: async () => JSON.stringify({ ok: false, error: '模拟隐藏失败' }) })
    await flush()
    tree = renderSettings()
    row = modelCard(tree, 'alpha')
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
    let alphaRow = modelCard(tree, 'alpha')
    findHost(alphaRow, (node) => node.tag === 'input' && node.props.type === 'checkbox')[1].props.onChange({ target: { checked: true } })
    await flush(1)
    assert.equal(gates.length, 1)

    tree = renderSettings()
    let betaRow = modelCard(tree, 'beta')
    const betaInputs = findHost(betaRow, (node) => node.tag === 'input' && node.props.type === 'checkbox')
    assert.ok(betaInputs.every((node) => !node.props.disabled), 'saving alpha must not lock beta controls')
    const betaSelect = findHost(betaRow, (node) => node.tag === 'select')[0]
    assert.equal(betaSelect.props.disabled, false)
    betaSelect.props.onChange({ target: { value: 'low' } })
    await flush(1)
    assert.deepEqual(gates.map((entry) => entry.key), ['alpha', 'beta'])

    tree = renderSettings()
    alphaRow = modelCard(tree, 'alpha')
    betaRow = modelCard(tree, 'beta')
    assert.equal(findHost(alphaRow, (node) => node.tag === 'input' && node.props.type === 'checkbox')[1].props.checked, true)
    assert.equal(alphaRow.props['aria-busy'], 'true')
    assert.equal(findHost(betaRow, (node) => node.tag === 'select')[0].props.value, 'low')
    assert.equal(betaRow.props['aria-busy'], 'true')
    assert.equal(findHost(tree, (node) => node.tag === 'select')[0].props.disabled, true)

    // Beta finishes first. Its full response still contains alpha's old image value; only beta may be merged.
    gates.find((entry) => entry.key === 'beta').gate.resolve(null)
    await flush()
    tree = renderSettings()
    alphaRow = modelCard(tree, 'alpha')
    betaRow = modelCard(tree, 'beta')
    assert.equal(findHost(alphaRow, (node) => node.tag === 'input' && node.props.type === 'checkbox')[1].props.checked, true, 'older reply for beta must not overwrite alpha optimistic state')
    assert.equal(alphaRow.props['aria-busy'], 'true')
    assert.equal(betaRow.props['aria-busy'], undefined)
    assert.equal(findHost(betaRow, (node) => node.tag === 'select')[0].props.value, 'low')
    assert.equal(findHost(tree, (node) => node.tag === 'select')[0].props.disabled, true, 'whole-table actions still wait for alpha')
    assert.equal(directory.calls.length, 2, 'initial sync plus the beta save refresh')

    gates.find((entry) => entry.key === 'alpha').gate.resolve(null)
    await flush()
    tree = renderSettings()
    alphaRow = modelCard(tree, 'alpha')
    betaRow = modelCard(tree, 'beta')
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

    let row = modelCard(tree, 'alpha')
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
    row = modelCard(tree, 'alpha')
    findHost(row, (node) => node.tag === 'input' && node.props.type === 'checkbox')[0].props.onChange({ target: { checked: false } })
    await wait(120)
    await flush()
    assert.equal(refreshCalls, 6, 'a stale catalog read must trigger exactly one corrective retry')
    tree = renderSettings()
    row = modelCard(tree, 'alpha')
    assert.equal(findHost(row, (node) => node.tag === 'input' && node.props.type === 'checkbox')[0].props.checked, false)
    assert.ok(textOf(tree).includes('已完成'))
    assert.equal(textOf(tree).includes('对话模型列表尚未同步'), false)

    // Persistent rejection is isolated, retried three times, and never rolls back the saved preference.
    mode = 'reject'
    visible.alpha = true
    tree = renderSettings()
    row = modelCard(tree, 'alpha')
    findHost(row, (node) => node.tag === 'input' && node.props.type === 'checkbox')[0].props.onChange({ target: { checked: true } })
    await wait(260)
    await flush()
    assert.equal(refreshCalls, 9, 'rejected refresh is bounded to three attempts')
    tree = renderSettings()
    row = modelCard(tree, 'alpha')
    assert.equal(findHost(row, (node) => node.tag === 'input' && node.props.type === 'checkbox')[0].props.checked, true)
    assert.ok(textOf(tree).includes('模型设置已保存，但对话模型列表尚未同步'))

    // A synchronous throw is also contained and reported without undoing the successful save.
    mode = 'throw'
    visible.alpha = false
    tree = renderSettings()
    row = modelCard(tree, 'alpha')
    findHost(row, (node) => node.tag === 'input' && node.props.type === 'checkbox')[0].props.onChange({ target: { checked: false } })
    await wait(260)
    await flush()
    assert.equal(refreshCalls, 12, 'synchronous refresh failures are also bounded to three attempts')
    tree = renderSettings()
    row = modelCard(tree, 'alpha')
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
    const fallbackLabel = findHost(tree, (n) => n.tag === 'label' && textOf(n).includes('工作任务 tool_local 兜底'))[0]
    assert.ok(fallbackLabel, 'path-two fallback is a standalone capability toggle')
    const fallbackToggle = findHost(fallbackLabel, (n) => n.tag === 'input')[0]
    assert.equal(fallbackToggle.props.checked, false, 'path-two fallback is off by default')
    assert.ok(text.includes('默认关闭：只用文本围栏桥接'))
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
    const capGroup = findHost(tree, (n) => n.props.role === 'group' && n.props['aria-label'] === '风控自动切换中继或账号')[0]
    assert.ok(capGroup, 'risk auto-switch and relay preference share one Capabilities setting card')
    assert.deepEqual(findHost(capGroup, (n) => n.tag === 'input').map((n) => n.props.type), ['checkbox', 'checkbox'], 'only the parent and its child checkbox live in this grouped card')
    const childBox = findHost(capGroup, (n) => n.props['data-capability-child'] === 'preferRelay')[0]
    assert.ok(childBox, 'relay preference is nested as a child option')
    assert.equal(childBox.props.id, 'dbw-cap-preferRelay')
    let riskSwitchLabel = findHost(capGroup, (n) => n.tag === 'label' && textOf(n).trim() === '风控自动切换中继或账号')[0]
    let relayLabel = findHost(childBox, (n) => n.tag === 'label' && textOf(n).trim() === '优先使用受控浏览器中继')[0]
    assert.ok(riskSwitchLabel && relayLabel)
    assert.ok(textOf(capGroup).includes('默认关闭：风控立即熔断并结束本轮') && textOf(capGroup).includes('同一账号已绑定的受控中继') && textOf(capGroup).includes('尝试下一个可用账号'))
    assert.ok(textOf(childBox).includes('自动切换的子选项，父项关闭时不可用') && textOf(childBox).includes('不匹配时本地拒绝'))
    let riskSwitchToggle = findHost(riskSwitchLabel, (n) => n.tag === 'input')[0]
    let relayToggle = findHost(relayLabel, (n) => n.tag === 'input')[0]
    assert.equal(riskSwitchToggle.props.checked, false, 'automatic relay/account switching is opt-in and off by default')
    assert.equal(riskSwitchToggle.props['aria-controls'], 'dbw-cap-preferRelay')
    assert.equal(relayToggle.props.checked, false)
    assert.equal(relayToggle.props.disabled, true, 'child relay preference is unavailable while parent is off')
    const postsBeforeChild = calls.filter((c) => c.suffix === '/settings' && c.method === 'POST').length
    relayToggle.props.onChange({ target: { checked: true } })
    await flush(1)
    assert.equal(calls.filter((c) => c.suffix === '/settings' && c.method === 'POST').length, postsBeforeChild, 'disabled child handler is guarded even if invoked directly')

    riskSwitchToggle.props.onChange({ target: { checked: true } })
    await flush()
    setting = calls.filter((c) => c.suffix === '/settings' && c.method === 'POST').at(-1)
    assert.deepEqual(setting.body, { autoSwitchOnRisk: true })
    tree = renderSettings()
    const parentOn = findHost(tree, (n) => n.props.role === 'group' && n.props['aria-label'] === '风控自动切换中继或账号')[0]
    riskSwitchToggle = findHost(findHost(parentOn, (n) => n.tag === 'label' && textOf(n).trim() === '风控自动切换中继或账号')[0], (n) => n.tag === 'input')[0]
    relayToggle = findHost(findHost(findHost(parentOn, (n) => n.props['data-capability-child'] === 'preferRelay')[0], (n) => n.tag === 'label')[0], (n) => n.tag === 'input')[0]
    assert.equal(riskSwitchToggle.props.checked, true)
    assert.equal(relayToggle.props.disabled, false, 'child becomes available when parent is enabled')
    assert.equal(relayToggle.props.checked, false)
    relayToggle.props.onChange({ target: { checked: true } })
    await flush()
    setting = calls.filter((c) => c.suffix === '/settings' && c.method === 'POST').at(-1)
    assert.deepEqual(setting.body, { preferRelay: true })
    tree = renderSettings()
    const bothOn = findHost(tree, (n) => n.props.role === 'group' && n.props['aria-label'] === '风控自动切换中继或账号')[0]
    relayToggle = findHost(findHost(findHost(bothOn, (n) => n.props['data-capability-child'] === 'preferRelay')[0], (n) => n.tag === 'label')[0], (n) => n.tag === 'input')[0]
    assert.equal(relayToggle.props.checked, true, 'child preference is visible inside the enabled parent group')
    assert.equal(relayToggle.props.disabled, false)
    riskSwitchToggle = findHost(findHost(bothOn, (n) => n.tag === 'label' && textOf(n).trim() === '风控自动切换中继或账号')[0], (n) => n.tag === 'input')[0]
    riskSwitchToggle.props.onChange({ target: { checked: false } })
    await flush()
    setting = calls.filter((c) => c.suffix === '/settings' && c.method === 'POST').at(-1)
    assert.deepEqual(setting.body, { autoSwitchOnRisk: false, preferRelay: false }, 'turning off the parent also clears and disables the child')
    tree = renderSettings()
    const parentOff = findHost(tree, (n) => n.props.role === 'group' && n.props['aria-label'] === '风控自动切换中继或账号')[0]
    relayToggle = findHost(findHost(findHost(parentOff, (n) => n.props['data-capability-child'] === 'preferRelay')[0], (n) => n.tag === 'label')[0], (n) => n.tag === 'input')[0]
    assert.equal(relayToggle.props.checked, false)
    assert.equal(relayToggle.props.disabled, true)

    tree = await switchTo('诊断')
    text = textOf(tree)
    assert.ok(text.includes('Provider doubaowork-v2'))
    assert.ok(text.includes('运行 3'))
    assert.ok(text.includes('总耗时 250ms'))
    assert.ok(text.includes('读取点数失败'))
    assert.ok(text.includes('请求路径统计（本次运行）'))
    assert.ok(text.includes('账号 abcd1234 · direct · 尝试 4 · 成功 3（75%）· 风控 1（25%）· 其他失败 0'))
    assert.ok(text.includes('账号 00112233 · relay · 尝试 2 · 成功 2（100%）· 风控 0（0%）· 其他失败 0'))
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

test('Capabilities exposes five collapsed advanced runtime inputs and saves normalized values', async () => {
  await withClient('zh', null, async ({ renderSettings, switchTo, calls }) => {
    renderSettings()
    await flush()
    let tree = await switchTo('能力')
    let form = runtimeForm(tree)
    assert.equal(form.props.open, undefined, 'runtime settings are collapsed by default')
    let text = textOf(form)
    assert.ok(text.includes('运行配置（高级）'))
    assert.ok(text.includes('仅影响后续请求'))
    assert.ok(text.includes('风控风险'))
    let inputs = runtimeInputs(tree)
    assert.deepEqual(inputs.map((node) => node.props['data-runtime-key']), ['maxConcurrent', 'minIntervalMs', 'jitterMs', 'idleTimeoutSeconds', 'requestTimeoutSeconds'])
    assert.deepEqual(inputs.map((node) => node.props.value), ['1', '1500', '500', '45', '120'])
    assert.deepEqual(inputs.map((node) => node.props.min), [1, 0, 0, 5, 10])
    assert.deepEqual(inputs.map((node) => node.props.max), [4, 60000, 15000, 600, 1800])
    assert.ok(inputs.every((node) => node.props.step === 1 && node.props.disabled === false && node.props['aria-invalid'] === undefined))
    for (const excluded of ['riskCooldownMinutes', 'cdpPort', 'autoRefreshMinutes', 'deepThink', 'defaultEffort']) {
      assert.equal(inputs.some((node) => node.props['data-runtime-key'] === excluded), false, 'runtime form does not expose ' + excluded)
    }
    assert.ok(text.includes('毫秒') && text.includes('秒'))

    const changed = { maxConcurrent: '2', minIntervalMs: '800', jitterMs: '0', idleTimeoutSeconds: '30', requestTimeoutSeconds: '300' }
    for (const [key, value] of Object.entries(changed)) runtimeInput(tree, key).props.onChange({ target: { value } })
    tree = renderSettings()
    assert.deepEqual(runtimeInputs(tree).map((node) => node.props.value), ['2', '800', '0', '30', '300'])

    submitRuntime(tree)
    await flush()
    const posts = calls.filter((call) => call.suffix === '/settings' && call.method === 'POST')
    assert.equal(posts.length, 1)
    assert.deepEqual(posts[0].body, { maxConcurrent: 2, minIntervalMs: 800, jitterMs: 0, idleTimeoutSeconds: 30, requestTimeoutSeconds: 300 })
    tree = renderSettings()
    const parts = settingsParts(tree)
    assert.equal(parts.slot.props['data-feedback'], 'success')
    assert.ok(textOf(parts.slot).includes('运行配置已保存'))
    assert.deepEqual(runtimeInputs(tree).map((node) => node.props.value), ['2', '800', '0', '30', '300'])
    assert.ok(runtimeInputs(tree).every((node) => node.props.disabled === false), 'the form unlocks after a successful save')

    tree = await switchTo('诊断')
    text = textOf(tree)
    assert.ok(text.includes('并发=2'))
    assert.ok(text.includes('间隔=800ms'))
    assert.ok(text.includes('空闲超时=30s'))
    assert.ok(text.includes('总超时=300s'))
  })
})

test('runtime form locks its inputs and capability switches while saving', async () => {
  const gate = deferred()
  await withClient('zh', {
    fetch: async ({ suffix, method, body }) => {
      if (suffix === '/settings' && method === 'POST' && body && Object.prototype.hasOwnProperty.call(body, 'maxConcurrent')) {
        return (await gate.promise) ?? null
      }
      return null
    },
  }, async ({ renderSettings, switchTo }) => {
    renderSettings()
    await flush()
    let tree = await switchTo('能力')
    runtimeInput(tree, 'maxConcurrent').props.onChange({ target: { value: '2' } })
    tree = renderSettings()
    submitRuntime(tree)
    await flush(1)
    tree = renderSettings()
    let parts = settingsParts(tree)
    assert.equal(parts.slot.props['data-feedback'], 'success')
    assert.ok(textOf(parts.slot).includes('保存中…'))
    assert.ok(runtimeInputs(tree).every((node) => node.props.disabled === true), 'all runtime inputs are locked while saving')
    const save = findButton(tree, '保存中…')
    assert.ok(save)
    assert.equal(save.props.disabled, true)
    const estimateLabel = findHost(tree, (node) => node.tag === 'label' && textOf(node).includes('估算用量'))[0]
    assert.equal(findHost(estimateLabel, (node) => node.tag === 'input')[0].props.disabled, true, 'conflicting capability switches wait for the save')

    gate.resolve(null)
    await flush()
    tree = renderSettings()
    parts = settingsParts(tree)
    assert.ok(textOf(parts.slot).includes('运行配置已保存'))
    assert.ok(runtimeInputs(tree).every((node) => node.props.disabled === false))
    assert.equal(findButton(tree, '保存运行配置').props.disabled, false)
  })
})

test('runtime form blocks non-integer, empty and out-of-range values without posting', async () => {
  await withClient('zh', null, async ({ renderSettings, switchTo, calls }) => {
    renderSettings()
    await flush()
    let tree = await switchTo('能力')
    const cases = [
      ['maxConcurrent', '', '单账号最大并发 必须是整数'],
      ['minIntervalMs', '1.5', '请求最小间隔 必须是整数'],
      ['jitterMs', '15001', '间隔抖动 必须在 0–15000 之间'],
      ['idleTimeoutSeconds', '4', '流空闲超时 必须在 5–600 之间'],
      ['requestTimeoutSeconds', '1801', '请求总超时 必须在 10–1800 之间'],
    ]
    for (const [key, invalid, message] of cases) {
      const original = runtimeInput(tree, key).props.value
      runtimeInput(tree, key).props.onChange({ target: { value: invalid } })
      tree = renderSettings()
      submitRuntime(tree)
      tree = renderSettings()
      assert.equal(runtimeInput(tree, key).props['aria-invalid'], 'true', key + ' should be marked invalid')
      assert.ok(textOf(runtimeForm(tree)).includes(message), 'the field shows its own validation message')
      const parts = settingsParts(tree)
      assert.equal(parts.slot.props['data-feedback'], 'error')
      assert.equal(parts.slot.props.role, 'alert')
      assert.ok(textOf(parts.slot).includes(message), 'the shared feedback region names the invalid field')
      assert.equal(calls.filter((call) => call.suffix === '/settings' && call.method === 'POST').length, 0, 'invalid input must not be posted')
      runtimeInput(tree, key).props.onChange({ target: { value: original } })
      tree = renderSettings()
      assert.equal(runtimeInput(tree, key).props['aria-invalid'], undefined, 'editing clears the field error')
    }
  })
})

test('runtime form keeps its draft when saving fails and when another capability refreshes status', async () => {
  await withClient('zh', {
    fetch: async ({ suffix, method, body }) => {
      if (suffix === '/settings' && method === 'POST' && Object.prototype.hasOwnProperty.call(body || {}, 'maxConcurrent')) {
        return { status: 400, text: async () => JSON.stringify({ ok: false, error: '模拟运行配置保存失败' }) }
      }
      return null
    },
  }, async ({ renderSettings, switchTo, calls }) => {
    renderSettings()
    await flush()
    let tree = await switchTo('能力')
    runtimeInput(tree, 'maxConcurrent').props.onChange({ target: { value: '3' } })
    runtimeInput(tree, 'minIntervalMs').props.onChange({ target: { value: '900' } })
    tree = renderSettings()
    submitRuntime(tree)
    await flush()
    let post = calls.filter((call) => call.suffix === '/settings' && call.method === 'POST').at(-1)
    assert.equal(post.body.maxConcurrent, 3)
    assert.equal(post.body.minIntervalMs, 900)
    tree = renderSettings()
    let parts = settingsParts(tree)
    assert.equal(parts.slot.props['data-feedback'], 'error')
    assert.equal(parts.slot.props.role, 'alert')
    assert.ok(textOf(parts.slot).includes('模拟运行配置保存失败'))
    assert.equal(runtimeInput(tree, 'maxConcurrent').props.value, '3', 'failed save keeps the edited draft')
    assert.equal(runtimeInput(tree, 'minIntervalMs').props.value, '900')
    assert.equal(runtimeInput(tree, 'maxConcurrent').props.disabled, false)

    const estimateLabel = findHost(tree, (node) => node.tag === 'label' && textOf(node).includes('估算用量'))[0]
    findHost(estimateLabel, (node) => node.tag === 'input')[0].props.onChange({ target: { checked: false } })
    await flush()
    tree = renderSettings()
    parts = settingsParts(tree)
    assert.equal(parts.slot.props['data-feedback'], 'success')
    assert.ok(textOf(parts.slot).includes('已完成'))
    post = calls.filter((call) => call.suffix === '/settings' && call.method === 'POST').at(-1)
    assert.deepEqual(post.body, { estimateUsage: false })
    assert.equal(runtimeInput(tree, 'maxConcurrent').props.value, '3', 'dirty runtime draft survives an unrelated status refresh')
    assert.equal(runtimeInput(tree, 'minIntervalMs').props.value, '900')
  })
})
