/**
 * DSH model adapter for dsh-connect-doubaowork.
 *
 * Combines:
 *  - Strict per-account serialization + jittered pacing (channel.mjs)
 *  - Persistent 710022004 risk circuit breaker (circuit.mjs)
 *  - Direct fast path + optional CDP relay fallback (upstream.mjs + relay.mjs)
 *  - True incremental continuation omitting repeated system & toolContract (prompt.mjs + session.mjs)
 *  - Retryable TRANSPORT mapping for mid-stream `terminated` errors
 *  - Minimal tool-envelope prefix buffering + structured `lastTurn` diagnostics
 */
import { createChannel } from './channel.mjs'
import { createCircuitBreaker } from './circuit.mjs'
import { accountIdOf } from './identity.mjs'
import { fitUnderBudget, isPromptTooLarge, parseToolEnvelope, DOUBAO_MAX_PROMPT_BYTES } from './prompt.mjs'
import { openRelayCompletion } from './relay.mjs'
import { continuationDelta, forgetSession, instructionsFingerprint, isContinuation, rememberSession, sessionFor, threadKeyOf } from './session.mjs'
import { TextReconciler } from './stream.mjs'
import { conversationIdOf, isInvalidParamError, isRiskError, openCompletion, UpstreamError } from './upstream.mjs'

const EFFORT_LEVEL = { low: '3', medium: '4', high: '5', xhigh: '6', max: '7' }
const ENVELOPE_PREFIXES = ['```json', '```JSON', '```', '{']

export function mayBeEnvelope(text) {
  const trimmed = String(text || '').replace(/^\s+/, '')
  if (trimmed === '') return true
  return ENVELOPE_PREFIXES.some((p) => p.startsWith(trimmed) || trimmed.startsWith(p))
}

const FAILURE_CODE_BY_KIND = {
  auth: 'AUTH',
  challenge: 'AUTH',
  risk: 'AUTH',
  'rate-limit': 'RATE_LIMIT',
  'invalid-param': 'INVALID_REQUEST',
}

const FAILURE_CODE_BY_CODE = {
  upstream_timeout: 'TIMEOUT',
  network_error: 'TRANSPORT',
  upstream_empty: 'EMPTY_RESPONSE',
  upstream_truncated: 'MALFORMED_RESPONSE',
}

export function toFailure(error) {
  if (error instanceof UpstreamError) {
    return {
      code: FAILURE_CODE_BY_KIND[error.kind] ?? FAILURE_CODE_BY_CODE[error.code] ?? String(error.code || 'upstream_error'),
      message: String(error.message || '豆包调用失败。'),
      ...(typeof error.status === 'number' ? { status: error.status } : {}),
      ...(error.local ? { local: true } : {}),
    }
  }
  return {
    code: error?.code ? String(error.code) : 'upstream_error',
    message: String(error?.message || '豆包调用失败。'),
    ...(error?.local ? { local: true } : {}),
  }
}

export class DoubaoWorkAdapter {
  providerInfo(provider) {
    return { id: provider, name: '豆包工作' }
  }

  attributionHeaders() {
    return {}
  }

  imageRequestPricing() {
    return undefined
  }

  async listModels(provider, state) {
    const catalog = state ?? (await this.store.read())
    return (catalog.models ?? [{ key: 'work-auto', name: '豆包工作自动' }]).map((m) => ({
      provider,
      id: m.key,
      name: m.name,
      inputModalities: ['text'],
    }))
  }

  async resolveModel(provider, id) {
    const state = await this.store.read()
    const models = await this.listModels(provider, state)
    const found = models.find((m) => m.id === id) ?? models[0]
    if (!found) throw new Error(`未知模型：${id}`)
    return found
  }

  async prepareCall(provider, id, signal) {
    if (signal?.aborted) throw new Error('aborted')
    const model = await this.resolveModel(provider, id)
    return { model, stream: (options) => this.stream({ ...options, model: id }) }
  }

