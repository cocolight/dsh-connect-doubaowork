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
const sid = 'smoke-cont-' + Date.now()
const tools = [{ name: 'read_file', description: 'Read a file', parameters: { type: 'object', properties: { path: { type: 'string' } } } }]
const t1 = []
for await (const c of adapter.stream({ account: acc, model: '0', sessionId: sid, system: 'You are concise.', tools, messages: [{ role: 'user', content: '只回复 OK' }], reasoningEffort: 'low' })) t1.push(c)
console.log('T1:', JSON.stringify(adapter.lastTurn), 'text:', t1.filter(c=>c.type==='text-delta').map(c=>c.text).join('').slice(0,100))
const t2 = []
for await (const c of adapter.stream({ account: acc, model: '0', sessionId: sid, system: 'You are concise.', tools, messages: [{ role: 'user', content: '只回复 OK' }, { role: 'assistant', content: t1.filter(c=>c.type==='text-delta').map(c=>c.text).join('') }, { role: 'user', content: '再说一次 OK' }], reasoningEffort: 'low' })) t2.push(c)
console.log('T2:', JSON.stringify(adapter.lastTurn), 'text:', t2.filter(c=>c.type==='text-delta').map(c=>c.text).join('').slice(0,100), 'finish:', JSON.stringify(t2.at(-1)))
process.exit(0)