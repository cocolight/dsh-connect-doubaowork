/**
 * Path two (experimental, default off): Doubao work-task local channel.
 *
 * Only used as a fallback after path one (text fence bridge) finishes cleanly
 * without producing a valid tool call. Nothing here executes business files:
 * non-bookkeeping tool_local operations are mapped to DSH tools declared in
 * the current request and handed off to the DSH host for execution.
 * Bookkeeping is strictly confined to the runtime's `.sessions/` prefix.
 */
import { randomUUID } from 'node:crypto'
import { appendFile, mkdir, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'

import { accountIdOf, buildIdentityHeaders, buildIdentityQuery, deriveDeviceId } from './identity.mjs'
import { createToolBridgeStream, TOOL_FENCE_LANGUAGE } from './tool-bridge.mjs'

export const TASK_LOCAL_ACK_ENDPOINT = 'https://www.doubao.com/alice/office/tool_local/msg/ack'
export const TASK_LOCAL_UPLOAD_ENDPOINT = 'https://www.doubao.com/alice/office/tool_local/upload_command_result'
export const TASK_LOCAL_COMPLETE_ENDPOINT = 'https://www.doubao.com/alice/office/tool_local/msg/complete'
export const TASK_RUNTIME_LOCAL_PC = 2
export const TASK_SANDBOX_AUTH_ALLOW_ALL = 2
export const TASK_AGENT_MODE = 1
export const MAX_TASK_OPERATIONS = 64
const MAX_BOOKKEEPING_CONTENT = 256 * 1024
const FENCE = String.fromCharCode(96, 96, 96)

function plainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function normalizeRelativePath(value) {
  if (typeof value !== 'string' || !value || value.length > 1024 || value.includes(String.fromCharCode(0))) return undefined
  const slashes = value.split(String.fromCharCode(92)).join('/')
  if (slashes.startsWith('/') || /^[A-Za-z]:/.test(slashes)) return undefined
  const parts = slashes.split('/').filter((p) => p !== '' && p !== '.')
  if (!parts.length || parts.some((p) => p === '..')) return undefined
  return parts.join('/')
}

function normalizeSessionsPath(value) {
  const normalized = normalizeRelativePath(value)
  if (!normalized || normalized !== '.sessions' && !normalized.startsWith('.sessions/')) return undefined
  return normalized
}

export function identityParamsOf(account, localSalt = '') {
  const query = buildIdentityQuery(account, localSalt)
  const params = new URLSearchParams(query)
  const id = accountIdOf(account)
  return {
    query,
    deviceId: params.get('device_id') || deriveDeviceId(localSalt, id, 'device'),
    appId: params.get('aid') || params.get('real_aid') || '',
  }
}

/** Build `ext.general_task_param` using the account's own identity, never shared constants. */
export function buildGeneralTaskParam({
  localMessageId = randomUUID(),
  workspace,
  agentWorkspace,
  clientEnvId = randomUUID(),
  sandboxId = `sandbox-${randomUUID()}`,
  deviceId = '',
  appId = '',
  deviceName = 'dsh-connect-doubaowork',
  os = process.platform === 'win32' ? 'Windows' : process.platform,
}) {
  const root = resolve(workspace || process.cwd())
  const agentRoot = agentWorkspace || join(root, '.sessions', 'agent-workspace')
  return {
    action: 0,
    thread_local_message_id: [localMessageId],
    client_option: {
      shared_folder_path: [root, agentRoot],
      enable_sandbox: true,
      os,
      client_env_id: clientEnvId,
      sandbox_id: sandboxId,
      workspace: root,
      agent_workspace: { agent_workspace: agentRoot, local_skill_paths: [] },
      sandbox_auth_type: TASK_SANDBOX_AUTH_ALLOW_ALL,
    },
    runtime_type: TASK_RUNTIME_LOCAL_PC,
    agent_task_param: {
      runtime_type: TASK_RUNTIME_LOCAL_PC,
      sandbox_auth_type: TASK_SANDBOX_AUTH_ALLOW_ALL,
      device_name: deviceName,
      folder_name: '',
      local_app_id: appId,
      local_device_id: deviceId,
      workspace: root,
    },
    server_do_compare: true,
    task_input_json: JSON.stringify({
      agents_md: { files: [], state: 2 },
      schema_version: 1,
      home_dir: '',
      project_context: {},
      pwsh_version: '',
      localConnectors: [],
    }),
  }
}

/** Runtime bookkeeping is identified by what it touches, not by a name list. */
export function isTaskBookkeeping(commandName, input) {
  const ops = plainObject(input) ? input.operations : undefined
  if (!Array.isArray(ops) || !ops.length || ops.length > MAX_TASK_OPERATIONS) return false
  if (!ops.every((op) => plainObject(op) && normalizeSessionsPath(op.path))) return false
  const name = String(commandName ?? '')
  return name.startsWith('init_agent_workspace')
    || name.startsWith('append_workspace_trajectory_memory')
    || name.startsWith('write_workspace_')
    || name.includes('_workspace_')
}

/** Apply strictly confined `.sessions/` bookkeeping; never touches business files. */
export async function applyTaskBookkeeping(input, workspaceRoot, fsOps = {}) {
  const io = { appendFile, mkdir, writeFile, ...fsOps }
  const ops = plainObject(input) && Array.isArray(input.operations) ? input.operations : []
  if (!ops.length) return { ok: true, message: 'ok' }
  if (ops.length > MAX_TASK_OPERATIONS) return { ok: false, message: 'too many operations' }
  if (!workspaceRoot) return { ok: false, message: 'workspace unavailable' }
  const root = resolve(workspaceRoot)
  try {
    for (const op of ops) {
      if (!plainObject(op)) return { ok: false, message: 'invalid operation' }
      const rel = normalizeSessionsPath(op.path)
      if (!rel) return { ok: false, message: 'path outside .sessions' }
      const target = resolve(root, rel)
      const contained = relative(root, target).split(String.fromCharCode(92)).join('/')
      if (contained.startsWith('..') || isAbsolute(contained) || (contained !== '.sessions' && !contained.startsWith('.sessions/'))) {
        return { ok: false, message: 'path outside .sessions' }
      }
      const type = op.type
      if (type === 'ensure_dir') {
        await io.mkdir(target, { recursive: true })
      } else if (type === 'ensure_file') {
        await io.mkdir(dirname(target), { recursive: true })
        await io.appendFile(target, '')
      } else if (type === 'write_file' || type === 'append_file') {
        if (typeof op.content !== 'string' || Buffer.byteLength(op.content, 'utf8') > MAX_BOOKKEEPING_CONTENT) {
          return { ok: false, message: 'invalid content' }
        }
        await io.mkdir(dirname(target), { recursive: true })
        if (type === 'append_file' || op.mode === 'append') await io.appendFile(target, op.content, 'utf8')
        else await io.writeFile(target, op.content, 'utf8')
      } else {
        return { ok: false, message: 'unsupported bookkeeping operation' }
      }
    }
  } catch (error) {
    return { ok: false, message: String(error?.code || 'bookkeeping failed') }
  }
  return { ok: true, message: 'ok' }
}

function declaredNames(tools) {
  return new Set((Array.isArray(tools) ? tools : []).map((t) => String(t?.name || '')))
}

function requiredSatisfied(tool, args) {
  const required = Array.isArray(tool?.parameters?.required) ? tool.parameters.required : []
  return required.every((key) => typeof key === 'string' && Object.prototype.hasOwnProperty.call(args, key))
}

function validateCall(tool, args, tools) {
  if (!tool || !plainObject(args) || !requiredSatisfied(tool, args)) return undefined
  const fence = FENCE + TOOL_FENCE_LANGUAGE + '\n' + JSON.stringify({ name: tool.name, arguments: args }) + '\n' + FENCE
  const bridge = createToolBridgeStream(tools)
  const events = [...bridge.push(fence), ...bridge.finish()]
  const call = events.find((event) => event.type === 'tool-call' && event.name === tool.name)
  return call ? { name: call.name, arguments: call.arguments } : undefined
}

function shellQuote(value) {
  return "'" + value.split("'").join("'\\''") + "'"
}

function buildRunCodeProgram(operations, normalizePath) {
  const lines = []
  for (const op of operations) {
    const path = normalizePath(op.path)
    if (!path) return undefined
    const p = JSON.stringify(path)
    if (op.type === 'ensure_dir') {
      lines.push('  await fs.mkdir(' + p + ', { recursive: true })')
    } else if (op.type === 'ensure_file') {
      const parent = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '.'
      lines.push('  await fs.mkdir(' + JSON.stringify(parent) + ', { recursive: true })')
      lines.push('  await fs.appendFile(' + p + ', "")')
    } else if (op.type === 'write_file' || op.type === 'write') {
      if (typeof op.content !== 'string' || (op.mode !== undefined && op.mode !== 'replace')) return undefined
      const parent = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '.'
      lines.push('  await fs.mkdir(' + JSON.stringify(parent) + ', { recursive: true })')
      lines.push('  await fs.writeFile(' + p + ', ' + JSON.stringify(op.content) + ', "utf8")')
    } else if (op.type === 'append_file') {
      if (typeof op.content !== 'string') return undefined
      const parent = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '.'
      lines.push('  await fs.mkdir(' + JSON.stringify(parent) + ', { recursive: true })')
      lines.push('  await fs.appendFile(' + p + ', ' + JSON.stringify(op.content) + ', "utf8")')
    } else return undefined
  }
  if (!lines.length) return undefined
  return [
    'const fs = await import("node:fs/promises")',
    'await (async () => {',
    ...lines,
    '})()',
    'return { ok: true }',
  ].join('\n')
}

/** Conservative mapping from tool_local operations to declared DSH tools. Pure, no disk IO. */
export function taskOperationsToDshCalls(input, tools) {
  const list = Array.isArray(tools) ? tools : []
  if (!plainObject(input) || !Array.isArray(input.operations) || !input.operations.length) {
    return { calls: [], reason: 'INVALID_OPERATIONS' }
  }
  if (input.operations.length > MAX_TASK_OPERATIONS) return { calls: [], reason: 'TOO_MANY_OPERATIONS' }
  if (!input.operations.every(plainObject)) return { calls: [], reason: 'INVALID_OPERATIONS' }
  const ops = input.operations
  const types = ops.map((op) => op.type)
  const find = (names) => list.find((tool) => names.includes(tool?.name))

  const runCode = find(['run_code'])
  if (runCode) {
    const code = buildRunCodeProgram(ops, normalizeRelativePath)
    if (code) {
      const args = { code }
      if ('description' in (runCode.parameters?.properties ?? {})) args.description = '执行工作任务下发的本地文件操作'
      const call = validateCall(runCode, args, list)
      if (call) return { calls: [call] }
    }
  }

  if (types.every((t) => t === 'ensure_dir' || t === 'ensure_file')) {
    const commands = []
    for (const op of ops) {
      const path = normalizeRelativePath(op.path)
      if (!path) return { calls: [], reason: 'PATH_OUTSIDE_WORKSPACE' }
      if (op.type === 'ensure_dir') commands.push('mkdir -p -- ' + shellQuote(path))
      else {
        const parent = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ''
        if (parent) commands.push('mkdir -p -- ' + shellQuote(parent))
        commands.push('touch -- ' + shellQuote(path))
      }
    }
    const command = commands.join(' && ')
    if (command.length > 16_000) return { calls: [], reason: 'COMMAND_TOO_LONG' }
    const tool = find(['ops_bash', 'bash', 'run_command', 'shell', 'execute_command', 'terminal', 'fl_bash'])
    if (!tool) return { calls: [], reason: 'NO_DECLARED_SHELL_TOOL' }
    const key = 'command' in (tool.parameters?.properties ?? {}) || !('cmd' in (tool.parameters?.properties ?? {})) ? 'command' : 'cmd'
    const call = validateCall(tool, { [key]: command }, list)
    return call ? { calls: [call] } : { calls: [], reason: 'INVALID_TOOL_ARGUMENTS' }
  }

  if (ops.length === 1 && (types[0] === 'write_file' || types[0] === 'write')) {
    const op = ops[0]
    const path = normalizeRelativePath(op.path)
    if (!path || typeof op.content !== 'string' || (op.mode !== undefined && op.mode !== 'replace')) {
      return { calls: [], reason: 'INVALID_WRITE' }
    }
    const tool = find(['write_file', 'write', 'ops_write_file', 'create_file'])
    if (!tool) return { calls: [], reason: 'NO_DECLARED_WRITE_TOOL' }
    const props = tool.parameters?.properties ?? {}
    const key = 'file_path' in props || tool.name === 'write' ? 'file_path' : 'path'
    const args = { [key]: path, content: op.content }
    if ('mode' in props && op.mode !== undefined) args.mode = op.mode
    if ('revision' in props && op.revision !== undefined) args.revision = op.revision
    const call = validateCall(tool, args, list)
    return call ? { calls: [call] } : { calls: [], reason: 'INVALID_TOOL_ARGUMENTS' }
  }

  if (ops.length === 1 && types[0] === 'append_file') {
    const op = ops[0]
    const path = normalizeRelativePath(op.path)
    if (!path || typeof op.content !== 'string') return { calls: [], reason: 'INVALID_APPEND' }
    const candidates = list.filter((t) => ['append_file', 'edit_file', 'write_file'].includes(t?.name))
    for (const tool of candidates) {
      const props = tool.parameters?.properties ?? {}
      if (!('append' in props) && !('mode' in props) && tool.name !== 'append_file') continue
      const key = 'file_path' in props || tool.name === 'edit_file' ? 'file_path' : 'path'
      const args = { [key]: path, content: op.content }
      if ('append' in props) args.append = true
      else if ('mode' in props) args.mode = 'append'
      const call = validateCall(tool, args, list)
      if (call) return { calls: [call] }
    }
    return { calls: [], reason: 'NO_DECLARED_APPEND_TOOL' }
  }
  return { calls: [], reason: 'UNSUPPORTED_OPERATIONS' }
}

function uploadResponse(input, { ok, code, message }) {
  const ops = Array.isArray(input?.operations) ? input.operations : []
  return {
    request_id: typeof input?.request_id === 'string' ? input.request_id : '',
    status: ok ? 'success' : 'failed',
    ...(ok ? {} : { error_code: code, error_message: message }),
    operation_results: ops.map((operation, operation_index) => ({
      operation_index,
      ...(typeof operation?.path === 'string' ? { path: operation.path } : {}),
      status: ok ? 'success' : 'failed',
      ...(ok ? {} : { error_code: code, error_message: message }),
    })),
    workspace_ready: ok,
  }
}

/**
 * Poll tool_local commands for one task turn and hand off mappable operations
 * as DSH tool calls. All errors degrade to status; never throw into the adapter.
 */
export async function runToolLocalResponder({
  account,
  localSalt = '',
  uniqueKey,
  tools = [],
  workspaceRoot,
  fetchImpl = globalThis.fetch,
  signal,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  pollDelaysMs = [1000, 1000, 2000, 3000, 5000],
  maxSeq = 8,
  fsOps,
}) {
  if (!account || !uniqueKey) return { calls: [], status: 'unavailable', reason: 'IDENTITY_MISSING' }
  const ident = identityParamsOf(account, localSalt)
  const postToolJson = async (endpoint, payload) => {
    const qs = buildIdentityQuery(account, localSalt)
    const url = endpoint + (qs ? '?' + qs : '')
    const headers = buildIdentityHeaders(account, {
      'content-type': 'application/json',
      accept: 'application/json, text/plain, */*',
    })
    delete headers['last-event-id']
    const response = await fetchImpl(url, { method: 'POST', headers, body: JSON.stringify(payload), signal, redirect: 'manual' })
    if (!response.ok) throw new UpstreamTaskError('HTTP_' + response.status)
    return JSON.parse(await response.text())
  }
  let seq = 0
  let commands = 0
  let mapped = 0
  while (seq < maxSeq && !signal?.aborted) {
    const msgId = `${uniqueKey}:${ident.deviceId}:${ident.appId}:message:${seq}`
    try {
      // A batch containing a not-yet-generated seq fails the whole ack with 710010702.
      await sleep(pollDelaysMs[Math.min(seq, pollDelaysMs.length - 1)] ?? 1000)
      if (signal?.aborted) break
      const ack = await postToolJson(TASK_LOCAL_ACK_ENDPOINT, { msg_ids: [msgId] })
      if (ack?.code !== 0) return { calls: [], status: 'no-calls', reason: 'ACK_' + String(ack?.code ?? 'error'), commands, mapped }
      const msg = ack?.data?.msgs?.[0]
      if (msg === undefined) { seq += 1; continue }
      const cmdCall = msg?.body?.cmd_call
      if (cmdCall === undefined) {
        if (msg?.body?.agent_finished !== undefined) return { calls: [], status: 'no-calls', reason: 'AGENT_FINISHED', commands, mapped }
        seq += 1
        continue
      }
      commands += 1
      let input = {}
      try { input = JSON.parse(cmdCall.input ?? '{}') } catch { input = {} }
      if (!plainObject(input)) input = {}
      let upload
      if (isTaskBookkeeping(cmdCall.id, input)) {
        const outcome = await applyTaskBookkeeping(input, workspaceRoot, fsOps)
        upload = {
          device_id: ident.deviceId,
          command_result: { id: cmdCall.id, code: outcome.ok ? 0 : 1, message: outcome.message },
          workspace_apply_response: uploadResponse(input, { ok: outcome.ok, code: 'WORKSPACE_BOOKKEEPING_FAILED', message: outcome.message }),
        }
        const sent = await postToolJson(TASK_LOCAL_UPLOAD_ENDPOINT, upload)
        if (sent?.code !== 0) return { calls: [], status: 'failed', reason: 'UPLOAD_ERROR', commands, mapped }
        const done = await postToolJson(TASK_LOCAL_COMPLETE_ENDPOINT, { msg_id: msgId })
        if (done?.code !== 0) return { calls: [], status: 'failed', reason: 'COMPLETE_ERROR', commands, mapped }
        seq += 1
        continue
      }
      const result = taskOperationsToDshCalls(input, tools)
      const reason = result.reason || '操作已转交 DSH 工具；等待宿主执行结果。'
      const code = result.calls.length ? 'DSH_TOOL_HANDOFF' : 'DSH_TOOL_UNAVAILABLE'
      const sent = await postToolJson(TASK_LOCAL_UPLOAD_ENDPOINT, {
        device_id: ident.deviceId,
        command_result: { id: cmdCall.id, code: 1, message: reason },
        workspace_apply_response: uploadResponse(input, { ok: false, code, message: reason }),
      })
      if (sent?.code !== 0) return { calls: [], status: 'failed', reason: 'UPLOAD_ERROR', commands, mapped }
      const done = await postToolJson(TASK_LOCAL_COMPLETE_ENDPOINT, { msg_id: msgId })
      if (done?.code !== 0) return { calls: [], status: 'failed', reason: 'COMPLETE_ERROR', commands, mapped }
      if (result.calls.length) {
        mapped = result.calls.length
        return { calls: result.calls, status: 'tool-calls', reason: code, commands, mapped }
      }
      seq += 1
    } catch {
      return { calls: [], status: 'failed', reason: 'RESPONDER_ERROR', commands, mapped }
    }
  }
  return { calls: [], status: 'no-calls', reason: 'POLL_LIMIT', commands, mapped }
}

class UpstreamTaskError extends Error {
  constructor(code) { super(code); this.code = code }
}