  async conversationStats() {
    const state = await this.store.read()
    const now = Date.now()
    const entries = Object.entries(state.sessions ?? {}).filter(([, e]) => Number.isFinite(e?.at) && now - e.at <= 7 * 24 * 60 * 60 * 1000)
    return { active: entries.length }
  }

  constructor({ store, channel, circuit, config = {}, fetchImpl, relayImpl, baseUrl } = {}) {
    this.store = store
    this.config = config
    this.channel = channel ?? createChannel({
      maxConcurrent: () => this.config.maxConcurrent ?? 1,
      minIntervalMs: () => this.config.minIntervalMs ?? 1500,
      jitterMs: () => this.config.jitterMs ?? 500,
    })
    this.circuit = circuit ?? createCircuitBreaker({
      cooldownMs: () => (Number(this.config.riskCooldownMinutes ?? 60) * 60_000),
    })
    this.fetchImpl = fetchImpl
    this.relayImpl = relayImpl
    this.baseUrl = baseUrl
    this.lastTurn = null
  }

  providerRetryPolicy() {
    return {
      mode: 'normal',
      maxRetries: 2,
      // TRANSPORT covers normalized undici `terminated` / socket resets.
      // Risk control (710022004 / AUTH) is deliberately excluded.
      retryableCodes: ['RATE_LIMIT', 'TIMEOUT', 'TRANSPORT', 'EMPTY_RESPONSE', 'MALFORMED_RESPONSE', '429', '500', '502', '503', '504'],
      initialDelayMs: 800,
      maxDelayMs: 5000,
      jitterRatio: 0.2,
    }
  }

