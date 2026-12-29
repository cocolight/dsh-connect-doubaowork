/**
 * Prompt-level tool bridging for a provider without a native tool channel.
 *
 * The upstream accepts only text. Tools are described in the prompt and the
 * model is asked to emit doubao-tool fenced JSON objects. This module is pure:
 * it never executes a tool and never touches the filesystem. DSH remains the
 * execution and permission gate.
 */
export const TOOL_FENCE_LANGUAGE = 'doubao-tool'
export const MAX_CALLS_PER_REPLY = 8
const FENCE = String.fromCharCode(96, 96, 96)
const READ_COMPAT_TOOLS = new Set(['read', 'read_file'])

function plainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function declaredTools(tools) {
  const list = Array.isArray(tools) ? tools : []
  const seen = new Set()
  const out = []
  for (const tool of list) {
    const name = tool && typeof tool.name === 'string' ? tool.name.trim() : ''
    if (!name || seen.has(name)) continue
    seen.add(name)
    out.push({
      name,
      description: tool.description,
      parameters: tool.parameters,
    })
  }
  return out
}

// DSH's lean PTC presets expose only meta tools at the top level; regular tools
// such as read are SDK bindings inside run_code instead.
function usesRunCodeMeta(declared) {
  const names = new Set(declared.map((tool) => tool.name))
  return names.has('run_code') && !names.has('read') && !names.has('read_file')
}

function canAdaptRead(allowed) {
  return allowed.has('run_code') && !allowed.has('read') && !allowed.has('read_file')
}

function adaptReadToRunCode(name, args) {
  let readArgs = args
  if (name === 'read_file') {
    readArgs = { ...args }
    if (Object.prototype.hasOwnProperty.call(readArgs, 'path') && readArgs.file_path === undefined) readArgs.file_path = readArgs.path
    delete readArgs.path
  }
  const code = 'inspect(await tools.read(' + JSON.stringify(readArgs) + '));'
  return {
    call: {
      name: 'run_code',
      arguments: JSON.stringify({ description: 'Read file via SDK compatibility bridge', code }),
      adaptedFrom: name,
    },
  }
}

function compactDescription(raw) {
  const text = String(raw || '').replace(/\s+/g, ' ').trim()
  if (!text) return ''
  const first = text.split(/[。.!?\n]/)[0].trim() || text
  return first.length > 200 ? first.slice(0, 199) + '…' : first
}

/**
 * Render the tool contract placed BEFORE the transcript.
 * Measured by the reference projects: hard executor wording is required;
 * polite suggestions produced prose-only replies claiming work was done.
 */
export function renderToolContract(tools) {
  const declared = declaredTools(tools)
  if (!declared.length) return ''
  const lines = [
    '你是执行型助手。你可以使用本次请求声明的工具操作当前工作区；真正的文件读写、命令执行和权限校验由 DSH 宿主完成，你只负责发起调用。',
    '',
    '可用工具（只能调用下面列出的工具名）：',
  ]
  for (const tool of declared) {
    const desc = compactDescription(tool.description)
    const schema = plainObject(tool.parameters) ? JSON.stringify(tool.parameters) : '{"type":"object","properties":{}}'
    const required = Array.isArray(tool.parameters?.required)
      ? tool.parameters.required.filter((name) => typeof name === 'string' && name)
      : []
    const req = required.length ? '（必填：' + required.join(', ') + '）' : ''
    lines.push('- ' + tool.name + (desc ? ' — ' + desc : '') + req + ' — 参数 Schema：' + schema)
  }
  if (usesRunCodeMeta(declared)) {
    const example = JSON.stringify({
      name: 'run_code',
      arguments: {
        description: 'Read README.md',
        code: 'inspect(await tools.read({ file_path: "README.md" }));',
      },
    })
    lines.push(
      '',
      '注意：本次请求是元工具预设，可直接调用的只有上面列出的工具；read、write、edit、fl_bash 等普通工具是 run_code 内部的 SDK 绑定，不是顶层工具名。不要直接调用未声明的 read、read_file 等普通工具名；需要读取文件时必须输出 run_code 调用，例如：',
      example,
    )
  }
  lines.push(
    '',
    '调用方式：需要工具时，可先写一句简短进度说明，然后输出语言标记为 ' + TOOL_FENCE_LANGUAGE + ' 的代码围栏，每个围栏内恰好一个 JSON 对象：',
    '{"name":"<工具名>","arguments":{...}}',
    '规则：',
    '- 需要读取/写入文件、修改代码或执行命令时，必须实际输出工具调用；不要把代码或步骤贴给用户让用户手工执行。',
    '- arguments 必须是 JSON 对象并满足该工具的参数 Schema，包含全部必填参数；字符串里的换行写成 \\n，不要注释或尾逗号。',
    '- 一次只调用一个工具。工具结果会以 [tool result] 工具名: 内容 的形式返回；只有真的收到结果才能说那步已完成，不能编造文件内容、命令输出或 diff，也不能重复已经做过的调用。',
    '- 修改文件后先根据工具结果核对，再决定下一步；不要凭记忆连续盲改。',
    '- 不需要工具或工具无法完成时，正常用文字回答。',
  )
  return lines.join('\n')
}

