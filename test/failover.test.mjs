import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ReadableStream } from 'node:stream/web'

import { DoubaoWorkAdapter } from '../lib/adapter.mjs'
import { createAuthLifecycle } from '../lib/auth-renewal.mjs'
import { createChannel } from '../lib/channel.mjs'
import { createCircuitBreaker } from '../lib/circuit.mjs'
import { clearAllCooldowns, cooldownOf } from '../lib/pool.mjs'
import { createStateStore } from '../lib/store.mjs'
import { accountIdOf } from '../lib/identity.mjs'

const enc = new TextEncoder()
function acc(uid) {
  return {
    cookies: { sessionid: 'session-' + uid, uid_tt: uid },
    identity: { source: 'web', userAgent: 'Mozilla/5.0 Chrome/140.0', referer: 'https://www.doubao.com/chat/', query: { aid: '497858' } },
  }
}
function sse(events) {
  return new Response(new ReadableStream({ start(c) {
    for (const [event, data] of events) c.enqueue(enc.encode('event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n'))
    c.close()
  } }), { status: 200, headers: { 'content-type': 'text/event-stream' } })
}
function success(conv, text) {
  return sse([
    ['SSE_ACK', { ack_client_meta: { conversation_id: conv } }],
    ['CHUNK_DELTA', { text }],
    ['SSE_REPLY_END', { end_type: 1 }],
  ])
}
function httpError(status, error_code) {
  return new Response(JSON.stringify({ error_code }), { status, headers: { 'content-type': 'application/json' } })
}
const uidOf = (init) => /uid_tt=(\d+)/.exec(String(init.headers?.cookie || init.headers?.Cookie || ''))?.[1] || ''
async function collect(adapter, options) {
  const chunks = []
  for await (const c of adapter.stream(options)) chunks.push(c)
  return chunks
}
async function harness({ accounts, active, fetchImpl, poolEnabled = true, busyWaitMs, withAuth = false }) {
  clearAllCooldowns()
  const dir = mkdtempSync(join(tmpdir(), 'dbw-failover-'))
  const store = createStateStore(join(dir, 'state.json'))
  const pool = { enabled: poolEnabled, members: accounts.map(accountIdOf) }
  await store.update((d) => { d.accounts = accounts; d.account = active || accounts[0] || null; d.pool = pool; return d })
  const circuit = createCircuitBreaker({ filePath: join(dir, 'circuit.json'), cooldownMs: 60_000 })
  const channel = createChannel({ minIntervalMs: 0, jitterMs: 0, ...(busyWaitMs !== undefined ? { maxConcurrent: 1, busyWaitMs } : {}) })
  const auth = withAuth ? createAuthLifecycle({ store }) : undefined
  const adapter = new DoubaoWorkAdapter({ store, circuit, channel, auth, config: { estimateUsage: false, autoRelayFallback: false }, fetchImpl })
  return { dir, store, channel, circuit, auth, adapter, cleanup: () => { channel.dispose(); auth?.dispose(); clearAllCooldowns(); rmSync(dir, { recursive: true, force: true }) } }
}

test('rate-limited account is skipped on the next fresh turn even without a risk circuit', async () => {
  const a = acc('100000000101'); const b = acc('100000000102')
  const requests = []
  const h = await harness({ accounts: [a, b], active: a, fetchImpl: async (_url, init) => {
    const uid = uidOf(init); requests.push(uid)
    return uid === '100000000101' ? httpError(429, 710022005) : success('conv-b1', 'from-B')
  } })
  try {
    const out1 = await collect(h.adapter, { model: 'work-auto', sessionId: 'rate-s1', messages: [{ role: 'user', content: 'hi' }] })
    assert.equal(out1.at(-1).reason.kind, 'stop')
    assert.equal(requests.length, 2)
    assert.equal(cooldownOf(accountIdOf(a))?.kind, 'rate-limit')
    const out2 = await collect(h.adapter, { model: 'work-auto', sessionId: 'rate-s2', messages: [{ role: 'user', content: 'again' }] })
    assert.equal(out2.at(-1).reason.kind, 'stop')
    assert.deepEqual(requests, ['100000000101', '100000000102', '100000000102'])
  } finally { h.cleanup() }
})

