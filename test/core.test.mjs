import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { buildIdentityHeaders, buildIdentityQuery, createLocalSalt, deriveDeviceId, sanitizeQuery, validateIdentity } from '../lib/identity.mjs'
import { createChannel, DEFAULT_MAX_CONCURRENT } from '../lib/channel.mjs'
import { createCircuitBreaker } from '../lib/circuit.mjs'
import { fitUnderBudget, renderPrompt } from '../lib/prompt.mjs'
import { instructionsFingerprint, isContinuation, rememberSession, sessionFor, threadKeyOf } from '../lib/session.mjs'
import { mayBeEnvelope, toFailure } from '../lib/adapter.mjs'
import { isTransportDrop, UpstreamError } from '../lib/upstream.mjs'

test('identity rejects web cookie + desktop UA/referer mismatch', () => {
  const bad = {
    cookies: { uid_tt: '100000000001' },
    identity: {
      source: 'web',
      userAgent: 'Mozilla/5.0 SamanthaDoubaoWork/2.0',
      referer: 'chrome://doubao-chat/',
      query: { client_platform: 'pc_client' },
    },
  }
  const res = validateIdentity(bad)
  assert.equal(res.ok, false)
  assert.throws(() => buildIdentityHeaders(bad), /IDENTITY_MISMATCH|身份错配/)
})

test('identity derives isolated stable device IDs per account and strips one-time params', () => {
  const salt = createLocalSalt()
  const a1 = deriveDeviceId(salt, 'acct-a', 'device')
  const a2 = deriveDeviceId(salt, 'acct-a', 'device')
  const b1 = deriveDeviceId(salt, 'acct-b', 'device')
  assert.equal(a1, a2)
  assert.notEqual(a1, b1)

  const cleaned = sanitizeQuery({ aid: '497858', msToken: 'secret', a_bogus: 'xyz', web_tab_id: 'tab' })
  assert.deepEqual(cleaned, { aid: '497858' })

  const account = {
    cookies: { uid_tt: '100000000001' },
    identity: {
      source: 'web',
      userAgent: 'Mozilla/5.0 Chrome/140.0 Safari/537.36',
      referer: 'https://www.doubao.com/chat/',
      query: { aid: '497858' },
    },
  }
  const headers = buildIdentityHeaders(account)
  assert.equal(headers['User-Agent'], account.identity.userAgent)
  assert.equal('x-ttnet-bypass-decompression' in headers, false)
  const qs = buildIdentityQuery(account, salt)
  assert.match(qs, /device_id=\d{18}/)
  assert.match(qs, /web_id=\d{18}/)
})

test('channel defaults to strict single concurrency per account', async () => {
  assert.equal(DEFAULT_MAX_CONCURRENT, 1)
  const ch = createChannel({ minIntervalMs: 0, jitterMs: 0 })
  let running = 0
  let peak = 0
  const run = async () => {
    const release = await ch.acquire('chat:acct1')
    running += 1
    peak = Math.max(peak, running)
    await new Promise((r) => setTimeout(r, 20))
    running -= 1
    release()
  }
  await Promise.all([run(), run()])
  assert.equal(peak, 1)
})

test('prompt keeps the tool contract on continuation but still omits system instructions', () => {
  const tools = [{ name: 'read_file', description: 'Read a file', parameters: { type: 'object', properties: { path: { type: 'string' } } } }]
  const messages = [{ role: 'user', content: 'hello' }]
  const full = renderPrompt({ messages, system: 'Be helpful.', tools, continuation: false })
  const cont = renderPrompt({ messages, system: 'Be helpful.', tools, continuation: true })
  assert.match(full, /System instructions:/i)
  assert.match(full, /可用工具（只能调用下面列出的工具名）/)
  assert.match(full, /doubao-tool/)
  assert.match(full, /提醒：需要读写文件/)
  assert.doesNotMatch(cont, /System instructions:/i)
  assert.match(cont, /可用工具（只能调用下面列出的工具名）/)
  assert.match(cont, /提醒：需要读写文件/)
  assert.match(cont, /User: hello/)
})