/** Short reminder placed AFTER the transcript (the last thing the model reads). */
export function renderToolReminder(tools) {
  const declared = declaredTools(tools)
  if (!declared.length) return ''
  if (usesRunCodeMeta(declared)) {
    return '提醒：本次请求是元工具预设，需要读取文件时必须真的输出 ' + FENCE + TOOL_FENCE_LANGUAGE + ' 围栏调用 run_code，并在 code 中写 inspect(await tools.read({...}))；不要直接调用未声明的 read、read_file 等普通工具名。需要其他读写、搜索或命令时也通过已声明的元工具完成，并等待 [tool result]。'
  }
  return '提醒：需要读写文件、修改代码或执行命令时，必须真的输出 ' + FENCE + TOOL_FENCE_LANGUAGE + ' 围栏调用并等待 [tool result]；不要只给方案、贴代码让用户手工执行或谎称已完成。'
}

/** Parse JSON tolerating raw newlines/tabs inside string literals. */
function parseJsonLoose(raw) {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  try { return JSON.parse(trimmed) } catch {}
  let fixed = ''
  let inString = false
  let escaped = false
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i]
    const code = trimmed.charCodeAt(i)
    if (!inString) {
      if (ch === '"') inString = true
      fixed += ch
      continue
    }
    if (escaped) { escaped = false; fixed += ch; continue }
    if (ch === '\\') { escaped = true; fixed += ch; continue }
    if (ch === '"') { inString = false; fixed += ch; continue }
    if (code < 0x20) {
      if (ch === '\n') fixed += '\\n'
      else if (ch === '\r') fixed += '\\r'
      else if (ch === '\t') fixed += '\\t'
      else fixed += '\\u' + code.toString(16).padStart(4, '0')
      continue
    }
    fixed += ch
  }
  try { return JSON.parse(fixed) } catch { return undefined }
}

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue)
  if (plainObject(value)) {
    const out = {}
    for (const key of Object.keys(value).sort()) out[key] = stableValue(value[key])
    return out
  }
  return value
}

function normalizeCall(item, allowed, options = {}) {
  if (!plainObject(item)) return { error: '调用项不是 JSON 对象' }
  const wrapper = plainObject(item.function) ? item.function : item
  const name = typeof wrapper.name === 'string'
    ? wrapper.name
    : (typeof wrapper.tool === 'string' ? wrapper.tool : (typeof wrapper.function === 'string' ? wrapper.function : ''))
  if (!name) return { error: '缺少工具名' }
  let args = wrapper.arguments !== undefined ? wrapper.arguments : (wrapper.params !== undefined ? wrapper.params : wrapper.input)
  if (typeof args === 'string') {
    args = parseJsonLoose(args)
    if (args === undefined) return { error: '工具 ' + name + ' 的 arguments 不是合法 JSON' }
  }
  if (args === undefined || args === null) args = {}
  if (!plainObject(args)) return { error: '工具 ' + name + ' 的 arguments 不是 JSON 对象' }
  if (!allowed.has(name)) {
    if (options.allowReadAdaptation === true && canAdaptRead(allowed) && READ_COMPAT_TOOLS.has(name)) return adaptReadToRunCode(name, args)
    return { error: '工具 ' + name + ' 未在本次请求中声明' }
  }
  return { call: { name, arguments: JSON.stringify(args) } }
}

