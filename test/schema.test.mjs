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
  assert.equal(cfg.preferRelay, DEFAULTS.preferRelay)
  assert.equal(cfg.preferRelay, false)
  assert.equal('autoRelayFallback' in cfg, false)
  assert.equal(cfg.deepThink, DEFAULTS.deepThink)
  assert.equal(cfg.defaultEffort, DEFAULTS.defaultEffort)
  assert.equal(cfg.cdpPort, DEFAULTS.cdpPort)
  assert.equal(cfg.autoRefreshMinutes, DEFAULTS.autoRefreshMinutes)
  assert.equal(cfg.estimateUsage, DEFAULTS.estimateUsage)
  assert.equal('showPointsCapsule' in DEFAULTS, false)
  assert.equal('showPointsCapsule' in cfg, false)
})

test('Config schema accepts valid overrides', () => {
  const cfg = readConfig({ maxConcurrent: 2, minIntervalMs: 1000, deepThink: true, defaultEffort: 'high', cdpPort: 9444, estimateUsage: false })
  assert.equal(cfg.maxConcurrent, 2)
  assert.equal(cfg.minIntervalMs, 1000)
  assert.equal(cfg.deepThink, true)
  assert.equal(cfg.defaultEffort, 'high')
  assert.equal(cfg.cdpPort, 9444)
  assert.equal(cfg.estimateUsage, false)
})

test('Config schema rejects invalid values loudly', () => {
  assert.throws(() => readConfig({ maxConcurrent: 99 }))
  assert.throws(() => readConfig({ idleTimeoutSeconds: 1 }))
  assert.throws(() => readConfig({ defaultEffort: 'ultra' }))
  assert.throws(() => readConfig({ maxConcurrent: 1.5 }), /必须是整数/)
  assert.throws(() => readConfig({ minIntervalMs: '1500' }), /必须是整数/)
  if (!usingSchemastery) {
    assert.throws(() => normalizeConfig({ preferRelay: 'yes' }))
  }
})

test('retired capsule and on-risk fallback options from older profiles are ignored and stripped', () => {
  const cfg = readConfig({ estimateUsage: false, showPointsCapsule: 'yes', autoRelayFallback: true })
  assert.equal(cfg.estimateUsage, false)
  assert.equal('showPointsCapsule' in cfg, false)
  assert.equal('autoRelayFallback' in cfg, false)
  assert.equal(cfg.preferRelay, false, 'old automatic fallback opt-in never silently becomes relay-first')
  assert.equal('showPointsCapsule' in normalizeConfig({ estimateUsage: false, showPointsCapsule: false }), false)
  assert.equal('autoRelayFallback' in normalizeConfig({ estimateUsage: false, autoRelayFallback: true }), false)
  assert.equal(readConfig({ preferRelay: true }).preferRelay, true)
})

test('Config is Standard Schema compatible', () => {
  Config({ preferRelay: true })
  assert.throws(() => Config({ preferRelay: 'yes' }))
  assert.ok(Config && Config['~standard'] && typeof Config['~standard'].validate === 'function')
})
