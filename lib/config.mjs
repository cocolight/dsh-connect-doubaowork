import Schema from '@deepseek-ai/schemastery'

/**
 * Declarative plugin configuration (Schemastery schema, Standard Schema compatible).
 *
 * Official DSH plugin guidelines:
 *  - Export a Schema named `Config` with defaults written into the schema.
 *  - Invalid config fails loudly at load time instead of being silently clamped.
 *  - No hard-coded deployment-specific tunables.
 */
export const EFFORT_CHOICES = ['low', 'medium', 'high', 'xhigh', 'max']

/** Fields the plugin settings UI is allowed to persist through POST /settings. */
export const EDITABLE_CONFIG_KEYS = Object.freeze([
  'maxConcurrent', 'minIntervalMs', 'jitterMs', 'idleTimeoutSeconds', 'requestTimeoutSeconds',
  'preferRelay', 'autoSwitchOnRisk', 'taskModeFallback', 'estimateUsage', 'defaultEffort',
])

export const DEFAULTS = Object.freeze({
  maxConcurrent: 1,
  minIntervalMs: 1500,
  jitterMs: 500,
  idleTimeoutSeconds: 45,
  requestTimeoutSeconds: 120,
  riskCooldownMinutes: 60,
  preferRelay: false,
  autoSwitchOnRisk: false,
  taskModeFallback: false,
  deepThink: false,
  defaultEffort: 'medium',
  cdpPort: 9333,
  autoRefreshMinutes: 0,
  estimateUsage: true,
})

const NUMBER_RULES = {
  maxConcurrent: { min: 1, max: 4 },
  minIntervalMs: { min: 0, max: 60_000 },
  jitterMs: { min: 0, max: 15_000 },
  idleTimeoutSeconds: { min: 5, max: 600 },
  requestTimeoutSeconds: { min: 10, max: 1800 },
  riskCooldownMinutes: { min: 1, max: 1440 },
  cdpPort: { min: 1024, max: 65535 },
  autoRefreshMinutes: { min: 0, max: 1440 },
}

/** Pure validation/normalization fallback when Schemastery is unavailable. */
export function normalizeConfig(raw) {
  if (raw === undefined || raw === null) raw = {}
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('插件配置必须是对象。')
  const out = { ...DEFAULTS }
  for (const [key, rule] of Object.entries(NUMBER_RULES)) {
    if (!(key in raw) || raw[key] === undefined) continue
    const n = raw[key]
    if (!Number.isFinite(n) || !Number.isInteger(n)) throw new Error(`配置项 ${key} 必须是整数。`)
    if (n < rule.min || n > rule.max) throw new Error(`配置项 ${key} 超出范围 [${rule.min}, ${rule.max}]。`)
    out[key] = n
  }
  for (const key of ['preferRelay', 'autoSwitchOnRisk', 'taskModeFallback', 'deepThink', 'estimateUsage']) {
    if (!(key in raw) || raw[key] === undefined) continue
    if (typeof raw[key] !== 'boolean') throw new Error(`配置项 ${key} 必须是布尔值。`)
    out[key] = raw[key]
  }
  // Relay-first is a child option of automatic risk handling. An existing v0.5.0
  // profile with preferRelay=true, or a direct API patch setting it, implies the parent.
  if (out.preferRelay) out.autoSwitchOnRisk = true
  if ('defaultEffort' in raw && raw.defaultEffort !== undefined) {
    if (!EFFORT_CHOICES.includes(raw.defaultEffort)) throw new Error(`配置项 defaultEffort 必须是 ${EFFORT_CHOICES.join(' / ')} 之一。`)
    out.defaultEffort = raw.defaultEffort
  }
  return out
}

/** Schemastery schema exported as `Config` for Cordis validation and config projection. */
export const Config = Schema.object({
  maxConcurrent: Schema.number().min(1).max(4).default(DEFAULTS.maxConcurrent),
  minIntervalMs: Schema.number().min(0).max(60_000).default(DEFAULTS.minIntervalMs),
  jitterMs: Schema.number().min(0).max(15_000).default(DEFAULTS.jitterMs),
  idleTimeoutSeconds: Schema.number().min(5).max(600).default(DEFAULTS.idleTimeoutSeconds),
  requestTimeoutSeconds: Schema.number().min(10).max(1800).default(DEFAULTS.requestTimeoutSeconds),
  riskCooldownMinutes: Schema.number().min(1).max(1440).default(DEFAULTS.riskCooldownMinutes),
  preferRelay: Schema.boolean().default(DEFAULTS.preferRelay),
  autoSwitchOnRisk: Schema.boolean().default(DEFAULTS.autoSwitchOnRisk),
  taskModeFallback: Schema.boolean().default(DEFAULTS.taskModeFallback),
  deepThink: Schema.boolean().default(DEFAULTS.deepThink),
  defaultEffort: Schema.union(EFFORT_CHOICES).default(DEFAULTS.defaultEffort),
  cdpPort: Schema.number().min(1024).max(65535).default(DEFAULTS.cdpPort),
  autoRefreshMinutes: Schema.number().min(0).max(1440).default(DEFAULTS.autoRefreshMinutes),
  estimateUsage: Schema.boolean().default(DEFAULTS.estimateUsage),
})
/** Kept for backwards compatibility with existing tests. */
export const usingSchemastery = true

/** Parse and validate raw config (fills schema defaults). */
export function readConfig(raw) {
  const config = Config(normalizeConfig(raw))
  // The composer points capsule was removed. Ignore the retired persisted key
  // without disturbing older profiles that still contain it.
  delete config.showPointsCapsule
  // Immediate retry after a risk signal was removed; old profiles default to direct-only
  // unless the user explicitly opts into relay-first.
  delete config.autoRelayFallback
  return config
}
