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
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(spec) { loaded = spec },
      },
    },
    console,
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
    const { ctx, getSlot } = createSlotContext(locale)
    plugin.apply(ctx)
    const slot = getSlot('settings.section')
    assert.equal(slot.meta.label(), localeId === 'zh' ? '豆包工作' : 'Doubao Work')
    const texts = collectTexts(slot.component(slot.meta.inject()))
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
  }
})

test('points capsule exposes reading error in tooltip without leaking sensitive text', () => {
  const loaded = loadClientModule()
  const locale = createLocaleService('zh')
  const states = [null, '读取点数失败：HTTP 403', null]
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