  async *stream(options) {
    const startedAt = Date.now()
    let ttftMs = 0
    const state = await this.store.read()
    const account = options.account ?? state.account
    if (!account) {
      yield { type: 'finish', reason: { kind: 'error', failure: { code: 'AUTH', message: '尚未配置豆包账号与同源身份快照。', local: true } } }
      return
    }
    const accountId = accountIdOf(account)
    const circ = await this.circuit.status(accountId)
    if (circ.open) {
      const mins = Math.max(1, Math.ceil(circ.remainingMs / 60_000))
      yield {
        type: 'finish',
        reason: { kind: 'error', failure: { code: 'AUTH', message: `本地风控熔断中（剩余约 ${mins} 分钟），请人工完成验证后再解除。`, local: true } },
      }
      return
    }

    const effortKey = options.reasoningEffort || this.config.defaultEffort || 'medium'
    const effortLevel = EFFORT_LEVEL[effortKey] || EFFORT_LEVEL.medium
    const key = threadKeyOf({ sessionId: options.sessionId, messages: options.messages })
    const fingerprint = instructionsFingerprint({ system: options.system, tools: options.tools })
    const entry = sessionFor(state, key)
    const sameAccount = !entry?.accountId || entry.accountId === accountId
    let useContinuation = sameAccount && isContinuation(options.messages, entry, fingerprint) && continuationDelta(options.messages, entry).length > 0

    const buildOutgoing = () => fitUnderBudget({
      messages: useContinuation ? continuationDelta(options.messages, entry) : options.messages,
      system: options.system,
      tools: options.tools,
      continuation: useContinuation,
    })
    let current = buildOutgoing()
    if (isPromptTooLarge(current.bytes)) {
      yield { type: 'finish', reason: { kind: 'error', failure: { code: 'CONTEXT_WINDOW_EXCEEDED', message: `context window exceeded: ${current.bytes} > ${DOUBAO_MAX_PROMPT_BYTES} bytes` } } }
      return
    }

    const release = await this.channel.acquire(`chat:${accountId}`, { signal: options.signal })
    let opened
    let transport = 'direct'
    let conversationId = ''
    let finished = false
    let answer = ''
    let reasoning = ''
    let holding = Boolean(options.tools?.length)
    let held = ''
    const reconciler = new TextReconciler()

    try {
      const req = {
        prompt: current.prompt,
        modelKey: options.model,
        effortLevel,
        conversationId: useContinuation ? entry?.conversationId ?? '' : '',
        continueConversation: useContinuation,
      }
      const openOpts = {
        signal: options.signal,
        timeoutMs: Number(this.config.requestTimeoutSeconds ?? 120) * 1000,
        idleTimeoutMs: Number(this.config.idleTimeoutSeconds ?? 45) * 1000,
        deepThink: this.config.deepThink === true,
        localSalt: state.localSalt,
        fetchImpl: this.fetchImpl,
        relayImpl: this.relayImpl,
        baseUrl: this.baseUrl,
      }

      try {
        opened = await openCompletion(account, req, openOpts)
      } catch (err) {
        if (isRiskError(err)) {
          await this.circuit.trip(accountId, err.code)
          if (this.config.autoRelayFallback !== false && this.relayImpl) {
            opened = await openRelayCompletion(account, req, openOpts)
            transport = 'relay'
          } else {
            throw err
          }
        } else {
          throw err
        }
      }

      for await (const frame of opened.frames) {
        if (frame.event === 'SSE_ACK' && !conversationId) {
          conversationId = conversationIdOf(frame.data) ?? ''
        }
        if (frame.event === 'SSE_REPLY_END' || frame.event === 'SSE_DONE') finished = true
        for (const piece of reconciler.feed(frame)) {
          if (!piece.text) continue
          if (!ttftMs) ttftMs = Date.now() - startedAt
          if (piece.kind === 'reasoning') {
            reasoning += piece.text
            yield { type: 'reasoning-delta', text: piece.text }
          } else {
            answer += piece.text
            if (!holding) {
              yield { type: 'text-delta', text: piece.text }
            } else {
              held += piece.text
              if (!mayBeEnvelope(held)) {
                holding = false
                yield { type: 'text-delta', text: held }
                held = ''
              }
            }
          }
        }
      }

      if (!finished && !options.signal?.aborted) {
        this.lastTurn = { transport, continuation: useContinuation, bytes: current.bytes, ttftMs, totalMs: Date.now() - startedAt, reason: 'upstream_truncated' }
        yield { type: 'finish', reason: { kind: 'error', failure: { code: 'MALFORMED_RESPONSE', message: '豆包事件流未收到结束标记即中断。' } } }
        return
      }

      if (conversationId && finished && key) {
        await this.store.update((draft) => {
          draft.sessions = rememberSession(draft.sessions, key, {
            conversationId,
            messageCount: (options.messages?.length ?? 0) + 1,
            instructions: fingerprint,
            accountId,
          })
          return draft
        })
      }

      const envelope = options.tools?.length ? parseToolEnvelope(answer, options.tools) : undefined
      if (!envelope && holding && held) {
        holding = false
        yield { type: 'text-delta', text: held }
        held = ''
      }
      this.lastTurn = {
        transport,
        continuation: useContinuation,
        bytes: current.bytes,
        ttftMs,
        totalMs: Date.now() - startedAt,
        reason: envelope ? 'tool-calls' : 'stop',
      }
      if (envelope) {
        yield { type: 'tool-calls', calls: envelope.calls }
        yield { type: 'finish', reason: { kind: 'tool-calls' } }
        return
      }
      yield { type: 'finish', reason: { kind: 'stop' } }
    } catch (error) {
      if (isRiskError(error)) await this.circuit.trip(accountId, error.code)
      if (useContinuation && isInvalidParamError(error) && key) {
        await this.store.update((draft) => { draft.sessions = forgetSession(draft.sessions, key); return draft })
      }
      const failure = toFailure(error)
      this.lastTurn = { transport, continuation: useContinuation, bytes: current.bytes, ttftMs, totalMs: Date.now() - startedAt, reason: failure.code }
      yield { type: 'finish', reason: { kind: 'error', failure } }
    } finally {
      try { opened?.dispose?.() } catch { /* ignore */ }
      release()
    }
  }
}
