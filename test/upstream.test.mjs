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
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('adapter trips circuit on 710022004 and falls back to relay when provided', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dbw-risk-'))
  try {
    const store = createStateStore(join(dir, 'state.json'))
    const circuit = createCircuitBreaker({ filePath: join(dir, 'circuit.json'), cooldownMs: 60_000 })
    const channel = createChannel({ minIntervalMs: 0, jitterMs: 0 })
    let relayCalled = false
    const adapter = new DoubaoWorkAdapter({
      store,
      circuit,
      channel,
      config: { autoRelayFallback: true },
      fetchImpl: async () => new Response(JSON.stringify({ error_code: 710022004, message: 'rate limit' }), { status: 403, headers: { 'content-type': 'application/json' } }),
      relayImpl: async () => {
        relayCalled = true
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
    const out = []
    for await (const chunk of adapter.stream({ account: makeAccount(), model: 'm1', sessionId: 's-relay', messages: [{ role: 'user', content: 'hi' }] })) {
      out.push(chunk)
    }
    assert.equal(relayCalled, true)
    assert.equal(out.some((c) => c.type === 'text-delta' && c.text === 'ok from relay'), true)
    assert.equal(adapter.lastTurn.transport, 'relay')
    // Second direct call must be blocked locally by circuit breaker.
    const second = []
    for await (const chunk of adapter.stream({ account: makeAccount(), model: 'm1', sessionId: 's-relay', messages: [{ role: 'user', content: 'hi2' }] })) {
      second.push(chunk)
    }
    assert.equal(second.at(-1).reason.failure.local, true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
