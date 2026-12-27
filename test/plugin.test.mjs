import test from 'node:test'
import assert from 'node:assert/strict'

import { apply, PROVIDER, API_PREFIX } from '../index.js'
import { relayAvailability } from '../lib/relay.mjs'

test('plugin apply registers adapter on llm and exposes routes', () => {
  const registered = []
  const routes = []
  let disposed = false
  const ctx = {
    effect(fn) { this._cleanup = fn(); return () => {} },
    llm: { registerAdapter(providers, adapter) { registered.push({ providers, adapter }); return () => { disposed = true } } },
    webServer: { register(route) { routes.push(route); return () => {} } },
  }
  const plugin = apply(ctx, { maxConcurrent: 1, minIntervalMs: 0, jitterMs: 0 })
  assert.equal(registered.length, 1)
  assert.deepEqual(registered[0].providers, [PROVIDER])
  assert.equal(typeof registered[0].adapter.prepareCall, 'function')
  assert.equal(typeof registered[0].adapter.providerRetryPolicy, 'function')
  const paths = routes.map((r) => r.path)
  for (const suffix of ['/status', '/account', '/diagnostics', '/circuit/resume', '/auth/browser/start', '/auth/browser/status', '/auth/browser/cancel', '/auth/cookie', '/auth/import-existing']) {
    assert.equal(paths.includes(API_PREFIX + suffix), true)
  }
  assert.equal(plugin.config.maxConcurrent, 1)
  ctx._cleanup?.()
  assert.equal(disposed, true)
})

test('relayAvailability reports missing browser/cookies cleanly', () => {
  const st = relayAvailability({ profileDir: '/nonexistent-profile-dir', browserExecutable: '' })
  assert.equal(st.available, false)
  assert.equal(st.hasCookies, false)
  assert.equal(st.hasBrowser, false)
})