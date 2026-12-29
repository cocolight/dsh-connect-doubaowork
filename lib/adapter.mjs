/**
 * DSH model adapter for dsh-connect-doubaowork.
 *
 * Official StreamChunk protocol:
 *  - block-start -> text-delta/reasoning-delta -> block-end (every start paired)
 *  - tool calls as block-start + block-end blocks
 *  - optional usage chunk before finish
 *  - finish is ALWAYS the last chunk
 */
import { randomUUID } from 'node:crypto'

import { createChannel } from './channel.mjs'
import { createCircuitBreaker } from './circuit.mjs'
import { createAuthLifecycle } from './auth-renewal.mjs'
import { accountIdOf } from './identity.mjs'
import { effectiveModelProfiles } from './model-preferences.mjs'
import { activeAccountIdOf, cooldownOf, isAccountSpecific, markFailure, markSuccess, selectCandidates } from './pool.mjs'
import { fitUnderBudget, isPromptTooLarge, DOUBAO_MAX_PROMPT_BYTES } from './prompt.mjs'
import { createToolBridgeStream } from './tool-bridge.mjs'
import { openRelayCompletion } from './relay.mjs'
import { continuationDelta, forgetSession, instructionsFingerprint, isContinuation, rememberSession, sessionFor, threadKeyOf } from './session.mjs'
import { buildGeneralTaskParam, identityParamsOf, runToolLocalResponder } from './task-mode.mjs'
import { TextReconciler } from './stream.mjs'
import { conversationIdOf, isAuthError, isInvalidParamError, isRiskError, openCompletion, UpstreamError } from './upstream.mjs'

const EFFORT_LEVEL = { low: '3', medium: '4', high: '5', xhigh: '6', max: '7' }
const ENVELOPE_PREFIXES = ['```json', '```JSON', '```', '{']

export function mayBeEnvelope(text) {
  const trimmed = String(text || '').replace(/^\s+/, '')
  if (trimmed === '') return true
  return ENVELOPE_PREFIXES.some((p) => p.startsWith(trimmed) || trimmed.startsWith(p))
}

export function estimateTokens(text) {
  const s = String(text || '')
  let cjk = 0
  let other = 0
  for (const ch of s) {
    if (ch.codePointAt(0) > 0x2e7f) cjk += 1
    else other += 1
  }
  return cjk + Math.ceil(other / 4)
}

const FAILURE_CODE_BY_KIND = {
  auth: 'AUTH', challenge: 'AUTH', risk: 'AUTH',
  'rate-limit': 'RATE_LIMIT', 'invalid-param': 'INVALID_REQUEST',
}
const FAILURE_CODE_BY_CODE = {
  upstream_timeout: 'TIMEOUT', network_error: 'TRANSPORT',
  upstream_empty: 'EMPTY_RESPONSE', upstream_truncated: 'MALFORMED_RESPONSE',
}