function extractFromParsed(parsed, allowed, options = {}) {
  let items
  let legacy = false
  if (Array.isArray(parsed)) items = parsed
  else if (plainObject(parsed) && Array.isArray(parsed.tool_calls)) {
    items = parsed.tool_calls
    legacy = true
  } else if (plainObject(parsed)) items = [parsed]
  else return { calls: [], errors: ['不是工具调用对象'], legacy }
  if (!items.length) return { calls: [], errors: [legacy ? 'tool_calls 为空' : '没有调用项'], legacy }
  const calls = []
  const errors = []
  for (const item of items) {
    const normalized = normalizeCall(item, allowed, options)
    if (normalized.call) calls.push(normalized.call)
    else errors.push(normalized.error || '调用项无效')
  }
  return { calls, errors, legacy }
}

function classifyFence(block, allowed) {
  const inner = block.slice(FENCE.length, -FENCE.length).trim()
  if (!inner) return { kind: 'text' }
  const tagMatch = /^([A-Za-z][A-Za-z0-9_-]*)(?:\s+|$)/.exec(inner)
  const tag = tagMatch ? tagMatch[1].toLowerCase() : ''
  const body = tagMatch ? inner.slice(tagMatch[0].length).trim() : inner
  const tagged = tag === TOOL_FENCE_LANGUAGE
  const jsonFence = tag === '' || tag === 'json'
  if (!tagged && !jsonFence) return { kind: 'text' }
  if (!body) return tagged ? { kind: 'notice', text: '[工具调用未执行：围栏内没有 JSON 对象。]' } : { kind: 'text' }
  const parsed = parseJsonLoose(body)
  if (parsed === undefined) {
    return tagged ? { kind: 'notice', text: '[工具调用未执行：围栏内 JSON 无法解析。]' } : { kind: 'text' }
  }
  const extracted = extractFromParsed(parsed, allowed, { allowReadAdaptation: tagged })
  const isLegacy = extracted.legacy && plainObject(parsed) && Array.isArray(parsed.tool_calls)
  if (tagged) {
    if (!extracted.calls.length || extracted.errors.length) {
      const reason = extracted.errors.length ? extracted.errors.slice(0, 2).join('；') : '没有可用调用'
      return { kind: 'notice', text: '[工具调用未执行：' + reason + '。]' }
    }
    return { kind: 'calls', calls: extracted.calls, legacy: isLegacy }
  }
  // Untagged/plain json fence: only treat it as a tool call when every item
  // names a declared tool and has valid object arguments. Otherwise it is just
  // code the model chose to show the user.
  if (extracted.calls.length && !extracted.errors.length && extracted.calls.some((c) => allowed.has(c.name))) {
    return { kind: 'calls', calls: extracted.calls, legacy: isLegacy }
  }
  return { kind: 'text' }
}

