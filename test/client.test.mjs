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
