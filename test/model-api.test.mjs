import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { apply, API_PREFIX, PROVIDER } from '../index.js'
import { accountFromPastedCookie, saveCapturedAccount } from '../lib/capture.mjs'
import { invalidateReadings } from '../lib/readings.mjs'
import { readFileSync } from 'node:fs'

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

function makeHarness(overrides = {}) {
  const routes = new Map()
  const events = []
  const edits = []
  const entry = { id: 'include:dsh-connect-doubaowork' }
  const ctx = {
    fiber: { entry },
    emit(event, payload) { events.push({ event, payload }) },
    get(key) {
      return key === 'configEditor' ? { async edit(_entry, change) { edits.push(change({})) } } : null
    },
    effect() {},
    llm: { registerAdapter() { return () => {} } },
    webServer: { register(route) { routes.set(route.path, route); return () => {} } },
  }
  const plugin = apply(ctx, { defaultEffort: 'medium', ...overrides })
  const call = async (suffix, method = 'GET', body) => {
    let status = 200
    let text = ''
    const req = { method }
    if (body !== undefined) req[Symbol.asyncIterator] = async function* () { yield Buffer.from(JSON.stringify(body)) }
    await routes.get(API_PREFIX + suffix).handler(req, { writeHead(code) { status = code }, end(chunk) { text = String(chunk) } })
    return { status, body: JSON.parse(text) }
  }
  return { plugin, call, events, edits }
}

async function withTemp(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'dbw-model-api-'))
  const prevHome = process.env.DSH_HOME
  process.env.DSH_HOME = dir
  try {
    return await fn(dir)
  } finally {
    invalidateReadings()
    if (prevHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevHome
    rmSync(dir, { recursive: true, force: true })
  }
}

async function seedCatalog(store) {
  await store.update((draft) => {
    draft.models = [
      { key: 'alpha', name: 'Alpha', window: 128000, rateText: 'fast', levels: ['low', 'medium', 'high'], defaultEffort: 'high', modeId: 'internal-only' },
      { key: 'beta', name: 'Beta', window: 0, rateText: '' },
      { key: 'gamma', name: 'Gamma', window: 64000, levels: ['xhigh', 'max'], defaultEffort: 'max' },
    ]
    return draft
  })
}

test('GET /models returns sanitized catalog and effective preferences', async () => {
  await withTemp(async () => {
    const { plugin, call } = makeHarness()
    await seedCatalog(plugin.store)
    const { status, body } = await call('/models')
    assert.equal(status, 200)
    assert.equal(body.ok, true)
    assert.equal(body.provider, PROVIDER)
    assert.deepEqual(body.catalog.map((m) => m.key), ['alpha', 'beta', 'gamma'])
    assert.equal('modeId' in body.catalog[0], false)
    assert.deepEqual(body.catalog[0].levels, ['low', 'medium', 'high'])
    assert.equal(body.effective.alpha.defaultEffort, 'high')
    assert.equal(body.effective.beta.defaultEffort, 'medium')
    assert.equal(body.effective.beta.supportsImages, false)
    assert.equal(body.effective.alpha.deepThink, false)
    assert.equal(body.inheritedDeepThink, false)
    assert.equal(JSON.stringify(body).includes('cookie'), false)
  })
})

test('POST /model-preferences persists, updates advertised models, and emits llm/models-updated', async () => {
  await withTemp(async () => {
    const { plugin, call, events } = makeHarness()
    await seedCatalog(plugin.store)
    const saved = await call('/model-preferences', 'POST', {
      key: 'alpha',
      preference: { visible: false, supportsImages: true, deepThink: true, efforts: ['high', 'low'], defaultEffort: 'low' },
    })
    assert.equal(saved.status, 200)
    assert.equal(saved.body.ok, true)
    assert.deepEqual(saved.body.effective.alpha, { key: 'alpha', visible: false, supportsImages: true, deepThink: true, efforts: ['low', 'high'], defaultEffort: 'low' })
    assert.equal(saved.body.effective.beta.deepThink, false, 'saving one model must not enable another')
    assert.deepEqual(events.at(-1), { event: 'llm/models-updated', payload: PROVIDER })

    const state = await plugin.store.read()
    assert.deepEqual(state.settings.modelPreferences.alpha, { visible: false, supportsImages: true, deepThink: true, efforts: ['low', 'high'], defaultEffort: 'low' })
    assert.equal(state.settings.modelPreferences.beta, undefined)
    assert.deepEqual((await plugin.adapter.listModels(PROVIDER)).map((m) => m.id), ['beta', 'gamma'])

    const hidden = await plugin.adapter.resolveModel(PROVIDER, 'alpha')
    assert.equal(hidden.id, 'alpha')
    assert.deepEqual(hidden.inputModalities, ['text', 'image'])
  })
})

