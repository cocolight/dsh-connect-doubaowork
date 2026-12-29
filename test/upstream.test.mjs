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

function makeAccount() {
  return {
    cookies: { uid_tt: '100000000001' },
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
      config: { preferRelay: true, estimateUsage: false },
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
