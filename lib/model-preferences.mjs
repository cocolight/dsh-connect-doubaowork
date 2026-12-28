/**
 * Per-model display, declared image capability, deep-thinking and reasoning-effort preferences.
 *
 * Preferences live in the plugin's non-sensitive state document under
 * settings.modelPreferences, keyed by the upstream model key. Values are
 * normalized against the current catalog every time they are read, so catalog
 * refreshes and older/corrupted state never make the picker unusable.
 */
import { EFFORT_CHOICES } from './config.mjs'

export const FALLBACK_MODEL = Object.freeze({ key: 'work-auto', name: '豆包工作自动', window: 0 })

export class ModelPreferenceError extends Error {
  constructor(message) {
    super(message)
    this.name = 'ModelPreferenceError'
  }
}

const isPlainObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value)

/** Complete catalog, with the legacy work-auto fallback when no upstream menu was stored. */
export function catalogModels(state) {
  const list = Array.isArray(state?.models) ? state.models : []
  const seen = new Set()
  const models = []
  for (const raw of list) {
    const key = typeof raw?.key === 'string' ? raw.key : ''
    if (!key || seen.has(key)) continue
    seen.add(key)
    models.push(raw)
  }
  return models.length ? models : [FALLBACK_MODEL]
}

/** Upstream-supported efforts in canonical order; unknown metadata allows all five. */
export function candidateEfforts(model) {
  const reported = Array.isArray(model?.levels) ? model.levels : []
  const available = EFFORT_CHOICES.filter((level) => reported.includes(level))
  return available.length ? available : [...EFFORT_CHOICES]
}

export function rawModelPreferences(state) {
  const raw = state?.settings?.modelPreferences
  return isPlainObject(raw) ? raw : {}
}

export function effectiveModelProfile(model, rawPreference, globalDefaultEffort, inheritedDeepThink = false) {
  const candidates = candidateEfforts(model)
  const pref = isPlainObject(rawPreference) ? rawPreference : {}
  const visible = typeof pref.visible === 'boolean' ? pref.visible : true
  const supportsImages = typeof pref.supportsImages === 'boolean' ? pref.supportsImages : false
  const deepThink = typeof pref.deepThink === 'boolean' ? pref.deepThink : inheritedDeepThink === true

  let efforts = candidates
  if (Array.isArray(pref.efforts)) {
    const chosen = candidates.filter((level) => pref.efforts.includes(level))
    if (chosen.length) efforts = chosen
  }

  const defaultEffort = [pref.defaultEffort, model?.defaultEffort, globalDefaultEffort, efforts[0]]
    .find((level) => typeof level === 'string' && efforts.includes(level)) ?? efforts[0]

  return { key: String(model.key), visible, supportsImages, deepThink, efforts, defaultEffort }
}

/**
 * Resolve every catalog model's effective preference. If historical overrides
 * hide the whole catalog, the first model stays visible so the provider never
 * advertises zero choices.
 */
export function effectiveModelProfiles(state, globalDefaultEffort = 'medium', inheritedDeepThink = false) {
  const catalog = catalogModels(state)
  const raw = rawModelPreferences(state)
  const profiles = catalog.map((model) => effectiveModelProfile(model, raw[model.key], globalDefaultEffort, inheritedDeepThink))
  if (!profiles.some((profile) => profile.visible)) profiles[0].visible = true
  return { catalog, profiles, preferences: raw }
}

/** Full, non-sensitive view consumed by the settings UI. */
export function modelPreferenceView(state, globalDefaultEffort = 'medium', inheritedDeepThink = false) {
  const { catalog, profiles } = effectiveModelProfiles(state, globalDefaultEffort, inheritedDeepThink)
  const effective = {}
  for (const profile of profiles) effective[profile.key] = { ...profile }
  return {
    catalog: catalog.map((model, index) => {
      const candidates = candidateEfforts(model)
      const upstreamDefault = model?.defaultEffort
      return {
        key: String(model.key),
        name: String(model.name || model.key),
        window: Number(model.window) || 0,
        rateText: String(model.rateText || ''),
        levels: candidates,
        ...(typeof upstreamDefault === 'string' && candidates.includes(upstreamDefault) ? { defaultEffort: upstreamDefault } : {}),
      }
    }),
    effective,
    globalDefaultEffort,
    inheritedDeepThink: inheritedDeepThink === true,
  }
}

/** Strict validation for one complete model preference row from the settings UI. */
export function normalizeModelPreference(state, key, preference, globalDefaultEffort = 'medium', inheritedDeepThink = false) {
  if (typeof key !== 'string' || !key) throw new ModelPreferenceError('缺少模型 key。')
  if (!isPlainObject(preference)) throw new ModelPreferenceError('模型偏好必须是对象。')
  const { catalog, profiles, preferences } = effectiveModelProfiles(state, globalDefaultEffort, inheritedDeepThink)
  const model = catalog.find((entry) => entry.key === key)
  if (!model) throw new ModelPreferenceError(`模型不存在：${key}`)
  if (typeof preference.visible !== 'boolean') throw new ModelPreferenceError('visible 必须是布尔值。')
  if (typeof preference.supportsImages !== 'boolean') throw new ModelPreferenceError('supportsImages 必须是布尔值。')
  const current = profiles.find((profile) => profile.key === key)
  let deepThink = current ? current.deepThink : inheritedDeepThink === true
  if (preference.deepThink !== undefined) {
    if (typeof preference.deepThink !== 'boolean') throw new ModelPreferenceError('deepThink 必须是布尔值。')
    deepThink = preference.deepThink
  }
  if (!Array.isArray(preference.efforts) || preference.efforts.length === 0) {
    throw new ModelPreferenceError('至少需要保留一个推理强度档位。')
  }
  if (new Set(preference.efforts).size !== preference.efforts.length) {
    throw new ModelPreferenceError('推理强度档位不能重复。')
  }
  const candidates = candidateEfforts(model)
  if (preference.efforts.some((level) => typeof level !== 'string' || !candidates.includes(level))) {
    throw new ModelPreferenceError(`存在该模型不支持的推理强度档位（可用：${candidates.join(' / ')}）。`)
  }
  if (typeof preference.defaultEffort !== 'string' || !preference.efforts.includes(preference.defaultEffort)) {
    throw new ModelPreferenceError('默认推理强度必须属于已启用的档位。')
  }

  // Check raw visibility, not the effective fallback, so an explicit write can
  // never persist a zero-visible configuration.
  let visibleCount = 0
  for (const profile of profiles) {
    const next = profile.key === key ? { visible: preference.visible } : { visible: profile.visible }
    if (profile.key === key ? next.visible : (typeof preferences[profile.key]?.visible === 'boolean' ? preferences[profile.key].visible : true)) {
      visibleCount += 1
    }
  }
  if (visibleCount === 0) throw new ModelPreferenceError('至少需要一个显示到对话框的模型。')

  const efforts = candidates.filter((level) => preference.efforts.includes(level))
  return { visible: preference.visible, supportsImages: preference.supportsImages, deepThink, efforts, defaultEffort: preference.defaultEffort }
}
