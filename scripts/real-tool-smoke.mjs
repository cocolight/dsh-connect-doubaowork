/**
 * Real-model smoke for the fenced tool bridge.
 *
 * Sends ONE request using a read-only copy of the current DSH-host credential
 * record (kept in memory) and a temporary copy of the desensitized plugin state.
 * It checks that the adapter returns a valid tool-call block for the declared
 * harmless read tool. With DOUBAO_SMOKE_SCENARIO=flash-lean-read it instead
 * declares only DSH's meta tools (run_code/cua_run_code/skill) and checks that
 * a direct read or a native run_code reply becomes a valid run_code read call.
 * It NEVER executes the tool, never edits a workspace file, and never writes
 * host credentials. With DOUBAO_SMOKE_SCENARIO=task-fallback the first path-one
 * reply is replaced by a synthetic prose-only SSE so the experimental work-task
 * fallback runs against the real upstream once; its .sessions/ bookkeeping is
 * confined to the isolated temp directory.
 * This consumes account requests; a
 * cooling/circuited account is reported as-is and never resumed here.
 */
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { createStateStore, defaultStatePath } from '../lib/store.mjs'
import { createChannel } from '../lib/channel.mjs'
import { createCircuitBreaker } from '../lib/circuit.mjs'
import { DoubaoWorkAdapter } from '../lib/adapter.mjs'

const dshHome = process.env.DSH_HOME || join(homedir(), '.dsh')

function parseScalar(raw) {
  const text = raw.trim()
  if (text.startsWith('"')) { try { return JSON.parse(text) } catch { return text.slice(1, -1) } }
  if (text.startsWith("'") && text.endsWith("'")) return text.slice(1, -1).replace(/''/g, "'")
  if (text === '{}') return {}
  if (text === '[]') return []
  if (text === 'true') return true
  if (text === 'false') return false
  if (text === 'null' || text === '~') return null
  return text
}

/** Minimal indentation-based mapping parser for the host's block-style YAML records. */
function parseMappingLines(lines) {
  const root = {}
  const stack = [{ indent: -1, node: root }]
  let lastParent = null
  let lastKey = null
  let lastWasScalar = false
  for (const raw of lines) {
    if (!raw.trim()) continue
    const indent = raw.match(/^ */)[0].length
    const text = raw.trim()
    const m = text.match(/^([^:]+):(?:\s+(.*))?$/)
    if (m) {
      const key = m[1].trim()
      const rest = (m[2] ?? '').trim()
      while (stack.length > 1 && indent <= stack[stack.length - 1].indent) stack.pop()
      const parent = stack[stack.length - 1].node
      if (rest === '') {
        const child = {}
        parent[key] = child
        stack.push({ indent, node: child })
        lastWasScalar = false
      } else {
        parent[key] = parseScalar(rest)
        lastWasScalar = true
      }
      lastParent = parent
      lastKey = key
    } else if (lastWasScalar && lastParent && lastKey) {
      // YAML folds wrapped plain-scalar continuation lines with a space.
      lastParent[lastKey] = String(lastParent[lastKey]) + ' ' + text
    }
  }
  return root
}

/** Read only this plugin's grant records from the host YAML into memory. */
function loadHostRecords(text) {
  const records = new Map()
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  const start = lines.findIndex((l) => /^records:\s*$/.test(l))
  if (start < 0) return records
  let i = start + 1
  while (i < lines.length) {
    const m = lines[i].match(/^  ([a-z][a-z0-9-]*(?:\/[a-z0-9-]+)+):\s*$/)
    if (!m) { i += 1; continue }
    const key = m[1]
    let j = i + 1
    while (j < lines.length && !/^  [a-z][a-z0-9-]*(?:\/[a-z0-9-]+)+:\s*$/.test(lines[j]) && !/^[A-Za-z_]/.test(lines[j])) j += 1
    if (key.startsWith('dsh-connect-doubaowork/')) {
      const record = parseMappingLines(lines.slice(i + 1, j))
      if (record.kind === 'grant' && record.payload && typeof record.payload === 'object') {
        records.set(key, { kind: 'grant', payload: record.payload })
      }
    }
    i = j
  }
  return records
}

