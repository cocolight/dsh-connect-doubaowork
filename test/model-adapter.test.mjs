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

function sseResponse() {
  const enc = new TextEncoder()
  const events = [
    ['SSE_ACK', { ack_client_meta: { conversation_id: 'c-model' } }],
    ['CHUNK_DELTA', { text: 'ok' }],
    ['SSE_REPLY_END', { end_type: 1 }],
  ]
  const body = new ReadableStream({
    start(c) {
      for (const [event, data] of events) c.enqueue(enc.encode('event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n'))
      c.close()
    },
  })
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } })
}

async function makeAdapter(requests, captureBody, overrides = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dbw-model-adapter-'))
  const store = createStateStore(join(dir, 'state.json'))
  await store.update((draft) => {
    draft.models = [
      { key: 'alpha', name: 'Alpha', window: 128000, rateText: 'fast', levels: ['low', 'medium', 'high'], defaultEffort: 'high' },
      { key: 'beta', name: 'Beta', window: 0, rateText: '' },
      { key: 'gamma', name: 'Gamma', window: 64000, levels: ['xhigh', 'max'], defaultEffort: 'max' },
    ]
        draft.settings = { modelPreferences: {
          alpha: { visible: false, supportsImages: true, efforts: ['low', 'high'], defaultEffort: 'high' },
          gamma: { visible: true, supportsImages: true, efforts: ['xhigh'], defaultEffort: 'xhigh' },
          ...(overrides.preferences || {}),
        } }
    return draft
  })
  const circuit = createCircuitBreaker({ filePath: join(dir, 'circuit.json'), cooldownMs: 60_000 })
  const channel = createChannel({ minIntervalMs: 0, jitterMs: 0 })
  const adapter = new DoubaoWorkAdapter({
    store, circuit, channel,
    config: { deepThink: false, defaultEffort: 'medium', estimateUsage: false, ...(overrides.config || {}) },
    fetchImpl: async (_url, init) => {
      requests.push(JSON.parse(init.body))
      if (captureBody) captureBody(JSON.parse(init.body))
      return sseResponse()
    },
  })
  return { dir, adapter, store }
}

