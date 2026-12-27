import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { buildIdentityHeaders, buildIdentityQuery, createLocalSalt, deriveDeviceId, sanitizeQuery, validateIdentity } from '../lib/identity.mjs'
import { createChannel, DEFAULT_MAX_CONCURRENT } from '../lib/channel.mjs'
import { createCircuitBreaker } from '../lib/circuit.mjs'
import { renderPrompt } from '../lib/prompt.mjs'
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

test('prompt omits BOTH system instructions AND toolContract on continuation', () => {
  const tools = [{ name: 'read_file', description: 'Read a file', parameters: { type: 'object', properties: { path: { type: 'string' } } } }]
  const messages = [{ role: 'user', content: 'hello' }]
  const full = renderPrompt({ messages, system: 'Be helpful.', tools, continuation: false })
  const cont = renderPrompt({ messages, system: 'Be helpful.', tools, continuation: true })
  assert.match(full, /System instructions:/i)
  assert.match(full, /Available tools:/i)
  assert.doesNotMatch(cont, /System instructions:/i)
  assert.doesNotMatch(cont, /Available tools:/i)
  assert.match(cont, /User: hello/)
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