test('model preferences inherit config deepThink, persist only the selected row, and preserve it for old clients', async () => {
  await withTemp(async () => {
    const { plugin, call } = makeHarness({ deepThink: true })
    await seedCatalog(plugin.store)
    let view = await call('/models')
    assert.equal(view.body.inheritedDeepThink, true)
    assert.deepEqual(Object.values(view.body.effective).map((row) => row.deepThink), [true, true, true])

    const saved = await call('/model-preferences', 'POST', {
      key: 'beta',
      preference: { visible: true, supportsImages: false, deepThink: false, efforts: ['low'], defaultEffort: 'low' },
    })
    assert.equal(saved.status, 200)
    assert.equal(saved.body.effective.beta.deepThink, false)
    assert.equal(saved.body.effective.alpha.deepThink, true)
    assert.equal(saved.body.effective.gamma.deepThink, true)
    assert.deepEqual((await plugin.store.read()).settings.modelPreferences.beta.deepThink, false)

    // An old client omits deepThink while changing efforts: retain both explicit false and inherited true.
    const legacyBeta = await call('/model-preferences', 'POST', {
      key: 'beta', preference: { visible: true, supportsImages: false, efforts: ['low', 'medium'], defaultEffort: 'low' },
    })
    assert.equal(legacyBeta.body.effective.beta.deepThink, false)
    const legacyAlpha = await call('/model-preferences', 'POST', {
      key: 'alpha', preference: { visible: true, supportsImages: false, efforts: ['low'], defaultEffort: 'low' },
    })
    assert.equal(legacyAlpha.body.effective.alpha.deepThink, true)
    assert.equal(legacyAlpha.body.effective.gamma.deepThink, true, 'untouched rows keep inheriting the config default')
  })
})

test('invalid model preference writes return 400 without mutating state or emitting', async () => {
  await withTemp(async () => {
    const { plugin, call, events } = makeHarness()
    await seedCatalog(plugin.store)
    // First hide alpha (beta and gamma remain visible).
    assert.equal((await call('/model-preferences', 'POST', { key: 'alpha', preference: { visible: false, supportsImages: false, efforts: ['low'], defaultEffort: 'low' } })).status, 200)
    // Then hide beta (gamma remains visible).
    assert.equal((await call('/model-preferences', 'POST', { key: 'beta', preference: { visible: false, supportsImages: false, efforts: ['low'], defaultEffort: 'low' } })).status, 200)
    const before = await plugin.store.read()
    const eventCount = events.length

    const hideLast = await call('/model-preferences', 'POST', { key: 'gamma', preference: { visible: false, supportsImages: false, efforts: ['max'], defaultEffort: 'max' } })
    assert.equal(hideLast.status, 400)
    assert.equal(hideLast.body.ok, false)
    assert.match(hideLast.body.error, /至少需要一个/)
    assert.deepEqual((await plugin.store.read()).settings.modelPreferences, before.settings.modelPreferences)

    const badLevel = await call('/model-preferences', 'POST', { key: 'alpha', preference: { visible: true, supportsImages: false, efforts: ['low', 'max'], defaultEffort: 'low' } })
    assert.equal(badLevel.status, 400)
    const badDefault = await call('/model-preferences', 'POST', { key: 'alpha', preference: { visible: true, supportsImages: false, efforts: ['low'], defaultEffort: 'high' } })
    assert.equal(badDefault.status, 400)
    const badDeepThink = await call('/model-preferences', 'POST', { key: 'alpha', preference: { visible: true, supportsImages: false, deepThink: 'yes', efforts: ['low'], defaultEffort: 'low' } })
    assert.equal(badDeepThink.status, 400)
    assert.match(badDeepThink.body.error, /deepThink/)
    const unknown = await call('/model-preferences', 'POST', { key: 'nope', preference: { visible: true, supportsImages: false, efforts: ['low'], defaultEffort: 'low' } })
    assert.equal(unknown.status, 400)
    assert.equal(events.length, eventCount)
  })
})