test('adapter advertises only visible models with per-model efforts and image declaration', async () => {
  const requests = []
  const { dir, adapter } = await makeAdapter(requests)
  try {
    const models = await adapter.listModels('doubaowork-v2')
    assert.deepEqual(models.map((m) => m.id), ['beta', 'gamma'])
    const beta = models.find((m) => m.id === 'beta')
    assert.deepEqual(beta.inputModalities, ['text'])
    assert.deepEqual(beta.reasoning.efforts.map((e) => e.id), ['low', 'medium', 'high', 'xhigh', 'max'])
    assert.equal(beta.reasoning.defaultEffort, 'medium')
    assert.equal(beta.context, undefined)

    const gamma = models.find((m) => m.id === 'gamma')
    assert.deepEqual(gamma.inputModalities, ['text', 'image'])
    assert.deepEqual(gamma.reasoning.efforts.map((e) => e.id), ['xhigh'])
    assert.equal(gamma.reasoning.defaultEffort, 'xhigh')
    assert.equal(gamma.context.contextWindow, 64000)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('adapter resolves hidden models for existing sessions and falls back to first visible model', async () => {
  const requests = []
  const { dir, adapter } = await makeAdapter(requests)
  try {
    const hidden = await adapter.resolveModel('doubaowork-v2', 'alpha')
    assert.equal(hidden.id, 'alpha')
    assert.deepEqual(hidden.inputModalities, ['text', 'image'])
    assert.deepEqual(hidden.reasoning.efforts.map((e) => e.id), ['low', 'high'])
    assert.equal(hidden.reasoning.defaultEffort, 'high')

    const fallback = await adapter.resolveModel('doubaowork-v2', 'unknown-model')
    assert.equal(fallback.id, 'beta')
    assert.equal(fallback.reasoning.defaultEffort, 'medium')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('stream sends the per-model effective effort and safely falls back for a disallowed direct request', async () => {
  const requests = []
  const { dir, adapter } = await makeAdapter(requests)
  try {
    const consume = async (options) => {
      const chunks = []
      for await (const chunk of adapter.stream({ account: makeAccount(), sessionId: 's-effort', messages: [{ role: 'user', content: 'hi' }], ...options })) chunks.push(chunk)
      assert.equal(chunks.at(-1).reason.kind, 'stop')
    }
    // beta has no override: global fallback medium -> upstream level 4.
    await consume({ model: 'beta' })
    assert.equal(requests.at(-1).option.model_config.model_item_key, 'beta')
    assert.equal(requests.at(-1).option.model_config.reasoning_effort, 4)
    assert.equal(requests.at(-1).option.need_deep_think, 0)
    assert.equal(requests.at(-1).ext.use_deep_think, '0')

    // beta explicitly selects max -> 7.
    await consume({ model: 'beta', reasoningEffort: 'max' })
    assert.equal(requests.at(-1).option.model_config.reasoning_effort, 7)

    // gamma only allows xhigh; a direct low request falls back to xhigh -> 6.
    await consume({ model: 'gamma', reasoningEffort: 'low' })
    assert.equal(requests.at(-1).option.model_config.model_item_key, 'gamma')
    assert.equal(requests.at(-1).option.model_config.reasoning_effort, 6)

    // Hidden alpha still works for existing sessions and uses its per-model allowed high -> 5.
    await consume({ model: 'alpha', reasoningEffort: 'medium' })
    assert.equal(requests.at(-1).option.model_config.model_item_key, 'alpha')
    assert.equal(requests.at(-1).option.model_config.reasoning_effort, 5)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('stream sends deepThink for the selected model while global config is only its inherited default', async () => {
  const requests = []
  const { dir, adapter } = await makeAdapter(requests, null, {
    config: { deepThink: true },
    preferences: {
      alpha: { visible: false, supportsImages: true, deepThink: true, efforts: ['low', 'high'], defaultEffort: 'high' },
      gamma: { visible: true, supportsImages: true, deepThink: false, efforts: ['xhigh'], defaultEffort: 'xhigh' },
    },
  })
  try {
    const consume = async (model) => {
      const chunks = []
      for await (const chunk of adapter.stream({ account: makeAccount(), model, sessionId: 's-deep-' + model, messages: [{ role: 'user', content: 'hi' }] })) chunks.push(chunk)
      assert.equal(chunks.at(-1).reason.kind, 'stop')
      return requests.at(-1)
    }

    // beta has no explicit value: it inherits config deepThink=true.
    let sent = await consume('beta')
    assert.equal(sent.option.model_config.model_item_key, 'beta')
    assert.equal(sent.option.need_deep_think, 10001)
    assert.equal(sent.ext.use_deep_think, '10001')

    // gamma explicitly turned it off even though the inherited default is on.
    sent = await consume('gamma')
    assert.equal(sent.option.model_config.model_item_key, 'gamma')
    assert.equal(sent.option.need_deep_think, 0)
    assert.equal(sent.ext.use_deep_think, '0')

    // alpha explicitly turned it on (also available to existing sessions while hidden).
    sent = await consume('alpha')
    assert.equal(sent.option.model_config.model_item_key, 'alpha')
    assert.equal(sent.option.need_deep_think, 10001)
    assert.equal(sent.ext.use_deep_think, '10001')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('image declaration does not pretend image bytes were transmitted', async () => {
  const requests = []
  const { dir, adapter } = await makeAdapter(requests)
  try {
    const chunks = []
    for await (const chunk of adapter.stream({
      account: makeAccount(), model: 'gamma', sessionId: 's-image',
      messages: [{ role: 'user', content: [
        { type: 'text', text: 'describe this' },
        { type: 'image', attachment: { attachmentId: 'att-1', mediaType: 'image/png', bytes: 12, width: 1, height: 1 } },
      ] }],
    })) chunks.push(chunk)
    assert.equal(chunks.at(-1).reason.kind, 'stop')
    const prompt = requests.at(-1).messages[0].content_block[0].content.text_block.text
    assert.match(prompt, /image not transmitted/i)
    assert.doesNotMatch(prompt, /\[image attached\]/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
