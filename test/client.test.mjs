import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import vm from 'node:vm'

const root = dirname(dirname(fileURLToPath(import.meta.url)))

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
  }
  vm.runInNewContext(code, sandbox, { filename: 'client.js' })
  assert.ok(loaded, 'module loader was not invoked')
  assert.equal(loaded.id, 'dsh-connect-doubaowork')
  assert.equal(typeof loaded.factory, 'function')
  return loaded
}

function createFakeReact(states) {
  let hookIndex = 0
  return {
    createElement: (...args) => ({ args }),
    useState: (initial) => [states[hookIndex++] ?? initial, () => {}],
    useCallback: (fn) => fn,
    useEffect: () => {},
    useRef: (initial) => ({ current: initial }),
  }
}

function collectTexts(node, out = []) {
  if (typeof node === 'string' || typeof node === 'number') out.push(String(node))
  else if (Array.isArray(node)) node.forEach((n) => collectTexts(n, out))
  else if (node && typeof node === 'object' && Array.isArray(node.args)) node.args.slice(2).forEach((n) => collectTexts(n, out))
  return out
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

function createSlotContext(localeService) {
  const slots = new Map()
  let effectCleanup = null
  const ctx = {
    locale: localeService,
    slots: {
      register(meta, component) { slots.set(meta.name, { meta, component }); return () => {} },
      inject(name, fn) { fn(); return () => {} },
    },
    effect(fn) { effectCleanup = fn(); return () => {} },
  }
  return { ctx, getSlot: (name) => slots.get(name), cleanup: () => effectCleanup?.() }
}

const STATUS = {
  hasAccount: true,
  config: {},
  circuit: { open: false },
  readings: {},
  pool: [],
  modelCount: 23,
  models: [{ name: '快速' }, { name: '专家' }, { name: '自动' }],
}

test('client.js loads via window.__ModuleLoader__ and registers localized settings.section', () => {
  const loaded = loadClientModule()
  const locale = createLocaleService('zh')
  const plugin = loaded.factory((id) => {
    if (id === 'react') return createFakeReact([])
    throw new Error('unexpected require: ' + id)
  })
  assert.equal(plugin.name, 'dsh-connect-doubaowork-client')
  assert.deepEqual(Array.from(plugin.inject), ['slots', 'locale'])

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
  const capsule = getSlot('conversation.composer.dock')
  assert.ok(capsule, 'conversation.composer.dock capsule was not registered')
  assert.equal(capsule.meta.id, 'dsh-connect-doubaowork-points')
  assert.equal(capsule.meta.locale, 'dsh-connect-doubaowork')
  assert.equal(capsule.meta.label(), '豆包积分')
  assert.equal(locale.registered.en.pointsCapsule, 'Doubao points')
  cleanup()
})

test('settings card shows localized copy and full modelCount in both locales', () => {
  const loaded = loadClientModule()
  for (const [localeId, expected] of [
    ['zh', '模型目录：23 个（快速 / 专家 / 自动…）'],
    ['en', 'Model catalog: 23 (快速 / 专家 / 自动…)'],
  ]) {
    const locale = createLocaleService(localeId)
    const states = [STATUS, '', null, '', 'web', { status: 'idle', error: '' }]
    const plugin = loaded.factory((id) => {
      if (id === 'react') return createFakeReact(states)
      throw new Error('unexpected require: ' + id)
    })
    const { ctx, getSlot, cleanup } = createSlotContext(locale)
    plugin.apply(ctx)
    const slot = getSlot('settings.section')
    assert.equal(slot.meta.label(), localeId === 'zh' ? '豆包工作' : 'Doubao Work')
    const settingsNode = slot.component(slot.meta.inject())
    const texts = collectTexts(settingsNode)
    assert.ok(texts.some((t) => t.includes(expected)), `${localeId}: ${texts.join(' | ')}`)
    assert.ok(texts.some((t) => t.includes(localeId === 'zh' ? '账号登录与身份认证' : 'Account sign-in and identity')))
    assert.ok(texts.some((t) => t.includes(localeId === 'zh' ? '解除本地风控熔断' : 'Resume local risk circuit')))
    assert.equal(texts.some((t) => t.includes('sessionid=...') || t.includes(localeId === 'zh' ? '保存 Cookie 登录' : 'Save Cookie sign-in')), false)
    const capsulePlugin = loaded.factory((id) => {
      if (id === 'react') return createFakeReact([])
      throw new Error('unexpected require: ' + id)
    })
    const capsuleEnv = createSlotContext(locale)
    capsulePlugin.apply(capsuleEnv.ctx)
    const capsule = capsuleEnv.getSlot('conversation.composer.dock')
    const capsuleTexts = collectTexts(capsule.component(capsule.meta.inject()))
    assert.ok(capsuleTexts.some((t) => t.includes(localeId === 'zh' ? '豆包积分：未刷新' : 'Doubao points: unavailable')), capsuleTexts.join(' | '))
    const checkbox = collectNodes(settingsNode, 'input').find((n) => n.args[1]?.type === 'checkbox')
    assert.ok(checkbox, localeId + ': settings capsule toggle checkbox missing')
    assert.equal(checkbox.args[1].checked, true)
    assert.equal(checkbox.args[1].disabled, false)
  }
})

function collectNodes(node, tag, out = []) {
  if (!node || typeof node !== 'object') return out
  if (Array.isArray(node)) { node.forEach((n) => collectNodes(n, tag, out)); return out }
  if (Array.isArray(node.args) && node.args[0] === tag) out.push(node)
  if (Array.isArray(node.args)) node.args.slice(2).forEach((n) => collectNodes(n, tag, out))
  return out
}

test('points capsule exposes reading error in tooltip without leaking sensitive text', () => {
  const loaded = loadClientModule()
  const locale = createLocaleService('zh')
  const states = [true, null, '读取点数失败：HTTP 403']
  const plugin = loaded.factory((id) => {
    if (id === 'react') return createFakeReact(states)
    throw new Error('unexpected require: ' + id)
  })
  const { ctx, getSlot } = createSlotContext(locale)
  plugin.apply(ctx)
  const capsule = getSlot('conversation.composer.dock')
  const node = capsule.component(capsule.meta.inject())
  assert.equal(collectTexts(node)[0], '豆包积分：未刷新')
  assert.match(node.args[1].title, /豆包积分：读取点数失败：HTTP 403/)
})

test('points capsule renders nothing when disabled in settings', () => {
  const loaded = loadClientModule()
  const locale = createLocaleService('zh')
  const states = [false, null, '']
  const plugin = loaded.factory((id) => {
    if (id === 'react') return createFakeReact(states)
    throw new Error('unexpected require: ' + id)
  })
  const { ctx, getSlot } = createSlotContext(locale)
  plugin.apply(ctx)
  const capsule = getSlot('conversation.composer.dock')
  assert.equal(capsule.component(capsule.meta.inject()), null)
})

test('settings toggle persists via /settings and immediately hides the capsule', async () => {
  const hooks = { byComponent: new Map(), current: null, effects: [], index: 0, listeners: new Map() }
  const react = {
    createElement: (...args) => ({ args }),
    useState(initial) {
      const slot = hooks.current
      const i = hooks.index++
      if (!(i in slot.states)) slot.states[i] = initial
      return [slot.states[i], (v) => { slot.states[i] = typeof v === 'function' ? v(slot.states[i]) : v }]
    },
    useRef(initial) {
      const slot = hooks.current
      const i = hooks.index++
      if (!(i in slot.refs)) slot.refs[i] = { current: initial }
      return slot.refs[i]
    },
    useEffect(fn) { hooks.effects.push(fn) },
    useCallback(fn) { return fn },
  }
  let capsuleEnabled = true
  const calls = []
  const fetchImpl = async (url, opts = {}) => {
    calls.push({ url, method: opts.method || 'GET', body: opts.body ? JSON.parse(opts.body) : undefined })
    if (url.endsWith('/status')) return { status: 200, text: async () => JSON.stringify({ ok: true, config: { showPointsCapsule: capsuleEnabled } }) }
    if (url.endsWith('/settings')) {
      capsuleEnabled = JSON.parse(opts.body).showPointsCapsule
      return { status: 200, text: async () => JSON.stringify({ ok: true, config: { showPointsCapsule: capsuleEnabled } }) }
    }
    return { status: 200, text: async () => JSON.stringify({ ok: true, reading: { value: { count: 4, pointsCount: 4, connectorsCount: 0 }, error: '' } }) }
  }
  class FakeCustomEvent {
    constructor(type, options) { this.type = type; this.detail = options?.detail }
  }
  const fakeWindow = {
    CustomEvent: FakeCustomEvent,
    addEventListener(type, fn) { hooks.listeners.set(type, fn) },
    removeEventListener(type) { hooks.listeners.delete(type) },
    dispatchEvent(ev) { hooks.listeners.get(ev.type)?.(ev) },
  }
  const prev = { window: globalThis.window, fetch: globalThis.fetch }
  globalThis.window = fakeWindow
  globalThis.fetch = fetchImpl
  let cleanups = []
  let slotCleanup = null
  try {
    const loaded = loadClientModule()
    const plugin = loaded.factory((id) => {
      if (id === 'react') return react
      throw new Error('unexpected require: ' + id)
    })
    const locale = createLocaleService('zh')
    const { ctx, getSlot, cleanup } = createSlotContext(locale)
    slotCleanup = cleanup
    plugin.apply(ctx)
    const settingsSlot = getSlot('settings.section')
    const capsuleSlot = getSlot('conversation.composer.dock')
    const render = (component, props) => {
      let slot = hooks.byComponent.get(component)
      if (!slot) { slot = { states: [], refs: [] }; hooks.byComponent.set(component, slot) }
      hooks.current = slot
      hooks.index = 0
      return component(props)
    }

    render(settingsSlot.component, settingsSlot.meta.inject())
    const initialCapsule = render(capsuleSlot.component, capsuleSlot.meta.inject())
    assert.equal(collectTexts(initialCapsule)[0], '豆包积分：未刷新')
    cleanups = hooks.effects.map((fn) => fn())
    hooks.effects.length = 0
    await new Promise((r) => setImmediate(r))
    assert.equal(collectTexts(render(capsuleSlot.component, capsuleSlot.meta.inject()))[0], '豆包积分 4')
    const initialSettings = render(settingsSlot.component, settingsSlot.meta.inject())

    const checkbox = collectNodes(initialSettings, 'input').find((n) => n.args[1]?.type === 'checkbox')
    assert.equal(checkbox.args[1].checked, true)
    checkbox.args[1].onChange()
    await new Promise((r) => setImmediate(r))
    await new Promise((r) => setImmediate(r))

    const settingCall = calls.find((c) => c.url.endsWith('/settings'))
    assert.equal(settingCall.method, 'POST')
    assert.deepEqual(settingCall.body, { showPointsCapsule: false })
    assert.equal(render(capsuleSlot.component, capsuleSlot.meta.inject()), null)
    await new Promise((r) => setImmediate(r))
    const updatedSettings = render(settingsSlot.component, settingsSlot.meta.inject())
    const updatedCheckbox = collectNodes(updatedSettings, 'input').find((n) => n.args[1]?.type === 'checkbox')
    assert.equal(updatedCheckbox.args[1].checked, false)
  } finally {
    for (const dispose of cleanups) dispose?.()
    slotCleanup?.()
    globalThis.window = prev.window
    globalThis.fetch = prev.fetch
  }
})
