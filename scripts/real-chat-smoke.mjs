import { createStateStore } from '../lib/store.mjs'
import { createChannel } from '../lib/channel.mjs'
import { createCircuitBreaker } from '../lib/circuit.mjs'
import { DoubaoWorkAdapter } from '../lib/adapter.mjs'

const store = createStateStore()
const state = await store.read()
const acc = state.account || (state.accounts && state.accounts[0])
const channel = createChannel({ minIntervalMs: 0, jitterMs: 0 })
const circuit = createCircuitBreaker({ cooldownMs: 60_000 })
const adapter = new DoubaoWorkAdapter({ store, channel, circuit, config: { deepThink: false, defaultEffort: 'low', requestTimeoutSeconds: 60, idleTimeoutSeconds: 30 } })
const chunks = []
try {
  for await (const c of adapter.stream({ account: acc, model: '0', sessionId: 'smoke-' + Date.now(), messages: [{ role: 'user', content: '只回复两个字母：OK' }], reasoningEffort: 'low' })) {
    chunks.push(c)
  }
  const text = chunks.filter(c => c.type === 'text-delta').map(c => c.text).join('')
  console.log('CHUNK_TYPES:', JSON.stringify([...new Set(chunks.map(c => c.type))]))
  console.log('TEXT:', text.slice(0, 500))
  console.log('FINISH:', JSON.stringify(chunks.at(-1)))
  console.log('LAST_TURN:', JSON.stringify(adapter.lastTurn))
} catch (e) {
  console.log('ERR:', e?.message || String(e))
}
process.exit(0)