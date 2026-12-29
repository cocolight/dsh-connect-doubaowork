/**
 * Prompt rendering and request-byte budget trimming.
 *
 * The upstream takes one text block per turn. Tool turns always carry the tool
 * contract, a protocol-consistent transcript (previous calls replayed as the
 * same doubao-tool fence, results labelled with the tool name) and a short
 * reminder at the tail. Plain chat turns keep incremental continuation.
 */
import { createToolBridgeStream, renderToolContract, renderToolReminder, parseLegacyToolEnvelope } from './tool-bridge.mjs'

export { renderToolContract }

// Leave room for the JSON envelope, identity metadata and ids around the prompt.
export const DOUBAO_MAX_PROMPT_BYTES = 236_000

export function promptByteLength(prompt) {
  return Buffer.byteLength(String(prompt ?? ''), 'utf8')
}

export function isPromptTooLarge(bytes) {
  return Number.isFinite(bytes) && bytes > DOUBAO_MAX_PROMPT_BYTES
}

function plainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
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

function argumentsObject(raw) {
  if (plainObject(raw)) return raw
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw)
      if (plainObject(parsed)) return parsed
    } catch {}
  }
  return {}
}

export function renderPrompt({ messages, system, tools, continuation = false, omitted = 0 }) {
  const systems = []
  if (typeof system === 'string' && system.trim()) systems.push(system.trim())
  const transcript = []
  const callNames = new Map()
  const fence = String.fromCharCode(96, 96, 96)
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
      const fences = []
      if (Array.isArray(message?.content)) {
        for (const block of message.content) {
          if (block?.type !== 'tool-call' || !block.name) continue
          if (typeof block.id === 'string' && block.id) callNames.set(block.id, block.name)
          const args = argumentsObject(block.arguments)
          fences.push(fence + 'doubao-tool\n' + JSON.stringify({ name: block.name, arguments: args }) + '\n' + fence)
        }
      }
      const parts = []
      if (text) parts.push(text)
      if (fences.length) parts.push(fences.join('\n'))
      if (parts.length) transcript.push('Assistant: ' + parts.join('\n'))
      continue
    }
    if (role === 'tool') {
      const name = callNames.get(message?.toolCallId) || message?.name || message?.toolName || 'tool'
      const text = textOf(message)
      transcript.push('[tool result] ' + name + ': ' + (text || '(empty)'))
    }
  }
  if (omitted > 0) transcript.unshift(`(更早的 ${omitted} 条对话因长度限制已省略)`)
  const body = transcript.join('\n\n')
  // Plain-chat continuation still omits the system prompt (the server keeps it).
  // With tools the caller sends a full transcript, and the contract is always
  // present defensively even if a continuation flag is passed.
  const head = continuation || !systems.length ? '' : `System instructions:\n${systems.join('\n\n')}`
  const middle = renderToolContract(tools)
  const tail = body ? `Conversation:\n${body}` : ''
  const reminder = renderToolReminder(tools)
  return [head, middle, tail, reminder].filter(Boolean).join('\n\n')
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

/** Compatibility helper: parse legacy envelopes and the new fenced protocol. */
export function parseToolEnvelope(text, tools) {
  if (typeof text !== 'string' || !Array.isArray(tools) || !tools.length) return undefined
  const bridge = createToolBridgeStream(tools)
  const events = [...bridge.push(text), ...bridge.finish()]
  const calls = events.filter((event) => event.type === 'tool-call').map((event) => ({ name: event.name, arguments: event.arguments }))
  if (calls.length) return { calls }
  return parseLegacyToolEnvelope(text, tools)
}
