import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ReadableStream } from 'node:stream/web'

import { DoubaoWorkAdapter } from '../lib/adapter.mjs'
import { createChannel } from '../lib/channel.mjs'
import { createCircuitBreaker } from '../lib/circuit.mjs'
import { createStateStore } from '../lib/store.mjs'
import { readSse, UpstreamError } from '../lib/upstream.mjs'
import { accountIdOf } from '../lib/identity.mjs'
import { cooldownOf } from '../lib/pool.mjs'

function makeAccount(uid = '100000000001') {
  return {
    cookies: { uid_tt: uid },
    identity: {
      source: 'web',
      userAgent: 'Mozilla/5.0 Chrome/140.0 Safari/537.36',
      referer: 'https://www.doubao.com/chat/',
      query: { aid: '497858' },
    },
  }
}

function sseResponse(chunks, errorAtEnd) {
  const enc = new TextEncoder()
  const body = new ReadableStream({
    start(controller) {
      for (const c of chunks) controller.enqueue(enc.encode(c))
      if (errorAtEnd) queueMicrotask(() => setTimeout(() => controller.error(errorAtEnd), 0))
      else controller.close()
    },
  })
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } })
}

test('readSse normalizes undici TypeError: terminated into retryable network_error', async () => {
  const resp = sseResponse(['event: SSE_ACK\ndata: {"ack_client_meta":{"conversation_id":"c1"}}\n\n'], new TypeError('terminated'))
  const frames = []
  await assert.rejects(
    async () => {
      for await (const f of readSse(resp, { idleTimeoutMs: 5000 })) frames.push(f)
    },
    (err) => err instanceof UpstreamError && err.code === 'network_error',
  )
  assert.equal(frames.length, 1)
})

test('readSse triggers independent idle timeout', async () => {
  const body = new ReadableStream({ start() { /* intentionally silent */ } })
  const resp = new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } })
  const controller = new AbortController()
  await assert.rejects(
    async () => {
      for await (const _ of readSse(resp, { signal: controller.signal, idleTimeoutMs: 40, onIdle: () => controller.abort() })) {
        // noop
      }
    },
    (err) => err instanceof UpstreamError && err.code === 'upstream_timeout',
  )
})