const dir = mkdtempSync(join(tmpdir(), 'dbw-real-tool-smoke-'))
let exitCode = 1
try {
  const hostCredentials = readFileSync(join(dshHome, '.credentials.yaml'), 'utf8')
  const records = loadHostRecords(hostCredentials)
  const memoryCredentials = {
    kind: 'memory',
    readRecord: async (key) => records.get(key),
    modifyRecord: async (key, mutate) => {
      const next = await mutate(records.get(key))
      if (next) records.set(key, next)
      else records.delete(key)
      return next
    },
    deleteRecord: async (key) => { records.delete(key) },
    listRecords: async () => [],
  }
  const tmpState = join(dir, 'state.json')
  writeFileSync(tmpState, readFileSync(defaultStatePath()))
  const store = createStateStore(tmpState, { credentials: memoryCredentials })
  const state = await store.read()
  const accounts = Array.isArray(state.accounts) ? state.accounts : []
  const acc = (state.account && state.account.identity) ? state.account : (accounts.find((a) => a && a.identity) || state.account || accounts[0])
  if (!acc || !acc.identity) {
    console.log('SMOKE_OK: false')
    console.log('ERROR: 没有可用的已登录账号快照（host 凭据中未找到对应记录）。')
    exitCode = 1
  } else {
    const channel = createChannel({ minIntervalMs: 0, jitterMs: 0 })
    const circuit = createCircuitBreaker({ cooldownMs: 60_000 })
    const adapter = new DoubaoWorkAdapter({
      store, channel, circuit,
      config: { deepThink: false, defaultEffort: 'low', estimateUsage: true, requestTimeoutSeconds: 60, idleTimeoutSeconds: 30, taskModeFallback: process.env.DOUBAO_SMOKE_SCENARIO === 'task-fallback' },
    })
    const model = process.env.DOUBAO_SMOKE_MODEL || '0'
    const scenario = process.env.DOUBAO_SMOKE_SCENARIO || 'direct-read'
    const isFlashLean = scenario === 'flash-lean-read'
    const isTaskFallback = scenario === 'task-fallback'
    const tools = isFlashLean ? [
      {
        name: 'run_code',
        description: 'Execute a TypeScript program against the available tools. Call SDK tools as await tools.read({ file_path: "README.md" }) and show output with inspect(...).',
        parameters: {
          type: 'object',
          properties: { code: { type: 'string' }, description: { type: 'string' } },
          required: ['code', 'description'],
        },
      },
      {
        name: 'cua_run_code',
        description: 'Run a TypeScript program to observe and operate desktop applications.',
        parameters: {
          type: 'object',
          properties: { code: { type: 'string' }, description: { type: 'string' } },
          required: ['code', 'description'],
        },
      },
      {
        name: 'skill',
        description: 'Load the full instructions for a skill.',
        parameters: {
          type: 'object',
          properties: { name: { type: 'string' } },
          required: ['name'],
        },
      },
    ] : isTaskFallback ? [
      { name: 'read_file', description: 'Read a UTF-8 text file from the current DSH workspace.', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } },
      { name: 'fl_bash', description: 'Run a shell command in the current DSH workspace.', parameters: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] } },
    ] : [{
      name: 'read_file',
      description: 'Read a UTF-8 text file from the current DSH workspace.',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string', description: 'Relative path inside the workspace' } },
        required: ['path'],
      },
    }]
    const messages = [{
      role: 'user',
      content: isFlashLean
        ? '只做一件事：读取当前工作区的 README.md，并告诉我第一行的一级标题。不要修改文件，不要执行终端命令；必须真正读取文件，不能凭猜测回答。'
        : '请调用 read_file 工具读取当前工作区的 README.md 开头，参数 path 为 "README.md"。只发起工具调用并等待工具结果；不要凭猜测回答文件内容，也不要让用户手工执行。',
    }]
    let firstRequest = true
    const fetchImpl = isTaskFallback ? async (url, init) => {
      if (firstRequest) {
        firstRequest = false
        return new Response(new ReadableStream({ start(c) {
          const enc = new TextEncoder()
          c.enqueue(enc.encode('event: SSE_ACK\ndata: ' + JSON.stringify({ ack_client_meta: { conversation_id: 'smoke-fallback-prose' } }) + '\n\n'))
          c.enqueue(enc.encode('event: CHUNK_DELTA\ndata: ' + JSON.stringify({ text: '这一轮先用纯文字回答，不发起工具调用。' }) + '\n\n'))
          c.enqueue(enc.encode('event: SSE_REPLY_END\ndata: ' + JSON.stringify({ end_type: 1 }) + '\n\n'))
          c.close()
        } }), { status: 200, headers: { 'content-type': 'text/event-stream' } })
      }
      return globalThis.fetch(url, init)
    } : undefined
    if (fetchImpl) adapter.fetchImpl = fetchImpl
    const chunks = []
    for await (const c of adapter.stream({ account: acc, model, sessionId: 'tool-smoke-' + Date.now(), tools, messages, reasoningEffort: 'low', workspaceRoot: dir })) chunks.push(c)
    const calls = chunks.filter((c) => c.type === 'block-end' && c.block?.type === 'tool-call').map((c) => c.block)
    const parsedCalls = calls.map((call) => {
      let args
      try { args = JSON.parse(call.arguments) } catch {}
      const object = Boolean(args && typeof args === 'object' && !Array.isArray(args))
      return {
        name: call.name, arguments: call.arguments, parsedObject: object,
        parsedPath: args?.path ?? args?.file_path,
        ...(isFlashLean ? { description: args?.description, code: typeof args?.code === 'string' ? args.code.slice(0, 800) : undefined } : {}),
      }
    })
    const text = chunks.filter((c) => c.type === 'text-delta').map((c) => c.text).join('')
    const finish = chunks.at(-1)
    console.log('SCENARIO:', scenario)
    console.log('MODEL:', model)
    console.log('CHUNK_TYPES:', JSON.stringify([...new Set(chunks.map((c) => c.type))]))
    console.log('TEXT_HEAD:', JSON.stringify(text.slice(0, 400)))
    console.log('CALLS:', JSON.stringify(parsedCalls))
    console.log('FINISH:', JSON.stringify(finish))
    console.log('LAST_TURN:', JSON.stringify(adapter.lastTurn))
    const completesWithCalls = Boolean(finish && finish.type === 'finish' && finish.reason?.kind === 'tool-calls')
    const ok = isTaskFallback
      ? completesWithCalls
        && parsedCalls.length > 0
        && adapter.lastTurn?.taskFallback?.used === true
        && adapter.lastTurn.taskFallback.status === 'tool-calls'
      : isFlashLean
      ? completesWithCalls
        && parsedCalls.length > 0
        && parsedCalls.every((call) => call.name === 'run_code' && call.parsedObject && typeof call.description === 'string' && call.description.trim().length > 0 && typeof call.code === 'string' && /tools\.read\(/.test(call.code) && /file_path/.test(call.code) && /README\.md/.test(call.code))
        && Number.isInteger(adapter.lastTurn?.toolBridge?.adapted) && adapter.lastTurn.toolBridge.adapted >= 0
      : completesWithCalls
        && parsedCalls.length > 0
        && parsedCalls.every((call) => call.name === 'read_file' && call.parsedObject)
        && parsedCalls.some((call) => call.parsedPath === 'README.md')
    console.log('SMOKE_OK:', ok)
    exitCode = ok ? 0 : 1
  }
} catch (error) {
  console.log('SMOKE_OK: false')
  console.log('ERROR:', error?.message || String(error))
  exitCode = 1
} finally {
  rmSync(dir, { recursive: true, force: true })
}
process.exit(exitCode)
