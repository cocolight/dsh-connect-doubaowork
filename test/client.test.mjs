import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import vm from 'node:vm'

const root = dirname(dirname(fileURLToPath(import.meta.url)))

test('client.js loads via window.__ModuleLoader__ and registers settings.section', () => {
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

  const fakeReact = {
    createElement: (...args) => ({ args }),
    useState: (v) => [v, () => {}],
    useCallback: (fn) => fn,
    useEffect: () => {},
  }
  const plugin = loaded.factory((id) => {
    if (id === 'react') return fakeReact
    throw new Error('unexpected require: ' + id)
  })
  assert.equal(plugin.name, 'dsh-connect-doubaowork-client')
  assert.deepEqual(Array.from(plugin.inject), ['slots'])

  let registeredSlot = null
  let effectCleanup = null
  const ctx = {
    slots: {
      register(meta, component) { registeredSlot = { meta, component }; return () => {} },
      inject(name, fn) { fn(); return () => {} },
    },
    effect(fn) { effectCleanup = fn(); return () => {} },
  }
  plugin.apply(ctx)
  assert.ok(registeredSlot, 'settings.section was not registered')
  assert.equal(registeredSlot.meta.name, 'settings.section')
  assert.equal(registeredSlot.meta.id, 'dsh-connect-doubaowork')
  assert.equal(registeredSlot.meta.label(), '豆包工作')
  assert.equal(typeof registeredSlot.component, 'function')
  effectCleanup?.()
})

test('settings card shows full modelCount from /status, not the capped preview length', () => {
  const code = readFileSync(join(root, 'client.js'), 'utf8')
  let loaded = null
  vm.runInNewContext(code, {
    window: { __ModuleLoader__: { load(spec) { loaded = spec } } },
    console,
  }, { filename: 'client.js' })

  const status = {
    hasAccount: true,
    config: {},
    circuit: { open: false },
    readings: {},
    pool: [],
    modelCount: 23,
    models: [
      { name: '快速' },
      { name: '专家' },
      { name: '自动' },
    ],
  }
  const states = [status, '', null, '', 'web', { status: 'idle', error: '' }]
  let hookIndex = 0
  const fakeReact = {
    createElement: (...args) => ({ args }),
    useState: (initial) => [states[hookIndex++] ?? initial, () => {}],
    useCallback: (fn) => fn,
    useEffect: () => {},
    useRef: (initial) => ({ current: initial }),
  }
  const plugin = loaded.factory((id) => {
    if (id === 'react') return fakeReact
    throw new Error('unexpected require: ' + id)
  })
  let component = null
  plugin.apply({
    slots: { register(meta, fn) { component = fn; return () => {} }, inject(name, fn) { fn(); return () => {} } },
    effect() {},
  })
  const texts = []
  const collect = (node) => {
    if (typeof node === 'string' || typeof node === 'number') texts.push(String(node))
    else if (Array.isArray(node)) node.forEach(collect)
    else if (node && typeof node === 'object' && Array.isArray(node.args)) node.args.slice(2).forEach(collect)
  }
  collect(component())
  assert.ok(texts.some((t) => t.includes('模型目录：23 个（快速 / 专家 / 自动…）')), texts.join(' | '))
})