test('autoSwitchOnRisk retries a direct risk once through the same-account relay, remembers that route and resumes only after relay success', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dbw-auto-relay-'))
  try {
    const store = createStateStore(join(dir, 'state.json'))
    const circuit = createCircuitBreaker({ filePath: join(dir, 'circuit.json'), cooldownMs: 60_000 })
    const channel = createChannel({ minIntervalMs: 0, jitterMs: 0 })
    const account = makeAccount('910000000101')
    const accountId = accountIdOf(account)
    let fetchCalls = 0
    let relayCalls = 0
    const relayIds = []
    const adapter = new DoubaoWorkAdapter({
      store, circuit, channel,
      config: { preferRelay: false, autoSwitchOnRisk: true, estimateUsage: false },
      fetchImpl: async () => {
        fetchCalls += 1
        return new Response(JSON.stringify({ error_code: 710022004, message: 'risk challenge' }), { status: 403, headers: { 'content-type': 'application/json' } })
      },
      relayImpl: async (relayAccount) => {
        relayCalls += 1
        relayIds.push(accountIdOf(relayAccount))
        return {
          frames: (async function* () {
            yield { event: 'SSE_ACK', data: { ack_client_meta: { conversation_id: 'conv-auto-relay' } } }
            yield { event: 'CHUNK_DELTA', data: { text: 'relay-recovered' } }
            yield { event: 'SSE_REPLY_END', data: { end_type: 1 } }
          })(),
          dispose: () => {},
        }
      },
    })
    const first = []
    for await (const chunk of adapter.stream({ account, model: 'm1', sessionId: 's-auto-relay', messages: [{ role: 'user', content: 'hi' }] })) first.push(chunk)
    assert.equal(fetchCalls, 1)
    assert.equal(relayCalls, 1)
    assert.deepEqual(relayIds, [accountId], 'the relay retry targets the same account, never another identity')
    assert.equal(first.some((chunk) => chunk.type === 'text-delta' && chunk.text === 'relay-recovered'), true)
    assert.equal(adapter.lastTurn.transport, 'relay')
    assert.equal((await circuit.status(accountId)).open, false, 'successful real relay clears the path-specific circuit')
    assert.equal(cooldownOf(accountId), undefined, 'successful relay fallback clears the risk cooldown')
    const rows = () => Object.fromEntries(adapter.trafficSnapshot().map((row) => [row.transport, row]))
    assert.deepEqual(Object.keys(rows()).sort(), ['direct', 'relay'])
    assert.deepEqual({ attempts: rows().direct.attempts, successes: rows().direct.successes, risks: rows().direct.risks, otherFailures: rows().direct.otherFailures }, { attempts: 1, successes: 0, risks: 1, otherFailures: 0 })
    assert.deepEqual({ attempts: rows().relay.attempts, successes: rows().relay.successes, risks: rows().relay.risks, otherFailures: rows().relay.otherFailures }, { attempts: 1, successes: 1, risks: 0, otherFailures: 0 })
    assert.equal(rows().direct.riskRate, 100)
    assert.equal(rows().relay.successRate, 100)

    const second = []
    for await (const chunk of adapter.stream({ account, model: 'm1', sessionId: 's-auto-relay', messages: [{ role: 'user', content: 'again' }] })) second.push(chunk)
    assert.equal(fetchCalls, 1, 'later turns start on relay instead of repeating the flagged direct path')
    assert.equal(relayCalls, 2)
    assert.equal(second.some((chunk) => chunk.type === 'text-delta' && chunk.text === 'relay-recovered'), true)
    assert.equal(adapter.lastTurn.transport, 'relay')
    assert.deepEqual({ attempts: rows().direct.attempts, risks: rows().direct.risks }, { attempts: 1, risks: 1 })
    assert.deepEqual({ attempts: rows().relay.attempts, successes: rows().relay.successes }, { attempts: 2, successes: 2 })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('autoSwitchOnRisk moves to another healthy pool account after relay also hits upstream risk, while keeping the flagged account tripped', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dbw-auto-account-'))
  try {
    const store = createStateStore(join(dir, 'state.json'))
    const circuit = createCircuitBreaker({ filePath: join(dir, 'circuit.json'), cooldownMs: 60_000 })
    const channel = createChannel({ minIntervalMs: 0, jitterMs: 0 })
    const accountA = makeAccount('910000000102')
    const accountB = makeAccount('910000000103')
    const idA = accountIdOf(accountA)
    const idB = accountIdOf(accountB)
    await store.update((draft) => { draft.accounts = [accountA, accountB]; draft.pool = { enabled: true, members: [idA, idB] }; return draft })
    let fetchCalls = 0
    const relayIds = []
    const adapter = new DoubaoWorkAdapter({
      store, circuit, channel,
      config: { preferRelay: false, autoSwitchOnRisk: true, estimateUsage: false },
      fetchImpl: async () => {
        fetchCalls += 1
        if (fetchCalls === 1) return new Response(JSON.stringify({ error_code: 710022004, message: 'risk direct' }), { status: 403, headers: { 'content-type': 'application/json' } })
        return sseResponse(['event: SSE_ACK\ndata: {"ack_client_meta":{"conversation_id":"conv-b"}}\n\n', 'event: CHUNK_DELTA\ndata: {"text":"from-B-direct"}\n\n', 'event: SSE_REPLY_END\ndata: {"end_type":1}\n\n'])
      },
      relayImpl: async (relayAccount) => {
        relayIds.push(accountIdOf(relayAccount))
        throw new UpstreamError('豆包触发风控（710022004）', { code: '710022004', kind: 'risk' })
      },
    })
    const out = []
    for await (const chunk of adapter.stream({ model: 'm1', sessionId: 's-auto-account', messages: [{ role: 'user', content: 'hi' }] })) out.push(chunk)
    assert.equal(fetchCalls, 2, 'A direct risk -> A relay risk -> B direct success')
    assert.deepEqual(relayIds, [idA], 'only the flagged account is retried through relay; B starts on its normal direct route')
    assert.equal(out.some((chunk) => chunk.type === 'text-delta' && chunk.text === 'from-B-direct'), true)
    assert.equal(adapter.lastTurn.account, idB.slice(0, 8))
    assert.equal(adapter.lastTurn.transport, 'direct')
    assert.equal((await circuit.status(idA)).open, true)
    assert.equal((await circuit.status(idB)).open, false)
    assert.equal(cooldownOf(idA)?.kind, 'risk')
    const traffic = adapter.trafficSnapshot()
    const row = (account, transport) => traffic.find((entry) => entry.account === account && entry.transport === transport)
    assert.deepEqual({ a: row(idA, 'direct').attempts, r: row(idA, 'direct').risks }, { a: 1, r: 1 })
    assert.deepEqual({ a: row(idA, 'relay').attempts, r: row(idA, 'relay').risks }, { a: 1, r: 1 })
    assert.deepEqual({ a: row(idB, 'direct').attempts, s: row(idB, 'direct').successes }, { a: 1, s: 1 })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('autoSwitchOnRisk still moves to another account when same-account relay is unbound or locally unavailable', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dbw-auto-local-'))
  try {
    const store = createStateStore(join(dir, 'state.json'))
    const circuit = createCircuitBreaker({ filePath: join(dir, 'circuit.json'), cooldownMs: 60_000 })
    const channel = createChannel({ minIntervalMs: 0, jitterMs: 0 })
    const accountA = makeAccount('910000000104')
    const accountB = makeAccount('910000000105')
    const idA = accountIdOf(accountA)
    const idB = accountIdOf(accountB)
    await store.update((draft) => { draft.accounts = [accountA, accountB]; draft.pool = { enabled: true, members: [idA, idB] }; return draft })
    let fetchCalls = 0
    let relayCalls = 0
    const adapter = new DoubaoWorkAdapter({
      store, circuit, channel,
      config: { preferRelay: false, autoSwitchOnRisk: true, estimateUsage: false },
      fetchImpl: async () => {
        fetchCalls += 1
        if (fetchCalls === 1) return new Response(JSON.stringify({ error_code: 710022004, message: 'risk direct' }), { status: 403, headers: { 'content-type': 'application/json' } })
        return sseResponse(['event: CHUNK_DELTA\ndata: {"text":"from-B-after-local"}\n\n', 'event: SSE_REPLY_END\ndata: {"end_type":1}\n\n'])
      },
      relayImpl: async () => {
        relayCalls += 1
        throw new UpstreamError('中继浏览器尚未登录，或当前登录账号与目标账号不一致；已拒绝发送。', { code: 'RELAY_ACCOUNT_MISMATCH', kind: 'local', local: true })
      },
    })
    const out = []
    for await (const chunk of adapter.stream({ model: 'm1', sessionId: 's-auto-local', messages: [{ role: 'user', content: 'hi' }] })) out.push(chunk)
    assert.equal(fetchCalls, 2)
    assert.equal(relayCalls, 1)
    assert.equal(out.some((chunk) => chunk.type === 'text-delta' && chunk.text === 'from-B-after-local'), true)
    assert.equal(adapter.lastTurn.account, idB.slice(0, 8))
    assert.equal((await circuit.status(idA)).open, true, 'original direct risk still cools A until relay could be proven successful')
    const traffic = adapter.trafficSnapshot()
    const aRelay = traffic.find((entry) => entry.account === idA && entry.transport === 'relay')
    assert.deepEqual({ attempts: aRelay.attempts, successes: aRelay.successes, risks: aRelay.risks, otherFailures: aRelay.otherFailures }, { attempts: 1, successes: 0, risks: 0, otherFailures: 1 })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('autoSwitchOnRisk with preferRelay switches to another account after relay risk and never retries direct', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dbw-auto-prefer-'))
  try {
    const store = createStateStore(join(dir, 'state.json'))
    const circuit = createCircuitBreaker({ filePath: join(dir, 'circuit.json'), cooldownMs: 60_000 })
    const channel = createChannel({ minIntervalMs: 0, jitterMs: 0 })
    const accountA = makeAccount('910000000106')
    const accountB = makeAccount('910000000107')
    const idA = accountIdOf(accountA)
    const idB = accountIdOf(accountB)
    await store.update((draft) => { draft.accounts = [accountA, accountB]; draft.pool = { enabled: true, members: [idA, idB] }; return draft })
    let fetchCalls = 0
    const relayIds = []
    const adapter = new DoubaoWorkAdapter({
      store, circuit, channel,
      config: { preferRelay: true, autoSwitchOnRisk: true, estimateUsage: false },
      fetchImpl: async () => { fetchCalls += 1; throw new Error('direct must never run') },
      relayImpl: async (relayAccount) => {
        const id = accountIdOf(relayAccount)
        relayIds.push(id)
        if (id === idA) throw new UpstreamError('豆包触发风控（710022004）', { code: '710022004', kind: 'risk' })
        return { frames: (async function* () {
          yield { event: 'CHUNK_DELTA', data: { text: 'from-B-relay' } }
          yield { event: 'SSE_REPLY_END', data: { end_type: 1 } }
        })(), dispose: () => {} }
      },
    })
    const out = []
    for await (const chunk of adapter.stream({ model: 'm1', sessionId: 's-auto-prefer', messages: [{ role: 'user', content: 'hi' }] })) out.push(chunk)
    assert.equal(fetchCalls, 0)
    assert.deepEqual(relayIds, [idA, idB])
    assert.equal(out.some((chunk) => chunk.type === 'text-delta' && chunk.text === 'from-B-relay'), true)
    assert.equal(adapter.lastTurn.account, idB.slice(0, 8))
    assert.equal(adapter.lastTurn.transport, 'relay')
    assert.equal((await circuit.status(idA)).open, true)
    assert.equal(adapter.trafficSnapshot().some((entry) => entry.account === idA && entry.transport === 'direct'), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('autoSwitchOnRisk never switches after visible output has already been emitted', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dbw-auto-emitted-'))
  try {
    const store = createStateStore(join(dir, 'state.json'))
    const circuit = createCircuitBreaker({ filePath: join(dir, 'circuit.json'), cooldownMs: 60_000 })
    const channel = createChannel({ minIntervalMs: 0, jitterMs: 0 })
    const account = makeAccount('910000000108')
    const accountId = accountIdOf(account)
    let relayCalls = 0
    const adapter = new DoubaoWorkAdapter({
      store, circuit, channel,
      config: { preferRelay: false, autoSwitchOnRisk: true, estimateUsage: false },
      fetchImpl: async () => sseResponse(['event: CHUNK_DELTA\ndata: {"text":"partial"}\n\n', 'event: STREAM_ERROR\ndata: {"error_code":710022004,"error_msg":"risk after partial"}\n\n']),
      relayImpl: async () => { relayCalls += 1; throw new Error('must not switch after partial output') },
    })
    const out = []
    for await (const chunk of adapter.stream({ account, model: 'm1', sessionId: 's-auto-emitted', messages: [{ role: 'user', content: 'hi' }] })) out.push(chunk)
    assert.equal(relayCalls, 0)
    assert.equal(out.some((chunk) => chunk.type === 'text-delta' && chunk.text === 'partial'), true)
    assert.equal(out.at(-1).type, 'finish')
    assert.equal(out.at(-1).reason.kind, 'error')
    assert.equal((await circuit.status(accountId)).open, true)
    assert.deepEqual(adapter.trafficSnapshot().map((row) => ({ transport: row.transport, attempts: row.attempts, successes: row.successes, risks: row.risks })), [{ transport: 'direct', attempts: 1, successes: 0, risks: 1 }])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('local relay binding or availability errors count as other failures, not upstream risk, and do not trip the risk circuit', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dbw-relay-local-'))
  try {
    const store = createStateStore(join(dir, 'state.json'))
    const circuit = createCircuitBreaker({ filePath: join(dir, 'circuit.json'), cooldownMs: 60_000 })
    const channel = createChannel({ minIntervalMs: 0, jitterMs: 0 })
    let relayCalls = 0
    const adapter = new DoubaoWorkAdapter({
      store, circuit, channel,
      config: { preferRelay: true, estimateUsage: false },
      fetchImpl: async () => { throw new Error('direct must not run') },
      relayImpl: async () => {
        relayCalls += 1
        throw new UpstreamError('中继浏览器尚未登录，或当前登录账号与目标账号不一致；已拒绝发送。', { code: 'RELAY_ACCOUNT_MISMATCH', kind: 'local', local: true })
      },
    })
    const account = makeAccount()
    const out = []
    for await (const chunk of adapter.stream({ account, model: 'm1', sessionId: 's-local-relay', messages: [{ role: 'user', content: 'hi' }] })) out.push(chunk)
    assert.equal(relayCalls, 1)
    assert.equal(out.at(-1).reason.failure.code, 'RELAY_ACCOUNT_MISMATCH')
    assert.equal(out.at(-1).reason.failure.local, true)
    assert.equal((await circuit.status(accountIdOf(account))).open, false, 'a local browser mismatch is not an upstream risk trip')
    assert.deepEqual(adapter.trafficSnapshot().map((row) => ({ transport: row.transport, attempts: row.attempts, successes: row.successes, risks: row.risks, otherFailures: row.otherFailures })), [
      { transport: 'relay', attempts: 1, successes: 0, risks: 0, otherFailures: 1 },
    ])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('adapter maps terminated stream to TRANSPORT and leaves 710022004 out of retryableCodes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dbw-adapter-'))
  try {
    const store = createStateStore(join(dir, 'state.json'))
    const circuit = createCircuitBreaker({ filePath: join(dir, 'circuit.json'), cooldownMs: 60_000 })
    const channel = createChannel({ minIntervalMs: 0, jitterMs: 0 })
    const adapter = new DoubaoWorkAdapter({
      store,
      circuit,
      channel,
      config: { deepThink: false, defaultEffort: 'medium', requestTimeoutSeconds: 30, idleTimeoutSeconds: 10 },
      fetchImpl: async () => sseResponse([], new TypeError('terminated')),
    })
    assert.equal(adapter.providerRetryPolicy().retryableCodes.includes('TRANSPORT'), true)
    assert.equal(adapter.providerRetryPolicy().retryableCodes.includes('AUTH'), false)

    const out = []
    for await (const chunk of adapter.stream({ account: makeAccount(), model: 'm1', messages: [{ role: 'user', content: 'hi' }] })) {
      out.push(chunk)
    }
    const finish = out.at(-1)
    assert.equal(finish.type, 'finish')
    assert.equal(finish.reason.failure.code, 'TRANSPORT')
    assert.equal(adapter.lastTurn.transport, 'direct')
    assert.deepEqual(adapter.trafficSnapshot().map((row) => ({ transport: row.transport, attempts: row.attempts, successes: row.successes, risks: row.risks, otherFailures: row.otherFailures })), [
      { transport: 'direct', attempts: 1, successes: 0, risks: 0, otherFailures: 1 },
    ], 'transport failures are counted separately from risk')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('adapter treats 710022004 as terminal: trips circuit without relay fallback, retry or another path', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dbw-risk-'))
  try {
    const store = createStateStore(join(dir, 'state.json'))
    const circuit = createCircuitBreaker({ filePath: join(dir, 'circuit.json'), cooldownMs: 60_000 })
    const channel = createChannel({ minIntervalMs: 0, jitterMs: 0 })
    let relayCalls = 0
    let fetchCalls = 0
    const adapter = new DoubaoWorkAdapter({
      store, circuit, channel,
      config: { preferRelay: false, estimateUsage: false },
      fetchImpl: async () => {
        fetchCalls += 1
        return new Response(JSON.stringify({ error_code: 710022004, message: 'risk challenge' }), { status: 403, headers: { 'content-type': 'application/json' } })
      },
      relayImpl: async () => { relayCalls += 1; throw new Error('relay must never be called after risk') },
    })
    const account = makeAccount()
    const out = []
    for await (const chunk of adapter.stream({ account, model: 'm1', sessionId: 's-risk', messages: [{ role: 'user', content: 'hi' }] })) out.push(chunk)
    assert.equal(fetchCalls, 1)
    assert.equal(relayCalls, 0, 'the old on-risk automatic relay fallback is removed')
    assert.equal(out.some((chunk) => chunk.type === 'text-delta'), false)
    assert.equal(out.at(-1).type, 'finish')
    assert.equal(out.at(-1).reason.kind, 'error')
    assert.equal(out.at(-1).reason.failure.code, 'AUTH')
    assert.equal(adapter.lastTurn.transport, 'direct')
    assert.deepEqual(adapter.trafficSnapshot().map((row) => ({
      transport: row.transport, attempts: row.attempts, successes: row.successes, risks: row.risks, otherFailures: row.otherFailures, riskRate: row.riskRate,
    })), [{ transport: 'direct', attempts: 1, successes: 0, risks: 1, otherFailures: 0, riskRate: 100 }], 'risk is counted once on the path that actually ran')
    assert.equal((await circuit.status(accountIdOf(account))).open, true)
    const second = []
    for await (const chunk of adapter.stream({ account, model: 'm1', sessionId: 's-risk', messages: [{ role: 'user', content: 'again' }] })) second.push(chunk)
    assert.equal(second.at(-1).reason.failure.local, true)
    assert.equal(fetchCalls, 1, 'the open circuit blocks another direct attempt')
    assert.equal(relayCalls, 0, 'the open circuit never switches to relay')
    assert.equal(adapter.trafficSnapshot()[0].attempts, 1, 'locally blocked calls do not count as upstream attempts')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('preferRelay submits through the same account relay from the start and traffic counts successes and relay risk', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dbw-prefer-relay-'))
  try {
    const store = createStateStore(join(dir, 'state.json'))
    const circuit = createCircuitBreaker({ filePath: join(dir, 'circuit.json'), cooldownMs: 60_000 })
    const channel = createChannel({ minIntervalMs: 0, jitterMs: 0 })
    let fetchCalls = 0
    let relayCalls = 0
    const relayAccounts = []
    const adapter = new DoubaoWorkAdapter({
      store, circuit, channel,
      config: { preferRelay: true, autoSwitchOnRisk: true, estimateUsage: false },
      fetchImpl: async () => { fetchCalls += 1; throw new Error('direct must not run when relay is preferred') },
      relayImpl: async (account) => {
        relayCalls += 1
        relayAccounts.push(account.cookies.uid_tt)
        if (relayCalls === 2) throw new UpstreamError('豆包触发风控（710022004）', { code: '710022004', kind: 'risk' })
        return {
          frames: (async function* () {
            yield { event: 'SSE_ACK', data: { ack_client_meta: { conversation_id: 'conv-relay' } } }
            yield { event: 'CHUNK_DELTA', data: { text: 'ok from relay' } }
            yield { event: 'SSE_REPLY_END', data: { end_type: 1 } }
          })(),
          dispose: () => {},
        }
      },
    })
    const account = makeAccount()
    const out = []
    for await (const chunk of adapter.stream({ account, model: 'm1', sessionId: 's-relay', messages: [{ role: 'user', content: 'hi' }] })) out.push(chunk)
    assert.equal(fetchCalls, 0)
    assert.equal(relayCalls, 1)
    assert.deepEqual(relayAccounts, ['100000000001'])
    assert.equal(out.some((chunk) => chunk.type === 'text-delta' && chunk.text === 'ok from relay'), true)
    assert.equal(adapter.lastTurn.transport, 'relay')
    assert.deepEqual(adapter.trafficSnapshot().map((row) => ({ transport: row.transport, attempts: row.attempts, successes: row.successes, risks: row.risks, otherFailures: row.otherFailures, successRate: row.successRate, riskRate: row.riskRate })), [
      { transport: 'relay', attempts: 1, successes: 1, risks: 0, otherFailures: 0, successRate: 100, riskRate: 0 },
    ])
    const second = []
    for await (const chunk of adapter.stream({ account, model: 'm1', sessionId: 's-relay', messages: [{ role: 'user', content: 'hi2' }] })) second.push(chunk)
    assert.equal(second.at(-1).reason.failure.code, 'AUTH')
    assert.equal(fetchCalls, 0, 'relay risk never retries direct')
    assert.equal(relayCalls, 2, 'relay risk is not retried in place')
    assert.deepEqual(adapter.trafficSnapshot().map((row) => ({ transport: row.transport, attempts: row.attempts, successes: row.successes, risks: row.risks, otherFailures: row.otherFailures, successRate: row.successRate, riskRate: row.riskRate })), [
      { transport: 'relay', attempts: 2, successes: 1, risks: 1, otherFailures: 0, successRate: 50, riskRate: 50 },
    ])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