function findClosingFence(text, from) {
  let inString = false
  let escaped = false
  for (let i = from; i < text.length; i++) {
    const ch = text[i]
    if (ch === '\n' || ch === '\r') { inString = false; escaped = false; continue }
    if (inString) {
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') { inString = true; continue }
    if (ch === FENCE[0] && text[i + 1] === FENCE[0] && text[i + 2] === FENCE[0] && text[i - 1] !== FENCE[0] && text[i + 3] !== FENCE[0]) return i
  }
  return -1
}

/**
 * Incremental bridge. push() streams safe prose immediately; an open fence is
 * held until its closing marker arrives. finish() flushes unresolved text as
 * prose (never executes a half-written call).
 */
export function createToolBridgeStream(tools) {
  const declared = declaredTools(tools)
  const allowed = new Set(declared.map((t) => t.name))
  let pending = ''
  let emittedText = false
  let emittedCalls = 0
  let adapted = 0
  let rejected = 0
  let deduped = 0
  let overflow = 0
  let legacy = false
  const seen = new Set()

  function emitCallEvents(calls) {
    const events = []
    for (const call of calls) {
      let argsObj
      try { argsObj = JSON.parse(call.arguments) } catch { argsObj = {} }
      const key = call.name + '\u0000' + JSON.stringify(stableValue(argsObj))
      if (seen.has(key)) { deduped += 1; continue }
      if (emittedCalls >= MAX_CALLS_PER_REPLY) { overflow += 1; continue }
      seen.add(key)
      emittedCalls += 1
      if (call.adaptedFrom) adapted += 1
      events.push({ type: 'tool-call', name: call.name, arguments: call.arguments })
    }
    if (overflow > 0) events.push({ type: 'text', text: '[工具调用未执行：单轮最多允许 ' + MAX_CALLS_PER_REPLY + ' 个不同调用，超出部分已忽略。]' })
    return events
  }

  function drain(final) {
    const events = []
    for (;;) {
      if (!pending) break
      const leading = pending.match(/^\s*/)[0]
      const afterLeading = pending.slice(leading.length)
      if (!emittedText && emittedCalls === 0 && afterLeading.startsWith('{') && !final) {
        // Could be the legacy whole-reply JSON envelope. Hold until the reply ends
        // so we can decide without leaking JSON as visible prose.
        break
      }
      if (!emittedText && emittedCalls === 0 && afterLeading.startsWith('{') && final) {
        const parsed = parseJsonLoose(afterLeading)
        if (plainObject(parsed) && Array.isArray(parsed.tool_calls)) {
          const extracted = extractFromParsed(parsed, allowed, { allowReadAdaptation: true })
          if (extracted.calls.length && !extracted.errors.length) {
            legacy = true
            const callEvents = emitCallEvents(extracted.calls)
            events.push(...callEvents)
            pending = ''
            break
          }
        }
      }
      const open = pending.indexOf(FENCE)
      if (open < 0) {
        let hold = 0
        if (!final) {
          for (let n = Math.min(FENCE.length - 1, pending.length); n > 0; n--) {
            if (FENCE.startsWith(pending.slice(pending.length - n))) { hold = n; break }
          }
        }
        const cut = pending.length - hold
        if (cut > 0) {
          const text = pending.slice(0, cut)
          events.push({ type: 'text', text })
          emittedText = true
          pending = pending.slice(cut)
        }
        if (!final) break
        if (pending) { events.push({ type: 'text', text: pending }); emittedText = true; pending = '' }
        break
      }
      if (open > 0) {
        const text = pending.slice(0, open)
        events.push({ type: 'text', text })
        emittedText = true
        pending = pending.slice(open)
      }
      const close = findClosingFence(pending, FENCE.length)
      if (close < 0) {
        if (!final) break
        events.push({ type: 'text', text: pending })
        emittedText = true
        pending = ''
        break
      }
      const block = pending.slice(0, close + FENCE.length)
      pending = pending.slice(close + FENCE.length)
      const classified = classifyFence(block, allowed)
      if (classified.kind === 'calls') {
        if (classified.legacy) legacy = true
        events.push(...emitCallEvents(classified.calls))
        emittedText = true
      } else if (classified.kind === 'notice') {
        rejected += 1
        events.push({ type: 'text', text: classified.text })
        emittedText = true
      } else {
        events.push({ type: 'text', text: block })
        emittedText = true
      }
      if (!final) continue
    }
    return events
  }

  return {
    push(text) {
      if (typeof text === 'string' && text) pending += text
      return drain(false)
    },
    finish() {
      return drain(true)
    },
    stats() {
      return { declared: declared.length, calls: emittedCalls, adapted, rejected, deduped, overflow, legacy }
    },
  }
}

/** Compatibility helper: parse a whole reply that uses the legacy envelope. */
export function parseLegacyToolEnvelope(text, tools) {
  if (typeof text !== 'string') return undefined
  const declared = declaredTools(tools)
  const allowed = new Set(declared.map((t) => t.name))
  let trimmed = text.trim()
  if (trimmed.startsWith(FENCE)) trimmed = trimmed.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim()
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return undefined
  const parsed = parseJsonLoose(trimmed)
  if (!plainObject(parsed) || !Array.isArray(parsed.tool_calls) || !parsed.tool_calls.length) return undefined
  const extracted = extractFromParsed(parsed, allowed, { allowReadAdaptation: true })
  if (!extracted.calls.length || extracted.errors.length) return undefined
  const unique = []
  const seen = new Set()
  for (const call of extracted.calls) {
    const key = call.name + '\u0000' + call.arguments
    if (seen.has(key)) continue
    seen.add(key)
    unique.push(call)
    if (unique.length >= MAX_CALLS_PER_REPLY) break
  }
  return unique.length ? { calls: unique.map((call) => ({ name: call.name, arguments: call.arguments })) } : undefined
}
