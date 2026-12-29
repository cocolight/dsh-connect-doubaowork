import test from 'node:test'
import assert from 'node:assert/strict'

import {
  createToolBridgeStream,
  parseLegacyToolEnvelope,
  renderToolContract,
  renderToolReminder,
  MAX_CALLS_PER_REPLY,
  TOOL_FENCE_LANGUAGE,
} from '../lib/tool-bridge.mjs'

const F = String.fromCharCode(96, 96, 96)
const fence = (tag, body) => F + tag + '\n' + body + '\n' + F

const tools = [
  {
    name: 'read_file',
    description: 'Read a file from the workspace.\nSecond line is not needed in the contract.',
    parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
  },
  {
    name: 'write_file',
    description: 'Write a file',
    parameters: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] },
  },
]

function run(text, declared = tools) {
  const bridge = createToolBridgeStream(declared)
  const events = [...bridge.push(text), ...bridge.finish()]
  return { events, stats: bridge.stats() }
}

function merged(events) {
  const out = []
  for (const event of events) {
    if (event.type === 'text' && !event.text) continue
    const last = out.at(-1)
    if (event.type === 'text' && last?.type === 'text') last.text += event.text
    else if (event.type === 'text') out.push({ type: 'text', text: event.text })
    else out.push(event)
  }
  return out
}

test('contract carries hard executor rules, required fields, schema and tail reminder', () => {
  const contract = renderToolContract(tools)
  assert.match(contract, /read_file/)
  assert.match(contract, /必填：path/)
  assert.match(contract, /"type":"object"/)
  assert.match(contract, /必须实际输出工具调用/)
  assert.match(contract, /只有真的收到结果才能说那步已完成/)
  assert.match(contract, new RegExp(TOOL_FENCE_LANGUAGE))
  assert.doesNotMatch(contract, /Second line is not needed/)
  assert.match(renderToolReminder(tools), /doubao-tool/)
  assert.equal(renderToolReminder([]), '')
})

test('progress prose before and after a doubao-tool fence streams in order', () => {
  const body = JSON.stringify({ name: 'read_file', arguments: { path: 'a.txt' } })
  const { events, stats } = run('我先读取文件。\n' + fence('doubao-tool', body) + '\n稍等结果。')
  assert.deepEqual(merged(events), [
    { type: 'text', text: '我先读取文件。\n' },
    { type: 'tool-call', name: 'read_file', arguments: '{"path":"a.txt"}' },
    { type: 'text', text: '\n稍等结果。' },
  ])
  assert.equal(stats.calls, 1)
  assert.equal(stats.rejected, 0)
})

test('accepts bare json fences, same-line markers and string arguments', () => {
  const plain = fence('json', JSON.stringify({ name: 'read_file', arguments: JSON.stringify({ path: 'b.txt' }) }))
  const sameLine = F + 'doubao-tool {"name":"read_file","arguments":{"path":"c.txt"}}' + F
  const { events, stats } = run(plain + '\n' + sameLine)
  const calls = events.filter((event) => event.type === 'tool-call')
  assert.deepEqual(calls, [
    { type: 'tool-call', name: 'read_file', arguments: '{"path":"b.txt"}' },
    { type: 'tool-call', name: 'read_file', arguments: '{"path":"c.txt"}' },
  ])
  assert.equal(stats.calls, 2)
  assert.equal(events.some((event) => event.type === 'text' && event.text.includes('doubao-tool')), false)
})

test('legacy raw and fenced tool_calls envelopes remain executable', () => {
  const legacy = JSON.stringify({ tool_calls: [{ name: 'read_file', arguments: { path: 'a.txt' } }] })
  const raw = run(legacy)
  assert.deepEqual(raw.events, [{ type: 'tool-call', name: 'read_file', arguments: '{"path":"a.txt"}' }])
  assert.equal(raw.stats.legacy, true)
  const fenced = run(fence('json', legacy))
  assert.deepEqual(fenced.events, [{ type: 'tool-call', name: 'read_file', arguments: '{"path":"a.txt"}' }])
  assert.deepEqual(parseLegacyToolEnvelope(legacy, tools), { calls: [{ name: 'read_file', arguments: '{"path":"a.txt"}' }] })
  assert.equal(parseLegacyToolEnvelope('not json', tools), undefined)
})

