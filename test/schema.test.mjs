import test from 'node:test'
import assert from 'node:assert/strict'

import { Config, DEFAULTS, readConfig, normalizeConfig, usingSchemastery } from '../lib/config.mjs'

test('Config schema fills defaults for empty input', () => {
  const cfg = readConfig({})
  assert.equal(cfg.maxConcurrent, DEFAULTS.maxConcurrent)
  assert.equal(cfg.minIntervalMs, DEFAULTS.minIntervalMs)
  assert.equal(cfg.jitterMs, DEFAULTS.jitterMs)
  assert.equal(cfg.idleTimeoutSeconds, DEFAULTS.idleTimeoutSeconds)
  assert.equal(cfg.requestTimeoutSeconds, DEFAULTS.requestTimeoutSeconds)
  assert.equal(cfg.riskCooldownMinutes, DEFAULTS.riskCooldownMinutes)
  assert.equal(cfg.autoRelayFallback, DEFAULTS.autoRelayFallback)
  assert.equal(cfg.deepThink, DEFAULTS.deepThink)
  assert.equal(cfg.defaultEffort, DEFAULTS.defaultEffort)
  assert.equal(cfg.cdpPort, DEFAULTS.cdpPort)
  assert.equal(cfg.autoRefreshMinutes, DEFAULTS.autoRefreshMinutes)
  assert.equal(cfg.estimateUsage, DEFAULTS.estimateUsage)
  assert.equal(cfg.showPointsCapsule, true)
})

test('Config schema accepts valid overrides', () => {
  const cfg = readConfig({ maxConcurrent: 2, minIntervalMs: 1000, deepThink: true, defaultEffort: 'high', cdpPort: 9444, showPointsCapsule: false })
  assert.equal(cfg.maxConcurrent, 2)
  assert.equal(cfg.minIntervalMs, 1000)
  assert.equal(cfg.deepThink, true)
  assert.equal(cfg.defaultEffort, 'high')
  assert.equal(cfg.cdpPort, 9444)
  assert.equal(cfg.showPointsCapsule, false)
})

test('Config schema rejects invalid values loudly', () => {
  assert.throws(() => readConfig({ maxConcurrent: 99 }))
  assert.throws(() => readConfig({ idleTimeoutSeconds: 1 }))
  assert.throws(() => readConfig({ defaultEffort: 'ultra' }))
  assert.throws(() => readConfig({ showPointsCapsule: 'yes' }))
  if (!usingSchemastery) {
    assert.throws(() => normalizeConfig({ autoRelayFallback: 'yes' }))
  }
})

test('Config is Standard Schema compatible', () => {
  assert.ok(Config && Config['~standard'] && typeof Config['~standard'].validate === 'function')
})