export function toFailure(error) {
  if (error instanceof UpstreamError) {
    return {
      code: error.local ? String(error.code || 'local_error') : (FAILURE_CODE_BY_KIND[error.kind] ?? FAILURE_CODE_BY_CODE[error.code] ?? String(error.code || 'upstream_error')),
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
  providerInfo(provider) { return { id: provider, name: '豆包工作' } }
  attributionHeaders() { return {} }
  imageRequestPricing() { return undefined }

  resolveProfile(state, id) {
    const { catalog, profiles } = effectiveModelProfiles(state, this.config.defaultEffort || 'medium', this.config.deepThink === true)
    const lookup = (profile) => ({ profile, model: catalog.find((entry) => entry.key === profile.key) })
    return lookup(profiles.find((profile) => profile.key === id) ?? profiles.find((profile) => profile.visible) ?? profiles[0])
  }

  modelInfo(provider, model, profile) {
    return {
      provider, id: profile.key, name: model.name,
      description: model.rateText || '',
      // A true value is a user-declared capability for the host; this adapter
      // still transmits text only and renders a non-transmission placeholder.
      inputModalities: profile.supportsImages ? ['text', 'image'] : ['text'],
      ...(model.window > 0 ? { context: { contextWindow: model.window } } : {}),
      reasoning: {
        efforts: profile.efforts.map((effort) => ({ id: effort, name: effort })),
        defaultEffort: profile.defaultEffort,
      },
      ...(model.rateText ? { badge: { text: model.rateText, tone: 'neutral' } } : {}),
    }
  }

  async listModels(provider, state) {
    const snapshot = state ?? (await this.store.read())
    const { catalog, profiles } = effectiveModelProfiles(snapshot, this.config.defaultEffort || 'medium', this.config.deepThink === true)
    return profiles
      .filter((profile) => profile.visible)
      .map((profile) => this.modelInfo(provider, catalog.find((entry) => entry.key === profile.key), profile))
  }

  async resolveModel(provider, id, signal) {
    if (signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' })
    const state = await this.store.read()
    const { profile, model } = this.resolveProfile(state, id)
    if (!profile || !model) throw new Error(`未知模型：${id}`)
    return this.modelInfo(provider, model, profile)
  }

  async prepareCall(provider, id, signal) {
    if (signal?.aborted) throw new Error('aborted')
    const state = await this.store.read()
    const { profile, model } = this.resolveProfile(state, id)
    if (!profile || !model) throw new Error(`未知模型：${id}`)
    const modelInfo = this.modelInfo(provider, model, profile)
    return { model: modelInfo, stream: (options) => this.stream({ ...options, model: profile.key, modelProfile: profile }) }
  }

  async conversationStats() {
    const state = await this.store.read()
    const now = Date.now()
    const entries = Object.entries(state.sessions ?? {}).filter(([, e]) => Number.isFinite(e?.at) && now - e.at <= 7 * 24 * 60 * 60 * 1000)
    return { active: entries.length }
  }

  constructor({ store, channel, circuit, config = {}, fetchImpl, relayImpl, baseUrl, auth } = {}) {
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
    this.auth = auth ?? createAuthLifecycle({ store })
    this.lastTurn = null
    this.traffic = new Map()
    // Accounts that already preferred direct and succeeded through relay after a risk signal.
    // Kept only in memory so the next turn does not repeat the known-bad direct path.
    this.relayPreferredAccounts = new Set()
  }

  noteTraffic(accountId, transport, outcome) {
    const key = accountId + '\u0000' + transport
    let row = this.traffic.get(key)
    if (!row) { row = { account: accountId, transport, attempts: 0, successes: 0, risks: 0, otherFailures: 0 }; this.traffic.set(key, row) }
    if (Object.prototype.hasOwnProperty.call(row, outcome)) row[outcome] += 1
  }

  /** In-memory counts since this adapter started; never includes prompts, responses or credentials. */
  trafficSnapshot() {
    const rate = (count, attempts) => attempts > 0 ? Math.round((count / attempts) * 1000) / 10 : 0
    return [...this.traffic.values()]
      .map((row) => ({ ...row, successRate: rate(row.successes, row.attempts), riskRate: rate(row.risks, row.attempts) }))
      .sort((a, b) => a.account.localeCompare(b.account) || a.transport.localeCompare(b.transport))
  }

  providerRetryPolicy() {
    return {
      mode: 'normal',
      maxRetries: 2,
      retryableCodes: ['RATE_LIMIT', 'TIMEOUT', 'TRANSPORT', 'EMPTY_RESPONSE', 'MALFORMED_RESPONSE', '429', '500', '502', '503', '504'],
      initialDelayMs: 800,
      maxDelayMs: 5000,
      jitterRatio: 0.2,
    }
  }

  /**
   * Path two fallback: submit one work-task request after path one produced no
   * tool call, then poll tool_local commands and map them to declared DSH tools.
   * Never throws; returns a non-sensitive diagnostic marker.
   */
  async runTaskFallback({ account, prompt, modelKey, effortLevel, openOptsBase, tools, workspaceRoot, signal }) {
    let opened
    try {
      const localSalt = openOptsBase.localSalt || ''
      const ident = identityParamsOf(account, localSalt)
      const uniqueKey = randomUUID()
      const taskParam = buildGeneralTaskParam({
        localMessageId: uniqueKey,
        workspace: workspaceRoot || process.cwd(),
        deviceId: ident.deviceId,
        appId: ident.appId,
      })
      opened = await openCompletion(account, {
        prompt,
        modelKey,
        effortLevel,
        conversationId: '',
        continueConversation: false,
      }, {
        ...openOptsBase,
        taskMode: true,
        taskParam,
        signal,
      })
      for await (const _frame of opened.frames) { /* consume the task turn before polling */ }
      const result = await runToolLocalResponder({
        account, localSalt, uniqueKey, tools,
        workspaceRoot: workspaceRoot || process.cwd(),
        fetchImpl: this.fetchImpl, signal,
      })
      return {
        used: true,
        status: result.status,
        reason: result.reason,
        commands: result.commands,
        mapped: result.mapped,
        calls: result.calls,
      }
    } catch (error) {
      return { used: true, status: 'failed', reason: String(error?.code || 'task_error') }
    } finally {
      try { opened?.dispose?.() } catch { /* ignore */ }
    }
  }

  async *stream(options) {
    const startedAt = Date.now()
    let ttftMs = 0
    const state = await this.store.read()
    const explicitAccount = options.account

    const key = threadKeyOf({ sessionId: options.sessionId, messages: options.messages })
    const fingerprint = instructionsFingerprint({ system: options.system, tools: options.tools })
    const entry = sessionFor(state, key)

    const blockedSet = new Set()
    const allPool = explicitAccount ? [explicitAccount] : (state.accounts?.length ? state.accounts : (state.account ? [state.account] : []))
    for (const a of allPool) {
      const id = accountIdOf(a)
      if ((await this.circuit.status(id)).open || cooldownOf(id)) blockedSet.add(id)
      if (this.auth && !this.auth.isRoutable(a)) blockedSet.add(id)
    }
    const candidates = explicitAccount ? [explicitAccount] : selectCandidates(state, {
      threadAccountId: entry?.accountId,
      activeAccountId: activeAccountIdOf(state),
      isUnavailable: (id) => blockedSet.has(id),
    })
    if (!candidates.length) {
      const anyConfigured = allPool.length > 0
      const authBlocked = allPool.some((a) => this.auth && !this.auth.isRoutable(a))
      yield {
        type: 'finish',
        reason: { kind: 'error', failure: { code: authBlocked ? 'AUTH' : (anyConfigured ? 'RATE_LIMIT' : 'AUTH'), message: !anyConfigured ? '尚未配置豆包账号与同源身份快照。' : (authBlocked ? '账号登录已失效或已过期，请重新登录后再试。' : (state.pool?.enabled === false ? '当前账号暂不可用，且已关闭账号池自动切换。' : '所有账号都在冷却中或正忙，请稍后或解除熔断后重试。')), local: true } },
      }
      return
    }

    const profile = options.modelProfile ?? this.resolveProfile(state, options.model).profile
    const allowedEfforts = profile?.efforts ?? Object.keys(EFFORT_LEVEL)
    const requestedEffort = options.reasoningEffort || options.reasoning?.effort
    const effortKey = allowedEfforts.includes(requestedEffort)
      ? requestedEffort
      : (allowedEfforts.includes(profile?.defaultEffort) ? profile.defaultEffort : allowedEfforts[0])
    const effortLevel = EFFORT_LEVEL[effortKey] || EFFORT_LEVEL.medium
    const modelKey = profile?.key || options.model
    const openOptsBase = {
      signal: options.signal,
      timeoutMs: Number(this.config.requestTimeoutSeconds ?? 120) * 1000,
      idleTimeoutMs: Number(this.config.idleTimeoutSeconds ?? 45) * 1000,
      deepThink: typeof profile?.deepThink === 'boolean' ? profile.deepThink : this.config.deepThink === true,
      localSalt: state.localSalt,
      fetchImpl: this.fetchImpl,
      relayImpl: this.relayImpl,
      baseUrl: this.baseUrl,
    }

    let lastFailure
    let lastBusy
    const autoSwitchOnRisk = this.config.autoSwitchOnRisk === true
    if (!autoSwitchOnRisk) this.relayPreferredAccounts.clear()
    // Initial candidates each get one attempt. With autoSwitchOnRisk enabled, a direct
    // risk response may insert one same-account relay attempt immediately after it.
    const attempts = candidates.map((candidate) => ({ candidate, transport: null, riskRetry: false }))
    for (let attemptIndex = 0; attemptIndex < attempts.length; attemptIndex++) {
      const attempt = attempts[attemptIndex]
      const { candidate } = attempt
      const accountId = accountIdOf(candidate)
      const transport = attempt.transport ?? ((this.config.preferRelay === true || (autoSwitchOnRisk && this.relayPreferredAccounts.has(accountId))) ? 'relay' : 'direct')
      let account = candidate
      if (!explicitAccount) {
        // Use the newest hydrated snapshot for each attempt so cookies rotated
        // by a previous response are visible immediately.
        const latest = await this.store.read()
        const fresh = (latest.accounts ?? []).find((a) => accountIdOf(a) === accountId)
        if (!fresh || fresh.disabled) continue
        if (this.auth && !this.auth.isRoutable(fresh)) continue
        if (!attempt.riskRetry && cooldownOf(accountId)) continue
        account = fresh
      }
      // A same-account relay retry is intentionally allowed through the newly opened
      // circuit once; all fresh candidates and later turns still honor the breaker.
      if (!attempt.riskRetry) {
        const circ = await this.circuit.status(accountId)
        if (circ.open) continue
      }

      const sameAccount = !entry?.accountId || entry.accountId === accountId
      // Tool turns always resend the full transcript plus the tool contract: the
      // server-side thread proved unreliable at retaining instructions/context,
      // which silently turned later turns into plain chat. Plain chat keeps the
      // incremental continuation optimization.
      let useContinuation = !(options.tools?.length) && sameAccount && isContinuation(options.messages, entry, fingerprint) && continuationDelta(options.messages, entry).length > 0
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

      let release
      try {
        release = await this.channel.acquire(`chat:${accountId}`, { signal: options.signal })
      } catch (error) {
        if (error?.code === 'DOUBAO_BUSY') { lastBusy = { error, accountId }; lastFailure = undefined; continue }
        if (error?.name === 'AbortError') throw error
        const failure = toFailure(error)
        yield { type: 'finish', reason: { kind: 'error', failure } }
        return
      }
      let opened
      let conversationId = ''
      let finished = false
      let answer = ''
      let reasoning = ''
      let nextIndex = 0
      let textOpen = false
      let textIndex = -1
      let textBlock = ''
      let reasoningOpen = false
      let reasoningIndex = -1
      let reasoningBlock = ''
      let emittedContent = false
      const reconciler = new TextReconciler()
      const bridge = options.tools?.length ? createToolBridgeStream(options.tools) : null
      let deferEvents = false
      const deferred = []
      let toolCallCount = 0
      let sessionPersistFailed = false
      let buffering = this.config.taskModeFallback === true && Boolean(bridge)
      const buffer = []
      let taskFallback = null
      function* maybeBuffer(chunk) {
        if (buffering) buffer.push(chunk)
        else yield chunk
      }
      function* flushBuffer() {
        buffering = false
        for (const chunk of buffer) yield chunk
        buffer.length = 0
      }

      function* ensureText() {
        if (textOpen) return
        textIndex = nextIndex++
        textOpen = true
        emittedContent = true
        yield* maybeBuffer({ type: 'block-start', index: textIndex, blockType: 'text' })
      }
      function* appendVisible(text) {
        if (!text) return
        yield* ensureText()
        textBlock += text
        answer += text
        yield* maybeBuffer({ type: 'text-delta', index: textIndex, text })
      }
      function* closeText() {
        if (!textOpen) return
        const block = { type: 'text', text: textBlock }
        const index = textIndex
        textOpen = false
        textIndex = -1
        textBlock = ''
        yield* maybeBuffer({ type: 'block-end', index, block })
      }
      function* appendReasoning(text) {
        if (!text) return
        if (!reasoningOpen) {
          reasoningIndex = nextIndex++
          reasoningOpen = true
          reasoningBlock = ''
          emittedContent = true
          yield* maybeBuffer({ type: 'block-start', index: reasoningIndex, blockType: 'reasoning' })
        }
        reasoningBlock += text
        reasoning += text
        yield* maybeBuffer({ type: 'reasoning-delta', index: reasoningIndex, text })
      }
      function* closeReasoning() {
        if (!reasoningOpen) return
        const block = { type: 'reasoning', text: reasoningBlock }
        const index = reasoningIndex
        reasoningOpen = false
        reasoningIndex = -1
        reasoningBlock = ''
        yield* maybeBuffer({ type: 'block-end', index, block })
      }
      function* emitCall(name, args) {
        yield* closeReasoning()
        yield* closeText()
        const idx = nextIndex++
        const id = 'call_' + Math.random().toString(36).slice(2, 12)
        emittedContent = true
        toolCallCount += 1
        yield* maybeBuffer({ type: 'block-start', index: idx, blockType: 'tool-call' })
        yield* maybeBuffer({ type: 'block-end', index: idx, block: { type: 'tool-call', id, name, arguments: args } })
      }
      function* emitDeferredEvent(event) {
        if (event.type === 'text') yield* appendVisible(event.text)
        else if (event.type === 'tool-call') yield* emitCall(event.name, event.arguments)
      }

      try {
        const req = {
          prompt: current.prompt,
          modelKey,
          effortLevel,
          conversationId: useContinuation ? entry?.conversationId ?? '' : '',
          continueConversation: useContinuation,
        }
        const sentCookies = { ...(account.cookies ?? {}) }
        const openOpts = this.auth
          ? { ...openOptsBase, onResponseCookies: (updates) => this.auth.applyResponseCookies(accountId, sentCookies, updates) }
          : openOptsBase
        // Each attempt uses exactly one transport. Automatic risk switching is opt-in and
        // queues a separate, independently checked attempt instead of replaying inside a request.
        this.noteTraffic(accountId, transport, 'attempts')
        opened = transport === 'relay'
          ? await openRelayCompletion(account, req, openOpts)
          : await openCompletion(account, req, openOpts)

        for await (const frame of opened.frames) {
          if (frame.event === 'SSE_ACK' && !conversationId) {
            conversationId = conversationIdOf(frame.data) ?? ''
          }
          if (frame.event === 'SSE_REPLY_END' || frame.event === 'SSE_DONE') finished = true
          for (const piece of reconciler.feed(frame)) {
            if (!piece.text) continue
            if (!ttftMs) ttftMs = Date.now() - startedAt
            if (piece.kind === 'reasoning') {
              yield* appendReasoning(piece.text)
              continue
            }
            if (!bridge) {
              yield* appendVisible(piece.text)
              continue
            }
            for (const event of bridge.push(piece.text)) {
              if (!deferEvents && event.type === 'text') {
                yield* appendVisible(event.text)
              } else {
                if (event.type === 'tool-call') deferEvents = true
                deferred.push(event)
              }
            }
          }
        }

        if (finished && !options.signal?.aborted) {
          this.noteTraffic(accountId, transport, 'successes')
          if (autoSwitchOnRisk && attempt.riskRetry) {
            // The direct path was flagged but this account succeeded through real relay.
            // Prefer that stable path on later turns and clear the path-specific cooldown.
            this.relayPreferredAccounts.add(accountId)
            await this.circuit.resume(accountId)
          }
        }
        if (!finished && !options.signal?.aborted) {
          yield* flushBuffer()
          yield* closeReasoning()
          yield* closeText()
          this.lastTurn = { account: accountId.slice(0, 8), transport, continuation: useContinuation, bytes: current.bytes, ttftMs, totalMs: Date.now() - startedAt, reason: 'upstream_truncated' }
          yield { type: 'finish', reason: { kind: 'error', failure: { code: 'MALFORMED_RESPONSE', message: '豆包事件流未收到结束标记即中断。' } } }
          return
        }

        // Tool-call events are held until the upstream turn finishes cleanly, so
        // a dropped stream can never execute a call that was only half confirmed.
        if (bridge && finished && !options.signal?.aborted) {
          for (const event of bridge.finish()) {
            if (!deferEvents && event.type === 'text') {
              yield* appendVisible(event.text)
            } else {
              if (event.type === 'tool-call') deferEvents = true
              deferred.push(event)
            }
          }
          if (deferEvents) {
            for (const event of deferred) yield* emitDeferredEvent(event)
            deferred.length = 0
          }
        }

        if (buffering && finished && !options.signal?.aborted && toolCallCount === 0) {
          taskFallback = await this.runTaskFallback({
            account,
            prompt: current.prompt,
            modelKey,
            effortLevel,
            openOptsBase,
            tools: options.tools,
            workspaceRoot: options.workspaceRoot,
            signal: options.signal,
          })
          if (taskFallback?.calls?.length) {
            // Close buffered path-one blocks before discarding them so no orphan
            // block-end is emitted, then start clean block indices for path two.
            yield* closeReasoning()
            yield* closeText()
            buffer.length = 0
            nextIndex = 0
            buffering = false
            for (const call of taskFallback.calls) yield* emitCall(call.name, call.arguments)
          }
        }

        if (conversationId && finished && key) {
          try {
            await this.store.update((draft) => {
              draft.sessions = rememberSession(draft.sessions, key, {
                conversationId,
                messageCount: (options.messages?.length ?? 0) + 1,
                instructions: fingerprint,
                accountId,
              })
              return draft
            })
          } catch {
            // Session memory only optimizes later continuation. Once the upstream
            // turn is complete, a persistence failure must not discard confirmed
            // text/tool calls or turn a successful finish into an error.
            sessionPersistFailed = true
          }
        }

        const bridgeStats = bridge ? bridge.stats() : null
        markSuccess(accountId)
        this.auth?.noteSuccess(accountId)

        yield* flushBuffer()
        yield* closeReasoning()
        yield* closeText()

        if (toolCallCount > 0) {
          this.lastTurn = {
            account: accountId.slice(0, 8), transport, continuation: useContinuation, bytes: current.bytes, ttftMs, totalMs: Date.now() - startedAt,
            reason: 'tool-calls',
            ...(bridgeStats ? { toolBridge: bridgeStats } : {}),
            ...(sessionPersistFailed ? { sessionPersistence: 'failed' } : {}),
            ...(taskFallback ? { taskFallback: { used: true, status: taskFallback.status, reason: taskFallback.reason, commands: taskFallback.commands, mapped: taskFallback.mapped } } : {}),
          }
          yield { type: 'finish', reason: { kind: 'tool-calls' } }
          return
        }

        if (this.config.estimateUsage !== false && (answer || reasoning)) {
          const inputTokens = estimateTokens(current.prompt)
          const outputTokens = estimateTokens(answer) + estimateTokens(reasoning)
          yield { type: 'usage', usage: { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens } }
        }
        this.lastTurn = {
          account: accountId.slice(0, 8),
          transport, continuation: useContinuation, bytes: current.bytes, ttftMs, totalMs: Date.now() - startedAt,
          reason: 'stop',
          ...(bridgeStats ? { toolBridge: bridgeStats } : {}),
          ...(sessionPersistFailed ? { sessionPersistence: 'failed' } : {}),
          ...(taskFallback ? { taskFallback: { used: true, status: taskFallback.status, reason: taskFallback.reason, commands: taskFallback.commands, mapped: taskFallback.mapped } } : {}),
        }
        yield { type: 'finish', reason: { kind: 'stop' } }
        return
      } catch (error) {
        yield* closeReasoning()
        yield* closeText()
        const upstreamRisk = isRiskError(error) && !error.local
        if (upstreamRisk) {
          await this.circuit.trip(accountId, error.code)
          this.noteTraffic(accountId, transport, 'risks')
          if (transport === 'relay') this.relayPreferredAccounts.delete(accountId)
        } else if (error?.name !== 'AbortError') {
          this.noteTraffic(accountId, transport, 'otherFailures')
        }
        if (isAuthError(error)) this.auth?.noteAuthFailure(accountId)
        else if (!error?.local) markFailure(accountId, error)
        if (useContinuation && isInvalidParamError(error) && key) {
          try {
            await this.store.update((draft) => { draft.sessions = forgetSession(draft.sessions, key); return draft })
          } catch { sessionPersistFailed = true /* keep reporting the original upstream error */ }
        }
        const failure = toFailure(error)
        // A fallback can only happen before any visible block exists. After commit,
        // appending another attempt would silently mix two completions under the same blocks.
        // By default a risk signal ends the turn immediately. Only the explicit opt-in may
        // queue a same-account relay retry or move to another eligible account.
        if (autoSwitchOnRisk && !emittedContent) {
          if (upstreamRisk && transport === 'direct' && !attempt.riskRetry) {
            attempts.splice(attemptIndex + 1, 0, { candidate, transport: 'relay', riskRetry: true })
            lastFailure = { failure, accountId, transport, useContinuation, current, ttftMs }
            continue
          }
          if (upstreamRisk || (attempt.riskRetry && error?.local)) {
            lastFailure = { failure, accountId, transport, useContinuation, current, ttftMs }
            continue
          }
        }
        if (isAccountSpecific(error) && !isRiskError(error) && !emittedContent) {
          lastFailure = { failure, accountId, transport, useContinuation, current, ttftMs }
          continue
        }
        this.lastTurn = { account: accountId.slice(0, 8), transport, continuation: useContinuation, bytes: current.bytes, ttftMs, totalMs: Date.now() - startedAt, reason: failure.code, ...(sessionPersistFailed ? { sessionPersistence: 'failed' } : {}), ...(taskFallback ? { taskFallback: { used: true, status: taskFallback.status, reason: taskFallback.reason, commands: taskFallback.commands, mapped: taskFallback.mapped } } : {}) }
        yield { type: 'finish', reason: { kind: 'error', failure } }
        return
      } finally {
        try { opened?.dispose?.() } catch { /* ignore */ }
        release()
      }
    }
    if (lastFailure) {
      this.lastTurn = {
        account: lastFailure.accountId.slice(0, 8), transport: lastFailure.transport,
        continuation: lastFailure.useContinuation, bytes: lastFailure.current.bytes,
        ttftMs: lastFailure.ttftMs, totalMs: Date.now() - startedAt, reason: lastFailure.failure.code,
      }
      yield { type: 'finish', reason: { kind: 'error', failure: lastFailure.failure } }
      return
    }
    if (lastBusy) {
      yield { type: 'finish', reason: { kind: 'error', failure: toFailure(lastBusy.error) } }
      return
    }
    yield { type: 'finish', reason: { kind: 'error', failure: { code: 'AUTH', message: '所有候选账号均不可用或已失效。', local: true } } }
  }
}