test('malformed or undeclared tagged calls are rejected without leaking raw JSON', () => {
  const badJson = run(fence('doubao-tool', '{"name":"read_file","arguments":'))
  assert.equal(badJson.events.some((event) => event.type === 'tool-call'), false)
  assert.match(badJson.events.map((e) => e.text || '').join(''), /工具调用未执行/)
  assert.equal(badJson.events.map((e) => e.text || '').join('').includes('"arguments"'), false)
  assert.equal(badJson.stats.rejected, 1)

  const unknown = run(fence('doubao-tool', JSON.stringify({ name: 'delete_everything', arguments: {} })))
  assert.equal(unknown.events.some((event) => event.type === 'tool-call'), false)
  assert.match(unknown.events[0].text, /未在本次请求中声明/)
  assert.equal(unknown.stats.rejected, 1)

  const badArgs = run(fence('doubao-tool', JSON.stringify({ name: 'read_file', arguments: ['a.txt'] })))
  assert.equal(badArgs.events.some((event) => event.type === 'tool-call'), false)
  assert.equal(badArgs.stats.rejected, 1)
})

test('ordinary code fences stay visible prose', () => {
  const js = fence('js', 'const value = 1')
  const data = fence('json', JSON.stringify({ answer: 42 }))
  const unrelatedLegacy = fence('json', JSON.stringify({ tool_calls: [{ name: 'delete_everything', arguments: {} }] }))
  const text = '说明：\n' + js + '\n' + data + '\n' + unrelatedLegacy
  const { events, stats } = run(text)
  assert.equal(events.some((event) => event.type === 'tool-call'), false)
  assert.equal(events.map((event) => event.text).join(''), text)
  assert.equal(stats.rejected, 0)
})

test('duplicate calls are dropped and distinct calls are capped per reply', () => {
  const call = (path) => fence('doubao-tool', JSON.stringify({ name: 'read_file', arguments: { path } }))
  const dup = run(call('a.txt') + '\n' + call('a.txt'))
  assert.equal(dup.events.filter((event) => event.type === 'tool-call').length, 1)
  assert.equal(dup.stats.deduped, 1)

  const many = Array.from({ length: MAX_CALLS_PER_REPLY + 3 }, (_, i) => call('f' + i + '.txt')).join('\n')
  const capped = run(many)
  assert.equal(capped.events.filter((event) => event.type === 'tool-call').length, MAX_CALLS_PER_REPLY)
  assert.equal(capped.stats.overflow, 3)
  assert.match(capped.events.filter((event) => event.type === 'text').map((event) => event.text).join(''), /最多允许 8/)
})

test('loose JSON tolerates raw newlines inside string values', () => {
  const body = '{"name":"write_file","arguments":{"path":"a.txt","content":"line1\nline2"}}'
  const { events } = run(fence('doubao-tool', body))
  const call = events.find((event) => event.type === 'tool-call')
  assert.ok(call)
  assert.deepEqual(JSON.parse(call.arguments), { path: 'a.txt', content: 'line1\nline2' })
})

test('unclosed fences flush as prose and never execute', () => {
  const bridge = createToolBridgeStream(tools)
  const first = bridge.push('前文\n' + F + 'doubao-tool\n{"name":"read_file","arguments":{"path":"a.txt"}}')
  assert.equal(first.some((event) => event.type === 'tool-call'), false)
  assert.equal(first.map((event) => event.text).join(''), '前文\n')
  const tail = bridge.finish()
  assert.equal(tail.some((event) => event.type === 'tool-call'), false)
  assert.match(tail.map((event) => event.text).join(''), /doubao-tool/)
  assert.equal(bridge.stats().calls, 0)
})

test('streaming across arbitrary chunk boundaries matches whole-reply parsing', () => {
  const body1 = JSON.stringify({ name: 'read_file', arguments: { path: 'a.txt' } })
  const body2 = JSON.stringify({ name: 'write_file', arguments: { path: 'b.txt', content: 'x\ny' } })
  const text = '先读：\n' + fence('doubao-tool', body1) + '\n然后写：\n' + fence('doubao-tool', body2) + '\n普通代码：\n' + fence('js', 'let a = 1') + '\n完成。'
  const expected = merged(run(text).events)
  for (const size of [1, 2, 3, 5, 7, 19, text.length]) {
    const bridge = createToolBridgeStream(tools)
    const events = []
    for (let i = 0; i < text.length; i += size) events.push(...bridge.push(text.slice(i, i + size)))
    events.push(...bridge.finish())
    assert.deepEqual(merged(events), expected, 'chunk size ' + size)
  }
})
