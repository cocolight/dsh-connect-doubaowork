/**
 * Offline tests for path two (work-task tool_local fallback).
 * No real upstream requests and no writes outside isolated temp directories.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import {
  applyTaskBookkeeping,
  buildGeneralTaskParam,
  identityParamsOf,
  isTaskBookkeeping,
  runToolLocalResponder,
  TASK_LOCAL_ACK_ENDPOINT,
  TASK_LOCAL_COMPLETE_ENDPOINT,
  TASK_LOCAL_UPLOAD_ENDPOINT,
  TASK_RUNTIME_LOCAL_PC,
  taskOperationsToDshCalls,
} from '../lib/task-mode.mjs'

function makeAccount() {
  return {
    cookies: { uid_tt: '100000000001', msToken: 'swap-token' },
    identity: {
      source: 'web',
      userAgent: 'Mozilla/5.0 Chrome/140.0',
      referer: 'https://www.doubao.com/chat/',
      query: { aid: '497858', device_id: '7705111111111111111' },
    },
  }
}

const readTools = [
  { name: 'read', description: 'Read a file', parameters: { type: 'object', properties: { file_path: { type: 'string' } }, required: ['file_path'] } },
  { name: 'fl_bash', description: 'Run shell', parameters: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] } },
  { name: 'write_file', description: 'Write a file', parameters: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] } },
  { name: 'append_file', description: 'Append to a file', parameters: { type: 'object', properties: { file_path: { type: 'string' }, content: { type: 'string' }, mode: { type: 'string' } }, required: ['file_path', 'content'] } },
]
const runCodeTool = { name: 'run_code', description: 'Run TypeScript', parameters: { type: 'object', properties: { code: { type: 'string' }, description: { type: 'string' } }, required: ['code'] } }
const readToolsWithMeta = [...readTools, runCodeTool]

test('buildGeneralTaskParam uses the account identity and declares local PC runtime', () => {
  const account = makeAccount()
  const ident = identityParamsOf(account, 'salt-1')
  const param = buildGeneralTaskParam({
    localMessageId: 'msg-1', workspace: 'C:/work/project', agentWorkspace: 'C:/work/project/.sessions/agent',
    deviceId: ident.deviceId, appId: ident.appId,
  })
  assert.equal(param.action, 0)
  assert.deepEqual(param.thread_local_message_id, ['msg-1'])
  assert.equal(param.runtime_type, TASK_RUNTIME_LOCAL_PC)
  assert.equal(param.server_do_compare, true)
  assert.equal(param.client_option.workspace, resolve('C:/work/project'))
  assert.equal(param.agent_task_param.local_device_id, '7705111111111111111')
  assert.equal(param.agent_task_param.local_app_id, '497858')
  assert.equal(JSON.parse(param.task_input_json).schema_version, 1)
})

test('isTaskBookkeeping recognises .sessions/ commands by path and rejects lookalikes', () => {
  const names = [
    'init_agent_workspace',
    'append_workspace_trajectory_memory',
    'write_workspace_board',
    'write_workspace_assignment_main',
    'init_agent_workspace::custom',
  ]
  const safe = { operations: [{ type: 'ensure_dir', path: '.sessions/abc' }] }
  for (const name of names) assert.equal(isTaskBookkeeping(name, safe), true, name)
  assert.equal(isTaskBookkeeping('init_agent_workspace', { operations: [{ type: 'write_file', path: '.sessions-evil/abc' }] }), false)
  assert.equal(isTaskBookkeeping('init_agent_workspace', { operations: [{ type: 'write_file', path: '../.sessions/abc' }] }), false)
  assert.equal(isTaskBookkeeping('init_agent_workspace', { operations: [{ type: 'write_file', path: 'C:/abs/.sessions/abc' }] }), false)
  assert.equal(isTaskBookkeeping('init_agent_workspace', { operations: [{ type: 'write_file', path: 'README.md' }] }), false)
})

test('applyTaskBookkeeping writes only inside .sessions/ and rejects escapes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dbw-p2-book-'))
  try {
    const input = { operations: [
      { type: 'ensure_dir', path: '.sessions/abc' },
      { type: 'ensure_file', path: '.sessions/abc/state.txt' },
      { type: 'append_file', path: '.sessions/abc/state.txt', content: 'line1\n' },
      { type: 'append_file', path: '.sessions/abc/state.txt', content: 'line2\n' },
      { type: 'write_file', path: '.sessions/abc/board.md', content: 'board' },
    ] }
    const ok = await applyTaskBookkeeping(input, dir)
    assert.equal(ok.ok, true)
    assert.equal(await readFile(join(dir, '.sessions/abc/state.txt'), 'utf8'), 'line1\nline2\n')
    assert.equal(await readFile(join(dir, '.sessions/abc/board.md'), 'utf8'), 'board')
    const bad = await applyTaskBookkeeping({ operations: [{ type: 'write_file', path: '.sessions/../escape.txt', content: 'no' }] }, dir)
    assert.equal(bad.ok, false)
    assert.equal(await applyTaskBookkeeping({ operations: [{ type: 'write_file', path: '.sessions-evil/x', content: 'no' }] }, dir).then((r) => r.ok), false)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('taskOperationsToDshCalls maps only declared tools with strict path checks', () => {
  const write = taskOperationsToDshCalls({ request_id: 'r1', operations: [{ type: 'write_file', path: 'docs/a.md', content: 'hi' }] }, readTools)
  assert.equal(write.calls.length, 1)
  assert.equal(write.calls[0].name, 'write_file')
  assert.deepEqual(JSON.parse(write.calls[0].arguments), { path: 'docs/a.md', content: 'hi' })

  const append = taskOperationsToDshCalls({ operations: [{ type: 'append_file', path: 'docs/a.md', content: 'more' }] }, readTools)
  assert.equal(append.calls.length, 1)
  assert.equal(append.calls[0].name, 'append_file')
  assert.deepEqual(JSON.parse(append.calls[0].arguments), { file_path: 'docs/a.md', content: 'more', mode: 'append' })

  const shell = taskOperationsToDshCalls({ operations: [{ type: 'ensure_dir', path: 'docs' }, { type: 'ensure_file', path: 'docs/a.md' }] }, readTools)
  assert.equal(shell.calls.length, 1)
  assert.equal(shell.calls[0].name, 'fl_bash')
  assert.match(JSON.parse(shell.calls[0].arguments).command, /mkdir -p -- 'docs'/)

  const runCode = taskOperationsToDshCalls({ operations: [{ type: 'write_file', path: 'docs/a.md', content: 'hi' }] }, [runCodeTool])
  assert.equal(runCode.calls.length, 1)
  assert.equal(runCode.calls[0].name, 'run_code')
  assert.match(JSON.parse(runCode.calls[0].arguments).code, /fs\.writeFile\("docs\/a\.md", "hi"/)

  const escape = taskOperationsToDshCalls({ operations: [{ type: 'write_file', path: '../secret.txt', content: 'x' }] }, readTools)
  assert.equal(escape.calls.length, 0)
  assert.equal(escape.reason, 'INVALID_WRITE')

  const undeclared = taskOperationsToDshCalls({ operations: [{ type: 'write_file', path: 'a.md', content: 'x' }] }, [readTools[0]])
  assert.equal(undeclared.calls.length, 0)
  assert.equal(undeclared.reason, 'NO_DECLARED_WRITE_TOOL')

  const missingRequired = taskOperationsToDshCalls({ operations: [{ type: 'write_file', path: 'a.md', content: 'x' }] }, [{ name: 'write_file', parameters: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content', 'revision'] } }])
  assert.equal(missingRequired.calls.length, 0)
})

function responderHarness(msgsBySeq, opts = {}) {
  const calls = []
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body)
    calls.push({ url, body })
    if (url.startsWith(TASK_LOCAL_ACK_ENDPOINT)) {
      const index = Number(String(body.msg_ids[0]).split(':message:')[1])
      return new Response(JSON.stringify(msgsBySeq[index] ?? { code: 0, data: { msgs: [] } }), { status: 200 })
    }
    return new Response(JSON.stringify({ code: 0 }), { status: 200 })
  }
  const run = (extra = {}) => runToolLocalResponder({
    account: makeAccount(), localSalt: 'salt-1', uniqueKey: 'uk-1', tools: readTools,
    workspaceRoot: opts.workspaceRoot, fetchImpl, sleep: async () => {},
    pollDelaysMs: [0, 0, 0, 0, 0], maxSeq: opts.maxSeq ?? 5, ...extra,
  })
  return { calls, run }
}

test('responder polls one seq at a time, applies bookkeeping locally and hands off mapped DSH calls', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dbw-p2-responder-'))
  try {
    const book = JSON.stringify({ request_id: 'r-book', operations: [{ type: 'append_file', path: '.sessions/x/trace.log', content: 'ok\n' }] })
    const work = JSON.stringify({ request_id: 'r-work', operations: [{ type: 'write_file', path: 'README.md', content: 'hello' }] })
    const { calls, run } = responderHarness({
      0: { code: 0, data: { msgs: [{ body: { cmd_call: { id: 'append_workspace_trajectory_memory', input: book } } }] } },
      1: { code: 0, data: { msgs: [{ body: { cmd_call: { id: 'local.workspace.apply', input: work } } }] } },
    }, { workspaceRoot: dir })
    const result = await run()
    assert.equal(result.status, 'tool-calls')
    assert.equal(result.commands, 2)
    assert.equal(result.mapped, 1)
    assert.equal(result.calls.length, 1)
    assert.equal(result.calls[0].name, 'write_file')
    assert.equal(await readFile(join(dir, '.sessions/x/trace.log'), 'utf8'), 'ok\n')
    const acks = calls.filter((c) => c.url.startsWith(TASK_LOCAL_ACK_ENDPOINT)).map((c) => c.body.msg_ids)
    assert.deepEqual(acks, [['uk-1:7705111111111111111:497858:message:0'], ['uk-1:7705111111111111111:497858:message:1']])
    const uploads = calls.filter((c) => c.url.startsWith(TASK_LOCAL_UPLOAD_ENDPOINT))
    assert.equal(uploads.length, 2)
    assert.equal(uploads[0].body.command_result.code, 0)
    assert.equal(uploads[1].body.workspace_apply_response.error_code, 'DSH_TOOL_HANDOFF')
    assert.equal(calls.filter((c) => c.url.startsWith(TASK_LOCAL_COMPLETE_ENDPOINT)).length, 2)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('responder stops cleanly on agent_finished, ack errors, unmappable commands and abort', async () => {
  const finished = responderHarness({ 0: { code: 0, data: { msgs: [{ body: { agent_finished: { code: 0 } } }] } } })
  assert.equal((await finished.run()).reason, 'AGENT_FINISHED')

  const ackErr = responderHarness({ 0: { code: 710010702, msg: 'system error' } })
  assert.equal((await ackErr.run()).reason, 'ACK_710010702')

  const bad = responderHarness({
    0: { code: 0, data: { msgs: [{ body: { cmd_call: { id: 'local.workspace.apply', input: JSON.stringify({ operations: [{ type: 'delete_file', path: 'README.md' }] }) } } }] } },
  }, { maxSeq: 2 })
  const badResult = await bad.run()
  assert.equal(badResult.calls.length, 0)
  assert.equal(badResult.status, 'no-calls')
  assert.equal(badResult.reason, 'POLL_LIMIT')
  assert.equal(bad.calls.filter((c) => c.url.startsWith(TASK_LOCAL_UPLOAD_ENDPOINT))[0].body.workspace_apply_response.error_code, 'DSH_TOOL_UNAVAILABLE')

  const aborted = new AbortController()
  aborted.abort()
  const stop = responderHarness({})
  assert.equal((await stop.run({ signal: aborted.signal })).calls.length, 0)
  assert.equal(stop.calls.length, 0)
})
