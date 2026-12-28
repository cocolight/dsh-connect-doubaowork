import test from 'node:test'
import assert from 'node:assert/strict'

import {
  FALLBACK_MODEL, ModelPreferenceError, candidateEfforts, catalogModels,
  effectiveModelProfile, effectiveModelProfiles, modelPreferenceView, normalizeModelPreference,
} from '../lib/model-preferences.mjs'

const MODELS = [
  { key: 'alpha', name: 'Alpha', window: 128000, rateText: 'fast', levels: ['low', 'medium', 'high'], defaultEffort: 'high' },
  { key: 'beta', name: 'Beta', window: 0, rateText: '' },
  { key: 'gamma', name: 'Gamma', window: 64000, levels: ['xhigh', 'max'], defaultEffort: 'max' },
]

test('catalogModels preserves unique models and falls back to work-auto', () => {
  assert.deepEqual(catalogModels({ models: [] }), [FALLBACK_MODEL])
  assert.equal(catalogModels({ models: [MODELS[0], { ...MODELS[0], name: 'dup' }, MODELS[1]] }).length, 2)
  assert.deepEqual(candidateEfforts(MODELS[0]), ['low', 'medium', 'high'])
  assert.deepEqual(candidateEfforts(MODELS[1]), ['low', 'medium', 'high', 'xhigh', 'max'])
})

test('effectiveModelProfile applies upstream and global defaults without overrides', () => {
  const a = effectiveModelProfile(MODELS[0], undefined, 'medium')
  assert.deepEqual(a, { key: 'alpha', visible: true, supportsImages: false, deepThink: false, efforts: ['low', 'medium', 'high'], defaultEffort: 'high' })

  const b = effectiveModelProfile(MODELS[1], undefined, 'medium')
  assert.deepEqual(b.efforts, ['low', 'medium', 'high', 'xhigh', 'max'])
  assert.equal(b.defaultEffort, 'medium')

  const c = effectiveModelProfile(MODELS[2], undefined, 'low')
  assert.deepEqual(c.efforts, ['xhigh', 'max'])
  assert.equal(c.defaultEffort, 'max')

  // An upstream default outside the global fallback still wins when allowed.
  assert.equal(effectiveModelProfile(MODELS[0], undefined, 'max').defaultEffort, 'high')
})

test('explicit overrides merge and catalog changes clamp removed levels and invalid defaults', () => {
  const state = {
    models: MODELS,
    settings: { modelPreferences: {
      alpha: { visible: false, supportsImages: true, deepThink: true, efforts: ['high', 'low'], defaultEffort: 'high' },
    } },
  }
  const first = effectiveModelProfiles(state, 'medium')
  const alpha = first.profiles.find((p) => p.key === 'alpha')
  assert.deepEqual(alpha, { key: 'alpha', visible: false, supportsImages: true, deepThink: true, efforts: ['low', 'high'], defaultEffort: 'high' })
  assert.equal(first.profiles.find((p) => p.key === 'beta').visible, true)

  // Upstream drops high and model list gains a new model.
  state.models = [{ ...MODELS[0], levels: ['low', 'medium'] }, MODELS[1], { key: 'delta', name: 'Delta', levels: ['low', 'medium'] }]
  const second = effectiveModelProfiles(state, 'medium')
  const after = second.profiles.find((p) => p.key === 'alpha')
  assert.deepEqual(after.efforts, ['low'])
  assert.equal(after.defaultEffort, 'low')
  assert.equal(after.visible, false)
  assert.equal(after.supportsImages, true)
  assert.equal(after.deepThink, true)
  const delta = second.profiles.find((p) => p.key === 'delta')
  assert.equal(delta.visible, true)
  assert.equal(delta.defaultEffort, 'medium')
  // Stored preferences for a removed model stay in state for a later return.
  assert.ok(state.settings.modelPreferences.alpha)
})

test('effective profiles never advertise zero models when historical overrides hide all', () => {
  const state = { models: MODELS, settings: { modelPreferences: {
    alpha: { visible: false }, beta: { visible: false }, gamma: { visible: false },
  } } }
  const { profiles } = effectiveModelProfiles(state, 'medium')
  assert.deepEqual(profiles.map((p) => p.visible), [true, false, false])
  assert.equal(profiles[0].key, 'alpha')
})

test('deepThink inherits the legacy default per model and independent overrides always win', () => {
  const state = { models: MODELS, settings: { modelPreferences: {
    alpha: { deepThink: false },
    gamma: { deepThink: true },
  } } }
  const enabled = effectiveModelProfiles(state, 'medium', true)
  assert.deepEqual(enabled.profiles.map((p) => p.deepThink), [false, true, true])
  assert.deepEqual(enabled.profiles.map((p) => p.key), ['alpha', 'beta', 'gamma'])

  const disabled = effectiveModelProfiles(state, 'medium', false)
  assert.deepEqual(disabled.profiles.map((p) => p.deepThink), [false, false, true])
  assert.equal(effectiveModelProfile(MODELS[0], { deepThink: true }, 'medium', false).deepThink, true)

  // The historical all-hidden fallback only changes visibility; per-model deepThink survives.
  const hidden = effectiveModelProfiles({ models: MODELS, settings: { modelPreferences: {
    alpha: { visible: false, deepThink: true }, beta: { visible: false }, gamma: { visible: false },
  } } }, 'medium')
  assert.equal(hidden.profiles[0].visible, true)
  assert.equal(hidden.profiles[0].deepThink, true)
})

