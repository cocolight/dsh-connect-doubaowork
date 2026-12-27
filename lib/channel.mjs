/**
 * Strict per-account FIFO gate + jittered minimum-interval throttle.
 *
 * Unlike plugins that document serial access but default to 2, this enforces
 * DEFAULT_MAX_CONCURRENT = 1 so two streams on the same account never interleave
 * or truncate each other.
 */
export const DEFAULT_MAX_CONCURRENT = 1
export const DEFAULT_BUSY_WAIT_MS = 20_000
export const DEFAULT_MIN_INTERVAL_MS = 1_500
export const DEFAULT_JITTER_MS = 500

export class ChannelError extends Error {
  constructor(message, code, local = true) {
    super(message)
    this.name = 'ChannelError'
    this.code = code
    this.local = local
  }
}

export function createChannel({ maxConcurrent, busyWaitMs, minIntervalMs, jitterMs, now = Date.now, random = Math.random } = {}) {
  const readInt = (src, fallback, min, max) => {
    const raw = typeof src === 'function' ? src() : src
    const n = Number(raw)
    if (!Number.isFinite(n)) return fallback
    return Math.min(max, Math.max(min, Math.trunc(n)))
  }
  const limitOf = () => readInt(maxConcurrent, DEFAULT_MAX_CONCURRENT, 1, 4)
  const waitOf = () => readInt(busyWaitMs, DEFAULT_BUSY_WAIT_MS, 0, 120_000)
  const intervalOf = () => readInt(minIntervalMs, DEFAULT_MIN_INTERVAL_MS, 0, 60_000)
  const jitterOf = () => readInt(jitterMs, DEFAULT_JITTER_MS, 0, 15_000)

  let disposed = false
  const active = new Map()
  const lastSentAt = new Map()
  const queue = []
  const counters = { started: 0, completed: 0, busyRefusals: 0, aborted: 0, throttledMs: 0 }

  const runningOf = (key) => active.get(key) ?? 0
  const canRun = (key) => !disposed && runningOf(key) < limitOf()

  function sleepWithSignal(ms, signal) {
    if (ms <= 0) return Promise.resolve()
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(abortError())
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort)
        resolve()
      }, ms)
      const onAbort = () => {
        clearTimeout(timer)
        reject(abortError())
      }
      signal?.addEventListener('abort', onAbort, { once: true })
    })
  }

  function makeRelease(key) {
    let released = false
    return () => {
      if (released) return
      released = true
      active.set(key, Math.max(0, runningOf(key) - 1))
      counters.completed += 1
      pump()
    }
  }

  function drop(waiter) {
    const idx = queue.indexOf(waiter)
    if (idx < 0) return false
    queue.splice(idx, 1)
    if (waiter.timer) clearTimeout(waiter.timer)
    if (waiter.signal && waiter.onAbort) waiter.signal.removeEventListener('abort', waiter.onAbort)
    return true
  }

  function admit(waiter) {
    active.set(waiter.key, runningOf(waiter.key) + 1)
    counters.started += 1
    waiter.resolve(makeRelease(waiter.key))
  }

  function pump() {
    if (disposed) return
    for (let i = 0; i < queue.length;) {
      const w = queue[i]
      if (!canRun(w.key)) { i += 1; continue }
      queue.splice(i, 1)
      if (w.timer) clearTimeout(w.timer)
      if (w.signal && w.onAbort) w.signal.removeEventListener('abort', w.onAbort)
      if (w.signal?.aborted) {
        counters.aborted += 1
        w.reject(abortError())
        continue
      }
      admit(w)
    }
  }

  async function acquire(key = 'chat:default', { signal } = {}) {
    if (disposed) throw new ChannelError('连接通道已关闭。', 'DOUBAO_CHANNEL_DISPOSED')
    if (signal?.aborted) throw abortError()
    const release = await new Promise((resolve, reject) => {
      const waiter = { key, resolve, reject, signal }
      if (canRun(key)) { admit(waiter); return }
      const wait = waitOf()
      if (wait <= 0) {
        counters.busyRefusals += 1
        reject(new ChannelError('账号正忙：当前已有对话在进行中。', 'DOUBAO_BUSY'))
        return
      }
      waiter.timer = setTimeout(() => {
        drop(waiter)
        counters.busyRefusals += 1
        reject(new ChannelError(`账号正忙：排队超过 ${Math.round(wait / 1000)} 秒。`, 'DOUBAO_BUSY'))
      }, wait)
      if (signal) {
        waiter.onAbort = () => {
          if (!drop(waiter)) return
          counters.aborted += 1
          reject(abortError())
        }
        signal.addEventListener('abort', waiter.onAbort, { once: true })
      }
      queue.push(waiter)
    })

    // Apply jittered pacing per account before opening the upstream request.
    const prev = lastSentAt.get(key) ?? 0
    const baseGap = intervalOf()
    if (prev > 0 && baseGap > 0) {
      const target = baseGap + Math.floor(random() * jitterOf())
      const waitMs = target - (now() - prev)
      if (waitMs > 0) {
        try {
          await sleepWithSignal(waitMs, signal)
          counters.throttledMs += waitMs
        } catch (err) {
          release()
          throw err
        }
      }
    }
    lastSentAt.set(key, now())
    return release
  }

  function snapshot() {
    return {
      maxConcurrent: limitOf(),
      minIntervalMs: intervalOf(),
      jitterMs: jitterOf(),
      queued: queue.length,
      keys: Object.fromEntries(active),
      ...counters,
    }
  }

  function dispose() {
    disposed = true
    for (const w of queue.splice(0)) {
      if (w.timer) clearTimeout(w.timer)
      if (w.signal && w.onAbort) w.signal.removeEventListener('abort', w.onAbort)
      w.reject(new ChannelError('连接通道已关闭。', 'DOUBAO_CHANNEL_DISPOSED'))
    }
  }

  return { acquire, snapshot, dispose }
}

function abortError() {
  const error = new ChannelError('已取消。', 'aborted')
  error.name = 'AbortError'
  return error
}
