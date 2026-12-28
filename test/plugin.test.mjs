import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { apply, inject, PROVIDER, API_PREFIX } from '../index.js'
import { accountFromPastedCookie, saveCapturedAccount } from '../lib/capture.mjs'
import { createStateStore } from '../lib/store.mjs'
import { accountIdOf } from '../lib/identity.mjs'
import { invalidateReadings } from '../lib/readings.mjs'
import { relayAvailability } from '../lib/relay.mjs'

test('plugin apply registers adapter on llm and exposes routes', () => {
  const registered = []
  const routes = []
  const disposers = []
  let disposed = false
  const ctx = {
    effect(fn) { disposers.push(fn()); return () => {} },
    llm: {
      registerAdapter(providers, adapter) {
        registered.push({ providers, adapter })
        const dispose = () => { disposed = true }
        disposers.push(dispose)
        return dispose
      },
    },
    webServer: {
      register(route) {
        routes.push(route)
        const dispose = () => {}
        disposers.push(dispose)
        return dispose
      },
    },
  }
  const plugin = apply(ctx, { maxConcurrent: 1, minIntervalMs: 0, jitterMs: 0 })
  assert.equal(registered.length, 1)
  assert.deepEqual(inject, ['llm', 'webServer', 'credentials', 'configEditor'])
  assert.deepEqual(registered[0].providers, [PROVIDER])
  assert.equal(typeof registered[0].adapter.prepareCall, 'function')
  assert.equal(typeof registered[0].adapter.providerRetryPolicy, 'function')
  const paths = routes.map((r) => r.path)
  for (const suffix of ['/status', '/account', '/diagnostics', '/circuit/resume', '/auth/browser/start', '/auth/browser/status', '/auth/browser/cancel', '/auth/import-existing']) {
    assert.equal(paths.includes(API_PREFIX + suffix), true)
  }
  assert.equal(paths.includes(API_PREFIX + '/auth/cookie'), false)
  assert.equal(plugin.config.maxConcurrent, 1)
  for (const dispose of disposers) dispose?.()
  assert.equal(disposed, true)
})

function makeLifecycleHarness(initialRoutes = []) {
  const routes = new Map(initialRoutes)
  const effects = []
  const server = {
    register(route) {
      if (routes.has(route.path)) throw new Error(`webserver: duplicate exact route "${route.path}"`)
      routes.set(route.path, route)
      return () => { routes.delete(route.path) }
    },
  }
  const makeContext = () => ({
    effect(fn) { effects.push(fn()); return () => {} },
    llm: { registerAdapter() { return () => {} } },
    webServer: server,
  })
  return { routes, effects, makeContext }
}

test('plugin releases owned routes on dispose and can be enabled again without duplicate routes', () => {
  const harness = makeLifecycleHarness()
  try {
    apply(harness.makeContext(), {})
    const count = harness.routes.size
    assert.ok(count >= 18, 'all exact routes should be registered')
    assert.equal(harness.routes.has(API_PREFIX + '/panel'), true)
    for (const dispose of harness.effects.splice(0)) dispose?.()
    assert.equal(harness.routes.size, 0, 'dispose must release every route owned by the plugin')

    apply(harness.makeContext(), {})
    assert.equal(harness.routes.size, count, 're-enabling on the same web server must succeed with the same route set')
    assert.equal(harness.routes.has(API_PREFIX + '/panel'), true)
    for (const dispose of harness.effects.splice(0)) dispose?.()
    assert.equal(harness.routes.size, 0, 'repeated dispose must be safe and leave no routes')
  } finally {
    for (const dispose of harness.effects) dispose?.()
  }
})

test('plugin rolls back partially registered routes when one route collides with a foreign owner', () => {
  const occupied = API_PREFIX + '/models'
  const foreign = { kind: 'exact', path: occupied, auth: 'required', handler() {} }
  const harness = makeLifecycleHarness([[occupied, foreign]])
  try {
    assert.throws(() => apply(harness.makeContext(), {}), /duplicate exact route/)
    assert.deepEqual([...harness.routes.keys()], [occupied], 'only the foreign route should remain')
    assert.equal(harness.routes.get(occupied), foreign)
  } finally {
    for (const dispose of harness.effects) dispose?.()
  }
})