test('prompt replays assistant tool calls as fences and labels tool results by name', () => {
  const tools = [{ name: 'read_file', description: 'Read a file', parameters: { type: 'object', properties: { path: { type: 'string' } } } }]
  const messages = [
    { role: 'user', content: 'read a.txt' },
    {
      role: 'assistant',
      content: [
        { type: 'reasoning', text: 'hidden reasoning should not replay' },
        { type: 'text', text: '我先读取文件。' },
        { type: 'tool-call', id: 'call_abc', name: 'read_file', arguments: '{"path":"a.txt"}' },
      ],
    },
    { role: 'tool', toolCallId: 'call_abc', content: [{ type: 'text', text: 'file body' }] },
    { role: 'user', content: '总结一下' },
  ]
  const prompt = renderPrompt({ messages, system: '', tools })
  assert.match(prompt, /Assistant: 我先读取文件。\n```doubao-tool\n\{"name":"read_file","arguments":\{"path":"a.txt"\}\}\n```/)
  assert.match(prompt, /\[tool result\] read_file: file body/)
  assert.doesNotMatch(prompt, /hidden reasoning should not replay/)
  assert.doesNotMatch(prompt, /\[tool calls\]/)
  assert.equal((prompt.match(/doubao-tool/g) || []).length >= 2, true)
})

test('prompt budget trimming keeps the final message, contract and tail reminder', () => {
  const tools = [{ name: 'read_file', description: 'Read a file', parameters: { type: 'object', properties: { path: { type: 'string' } } } }]
  const messages = [
    { role: 'user', content: 'old '.repeat(900) },
    { role: 'assistant', content: 'old answer '.repeat(900) },
    { role: 'user', content: 'latest question' },
  ]
  const fitted = fitUnderBudget({ messages, system: 'Be brief.', tools, maxBytes: 5000 })
  assert.equal(fitted.truncated, true)
  assert.ok(fitted.bytes <= 5000)
  assert.ok(fitted.messages.length >= 1)
  assert.match(fitted.prompt, /User: latest question/)
  assert.match(fitted.prompt, /可用工具（只能调用下面列出的工具名）/)
  assert.match(fitted.prompt, /提醒：需要读写文件/)
  assert.match(fitted.prompt, /更早的 \d+ 条对话因长度限制已省略/)
})

test('session uses sessionId and checks instructionsFingerprint', () => {
  const tools = [{ name: 'ping', parameters: {} }]
  const fp = instructionsFingerprint({ system: 's1', tools })
  const k1 = threadKeyOf({ sessionId: 'sess-1', messages: [{ role: 'user', content: 'hi' }] })
  const k2 = threadKeyOf({ sessionId: 'sess-2', messages: [{ role: 'user', content: 'hi' }] })
  assert.notEqual(k1, k2)
  const table = rememberSession({}, k1, { conversationId: 'conv-1', messageCount: 2, instructions: fp, accountId: 'a1' })
  const entry = sessionFor({ sessions: table }, k1)
  assert.equal(isContinuation([{ role: 'user', content: 'hi' }, { role: 'assistant', content: 'yo' }, { role: 'user', content: 'next' }], entry, fp), true)
  assert.equal(isContinuation([{ role: 'user', content: 'hi' }, { role: 'assistant', content: 'yo' }, { role: 'user', content: 'next' }], entry, 'different'), false)
})

test('circuit breaker persists 710022004 cooldown and resumes cleanly', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dbw-circuit-'))
  try {
    const cb = createCircuitBreaker({ filePath: join(dir, 'circuit.json'), cooldownMs: 60_000 })
    assert.equal((await cb.status('acct1')).open, false)
    await cb.trip('acct1', '710022004')
    const st = await cb.status('acct1')
    assert.equal(st.open, true)
    assert.equal(st.reason, '710022004')
    await cb.resume('acct1')
    assert.equal((await cb.status('acct1')).open, false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('transport drop detection and failure mapping', () => {
  assert.equal(isTransportDrop(new TypeError('terminated')), true)
  assert.equal(isTransportDrop(Object.assign(new Error('reset'), { code: 'ECONNRESET' })), true)
  const f = toFailure(new UpstreamError('stream dropped', { code: 'network_error' }))
  assert.equal(f.code, 'TRANSPORT')
  assert.equal(mayBeEnvelope('Hello'), false)
  assert.equal(mayBeEnvelope('{"tool_calls":'), true)
})