test('authentication rejection is sticky until that account signs in again', async () => {
  const a = acc('100000000111'); const b = acc('100000000112')
  const requests = []
  let failA = true
  const h = await harness({ accounts: [a, b], active: a, withAuth: true, fetchImpl: async (_url, init) => {
    const uid = uidOf(init); requests.push(uid)
    return uid === '100000000111' && failA ? httpError(401, 710012001) : success('conv-' + uid.slice(-2), 'ok-' + uid.slice(-2))
  } })
  try {
    let out = await collect(h.adapter, { model: 'work-auto', sessionId: 'auth-s1', messages: [{ role: 'user', content: 'one' }] })
    assert.equal(out.at(-1).reason.kind, 'stop')
    assert.equal(h.auth.describe(a).state, 'rejected')
    assert.equal(cooldownOf(accountIdOf(a)), undefined, 'auth failure is not a timed cooldown')
    out = await collect(h.adapter, { model: 'work-auto', sessionId: 'auth-s2', messages: [{ role: 'user', content: 'two' }] })
    assert.equal(out.at(-1).reason.kind, 'stop')
    assert.deepEqual(requests, ['100000000101'.replace('101', '111'), '100000000112', '100000000112'])
    h.auth.noteAccountSaved(accountIdOf(a), a)
    failA = false
    out = await collect(h.adapter, { model: 'work-auto', sessionId: 'auth-s3', messages: [{ role: 'user', content: 'three' }] })
    assert.equal(out.at(-1).reason.kind, 'stop')
    assert.equal(requests.at(-1), '100000000111')
  } finally { h.cleanup() }
})

test('a busy preferred account yields to a standby without burning its cooldown', async () => {
  const a = acc('100000000121'); const b = acc('100000000122')
  const requests = []
  const h = await harness({ accounts: [a, b], active: a, busyWaitMs: 25, fetchImpl: async (_url, init) => {
    const uid = uidOf(init); requests.push(uid)
    return success('conv-' + uid.slice(-2), 'ok')
  } })
  try {
    const releaseA = await h.channel.acquire('chat:' + accountIdOf(a))
    try {
      const out = await collect(h.adapter, { model: 'work-auto', sessionId: 'busy-s1', messages: [{ role: 'user', content: 'hi' }] })
      assert.equal(out.at(-1).reason.kind, 'stop')
      assert.deepEqual(requests, ['100000000122'])
      assert.equal(cooldownOf(accountIdOf(a)), undefined)
    } finally { releaseA() }

    await h.store.update((d) => { d.accounts = [a]; d.account = a; d.pool.members = [accountIdOf(a)]; return d })
    const releaseAgain = await h.channel.acquire('chat:' + accountIdOf(a))
    try {
      const out = await collect(h.adapter, { model: 'work-auto', sessionId: 'busy-s2', messages: [{ role: 'user', content: 'hi' }] })
      assert.equal(out.at(-1).reason.kind, 'error')
      assert.equal(out.at(-1).reason.failure.code, 'DOUBAO_BUSY')
      assert.equal(requests.length, 1, 'no request may be sent through a busy account')
    } finally { releaseAgain() }
  } finally { h.cleanup() }
})

test('after visible output an auth failure ends the turn instead of mixing a second account', async () => {
  const a = acc('100000000131'); const b = acc('100000000132')
  const requests = []
  const h = await harness({ accounts: [a, b], active: a, withAuth: true, fetchImpl: async (_url, init) => {
    const uid = uidOf(init); requests.push(uid)
    if (uid === '100000000131') return sse([
      ['SSE_ACK', { ack_client_meta: { conversation_id: 'partial-a' } }],
      ['CHUNK_DELTA', { text: 'partial-from-A' }],
      ['STREAM_ERROR', { error_code: 710012001, error_msg: 'expired mid-stream' }],
    ])
    return success('conv-b', 'from-B')
  } })
  try {
    const out = await collect(h.adapter, { model: 'work-auto', sessionId: 'partial-s1', messages: [{ role: 'user', content: 'hi' }] })
    assert.deepEqual(requests, ['100000000131'], 'must not retry another account after a visible delta')
    assert.equal(out.some((c) => c.type === 'text-delta' && c.text === 'partial-from-A'), true)
    assert.equal(out.some((c) => c.type === 'text-delta' && c.text === 'from-B'), false)
    assert.equal(out.at(-1).reason.kind, 'error')
    assert.equal(h.auth.describe(a).state, 'rejected')
    const next = await collect(h.adapter, { model: 'work-auto', sessionId: 'partial-s2', messages: [{ role: 'user', content: 'next' }] })
    assert.equal(next.at(-1).reason.kind, 'stop')
    assert.deepEqual(requests, ['100000000131', '100000000132'], 'the next fresh turn does fail over')
  } finally { h.cleanup() }
})