test('relayAvailability reports missing browser/cookies cleanly', () => {
  const st = relayAvailability({ profileDir: '/nonexistent-profile-dir', browserExecutable: '' })
  assert.equal(st.available, false)
  assert.equal(st.hasCookies, false)
  assert.equal(st.hasBrowser, false)
})

test('GET /accounts marks the active account by id even when state.account is a parsed copy', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dbw-accounts-'))
  const prevHome = process.env.DSH_HOME
  process.env.DSH_HOME = dir
  try {
    const store = createStateStore()
    const a1 = accountFromPastedCookie({ cookie: 'sessionid=s1; uid_tt=100000000001' })
    const a2 = accountFromPastedCookie({ cookie: 'sessionid=s2; uid_tt=100000000002' })
    await saveCapturedAccount(a1, { store })
    await saveCapturedAccount(a2, { store })
    const routes = new Map()
    apply({
      effect() {},
      llm: { registerAdapter() { return () => {} } },
      webServer: { register(route) { routes.set(route.path, route); return () => {} } },
    }, {})
    const route = routes.get(API_PREFIX + '/accounts')
    let status = 0
    let text = ''
    await route.handler(
      { method: 'GET' },
      { writeHead(s) { status = s }, end(t) { text = String(t) } },
    )
    assert.equal(status, 200)
    const body = JSON.parse(text)
    assert.equal(body.accounts.length, 2)
    assert.equal(body.accounts.filter((a) => a.active).length, 1)
    assert.equal(body.accounts.find((a) => a.active).id, accountIdOf((await store.read()).account))
  } finally {
    if (prevHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevHome
    rmSync(dir, { recursive: true, force: true })
  }
})

test('GET /status reports full modelCount while capping the models preview', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dbw-status-'))
  const prevHome = process.env.DSH_HOME
  process.env.DSH_HOME = dir
  try {
    const store = createStateStore()
    await store.update((draft) => {
      draft.models = Array.from({ length: 23 }, (_, i) => ({ key: String(i), name: 'model-' + i, window: 256000, rateText: '' }))
      return draft
    })
    const routes = new Map()
    apply({
      effect() {},
      llm: { registerAdapter() { return () => {} } },
      webServer: { register(route) { routes.set(route.path, route); return () => {} } },
    }, {})
    let text = ''
    await routes.get(API_PREFIX + '/status').handler(
      { method: 'GET' },
      { writeHead() {}, end(t) { text = String(t) } },
    )
    const body = JSON.parse(text)
    assert.equal(body.modelCount, 23)
    assert.equal(body.models.length, 12)
  } finally {
    if (prevHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevHome
    rmSync(dir, { recursive: true, force: true })
  }
})

test('GET /readings/points lazily loads points when cache is empty', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dbw-points-get-'))
  const prevHome = process.env.DSH_HOME
  process.env.DSH_HOME = dir
  try {
    const routes = new Map()
    const plugin = apply({
      effect() {},
      llm: { registerAdapter() { return () => {} } },
      webServer: { register(route) { routes.set(route.path, route); return () => {} } },
    }, {})
    plugin.adapter.fetchImpl = async () => new Response(JSON.stringify({
      code: 0,
      data: { points: [{ id: 'p1' }, { id: 'p2' }], connectors: [{ id: 'c1' }] },
    }), { status: 200, headers: { 'content-type': 'application/json' } })
    const acc = accountFromPastedCookie({ cookie: 'sessionid=s9; uid_tt=100000000009' })
    await saveCapturedAccount(acc, { store: plugin.store })
    let text = ''
    await routes.get(API_PREFIX + '/readings/points').handler(
      { method: 'GET' },
      { writeHead() {}, end(t) { text = String(t) } },
    )
    const body = JSON.parse(text)
    assert.equal(body.ok, true)
    assert.equal(body.reading.value.count, 3)
    assert.equal(body.reading.value.pointsCount, 2)
    assert.equal(body.reading.value.connectorsCount, 1)
  } finally {
    if (prevHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevHome
    rmSync(dir, { recursive: true, force: true })
  }
})

