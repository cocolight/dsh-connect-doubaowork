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

function makeAccount() {
  return {
    cookies: { uid_tt: '100000000001' },
    identity: {
      source: 'web',
      userAgent: 'Mozilla/5.0 Chrome/140.0',
      referer: 'https://www.doubao.com/chat/',
      query: { aid: '497858' },
    },
  }
}

function sseResponse(events) {
  const enc = new TextEncoder()
  const body = new ReadableStream({
    start(c) {
      for (const [event, data] of events) c.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`))
      c.close()
    },
  })
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } })
}

function assertValidChunkSequence(chunks) {
  assert.ok(chunks.length > 0)
  const starts = new Map()
  let seenFinish = false
  let seenUsage = false
  for (let i = 0; i < chunks.length; i++) {
    const c = chunks[i]
    assert.ok(c && typeof c.type === 'string', `chunk ${i} missing type`)
    if (seenFinish) assert.fail(`chunk after finish: ${JSON.stringify(c)}`)
    if (c.type === 'block-start') {
      assert.equal(Number.isInteger(c.index), true)
      assert.equal(starts.has(c.index), false, `duplicate block-start index ${c.index}`)
      starts.set(c.index, c.blockType)
    } else if (c.type === 'text-delta' || c.type === 'reasoning-delta') {
      assert.equal(starts.has(c.index), true, `delta for unopened index ${c.index}`)
      assert.equal(typeof c.text, 'string')
    } else if (c.type === 'block-end') {
      assert.equal(starts.has(c.index), true, `block-end without start index ${c.index}`)
      assert.ok(c.block && typeof c.block.type === 'string')
      starts.delete(c.index)
    } else if (c.type === 'usage') {
      assert.ok(!seenFinish)
      seenUsage = true
    } else if (c.type === 'finish') {
      seenFinish = true
    }
  }
  assert.equal(starts.size, 0, 'every block-start must be paired with block-end')
  assert.equal(seenFinish, true, 'finish must be present and last')
  return { seenUsage }
}

test('official StreamChunk protocol: text answer emits paired blocks, usage, finish', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dbw-chunks-text-'))
  try {
    const store = createStateStore(join(dir, 'state.json'))
    const circuit = createCircuitBreaker({ filePath: join(dir, 'circuit.json'), cooldownMs: 60_000 })
    const channel = createChannel({ minIntervalMs: 0, jitterMs: 0 })
    const adapter = new DoubaoWorkAdapter({
      store, circuit, channel,
      config: { deepThink: false, defaultEffort: 'medium', estimateUsage: true },
      fetchImpl: async () => sseResponse([
        ['SSE_ACK', { ack_client_meta: { conversation_id: 'c1' } }],
        ['CHUNK_DELTA', { text: '你好' }],
        ['CHUNK_DELTA', { text: '世界' }],
        ['SSE_REPLY_END', { end_type: 1 }],
      ]),
    })
    const chunks = []
    for await (const c of adapter.stream({ account: makeAccount(), model: '0', sessionId: 's1', messages: [{ role: 'user', content: 'hi' }] })) chunks.push(c)
    assertValidChunkSequence(chunks)
    assert.equal(chunks[0].type, 'block-start')
    assert.equal(chunks[0].blockType, 'text')
    assert.equal(chunks[0].index, 0)
    assert.equal(chunks.filter((c) => c.type === 'text-delta').map((c) => c.text).join(''), '你好世界')
    const end = chunks.find((c) => c.type === 'block-end')
    assert.equal(end.block.text, '你好世界')
    assert.equal(chunks.some((c) => c.type === 'usage'), true)
    assert.equal(chunks.at(-1).type, 'finish')
    assert.equal(chunks.at(-1).reason.kind, 'stop')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('official StreamChunk protocol: tool envelope emits tool-call blocks and tool-calls finish', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dbw-chunks-tool-'))
  try {
    const store = createStateStore(join(dir, 'state.json'))
    const circuit = createCircuitBreaker({ filePath: join(dir, 'circuit.json'), cooldownMs: 60_000 })
    const channel = createChannel({ minIntervalMs: 0, jitterMs: 0 })
    const envelope = JSON.stringify({ tool_calls: [{ name: 'read_file', arguments: { path: 'a.txt' } }] })
    const adapter = new DoubaoWorkAdapter({
      store, circuit, channel,
      config: { deepThink: false, estimateUsage: true },
      fetchImpl: async () => sseResponse([
        ['SSE_ACK', { ack_client_meta: { conversation_id: 'c2' } }],
        ['CHUNK_DELTA', { text: envelope }],
        ['SSE_REPLY_END', { end_type: 1 }],
      ]),
    })
    const tools = [{ name: 'read_file', description: 'read', parameters: { type: 'object', properties: { path: { type: 'string' } } } }]
    const chunks = []
    for await (const c of adapter.stream({ account: makeAccount(), model: '0', sessionId: 's2', tools, messages: [{ role: 'user', content: 'read a.txt' }] })) chunks.push(c)
    assertValidChunkSequence(chunks)
    assert.equal(chunks.some((c) => c.blockType === 'tool-call'), true)
    const toolEnd = chunks.find((c) => c.type === 'block-end' && c.block.type === 'tool-call')
    assert.equal(toolEnd.block.name, 'read_file')
    assert.equal(chunks.at(-1).reason.kind, 'tool-calls')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('official StreamChunk protocol: error path still closes blocks and ends with finish', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dbw-chunks-err-'))
  try {
    const store = createStateStore(join(dir, 'state.json'))
    const circuit = createCircuitBreaker({ filePath: join(dir, 'circuit.json'), cooldownMs: 60_000 })
    const channel = createChannel({ minIntervalMs: 0, jitterMs: 0 })
    const enc = new TextEncoder()
    const adapter = new DoubaoWorkAdapter({
      store, circuit, channel,
      config: { deepThink: false },
      fetchImpl: async () => new Response(new ReadableStream({ start(c) {
        c.enqueue(enc.encode('event: CHUNK_DELTA\ndata: {"text":"partial"}\n\n'))
        c.enqueue(enc.encode('event: STREAM_ERROR\ndata: {"error_code":710022004,"error_msg":"rate limit"}\n\n'))
        c.close()
      } }), { status: 200, headers: { 'content-type': 'text/event-stream' } }),
    })
    const chunks = []
    for await (const c of adapter.stream({ account: makeAccount(), model: '0', sessionId: 's3', messages: [{ role: 'user', content: 'hi' }] })) chunks.push(c)
    assertValidChunkSequence(chunks)
    assert.equal(chunks.at(-1).reason.kind, 'error')
    assert.equal(chunks.at(-1).reason.failure.code, 'AUTH')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