test('changing global defaultEffort updates unspecified models and announces the catalog change', async () => {
  await withTemp(async () => {
    const { plugin, call, events, edits } = makeHarness()
    await seedCatalog(plugin.store)
    const before = await call('/models')
    assert.equal(before.body.effective.beta.defaultEffort, 'medium')
    const saved = await call('/settings', 'POST', { defaultEffort: 'high' })
    assert.equal(saved.status, 200)
    assert.equal(saved.body.config.defaultEffort, 'high')
    assert.equal(edits.length, 1)
    assert.deepEqual(events.at(-1), { event: 'llm/models-updated', payload: PROVIDER })
    const after = await call('/models')
    assert.equal(after.body.globalDefaultEffort, 'high')
    assert.equal(after.body.effective.beta.defaultEffort, 'high')
    // An explicit per-model default still wins over the global fallback.
    assert.equal(after.body.effective.alpha.defaultEffort, 'high')
  })
})

test('catalog refresh announces llm/models-updated after persisting refreshed models', async () => {
  await withTemp(async () => {
    const { plugin, call, events } = makeHarness()
    const acc = accountFromPastedCookie({ cookie: 'sessionid=menu1; uid_tt=100000000077' })
    await saveCapturedAccount(acc, { store: plugin.store })
    const menu = { menuConfV2: { mode_list: { item_list: [{ mode_id: '3', model_list: { item_list: [{ model_item_key: 'fresh-model', name: 'Fresh' }] } }] } } }
    plugin.adapter.fetchImpl = async () => new Response('<script>{"modeSelectData":' + JSON.stringify(menu) + '}</script>', { status: 200 })
    const before = events.length
    const refreshed = await call('/readings/menu', 'POST', { force: true })
    assert.equal(refreshed.status, 200)
    assert.equal(refreshed.body.ok, true)
    assert.equal(refreshed.body.value[0].key, 'fresh-model')
    assert.deepEqual(events.slice(before).at(-1), { event: 'llm/models-updated', payload: PROVIDER })
    assert.equal((await plugin.store.read()).models[0].key, 'fresh-model')
    assert.equal((await call('/models')).body.catalog[0].key, 'fresh-model')
  })
})

test('version and diagnostics expose safe plugin facts but no account credentials', async () => {
  await withTemp(async () => {
    const { call } = makeHarness()
    const version = await call('/version')
    assert.equal(version.status, 200)
    assert.equal(version.body.version, pkg.version)
    assert.equal(version.body.provider, PROVIDER)
    assert.equal(version.body.apiPrefix, API_PREFIX)
    for (const id of ['auth.browser', 'auth.import-existing', 'pool', 'readings', 'model.preferences', 'diagnostics', 'sdk.info']) {
      assert.ok(version.body.capabilities.includes(id), 'missing capability ' + id)
    }
    const diagnostics = await call('/diagnostics')
    assert.equal(diagnostics.status, 200)
    assert.equal(diagnostics.body.version, pkg.version)
    assert.equal(diagnostics.body.registered, true)
    assert.equal(diagnostics.body.hasAccount, false)
    assert.equal(diagnostics.body.identity.ok, false)
    assert.equal(typeof diagnostics.body.channel.started, 'number')
    assert.equal(typeof diagnostics.body.relay.hasBrowser, 'boolean')
    assert.equal(JSON.stringify(diagnostics.body).includes('sessionid'), false)
  })
})
