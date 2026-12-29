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
import { accountIdOf } from '../lib/identity.mjs'

function acc(uid) {
  return {
    cookies: { uid_tt: uid },
    identity: { source: 'web', userAgent: 'Mozilla/5.0 Chrome/140.0', referer: 'https://www.doubao.com/chat/', query: { aid: '497858' } },
  }
}

test('e2e smoke: tool turns resend full transcript, contract and tool results', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dbw-e2e-'))
  try {
    const store = createStateStore(join(dir, 'state.json'))
    const circuit = createCircuitBreaker({ filePath: join(dir, 'circuit.json'), cooldownMs: 60_000 })
    const channel = createChannel({ minIntervalMs: 0, jitterMs: 0 })
    const bodies = []
    const respond = () => {
      const enc = new TextEncoder()
      const body = new ReadableStream({ start(c) {
        c.enqueue(enc.encode('event: SSE_ACK\ndata: {"ack_client_meta":{"conversation_id":"conv-e2e"}}\n\n'))
        c.enqueue(enc.encode('event: CHUNK_DELTA\ndata: {"text":"你好"}\n\n'))
        c.enqueue(enc.encode('event: SSE_REPLY_END\ndata: {"end_type":1}\n\n'))
        c.close()
      } })
      return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } })
    }
    const adapter = new DoubaoWorkAdapter({
      store, circuit, channel,
      config: { deepThink: false, defaultEffort: 'medium' },
      fetchImpl: async (_url, init) => { bodies.push(JSON.parse(init.body)); return respond() },
    })
    const account = acc('100000000001')
    const tools = [{ name: 'read_file', description: 'read a file', parameters: { type: 'object', properties: { path: { type: 'string' } } } }]
    // Turn 1: fresh conversation includes the fenced tool contract and reminder.
    const t1 = []
    for await (const c of adapter.stream({ account, model: 'work-auto', sessionId: 's1', system: 'Be brief', tools, messages: [{ role: 'user', content: 'hi' }] })) t1.push(c)
    assert.equal(t1.at(-1).reason.kind, 'stop')
    const prompt1 = bodies[0].messages[0].content_block[0].content.text_block.text
    assert.match(prompt1, /可用工具（只能调用下面列出的工具名）/)
    assert.match(prompt1, /doubao-tool/)
    assert.match(prompt1, /提醒：需要读写文件/)
    assert.equal(bodies[0].option.need_create_conversation, true)

    // Turn 2 with tools: never reuse the server-side delta; send everything and
    // replay the previous call/result in the same protocol the model is asked to emit.
    const t2 = []
    const messages2 = [
      { role: 'user', content: 'read a file' },
      {
        role: 'assistant',
        content: [
          { type: 'text', text: '我先读。' },
          { type: 'tool-call', id: 'call_1', name: 'read_file', arguments: '{"path":"README.md"}' },
        ],
      },
      { role: 'tool', toolCallId: 'call_1', content: [{ type: 'text', text: 'hello from file' }] },
    ]
    for await (const c of adapter.stream({ account, model: 'work-auto', sessionId: 's1', system: 'Be brief', tools, messages: messages2 })) t2.push(c)
    assert.equal(t2.at(-1).reason.kind, 'stop')
    const req2 = bodies[1]
    assert.equal(req2.option.need_create_conversation, true)
    assert.equal(req2.client_meta.conversation_id, '')
    const prompt2 = req2.messages[0].content_block[0].content.text_block.text
    assert.match(prompt2, /System instructions:/)
    assert.match(prompt2, /可用工具（只能调用下面列出的工具名）/)
    assert.match(prompt2, /User: read a file/)
    assert.match(prompt2, /Assistant: 我先读。\n```doubao-tool\n\{"name":"read_file","arguments":\{"path":"README.md"\}\}\n```/)
    assert.match(prompt2, /\[tool result\] read_file: hello from file/)
    assert.match(prompt2, /提醒：需要读写文件/)
    assert.equal(adapter.lastTurn.toolBridge.calls, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('e2e smoke: plain chat still uses incremental continuation without tools', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dbw-e2e-plain-'))
  try {
    const store = createStateStore(join(dir, 'state.json'))
    const circuit = createCircuitBreaker({ filePath: join(dir, 'circuit.json'), cooldownMs: 60_000 })
    const channel = createChannel({ minIntervalMs: 0, jitterMs: 0 })
    const bodies = []
    const adapter = new DoubaoWorkAdapter({
      store, circuit, channel,
      config: { deepThink: false, defaultEffort: 'medium' },
      fetchImpl: async (_url, init) => {
        bodies.push(JSON.parse(init.body))
        const enc = new TextEncoder()
        const body = new ReadableStream({ start(c) {
          c.enqueue(enc.encode('event: SSE_ACK\ndata: {"ack_client_meta":{"conversation_id":"conv-plain"}}\n\n'))
          c.enqueue(enc.encode('event: CHUNK_DELTA\ndata: {"text":"你好"}\n\n'))
          c.enqueue(enc.encode('event: SSE_REPLY_END\ndata: {"end_type":1}\n\n'))
          c.close()
        } })
        return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } })
      },
    })
    const account = acc('100000000001')
    for await (const _c of adapter.stream({ account, model: 'work-auto', sessionId: 's-plain', system: 'Be brief', messages: [{ role: 'user', content: 'hi' }] })) { /* drain */ }
    const prompt1 = bodies[0].messages[0].content_block[0].content.text_block.text
    assert.match(prompt1, /System instructions:/)
    assert.match(prompt1, /User: hi/)
    assert.equal(bodies[0].option.need_create_conversation, true)

    for await (const _c of adapter.stream({ account, model: 'work-auto', sessionId: 's-plain', system: 'Be brief', messages: [{ role: 'user', content: 'hi' }, { role: 'assistant', content: '你好' }, { role: 'user', content: 'next' }] })) { /* drain */ }
    const req2 = bodies[1]
    assert.equal(req2.option.need_create_conversation, false)
    assert.equal(req2.client_meta.conversation_id, 'conv-plain')
    assert.equal(adapter.lastTurn.continuation, true)
    const prompt2 = req2.messages[0].content_block[0].content.text_block.text
    assert.doesNotMatch(prompt2, /System instructions:/)
    assert.match(prompt2, /User: next/)
    assert.doesNotMatch(prompt2, /User: hi/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('e2e smoke: 710022004 ends the turn on the flagged account, trips its circuit and never borrows the healthy member', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dbw-e2e-pool-'))
  try {
    const store = createStateStore(join(dir, 'state.json'))
    const circuit = createCircuitBreaker({ filePath: join(dir, 'circuit.json'), cooldownMs: 60_000 })
    const channel = createChannel({ minIntervalMs: 0, jitterMs: 0 })
    const accountA = acc('100000000001')
    const accountB = acc('100000000002')
    await store.update((d) => { d.accounts = [accountA, accountB]; d.pool = { enabled: true, members: [accountIdOf(accountA), accountIdOf(accountB)] }; return d })
    const calls = []
    const adapter = new DoubaoWorkAdapter({
      store, circuit, channel,
      config: { preferRelay: false },
      fetchImpl: async (url) => {
        calls.push(url)
        const enc = new TextEncoder()
        if (calls.length === 1) {
          return new Response(new ReadableStream({ start(c) { c.enqueue(enc.encode('event: STREAM_ERROR\ndata: {"error_code":710022004,"error_msg":"rate limit"}\n\n')); c.close() } }), { status: 200, headers: { 'content-type': 'text/event-stream' } })
        }
        return new Response(new ReadableStream({ start(c) { c.enqueue(enc.encode('event: SSE_ACK\ndata: {"ack_client_meta":{"conversation_id":"c2"}}\n\n')); c.enqueue(enc.encode('event: CHUNK_DELTA\ndata: {"text":"from-B"}\n\n')); c.enqueue(enc.encode('event: SSE_REPLY_END\ndata: {"end_type":1}\n\n')); c.close() } }), { status: 200, headers: { 'content-type': 'text/event-stream' } })
      },
    })
    // Note: single-account state.account is null -> candidateAccounts uses state.accounts ordered [A, B].
    const out = []
    for await (const chunk of adapter.stream({ model: 'work-auto', sessionId: 's-pool', messages: [{ role: 'user', content: 'hi' }] })) out.push(chunk)
    assert.equal(calls.length, 1, 'no immediate retry, relay fallback or other-account failover after a risk response')
    assert.equal(out.some((c) => c.type === 'text-delta' && c.text === 'from-B'), false)
    assert.equal(out.at(-1).type, 'finish')
    assert.equal(out.at(-1).reason.kind, 'error')
    assert.equal(out.at(-1).reason.failure.code, 'AUTH')
    assert.equal(adapter.lastTurn.account, accountIdOf(accountA).slice(0, 8))
    assert.equal((await circuit.status(accountIdOf(accountA))).open, true)
    assert.equal((await circuit.status(accountIdOf(accountB))).open, false)
    const traffic = adapter.trafficSnapshot()
    assert.deepEqual(traffic.map((row) => [row.account, row.transport, row.attempts, row.risks]), [[accountIdOf(accountA), 'direct', 1, 1]], 'only the actually attempted path is counted')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