test('GET /readings/points retries stale values, backs off on failure, and recovers on force', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dbw-points-refresh-'))
  const prevHome = process.env.DSH_HOME
  process.env.DSH_HOME = dir
  try {
    const routes = new Map()
    const plugin = apply({
      effect() {},
      llm: { registerAdapter() { return () => {} } },
      webServer: { register(route) { routes.set(route.path, route); return () => {} } },
    }, {})
    const acc = accountFromPastedCookie({ cookie: 'sessionid=s10; uid_tt=100000000010' })
    await saveCapturedAccount(acc, { store: plugin.store })
    const id = accountIdOf(acc)
    const get = async () => {
      let text = ''
      await routes.get(API_PREFIX + '/readings/points').handler(
        { method: 'GET' },
        { writeHead() {}, end(t) { text = String(t) } },
      )
      return JSON.parse(text)
    }
    const post = async (body) => {
      let text = ''
      await routes.get(API_PREFIX + '/readings/points').handler(
        { method: 'POST', async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(body)) } },
        { writeHead() {}, end(t) { text = String(t) } },
      )
      return JSON.parse(text)
    }

    let calls = 0
    plugin.adapter.fetchImpl = async () => { calls += 1; throw new Error('上游瞬时失败') }
    const first = await get()
    assert.equal(first.ok, true)
    assert.equal(first.reading.value, null)
    assert.match(first.reading.error, /上游瞬时失败/)
    await get()
    assert.equal(calls, 1, 'GET within failure backoff must not hit upstream again')

    plugin.adapter.fetchImpl = async () => new Response(JSON.stringify({ data: { points: [{ id: 'p1' }, { id: 'p2' }] } }), { status: 200, headers: { 'content-type': 'application/json' } })
    const forced = await post({ force: true })
    assert.equal(forced.ok, true)
    assert.equal(forced.value.count, 2)
    assert.equal((await get()).reading.value.count, 2)

    invalidateReadings(id)
    plugin.adapter.fetchImpl = async () => new Response(JSON.stringify({ data: { points: [{ id: 'p1' }, { id: 'p2' }, { id: 'p3' }] } }), { status: 200, headers: { 'content-type': 'application/json' } })
    const refreshed = await get()
    assert.equal(refreshed.reading.value.count, 3, 'GET must refresh a stale cached reading')
  } finally {
    invalidateReadings()
    if (prevHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevHome
    rmSync(dir, { recursive: true, force: true })
  }
})

test('POST /settings persists runtime options and strips the retired capsule key', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dbw-settings-runtime-'))
  const prevHome = process.env.DSH_HOME
  process.env.DSH_HOME = dir
  try {
    const edited = []
    const entry = { id: 'include:dsh-connect-doubaowork' }
    const routes = new Map()
    apply({
      fiber: { entry },
      get(key) { return key === 'configEditor' ? { async edit(e, change) { edited.push(change({ maxConcurrent: 1, showPointsCapsule: true })) } } : null },
      effect() {},
      llm: { registerAdapter() { return () => {} } },
      webServer: { register(route) { routes.set(route.path, route); return () => {} } },
    }, {})
    const call = async (suffix, method, body) => {
      let text = ''
      await routes.get(API_PREFIX + suffix).handler(
        { method, async *[Symbol.asyncIterator]() { yield JSON.stringify(body) } },
        { writeHead() {}, end(t) { text = String(t) } },
      )
      return JSON.parse(text)
    }
    assert.equal('showPointsCapsule' in (await call('/status', 'GET')).config, false)
    const saved = await call('/settings', 'POST', { estimateUsage: false, showPointsCapsule: false })
    assert.equal(saved.ok, true)
    assert.equal(saved.config.estimateUsage, false)
    assert.equal('showPointsCapsule' in saved.config, false)
    assert.equal(edited[0].estimateUsage, false)
    assert.equal('showPointsCapsule' in edited[0], false)
    assert.equal((await call('/status', 'GET')).config.estimateUsage, false)
    assert.equal((await call('/settings', 'GET')).config.estimateUsage, false)
  } finally {
    if (prevHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevHome
    rmSync(dir, { recursive: true, force: true })
  }
})
