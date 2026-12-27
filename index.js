/**
 * dsh-connect-doubaowork plugin entry.
 */
import { DoubaoWorkAdapter } from './lib/adapter.mjs'
import { createChannel } from './lib/channel.mjs'
import { createCircuitBreaker } from './lib/circuit.mjs'
import { createStateStore } from './lib/store.mjs'

export const name = 'dsh-connect-doubaowork'

export function apply(ctx, rawConfig = {}) {
  const config = {
    maxConcurrent: rawConfig.maxConcurrent ?? 1,
    minIntervalMs: rawConfig.minIntervalMs ?? 1500,
    jitterMs: rawConfig.jitterMs ?? 500,
    idleTimeoutSeconds: rawConfig.idleTimeoutSeconds ?? 45,
    requestTimeoutSeconds: rawConfig.requestTimeoutSeconds ?? 120,
    riskCooldownMinutes: rawConfig.riskCooldownMinutes ?? 60,
    autoRelayFallback: rawConfig.autoRelayFallback !== false,
    deepThink: rawConfig.deepThink === true,
    defaultEffort: rawConfig.defaultEffort || 'medium',
  }
  const store = createStateStore()
  const channel = createChannel({
    maxConcurrent: () => config.maxConcurrent,
    minIntervalMs: () => config.minIntervalMs,
    jitterMs: () => config.jitterMs,
  })
  const circuit = createCircuitBreaker({
    cooldownMs: () => config.riskCooldownMinutes * 60_000,
  })
  const adapter = new DoubaoWorkAdapter({ store, channel, circuit, config })

  ctx?.on?.('dispose', () => channel.dispose())
  return { adapter, store, channel, circuit, config }
}

export { DoubaoWorkAdapter, createChannel, createCircuitBreaker, createStateStore }