test('normalizeModelPreference accepts valid rows and canonicalizes effort order', () => {
  const state = { models: MODELS, settings: { modelPreferences: {} } }
  const pref = normalizeModelPreference(state, 'alpha', {
    visible: false, supportsImages: true, deepThink: true, efforts: ['high', 'low'], defaultEffort: 'low',
  }, 'medium')
  assert.deepEqual(pref, { visible: false, supportsImages: true, deepThink: true, efforts: ['low', 'high'], defaultEffort: 'low' })
})

test('normalizeModelPreference retains the effective deepThink for old clients and canonicalizes explicit false', () => {
  const state = { models: MODELS, settings: { modelPreferences: {
    alpha: { deepThink: false },
    gamma: { deepThink: true },
  } } }
  const base = { visible: true, supportsImages: false, efforts: ['low'], defaultEffort: 'low' }
  const gammaInput = { visible: true, supportsImages: false, efforts: ['xhigh'], defaultEffort: 'xhigh' }
  // Old client omits deepThink: existing explicit per-model values are retained.
  assert.equal(normalizeModelPreference(state, 'alpha', base, 'medium', true).deepThink, false)
  assert.equal(normalizeModelPreference(state, 'gamma', gammaInput, 'medium', false).deepThink, true)
  // Without an override the legacy configuration default is inherited.
  assert.equal(normalizeModelPreference(state, 'beta', base, 'medium', true).deepThink, true)
  assert.equal(normalizeModelPreference(state, 'beta', base, 'medium', false).deepThink, false)
  // The new UI writes its explicit choice, including turning an inherited true off.
  assert.equal(normalizeModelPreference(state, 'beta', { ...base, deepThink: false }, 'medium', true).deepThink, false)
  assert.equal(normalizeModelPreference(state, 'beta', { ...base, deepThink: true }, 'medium', false).deepThink, true)
})

test('normalizeModelPreference rejects malformed values and hiding the last visible model', () => {
  const state = { models: MODELS, settings: { modelPreferences: { beta: { visible: false }, gamma: { visible: false } } } }
  // alpha is the only visible model; hiding it must fail.
  assert.throws(() => normalizeModelPreference(state, 'alpha', {
    visible: false, supportsImages: false, efforts: ['low'], defaultEffort: 'low',
  }), ModelPreferenceError)
  const valid = { visible: true, supportsImages: false, efforts: ['low', 'high'], defaultEffort: 'low' }
  assert.throws(() => normalizeModelPreference(state, 'missing', valid), ModelPreferenceError)
  assert.throws(() => normalizeModelPreference(state, 'alpha', { ...valid, defaultEffort: undefined }), ModelPreferenceError)
  assert.throws(() => normalizeModelPreference(state, 'alpha', { ...valid, visible: 'yes' }), ModelPreferenceError)
  assert.throws(() => normalizeModelPreference(state, 'alpha', { ...valid, supportsImages: 1 }), ModelPreferenceError)
  assert.throws(() => normalizeModelPreference(state, 'alpha', { ...valid, deepThink: 'yes' }), ModelPreferenceError)
  assert.throws(() => normalizeModelPreference(state, 'alpha', { ...valid, deepThink: null }), ModelPreferenceError)
  assert.throws(() => normalizeModelPreference(state, 'alpha', { ...valid, efforts: [] }), ModelPreferenceError)
  assert.throws(() => normalizeModelPreference(state, 'alpha', { ...valid, efforts: ['low', 'low'] }), ModelPreferenceError)
  assert.throws(() => normalizeModelPreference(state, 'alpha', { ...valid, efforts: ['low', 'max'] }), ModelPreferenceError)
  assert.throws(() => normalizeModelPreference(state, 'alpha', { ...valid, defaultEffort: 'medium' }), ModelPreferenceError)
  assert.throws(() => normalizeModelPreference(state, 'alpha', { ...valid, defaultEffort: 'ultra' }), ModelPreferenceError)
})

test('modelPreferenceView exposes only sanitized catalog fields and effective rows', () => {
  const state = { models: [{ ...MODELS[0], modeId: 'secret-internal', needLogin: true }], settings: { modelPreferences: {} } }
  const view = modelPreferenceView(state, 'medium')
  assert.deepEqual(Object.keys(view.catalog[0]).sort(), ['defaultEffort', 'key', 'levels', 'name', 'rateText', 'window'])
  assert.equal(view.catalog[0].levels.length, 3)
  assert.equal(view.effective.alpha.defaultEffort, 'high')
  assert.equal(view.globalDefaultEffort, 'medium')
  assert.equal(view.effective.alpha.deepThink, false)
  assert.equal(view.inheritedDeepThink, false)
  const inherited = modelPreferenceView(state, 'medium', true)
  assert.equal(inherited.effective.alpha.deepThink, true)
  assert.equal(inherited.inheritedDeepThink, true)
})
