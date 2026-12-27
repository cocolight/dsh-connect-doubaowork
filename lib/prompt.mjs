/**
 * Prompt rendering & 256 KiB UTF-8 budget trimming.
 *
 * Key optimization over older plugins:
 * When `continuation === true`, BOTH `system` instructions AND `toolContract`
 * are omitted because the server thread already holds them (verified via
 * `instructionsFingerprint`).
 */
export const DOUBAO_MAX_PROMPT_BYTES = 262_144

export function promptByteLength(prompt) {
  return Buffer.byteLength(String(prompt ?? ''), 'utf8')
}

export function isPromptTooLarge(bytes) {
  return Number.isFinite(bytes) && bytes > DOUBAO_MAX_PROMPT_BYTES
}

function textOf(message) {
  const content = message?.content
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const block of content) {
    if (block?.type === 'text' && typeof block.text === 'string') parts.push(block.text)
    else if (block?.type === 'image') parts.push('[image not transmitted: this adapter currently sends text only]')
    else if (block?.type === 'file') parts.push(`[file: ${block.attachment?.name ?? 'attachment'}]`)
  }
  return parts.join('\n').trim()
}

function trimArgs(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return ''
  const compact = raw.replace(/\s+/g, ' ').trim()
  return compact.length > 400 ? `${compact.slice(0, 400)}…` : compact
}

export function renderToolContract(tools) {
  if (!Array.isArray(tools) || !tools.length) return ''
  const lines = [
    'You can call the tools below. When you need one, reply with ONLY this JSON object and nothing else:',
    '{"tool_calls":[{"name":"<tool name>","arguments":{...}}]}',
    'Rules:',
    '- At most 4 calls per reply; all in the same `tool_calls` array.',
    '- Do not wrap the JSON in Markdown fences or add prose around it.',
    '- When no tool is needed, answer normally in plain text.',
    '',
    'Available tools:',
  ]
  for (const tool of tools) {
    lines.push(`### ${tool.name}`)
    if (tool.description) lines.push(tool.description.trim())
    lines.push(`Parameters (JSON Schema): ${JSON.stringify(tool.parameters ?? { type: 'object', properties: {} })}`)
    lines.push('')
  }
  return lines.join('\n').trim()
}

export function renderPrompt({ messages, system, tools, continuation = false, omitted = 0 }) {
  const systems = []
  if (typeof system === 'string' && system.trim()) systems.push(system.trim())
  const transcript = []
  for (const message of messages ?? []) {
    const role = message?.role
    if (role === 'system' || role === 'developer') {
      const text = textOf(message)
      if (text) systems.push(text)
      continue
    }
    if (role === 'user') {
      const text = textOf(message)
      if (text) transcript.push(`User: ${text}`)
      continue
    }
    if (role === 'assistant') {
      const text = textOf(message)
      const calls = Array.isArray(message?.content)
        ? message.content.filter((b) => b?.type === 'tool-call' && b.name).map((b) => `${b.name}(${trimArgs(b.arguments)})`)
        : []
      const parts = []
      if (text) parts.push(text)
      if (calls.length) parts.push(`[tool calls] ${calls.join('; ')}`)
      if (parts.length) transcript.push(`Assistant: ${parts.join('\n')}`)
      continue
    }
    if (role === 'tool') {
      transcript.push(`Tool result: ${textOf(message) || '(empty)'}`)
    }
  }
  if (omitted > 0) transcript.unshift(`(更早的 ${omitted} 条对话因长度限制已省略)`)
  const body = transcript.join('\n\n')
  // True incremental continuation: omit BOTH system prompt AND tool contract.
  const head = continuation || !systems.length ? '' : `System instructions:\n${systems.join('\n\n')}`
  const middle = continuation ? '' : renderToolContract(tools)
  const tail = body ? `Conversation:\n${body}` : ''
  return [head, middle, tail].filter(Boolean).join('\n\n')
}

export function fitUnderBudget({ messages, system, tools, continuation = false, maxBytes = DOUBAO_MAX_PROMPT_BYTES }) {
  const list = Array.isArray(messages) ? [...messages] : []
  let dropped = 0
  let prompt = renderPrompt({ messages: list, system, tools, continuation, omitted: dropped })
  let bytes = promptByteLength(prompt)
  while (bytes > maxBytes && list.length > 1) {
    list.shift()
    dropped += 1
    prompt = renderPrompt({ messages: list, system, tools, continuation, omitted: dropped })
    bytes = promptByteLength(prompt)
  }
  return { prompt, bytes, messages: list, dropped, truncated: dropped > 0 }
}

export function parseToolEnvelope(text, tools) {
  if (typeof text !== 'string' || !Array.isArray(tools) || !tools.length) return undefined
  const allowed = new Set(tools.map((t) => t?.name).filter(Boolean))
  let trimmed = text.trim()
  if (trimmed.startsWith('```')) {
    trimmed = trimmed.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim()
  }
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return undefined
  let parsed
  try { parsed = JSON.parse(trimmed) } catch { return undefined }
  if (!parsed || !Array.isArray(parsed.tool_calls) || !parsed.tool_calls.length) return undefined
  const calls = []
  for (const row of parsed.tool_calls.slice(0, 4)) {
    if (!row || !allowed.has(row.name)) return undefined
    const args = row.arguments && typeof row.arguments === 'object' ? JSON.stringify(row.arguments) : '{}'
    calls.push({ name: row.name, arguments: args })
  }
  return { calls }
}