test('failover sends full context to the standby and moves thread ownership without switching back', async () => {
  const a = acc('100000000141'); const b = acc('100000000142')
  const requests = []
  const h = await harness({ accounts: [a, b], active: a, withAuth: true, fetchImpl: async (_url, init) => {
    const uid = uidOf(init); requests.push({ uid, body: JSON.parse(init.body) })
    return uid === '100000000141' ? httpError(401, 710012001) : success('conv-owned-by-b', 'reply from B')
  } })
  try {
    const first = await collect(h.adapter, { model: 'work-auto', sessionId: 'owner-s1', system: 'Be brief and complete', messages: [{ role: 'user', content: 'turn one' }] })
    assert.equal(first.at(-1).reason.kind, 'stop')
    assert.equal(requests.length, 2)
    const toB = requests[1].body
    assert.equal(toB.option.need_create_conversation, true)
    assert.equal(toB.client_meta.conversation_id, '')
    assert.match(toB.messages[0].content_block[0].content.text_block.text, /Be brief and complete/)
    assert.match(toB.messages[0].content_block[0].content.text_block.text, /turn one/)
    let state = await h.store.read()
    assert.equal(Object.values(state.sessions)[0].accountId, accountIdOf(b))

    h.auth.noteAccountSaved(accountIdOf(a), a)
    const second = await collect(h.adapter, {
      model: 'work-auto', sessionId: 'owner-s1', system: 'Be brief and complete',
      messages: [{ role: 'user', content: 'turn one' }, { role: 'assistant', content: 'reply from B' }, { role: 'user', content: 'turn two' }],
    })
    assert.equal(second.at(-1).reason.kind, 'stop')
    assert.equal(requests.length, 3)
    assert.equal(requests[2].uid, '100000000142', 'a recovered original account must not steal the thread back')
    assert.equal(requests[2].body.option.need_create_conversation, false)
    assert.equal(requests[2].body.client_meta.conversation_id, 'conv-owned-by-b')
    state = await h.store.read()
    assert.equal(Object.values(state.sessions)[0].accountId, accountIdOf(b))
  } finally { h.cleanup() }
})

test('disabling pool auto-switch limits a new turn to the default account', async () => {
  const a = acc('100000000151'); const b = acc('100000000152')
  const requests = []
  const h = await harness({ accounts: [a, b], active: a, poolEnabled: false, withAuth: true, fetchImpl: async (_url, init) => {
    const uid = uidOf(init); requests.push(uid)
    return uid === '100000000151' ? httpError(401, 710012001) : success('conv-b', 'from-B')
  } })
  try {
    const out = await collect(h.adapter, { model: 'work-auto', sessionId: 'off-s1', messages: [{ role: 'user', content: 'hi' }] })
    assert.equal(out.at(-1).reason.kind, 'error')
    assert.equal(out.at(-1).reason.failure.code, 'AUTH')
    assert.deepEqual(requests, ['100000000151'])
  } finally { h.cleanup() }
})

test('a successful direct response rotates login cookies for the next request and survives reload', async () => {
  const a = acc('100000000161')
  const sent = []
  let first = true
  const h = await harness({ accounts: [a], active: a, withAuth: true, fetchImpl: async (_url, init) => {
    sent.push(String(init.headers.cookie || init.headers.Cookie))
    const events = success('conv-rotate', 'ok')
    if (!first) return events
    first = false
    const headers = new Headers(events.headers)
    headers.append('set-cookie', 'sessionid=rotated-by-server; Path=/; Max-Age=7200; HttpOnly')
    headers.append('set-cookie', 's_v_web_id=tracking-only; Path=/; Max-Age=7200')
    return new Response(events.body, { status: 200, headers })
  } })
  try {
    const out = await collect(h.adapter, { model: 'work-auto', sessionId: 'rotate-s1', messages: [{ role: 'user', content: 'hi' }] })
    assert.equal(out.at(-1).reason.kind, 'stop')
    let state = await h.store.read()
    assert.equal(state.accounts[0].cookies.sessionid, 'rotated-by-server')
    assert.equal(state.account.cookies.sessionid, 'rotated-by-server')
    assert.equal(state.accounts[0].cookies.s_v_web_id, undefined, 'tracking cookies are never merged')
    assert.ok(state.accounts[0].auth.cookies.sessionid.expiresAt > Date.now())
    assert.equal(h.auth.describe(state.accounts[0]).state, 'valid')
    await collect(h.adapter, { model: 'work-auto', sessionId: 'rotate-s2', messages: [{ role: 'user', content: 'again' }] })
    assert.match(sent[0], /sessionid=session-100000000161/)
    assert.match(sent[1], /sessionid=rotated-by-server/)
  } finally { h.cleanup() }
})
