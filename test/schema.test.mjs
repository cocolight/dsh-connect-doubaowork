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
  assert.equal(cfg.autoSwitchOnRisk, DEFAULTS.autoSwitchOnRisk)
  assert.equal(cfg.autoSwitchOnRisk, false, 'automatic switching after a risk signal is opt-in')
  assert.equal(cfg.taskModeFallback, DEFAULTS.taskModeFallback)
  assert.equal(cfg.taskModeFallback, false, 'work-task fallback is opt-in and off by default')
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
  const cfg = readConfig({ maxConcurrent: 2, minIntervalMs: 1000, deepThink: true, defaultEffort: 'high', cdpPort: 9444, estimateUsage: false, preferRelay: true, autoSwitchOnRisk: true, taskModeFallback: true })
  assert.equal(cfg.maxConcurrent, 2)
  assert.equal(cfg.minIntervalMs, 1000)
  assert.equal(cfg.deepThink, true)
  assert.equal(cfg.defaultEffort, 'high')
  assert.equal(cfg.cdpPort, 9444)
  assert.equal(cfg.estimateUsage, false)
  assert.equal(cfg.preferRelay, true)
  assert.equal(cfg.autoSwitchOnRisk, true)
  assert.equal(cfg.taskModeFallback, true)
})

test('Config schema rejects invalid values loudly', () => {
  assert.throws(() => readConfig({ maxConcurrent: 99 }))
  assert.throws(() => readConfig({ idleTimeoutSeconds: 1 }))
  assert.throws(() => readConfig({ defaultEffort: 'ultra' }))
  assert.throws(() => readConfig({ maxConcurrent: 1.5 }), /必须是整数/)
  assert.throws(() => readConfig({ minIntervalMs: '1500' }), /必须是整数/)
  if (!usingSchemastery) {
    assert.throws(() => normalizeConfig({ preferRelay: 'yes' }))
    assert.throws(() => normalizeConfig({ autoSwitchOnRisk: 'yes' }))
    assert.throws(() => normalizeConfig({ taskModeFallback: 'yes' }))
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

test('relay-first is a child option that implies the automatic risk-switch parent', () => {
  const relayOnly = readConfig({ preferRelay: true })
  assert.equal(relayOnly.preferRelay, true)
  assert.equal(relayOnly.autoSwitchOnRisk, true, 'v0.5.0 relay-first profiles enable the parent instead of becoming ignored children')
  const conflicting = readConfig({ preferRelay: true, autoSwitchOnRisk: false })
  assert.equal(conflicting.autoSwitchOnRisk, true, 'checked child is never persisted under a disabled parent')
  const parentOnly = readConfig({ autoSwitchOnRisk: true })
  assert.equal(parentOnly.autoSwitchOnRisk, true)
  assert.equal(parentOnly.preferRelay, false, 'enabling the parent alone keeps direct as the initial entry')
  assert.deepEqual({ preferRelay: normalizeConfig({ preferRelay: true }).preferRelay, autoSwitchOnRisk: normalizeConfig({ preferRelay: true }).autoSwitchOnRisk }, { preferRelay: true, autoSwitchOnRisk: true })
})

test('Config is Standard Schema compatible', () => {
  Config({ preferRelay: true, autoSwitchOnRisk: true })
  assert.throws(() => Config({ preferRelay: 'yes' }))
  assert.throws(() => Config({ autoSwitchOnRisk: 'yes' }))
  assert.throws(() => Config({ taskModeFallback: 'yes' }))
  assert.ok(Config && Config['~standard'] && typeof Config['~standard'].validate === 'function')
})
