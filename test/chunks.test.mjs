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

test('fenced tool bridge streams prose first and emits a declared call after clean finish', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dbw-chunks-fence-'))
  try {
    const store = createStateStore(join(dir, 'state.json'))
    const circuit = createCircuitBreaker({ filePath: join(dir, 'circuit.json'), cooldownMs: 60_000 })
    const channel = createChannel({ minIntervalMs: 0, jitterMs: 0 })
    const F = String.fromCharCode(96, 96, 96)
    const fence = F + 'doubao-tool\n' + JSON.stringify({ name: 'read_file', arguments: { path: 'a.txt' } }) + '\n' + F
    const reply = '我先读取文件。\n' + fence + '\n读取后继续。'
    const adapter = new DoubaoWorkAdapter({
      store, circuit, channel,
      config: { deepThink: false, estimateUsage: true },
      fetchImpl: async () => sseResponse([
        ['SSE_ACK', { ack_client_meta: { conversation_id: 'c-fence' } }],
        ['CHUNK_DELTA', { text: reply.slice(0, 11) }],
        ['CHUNK_DELTA', { text: reply.slice(11, 37) }],
        ['CHUNK_DELTA', { text: reply.slice(37) }],
        ['SSE_REPLY_END', { end_type: 1 }],
      ]),
    })
    const tools = [{ name: 'read_file', description: 'read a file', parameters: { type: 'object', properties: { path: { type: 'string' } } } }]
    const chunks = []
    for await (const c of adapter.stream({ account: makeAccount(), model: '0', sessionId: 's-fence', tools, messages: [{ role: 'user', content: 'read a.txt' }] })) chunks.push(c)
    assertValidChunkSequence(chunks)
    const text = chunks.filter((c) => c.type === 'text-delta').map((c) => c.text).join('')
    assert.equal(text, '我先读取文件。\n\n读取后继续。')
    assert.equal(text.includes('doubao-tool'), false)
    const calls = chunks.filter((c) => c.type === 'block-end' && c.block.type === 'tool-call')
    assert.equal(calls.length, 1)
    assert.equal(calls[0].block.name, 'read_file')
    assert.deepEqual(JSON.parse(calls[0].block.arguments), { path: 'a.txt' })
    assert.equal(chunks.at(-1).reason.kind, 'tool-calls')
    assert.equal(adapter.lastTurn.reason, 'tool-calls')
    assert.equal(adapter.lastTurn.toolBridge.declared, 1)
    assert.equal(adapter.lastTurn.toolBridge.calls, 1)
    assert.equal(adapter.lastTurn.toolBridge.rejected, 0)
    assert.equal(chunks.some((c) => c.type === 'usage'), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('meta-tool preset adapts a direct read fence to run_code and reports adapted stats', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dbw-chunks-ptc-read-'))
  try {
    const store = createStateStore(join(dir, 'state.json'))
    const circuit = createCircuitBreaker({ filePath: join(dir, 'circuit.json'), cooldownMs: 60_000 })
    const channel = createChannel({ minIntervalMs: 0, jitterMs: 0 })
    const F = String.fromCharCode(96, 96, 96)
    const reply = '我先通过元工具读取。\n' + F + 'doubao-tool\n' + JSON.stringify({ name: 'read', arguments: { file_path: 'README.md' } }) + '\n' + F
    const adapter = new DoubaoWorkAdapter({
      store, circuit, channel,
      config: { deepThink: false, estimateUsage: true },
      fetchImpl: async () => sseResponse([
        ['SSE_ACK', { ack_client_meta: { conversation_id: 'c-ptc-read' } }],
        ['CHUNK_DELTA', { text: reply.slice(0, 15) }],
        ['CHUNK_DELTA', { text: reply.slice(15) }],
        ['SSE_REPLY_END', { end_type: 1 }],
      ]),
    })
    const tools = [
      { name: 'cua_run_code', description: 'Run desktop code', parameters: { type: 'object', properties: { code: { type: 'string' }, description: { type: 'string' } }, required: ['code', 'description'] } },
      { name: 'run_code', description: 'Execute TypeScript against SDK tools', parameters: { type: 'object', properties: { code: { type: 'string' }, description: { type: 'string' } }, required: ['code', 'description'] } },
      { name: 'skill', description: 'Load a skill', parameters: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] } },
    ]
    const chunks = []
    for await (const c of adapter.stream({ account: makeAccount(), model: '0', sessionId: 's-ptc-read', tools, messages: [{ role: 'user', content: '读取 README.md' }] })) chunks.push(c)
    assertValidChunkSequence(chunks)
    assert.equal(chunks.filter((c) => c.type === 'text-delta').map((c) => c.text).join(''), '我先通过元工具读取。\n')
    const calls = chunks.filter((c) => c.type === 'block-end' && c.block.type === 'tool-call')
    assert.equal(calls.length, 1)
    assert.equal(calls[0].block.name, 'run_code')
    const args = JSON.parse(calls[0].block.arguments)
    assert.equal(args.description, 'Read file via SDK compatibility bridge')
    assert.equal(args.code, 'inspect(await tools.read({"file_path":"README.md"}));')
    assert.equal(chunks.at(-1).reason.kind, 'tool-calls')
    assert.equal(adapter.lastTurn.reason, 'tool-calls')
    assert.equal(adapter.lastTurn.toolBridge.declared, 3)
    assert.equal(adapter.lastTurn.toolBridge.calls, 1)
    assert.equal(adapter.lastTurn.toolBridge.adapted, 1)
    assert.equal(adapter.lastTurn.toolBridge.rejected, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('fenced tool bridge dedupes calls within one reply and keeps block order valid', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dbw-chunks-multi-'))
  try {
    const store = createStateStore(join(dir, 'state.json'))
    const circuit = createCircuitBreaker({ filePath: join(dir, 'circuit.json'), cooldownMs: 60_000 })
    const channel = createChannel({ minIntervalMs: 0, jitterMs: 0 })
    const F = String.fromCharCode(96, 96, 96)
    const call = (path) => F + 'doubao-tool\n' + JSON.stringify({ name: 'read_file', arguments: { path } }) + '\n' + F
    const reply = call('a.txt') + '\n中间说明\n' + call('a.txt') + '\n' + call('b.txt')
    const adapter = new DoubaoWorkAdapter({
      store, circuit, channel,
      config: { deepThink: false, estimateUsage: true },
      fetchImpl: async () => sseResponse([
        ['CHUNK_DELTA', { text: reply.slice(0, 25) }],
        ['CHUNK_DELTA', { text: reply.slice(25) }],
        ['SSE_REPLY_END', { end_type: 1 }],
      ]),
    })
    const tools = [{ name: 'read_file', description: 'read a file', parameters: { type: 'object', properties: { path: { type: 'string' } } } }]
    const chunks = []
    for await (const c of adapter.stream({ account: makeAccount(), model: '0', sessionId: 's-multi', tools, messages: [{ role: 'user', content: 'read' }] })) chunks.push(c)
    assertValidChunkSequence(chunks)
    const calls = chunks.filter((c) => c.type === 'block-end' && c.block.type === 'tool-call')
    assert.deepEqual(calls.map((c) => JSON.parse(c.block.arguments).path), ['a.txt', 'b.txt'])
    assert.equal(chunks.filter((c) => c.type === 'text-delta').map((c) => c.text).join(''), '\n中间说明\n\n')
    assert.equal(chunks.at(-1).reason.kind, 'tool-calls')
    assert.equal(adapter.lastTurn.toolBridge.calls, 2)
    assert.equal(adapter.lastTurn.toolBridge.deduped, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('fenced tool bridge rejects malformed tagged calls and falls back to text finish', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dbw-chunks-bad-'))
  try {
    const store = createStateStore(join(dir, 'state.json'))
    const circuit = createCircuitBreaker({ filePath: join(dir, 'circuit.json'), cooldownMs: 60_000 })
    const channel = createChannel({ minIntervalMs: 0, jitterMs: 0 })
    const F = String.fromCharCode(96, 96, 96)
    const reply = '说明\n' + F + 'doubao-tool\n{"name":"read_file","arguments":\n' + F
    const adapter = new DoubaoWorkAdapter({
      store, circuit, channel,
      config: { deepThink: false, estimateUsage: true },
      fetchImpl: async () => sseResponse([
        ['CHUNK_DELTA', { text: reply }],
        ['SSE_REPLY_END', { end_type: 1 }],
      ]),
    })
    const tools = [{ name: 'read_file', description: 'read a file', parameters: { type: 'object', properties: { path: { type: 'string' } } } }]
    const chunks = []
    for await (const c of adapter.stream({ account: makeAccount(), model: '0', sessionId: 's-bad', tools, messages: [{ role: 'user', content: 'read' }] })) chunks.push(c)
    assertValidChunkSequence(chunks)
    assert.equal(chunks.some((c) => c.blockType === 'tool-call' || c.block?.type === 'tool-call'), false)
    const text = chunks.filter((c) => c.type === 'text-delta').map((c) => c.text).join('')
    assert.match(text, /工具调用未执行/)
    assert.equal(text.includes('"arguments"'), false)
    assert.equal(chunks.at(-1).reason.kind, 'stop')
    assert.equal(adapter.lastTurn.toolBridge.calls, 0)
    assert.equal(adapter.lastTurn.toolBridge.rejected, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('truncated stream never emits a fully written but unconfirmed tool call', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dbw-chunks-trunc-'))
  try {
    const store = createStateStore(join(dir, 'state.json'))
    const circuit = createCircuitBreaker({ filePath: join(dir, 'circuit.json'), cooldownMs: 60_000 })
    const channel = createChannel({ minIntervalMs: 0, jitterMs: 0 })
    const F = String.fromCharCode(96, 96, 96)
    const reply = F + 'doubao-tool\n' + JSON.stringify({ name: 'read_file', arguments: { path: 'a.txt' } }) + '\n' + F
    const enc = new TextEncoder()
    const adapter = new DoubaoWorkAdapter({
      store, circuit, channel,
      config: { deepThink: false, estimateUsage: true },
      fetchImpl: async () => new Response(new ReadableStream({ start(c) {
        c.enqueue(enc.encode('event: CHUNK_DELTA\ndata: ' + JSON.stringify({ text: reply }) + '\n\n'))
        c.close()
      } }), { status: 200, headers: { 'content-type': 'text/event-stream' } }),
    })
    const tools = [{ name: 'read_file', description: 'read a file', parameters: { type: 'object', properties: { path: { type: 'string' } } } }]
    const chunks = []
    for await (const c of adapter.stream({ account: makeAccount(), model: '0', sessionId: 's-trunc', tools, messages: [{ role: 'user', content: 'read' }] })) chunks.push(c)
    assertValidChunkSequence(chunks)
    assert.equal(chunks.some((c) => c.blockType === 'tool-call' || c.block?.type === 'tool-call'), false)
    assert.equal(chunks.at(-1).type, 'finish')
    assert.equal(chunks.at(-1).reason.kind, 'error')
    assert.equal(chunks.at(-1).reason.failure.code, 'MALFORMED_RESPONSE')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

function storeWithFailingMemoryWrite(store) {
  return {
    ...store,
    update: async () => { throw Object.assign(new Error('EPERM: simulated state rename failure'), { code: 'EPERM', syscall: 'rename' }) },
  }
}

test('session persistence EPERM after a completed tool turn still delivers the tool call and finish', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dbw-chunks-persist-tool-'))
  try {
    const store = createStateStore(join(dir, 'state.json'))
    const flaky = storeWithFailingMemoryWrite(store)
    const circuit = createCircuitBreaker({ filePath: join(dir, 'circuit.json'), cooldownMs: 60_000 })
    const channel = createChannel({ minIntervalMs: 0, jitterMs: 0 })
    const F = String.fromCharCode(96, 96, 96)
    const reply = F + 'doubao-tool\n' + JSON.stringify({ name: 'read_file', arguments: { path: 'README.md' } }) + '\n' + F
    const adapter = new DoubaoWorkAdapter({
      store: flaky, circuit, channel,
      config: { deepThink: false, estimateUsage: true },
      fetchImpl: async () => sseResponse([
        ['SSE_ACK', { ack_client_meta: { conversation_id: 'c-persist-tool' } }],
        ['CHUNK_DELTA', { text: reply }],
        ['SSE_REPLY_END', { end_type: 1 }],
      ]),
    })
    const tools = [{ name: 'read_file', description: 'read a file', parameters: { type: 'object', properties: { path: { type: 'string' } } } }]
    const chunks = []
    for await (const c of adapter.stream({ account: makeAccount(), model: '0', sessionId: 's-persist-tool', tools, messages: [{ role: 'user', content: 'read README.md' }] })) chunks.push(c)
    assertValidChunkSequence(chunks)
    const calls = chunks.filter((c) => c.type === 'block-end' && c.block.type === 'tool-call')
    assert.equal(calls.length, 1)
    assert.equal(calls[0].block.name, 'read_file')
    assert.deepEqual(JSON.parse(calls[0].block.arguments), { path: 'README.md' })
    assert.equal(chunks.at(-1).type, 'finish')
    assert.equal(chunks.at(-1).reason.kind, 'tool-calls')
    assert.equal(chunks.some((c) => c.type === 'finish' && c.reason.kind === 'error'), false)
    assert.equal(adapter.lastTurn.reason, 'tool-calls')
    assert.equal(adapter.lastTurn.sessionPersistence, 'failed')
    assert.equal(adapter.lastTurn.toolBridge.calls, 1)
    assert.equal(adapter.lastTurn.toolBridge.rejected, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('session persistence EPERM after a completed text turn still finishes normally with a diagnostic marker', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dbw-chunks-persist-text-'))
  try {
    const store = createStateStore(join(dir, 'state.json'))
    const flaky = storeWithFailingMemoryWrite(store)
    const circuit = createCircuitBreaker({ filePath: join(dir, 'circuit.json'), cooldownMs: 60_000 })
    const channel = createChannel({ minIntervalMs: 0, jitterMs: 0 })
    const adapter = new DoubaoWorkAdapter({
      store: flaky, circuit, channel,
      config: { deepThink: false, estimateUsage: true },
      fetchImpl: async () => sseResponse([
        ['SSE_ACK', { ack_client_meta: { conversation_id: 'c-persist-text' } }],
        ['CHUNK_DELTA', { text: '你好，世界' }],
        ['SSE_REPLY_END', { end_type: 1 }],
      ]),
    })
    const chunks = []
    for await (const c of adapter.stream({ account: makeAccount(), model: '0', sessionId: 's-persist-text', messages: [{ role: 'user', content: 'hi' }] })) chunks.push(c)
    assertValidChunkSequence(chunks)
    assert.equal(chunks.filter((c) => c.type === 'text-delta').map((c) => c.text).join(''), '你好，世界')
    assert.equal(chunks.some((c) => c.type === 'usage'), true)
    assert.equal(chunks.at(-1).reason.kind, 'stop')
    assert.equal(adapter.lastTurn.reason, 'stop')
    assert.equal(adapter.lastTurn.sessionPersistence, 'failed')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('task-mode fallback emits mapped DSH tool call after path one produced no tool call', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dbw-chunks-p2-ok-'))
  try {
    const store = createStateStore(join(dir, 'state.json'))
    const circuit = createCircuitBreaker({ filePath: join(dir, 'circuit.json'), cooldownMs: 60_000 })
    const channel = createChannel({ minIntervalMs: 0, jitterMs: 0 })
    const tools = [{ name: 'read_file', description: 'read', parameters: { type: 'object', properties: { path: { type: 'string' } } } }]
    let fallbackCalls = 0
    class FallbackAdapter extends DoubaoWorkAdapter {
      async runTaskFallback() {
        fallbackCalls += 1
        return { used: true, status: 'tool-calls', reason: 'DSH_TOOL_HANDOFF', commands: 1, mapped: 1,
          calls: [{ name: 'read_file', arguments: JSON.stringify({ path: 'README.md' }) }] }
      }
    }
    const adapter = new FallbackAdapter({
      store, circuit, channel,
      config: { deepThink: false, estimateUsage: true, taskModeFallback: true },
      fetchImpl: async () => sseResponse([
        ['SSE_ACK', { ack_client_meta: { conversation_id: 'c-p2' } }],
        ['CHUNK_DELTA', { text: '这次只回答文字，没有调用工具。' }],
        ['SSE_REPLY_END', { end_type: 1 }],
      ]),
    })
    const chunks = []
    for await (const c of adapter.stream({ account: makeAccount(), model: '0', sessionId: 's-p2-ok', tools, messages: [{ role: 'user', content: 'read README.md' }] })) chunks.push(c)
    assertValidChunkSequence(chunks)
    assert.equal(fallbackCalls, 1)
    const calls = chunks.filter((c) => c.type === 'block-end' && c.block?.type === 'tool-call')
    assert.equal(calls.length, 1)
    assert.equal(calls[0].block.name, 'read_file')
    assert.deepEqual(JSON.parse(calls[0].block.arguments), { path: 'README.md' })
    assert.equal(chunks.filter((c) => c.type === 'text-delta').length, 0, 'path one prose must not leak before the fallback tool call')
    assert.equal(chunks.at(-1).reason.kind, 'tool-calls')
    assert.equal(adapter.lastTurn.taskFallback.status, 'tool-calls')
    assert.equal(adapter.lastTurn.taskFallback.reason, 'DSH_TOOL_HANDOFF')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('task-mode fallback stays off by default and is skipped when path one already emits a tool call', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dbw-chunks-p2-off-'))
  try {
    const store = createStateStore(join(dir, 'state.json'))
    const circuit = createCircuitBreaker({ filePath: join(dir, 'circuit.json'), cooldownMs: 60_000 })
    const channel = createChannel({ minIntervalMs: 0, jitterMs: 0 })
    const tools = [{ name: 'read_file', description: 'read', parameters: { type: 'object', properties: { path: { type: 'string' } } } }]
    const F = String.fromCharCode(96, 96, 96)
    const reply = F + 'doubao-tool\n' + JSON.stringify({ name: 'read_file', arguments: { path: 'README.md' } }) + '\n' + F
    let fallbackCalls = 0
    class FallbackAdapter extends DoubaoWorkAdapter {
      async runTaskFallback() { fallbackCalls += 1; return { used: true, status: 'no-calls' } }
    }
    const adapter = new FallbackAdapter({
      store, circuit, channel,
      config: { deepThink: false, estimateUsage: true, taskModeFallback: true },
      fetchImpl: async () => sseResponse([
        ['SSE_ACK', { ack_client_meta: { conversation_id: 'c-p2-off' } }],
        ['CHUNK_DELTA', { text: reply }],
        ['SSE_REPLY_END', { end_type: 1 }],
      ]),
    })
    const chunks = []
    for await (const c of adapter.stream({ account: makeAccount(), model: '0', sessionId: 's-p2-off', tools, messages: [{ role: 'user', content: 'read' }] })) chunks.push(c)
    assertValidChunkSequence(chunks)
    assert.equal(fallbackCalls, 0)
    assert.equal(chunks.some((c) => c.type === 'block-end' && c.block?.type === 'tool-call'), true)
    assert.equal(adapter.lastTurn.taskFallback, undefined)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('task-mode fallback failure still delivers path one text and stop with a diagnostic marker', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dbw-chunks-p2-fail-'))
  try {
    const store = createStateStore(join(dir, 'state.json'))
    const circuit = createCircuitBreaker({ filePath: join(dir, 'circuit.json'), cooldownMs: 60_000 })
    const channel = createChannel({ minIntervalMs: 0, jitterMs: 0 })
    const tools = [{ name: 'read_file', description: 'read', parameters: { type: 'object', properties: { path: { type: 'string' } } } }]
    class FallbackAdapter extends DoubaoWorkAdapter {
      async runTaskFallback() { return { used: true, status: 'failed', reason: 'ACK_710010702', commands: 0, mapped: 0 } }
    }
    const adapter = new FallbackAdapter({
      store, circuit, channel,
      config: { deepThink: false, estimateUsage: true, taskModeFallback: true },
      fetchImpl: async () => sseResponse([
        ['SSE_ACK', { ack_client_meta: { conversation_id: 'c-p2-fail' } }],
        ['CHUNK_DELTA', { text: '路径一纯文字回答' }],
        ['SSE_REPLY_END', { end_type: 1 }],
      ]),
    })
    const chunks = []
    for await (const c of adapter.stream({ account: makeAccount(), model: '0', sessionId: 's-p2-fail', tools, messages: [{ role: 'user', content: 'hi' }] })) chunks.push(c)
    assertValidChunkSequence(chunks)
    assert.equal(chunks.filter((c) => c.type === 'text-delta').map((c) => c.text).join(''), '路径一纯文字回答')
    assert.equal(chunks.at(-1).reason.kind, 'stop')
    assert.equal(adapter.lastTurn.taskFallback.status, 'failed')
    assert.equal(adapter.lastTurn.taskFallback.reason, 'ACK_710010702')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('upstream risk error never triggers task-mode fallback', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dbw-chunks-p2-risk-'))
  try {
    const store = createStateStore(join(dir, 'state.json'))
    const circuit = createCircuitBreaker({ filePath: join(dir, 'circuit.json'), cooldownMs: 60_000 })
    const channel = createChannel({ minIntervalMs: 0, jitterMs: 0 })
    const tools = [{ name: 'read_file', description: 'read', parameters: { type: 'object', properties: { path: { type: 'string' } } } }]
    let fallbackCalls = 0
    class FallbackAdapter extends DoubaoWorkAdapter {
      async runTaskFallback() { fallbackCalls += 1; return { used: true, status: 'no-calls' } }
    }
    const adapter = new FallbackAdapter({
      store, circuit, channel,
      config: { deepThink: false, estimateUsage: true, taskModeFallback: true },
      fetchImpl: async () => sseResponse([['STREAM_ERROR', { error_code: 710022004, error_msg: 'rate limit' }]]),
    })
    const chunks = []
    for await (const c of adapter.stream({ account: makeAccount(), model: '0', sessionId: 's-p2-risk', tools, messages: [{ role: 'user', content: 'hi' }] })) chunks.push(c)
    assertValidChunkSequence(chunks)
    assert.equal(fallbackCalls, 0)
    assert.equal(chunks.at(-1).reason.kind, 'error')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
