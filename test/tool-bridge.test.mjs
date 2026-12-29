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

const metaTools = [
  {
    name: 'cua_run_code',
    description: 'Run a TypeScript program for desktop applications.',
    parameters: { type: 'object', properties: { code: { type: 'string' }, description: { type: 'string' } }, required: ['code', 'description'] },
  },
  {
    name: 'run_code',
    description: 'Execute a TypeScript program against the available tools.',
    parameters: { type: 'object', properties: { code: { type: 'string' }, description: { type: 'string' } }, required: ['code', 'description'] },
  },
  { name: 'skill', description: 'Load the full instructions for a skill.', parameters: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] } },
]

const adaptedCall = (name, args) => {
  const readArgs = name === 'read_file'
    ? Object.fromEntries(Object.entries({ ...args, ...(args.path !== undefined && args.file_path === undefined ? { file_path: args.path } : {}) }).filter(([key]) => key !== 'path'))
    : args
  return {
    name: 'run_code',
    arguments: JSON.stringify({
      description: 'Read file via SDK compatibility bridge',
      code: 'inspect(await tools.read(' + JSON.stringify(readArgs) + '));',
    }),
  }
}

test('Flash lean meta-tool contract teaches run_code SDK invocation without changing standard contracts', () => {
  const contract = renderToolContract(metaTools)
  assert.match(contract, /元工具预设/)
  assert.match(contract, /"name":"run_code"/)
  assert.match(contract, /inspect\(await tools\.read/)
  assert.match(contract, /不要直接调用未声明的/)
  const reminder = renderToolReminder(metaTools)
  assert.match(reminder, /元工具预设/)
  assert.match(reminder, /run_code/)
  assert.match(reminder, /tools\.read/)
  assert.doesNotMatch(renderToolContract(tools), /元工具预设/)
  assert.doesNotMatch(renderToolReminder(tools), /元工具预设/)
})

test('meta-tool preset adapts direct read into declared run_code with original object arguments', () => {
  const args = { file_path: 'README.md', offset: 1, limit: 20 }
  const { events, stats } = run(fence('doubao-tool', JSON.stringify({ name: 'read', arguments: args })), metaTools)
  assert.deepEqual(events, [{ type: 'tool-call', ...adaptedCall('read', args) }])
  assert.equal(stats.calls, 1)
  assert.equal(stats.adapted, 1)
  assert.equal(stats.rejected, 0)
  assert.equal(stats.declared, 3)
})

test('meta-tool preset adapts read_file path alias while preserving other fields', () => {
  const args = { path: 'docs/a b.txt', offset: 2, limit: 5 }
  const { events, stats } = run(fence('doubao-tool', JSON.stringify({ name: 'read_file', arguments: JSON.stringify(args) })), metaTools)
  assert.deepEqual(events, [{ type: 'tool-call', ...adaptedCall('read_file', args) }])
  const generated = JSON.parse(events[0].arguments).code
  assert.equal(generated.includes('"path"'), false)
  assert.equal(stats.adapted, 1)
})

test('read adaptation only applies to run_code meta presets without declared read tools', () => {
  const body = fence('doubao-tool', JSON.stringify({ name: 'read', arguments: { file_path: 'README.md' } }))
  const direct = [...metaTools, { name: 'read', description: 'Read a file', parameters: { type: 'object', properties: { file_path: { type: 'string' } } } }]
  const directRun = run(body, direct)
  assert.equal(directRun.events[0].name, 'read')
  assert.equal(directRun.stats.adapted, 0)
  const noMeta = run(body, tools)
  assert.equal(noMeta.events.some((event) => event.type === 'tool-call'), false)
  assert.match(noMeta.events[0].text, /未在本次请求中声明/)
  assert.equal(noMeta.stats.rejected, 1)
  const noRunCode = run(body, metaTools.filter((tool) => tool.name !== 'run_code'))
  assert.equal(noRunCode.events.some((event) => event.type === 'tool-call'), false)
  assert.equal(noRunCode.stats.adapted, 0)
  assert.equal(noRunCode.stats.rejected, 1)
})

test('plain json fences and other undeclared tools are not adapted', () => {
  const plain = fence('json', JSON.stringify({ name: 'read', arguments: { file_path: 'README.md' } }))
  const ordinary = run(plain, metaTools)
  assert.equal(ordinary.events.some((event) => event.type === 'tool-call'), false)
  assert.equal(ordinary.events.map((event) => event.text).join(''), plain)
  assert.equal(ordinary.stats.adapted, 0)
  assert.equal(ordinary.stats.rejected, 0)
  const write = run(fence('doubao-tool', JSON.stringify({ name: 'write', arguments: { file_path: 'x.txt', content: 'x' } })), metaTools)
  assert.equal(write.events.some((event) => event.type === 'tool-call'), false)
  assert.match(write.events[0].text, /工具 write 未在本次请求中声明/)
  assert.equal(write.stats.adapted, 0)
  assert.equal(write.stats.rejected, 1)
})

test('legacy read envelopes are adapted under meta-tool presets', () => {
  const legacy = JSON.stringify({ tool_calls: [{ name: 'read', arguments: { file_path: 'README.md' } }] })
  const raw = run(legacy, metaTools)
  assert.deepEqual(raw.events, [{ type: 'tool-call', ...adaptedCall('read', { file_path: 'README.md' }) }])
  assert.equal(raw.stats.legacy, true)
  assert.equal(raw.stats.adapted, 1)
  assert.deepEqual(parseLegacyToolEnvelope(legacy, metaTools), { calls: [adaptedCall('read', { file_path: 'README.md' })] })
})

test('adapted calls share dedupe and per-reply cap accounting', () => {
  const call = (path) => fence('doubao-tool', JSON.stringify({ name: 'read', arguments: { file_path: path } }))
  const alias = fence('doubao-tool', JSON.stringify({ name: 'read_file', arguments: { path: 'a.txt' } }))
  const duplicate = run(call('a.txt') + '\n' + alias, metaTools)
  assert.equal(duplicate.events.filter((event) => event.type === 'tool-call').length, 1)
  assert.equal(duplicate.stats.calls, 1)
  assert.equal(duplicate.stats.adapted, 1)
  assert.equal(duplicate.stats.deduped, 1)
  const many = Array.from({ length: MAX_CALLS_PER_REPLY + 2 }, (_, i) => call('f' + i + '.txt')).join('\n')
  const capped = run(many, metaTools)
  assert.equal(capped.events.filter((event) => event.type === 'tool-call').length, MAX_CALLS_PER_REPLY)
  assert.equal(capped.stats.calls, MAX_CALLS_PER_REPLY)
  assert.equal(capped.stats.adapted, MAX_CALLS_PER_REPLY)
  assert.equal(capped.stats.overflow, 2)
  assert.match(capped.events.filter((event) => event.type === 'text').map((event) => event.text).join(''), /最多允许 8/)
})
