import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  awaitFreshBrowserLogin, buildAccountFromSnapshot, captureVerifiedAccount, completeBrowserLogin,
  cookiesFromCdp, parseCookieHeader, pickIdentityQuery, resetLoginBrowserSession, saveCapturedAccount,
} from '../lib/capture.mjs'
import { createStateStore } from '../lib/store.mjs'
import { accountIdOf, validateIdentity } from '../lib/identity.mjs'
import { quotaHasUsableEntitlement, UpstreamError } from '../lib/upstream.mjs'

test('parseCookieHeader splits cookie pairs', () => {
  const jar = parseCookieHeader('sessionid=abc123; uid_tt=100000000001; passport_csrf_token=tok')
  assert.equal(jar.sessionid, 'abc123')
  assert.equal(jar.uid_tt, '100000000001')
  assert.equal(jar.passport_csrf_token, 'tok')
})

test('cookiesFromCdp filters to doubao domains', () => {
  const jar = cookiesFromCdp([
    { name: 'sessionid', value: 's1', domain: '.doubao.com' },
    { name: 'other', value: 'x', domain: '.example.com' },
  ])
  assert.deepEqual(jar, { sessionid: 's1' })
})

test('pickIdentityQuery strips one-time params and keeps stable identity fields', () => {
  const q = pickIdentityQuery({ aid: '497858', device_id: '123456789012345678', msToken: 'secret', a_bogus: 'x', web_tab_id: 'tab', fp: 'verify_abc' })
  assert.equal(q.aid, '497858')
  assert.equal(q.device_id, '123456789012345678')
  assert.equal('msToken' in q, false)
  assert.equal('a_bogus' in q, false)
  assert.equal('web_tab_id' in q, false)
})

test('buildAccountFromSnapshot creates valid same-origin web identity', () => {
  const account = buildAccountFromSnapshot({
    cookies: { sessionid: 's1', uid_tt: '100000000001' },
    requestUrl: 'https://www.doubao.com/chat/completion?aid=497858&device_id=123456789012345678&msToken=secret',
    requestHeaders: {
      'User-Agent': 'Mozilla/5.0 Chrome/140.0 Safari/537.36',
      Referer: 'https://www.doubao.com/chat/',
      'sec-ch-ua': '"Chromium";v="140"',
      'sec-ch-ua-platform': '"Windows"',
    },
    source: 'web',
  })
  assert.equal(account.identity.source, 'web')
  assert.equal(account.identity.secChUa, '"Chromium";v="140"')
  assert.equal('msToken' in account.identity.query, false)
  assert.equal(validateIdentity(account).ok, true)
})

test('saveCapturedAccount validates and persists account', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dbw-capture-'))
  try {
    const store = createStateStore(join(dir, 'state.json'))
    const account = {
      cookies: { uid_tt: '100000000001' },
      identity: {
        source: 'web',
        userAgent: 'Mozilla/5.0 Chrome/140.0 Safari/537.36',
        referer: 'https://www.doubao.com/chat/',
        query: { aid: '497858' },
      },
    }
    const res = await saveCapturedAccount(account, { store })
    assert.equal(res.source, 'web')
    const state = await store.read()
    assert.equal(state.account.identity.source, 'web')
    await assert.rejects(() => saveCapturedAccount({ cookies: {}, identity: { source: 'web', userAgent: 'SamanthaDoubao', referer: 'chrome://doubao-chat/' } }, { store }))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('accountFromFingerprint adopts web identity and sanitizes query', async () => {
  const { accountFromFingerprint } = await import('../lib/capture.mjs')
  const acc = accountFromFingerprint({
    userAgent: 'Mozilla/5.0 Chrome/147.0 Safari/537.36',
    referer: 'https://www.doubao.com/chat/',
    secChUa: '"Chromium";v="147"',
    query: { aid: '497858', device_id: '123456789012345678', msToken: 'secret', web_tab_id: 'tab', web_platform: 'browser' },
  })
  assert.equal(acc.identity.source, 'web')
  assert.equal(acc.identity.query.aid, '497858')
  assert.equal(acc.identity.query.web_platform, 'browser')
  assert.equal('msToken' in acc.identity.query, false)
  assert.equal('web_tab_id' in acc.identity.query, false)
})

function capturedAccount(sessionid) {
  return {
    cookies: { sessionid, sessionid_ss: `${sessionid}-ss`, uid_tt: '100000000001', user_token: 'original-user-token' },
    identity: {
      source: 'web',
      userAgent: 'Mozilla/5.0 Chrome/140.0 Safari/537.36',
      referer: 'https://www.doubao.com/chat/',
      origin: 'https://www.doubao.com',
      query: { aid: '497858' },
    },
    auth: { version: 1, origin: 'browser', observedAt: 1, cookies: {} },
  }
}

const authRejected = () => new UpstreamError('豆包登录已失效，请重新登录并刷新身份快照。', { code: '710012001', kind: 'auth' })

test('captureVerifiedAccount retries until the rotated cookie jar is accepted', async () => {
  let clock = 0
  let attempts = 0
  const sleeps = []
  const stale = capturedAccount('pre-rotation-session')
  const fresh = capturedAccount('rotated-session')
  const result = await captureVerifiedAccount({
    localSalt: 'salt-value',
    timeoutMs: 5000,
    retryMs: 1200,
    now: () => clock,
    sleepImpl: async (ms) => { sleeps.push(ms); clock += ms },
    captureImpl: async () => { attempts += 1; return attempts === 1 ? stale : fresh },
    probeImpl: async (account, options) => {
      assert.equal(options.localSalt, 'salt-value')
      assert.ok(options.signal instanceof AbortSignal)
      assert.equal(typeof options.onResponseCookies, 'function')
      if (account === stale) throw authRejected()
      return { remainingAmount: 1 }
    },
  })
  assert.equal(attempts, 2)
  assert.deepEqual(sleeps, [1200])
  assert.equal(result.account, fresh)
  assert.equal(result.verification, 'quota')
  assert.equal(result.attempts, 2)
})

test('captureVerifiedAccount never returns an auth-rejected snapshot before timeout', async () => {
  let clock = 0
  let attempts = 0
  const sleeps = []
  const stale = capturedAccount('still-stale-session')
  await assert.rejects(
    captureVerifiedAccount({
      timeoutMs: 2500,
      retryMs: 1000,
      now: () => clock,
      sleepImpl: async (ms) => { sleeps.push(ms); clock += ms },
      captureImpl: async () => { attempts += 1; return stale },
      probeImpl: async () => { throw authRejected() },
    }),
    (err) => {
      assert.equal(err.code, 'LOGIN_VALIDATION_FAILED')
      assert.match(err.message, /登录已失效/)
      assert.match(err.message, /本次登录未保存/)
      assert.match(err.message, /保持浏览器窗口打开/)
      return true
    },
  )
  assert.equal(attempts, 3)
  assert.deepEqual(sleeps, [1000, 1000, 500])
})

test('captureVerifiedAccount stops immediately when the browser closes', async () => {
  let attempts = 0
  let sleeps = 0
  const gone = Object.assign(new Error('专用登录浏览器已关闭。'), { code: 'BROWSER_GONE' })
  await assert.rejects(
    captureVerifiedAccount({
      timeoutMs: 30_000,
      retryMs: 1500,
      captureImpl: async () => { attempts += 1; throw gone },
      probeImpl: async () => { throw new Error('probe must not run without a browser') },
      sleepImpl: async () => { sleeps += 1 },
    }),
    (err) => {
      assert.equal(err.code, 'BROWSER_GONE')
      assert.match(err.message, /重新扫码/)
      assert.match(err.message, /本次登录未保存/)
      return true
    },
  )
  assert.equal(attempts, 1)
  assert.equal(sleeps, 0)
})

test('captureVerifiedAccount honours cancellation between retries', async () => {
  let clock = 0
  let attempts = 0
  await assert.rejects(
    captureVerifiedAccount({
      timeoutMs: 5000,
      retryMs: 500,
      now: () => clock,
      sleepImpl: async (ms) => { clock += ms },
      captureImpl: async () => { attempts += 1; return capturedAccount('cancelled-session') },
      probeImpl: async () => { throw authRejected() },
      shouldStop: () => clock >= 500,
    }),
    (err) => err.code === 'LOGIN_CANCELLED',
  )
  assert.equal(attempts, 1)
  assert.equal(clock, 500)
})

test('captureVerifiedAccount merges renewable response rotations only', async () => {
  const original = capturedAccount('pre-probe-session')
  const result = await captureVerifiedAccount({
    timeoutMs: 1000,
    retryMs: 10,
    now: () => 0,
    captureImpl: async () => original,
    probeImpl: async (_account, options) => {
      await options.onResponseCookies([
        { name: 'sessionid', value: 'response-rotated-session', expiresAt: 123456, session: false, deleted: false },
        { name: 'user_token', value: 'must-not-be-merged', expiresAt: 123456, session: false, deleted: false },
      ])
      return { remainingAmount: 1 }
    },
  })
  assert.notEqual(result.account, original)
  assert.equal(result.account.cookies.sessionid, 'response-rotated-session')
  assert.equal(result.account.cookies.user_token, 'original-user-token')
  assert.equal(result.account.auth.lastRotatedAt, 0)
})

test('captureVerifiedAccount treats recognized non-auth upstream codes as not expired', async () => {
  let attempts = 0
  const account = capturedAccount('risk-limited-session')
  const result = await captureVerifiedAccount({
    captureImpl: async () => { attempts += 1; return account },
    probeImpl: async () => { throw new UpstreamError('豆包触发风控（710022004，滑块验证）。', { code: '710022004', kind: 'risk' }) },
    sleepImpl: async () => { throw new Error('must not retry a non-auth business response') },
  })
  assert.equal(attempts, 1)
  assert.equal(result.account, account)
  assert.equal(result.verification, 'upstream-risk')
  assert.match(result.warning, /风控/)
})

test('captureVerifiedAccount retries network failures then fails without a candidate', async () => {
  let clock = 0
  let attempts = 0
  await assert.rejects(
    captureVerifiedAccount({
      timeoutMs: 2000,
      retryMs: 500,
      now: () => clock,
      sleepImpl: async (ms) => { clock += ms },
      captureImpl: async () => { attempts += 1; return capturedAccount('network-session') },
      probeImpl: async () => { throw new TypeError('fetch failed') },
    }),
    (err) => {
      assert.equal(err.code, 'LOGIN_VALIDATION_FAILED')
      assert.match(err.message, /暂时无法完成额度探测/)
      return true
    },
  )
  assert.equal(attempts, 4)
  assert.equal(clock, 2000)
})

test('completeBrowserLogin persists once only after verification and reports done', async () => {
  const job = { status: 'idle', accountId: '', error: '', startedAt: 1, cancelled: false }
  const calls = []
  const fresh = capturedAccount('verified-session')
  const result = await completeBrowserLogin({
    job,
    store: { marker: 'state-store' },
    localSalt: 'salt-value',
    verifyImpl: async (options) => {
      assert.equal(job.status, 'capturing')
      assert.equal(options.localSalt, 'salt-value')
      assert.equal(options.shouldStop(), false)
      calls.push('verify')
      return { account: fresh, verification: 'quota', attempts: 2 }
    },
    saveImpl: async (account, { store }) => {
      assert.equal(account, fresh)
      assert.equal(store.marker, 'state-store')
      calls.push('save')
      return { accountId: 'abcd1234abcd1234' }
    },
    onSaved: (id, account) => {
      assert.equal(id, 'abcd1234abcd1234')
      assert.equal(account, fresh)
      calls.push('onSaved')
    },
  })
  assert.deepEqual(calls, ['verify', 'save', 'onSaved'])
  assert.deepEqual(result, { saved: true, accountId: 'abcd1234abcd1234', verification: 'quota', attempts: 2 })
  assert.equal(job.status, 'done')
  assert.equal(job.accountId, 'abcd1234abcd1234')
  assert.equal(job.error, '')
})

test('completeBrowserLogin never saves when verification fails or the job is cancelled', async () => {
  let saves = 0
  const failedJob = { status: 'idle', accountId: '', error: '', startedAt: 1, cancelled: false }
  const failed = await completeBrowserLogin({
    job: failedJob,
    verifyImpl: async () => { throw Object.assign(new Error('登录态校验未通过：豆包仍判定登录已失效。本次登录未保存。'), { code: 'LOGIN_VALIDATION_FAILED' }) },
    saveImpl: async () => { saves += 1; return { accountId: 'must-not-save' } },
  })
  assert.equal(saves, 0)
  assert.equal(failed.saved, false)
  assert.equal(failed.code, 'LOGIN_VALIDATION_FAILED')
  assert.equal(failedJob.status, 'error')
  assert.match(failedJob.error, /本次登录未保存/)
  assert.equal(failedJob.accountId, '')

  const cancelledJob = { status: 'idle', accountId: '', error: '', startedAt: 1, cancelled: false }
  const cancelled = await completeBrowserLogin({
    job: cancelledJob,
    verifyImpl: async (options) => {
      cancelledJob.cancelled = true
      assert.equal(options.shouldStop(), true)
      throw Object.assign(new Error('登录已取消，本次登录未保存。'), { code: 'LOGIN_CANCELLED' })
    },
    saveImpl: async () => { saves += 1; return { accountId: 'must-not-save' } },
  })
  assert.equal(saves, 0)
  assert.deepEqual(cancelled, { saved: false, cancelled: true })
  assert.equal(cancelledJob.status, 'idle')
  assert.equal(cancelledJob.accountId, '')
})

test('quotaHasUsableEntitlement distinguishes no entitlement from an exhausted usable window', () => {
  assert.equal(quotaHasUsableEntitlement({ remainingAmount: 0, totalAmount: null, windows: [] }), false)
  assert.equal(quotaHasUsableEntitlement({ remainingAmount: null, totalAmount: null, windows: [] }), false)
  assert.equal(quotaHasUsableEntitlement(null), false)
  assert.equal(quotaHasUsableEntitlement({ remainingAmount: 1, totalAmount: null, windows: [] }), true)
  assert.equal(quotaHasUsableEntitlement({ remainingAmount: 0, totalAmount: 6900, windows: [{ total: 6900, remaining: 0 }] }), true)
})

test('captureVerifiedAccount rejects an authenticated account with no usable entitlement', async () => {
  let attempts = 0
  let sleeps = 0
  await assert.rejects(
    captureVerifiedAccount({
      timeoutMs: 30_000,
      captureImpl: async () => { attempts += 1; return capturedAccount('valid-but-unentitled') },
      probeImpl: async () => ({ remainingAmount: 0, totalAmount: null, windows: [] }),
      sleepImpl: async () => { sleeps += 1 },
    }),
    (err) => {
      assert.equal(err.code, 'LOGIN_NO_ENTITLEMENT')
      assert.match(err.message, /没有返回任何可用订阅或额度窗口/)
      assert.match(err.message, /本次登录未保存/)
      return true
    },
  )
  assert.equal(attempts, 1)
  assert.equal(sleeps, 0)
})

test('completeBrowserLogin does not save an account rejected for missing entitlement', async () => {
  let saves = 0
  let savedCallbacks = 0
  const job = { status: 'idle', accountId: '', error: '', startedAt: 1, cancelled: false }
  const result = await completeBrowserLogin({
    job,
    verifyImpl: async () => { throw Object.assign(new Error('该账号已登录，但上游没有返回任何可用订阅或额度窗口。本次登录未保存。'), { code: 'LOGIN_NO_ENTITLEMENT' }) },
    saveImpl: async () => { saves += 1; return { accountId: 'must-not-save' } },
    onSaved: () => { savedCallbacks += 1 },
  })
  assert.equal(result.saved, false)
  assert.equal(result.code, 'LOGIN_NO_ENTITLEMENT')
  assert.equal(saves, 0)
  assert.equal(savedCallbacks, 0)
  assert.equal(job.status, 'error')
  assert.equal(job.accountId, '')
  assert.match(job.error, /本次登录未保存/)
})

test('resetLoginBrowserSession clears cookies and origin storage before verifying logout', async () => {
  const calls = []
  let cookies = [{ name: 'sessionid', value: 'old-session', domain: '.doubao.com' }]
  let closed = 0
  let clock = 0
  const cdp = {
    async call(method, params = {}) {
      calls.push({ method, params })
      if (method === 'Network.clearBrowserCookies') cookies = []
      if (method === 'Runtime.evaluate') return { result: { value: 'complete' } }
      if (method === 'Network.getAllCookies') return { cookies }
      return {}
    },
    close() { closed += 1 },
  }
  const result = await resetLoginBrowserSession({
    port: 9444,
    timeoutMs: 3000,
    pollMs: 100,
    now: () => clock,
    sleepImpl: async (ms) => { clock += ms },
    targetsImpl: async () => [{ type: 'page', url: 'https://www.doubao.com/chat/', webSocketDebuggerUrl: 'ws://fake-login-target' }],
    openImpl: async (url) => { assert.equal(url, 'ws://fake-login-target'); return cdp },
  })
  assert.deepEqual(result, { ok: true, port: 9444, clears: 1 })
  assert.deepEqual(calls.map((c) => c.method), [
    'Network.enable', 'Page.enable', 'Network.clearBrowserCookies',
    'Storage.clearDataForOrigin', 'Storage.clearDataForOrigin', 'Page.navigate',
    'Runtime.evaluate', 'Network.getAllCookies', 'Runtime.evaluate', 'Network.getAllCookies',
  ])
  const origins = calls.filter((c) => c.method === 'Storage.clearDataForOrigin').map((c) => c.params)
  assert.deepEqual(origins, [
    { origin: 'https://www.doubao.com', storageTypes: 'all' },
    { origin: 'https://doubao.com', storageTypes: 'all' },
  ])
  assert.deepEqual(calls.find((c) => c.method === 'Page.navigate').params, { url: 'https://www.doubao.com/chat/' })
  assert.equal(closed, 1)
  assert.equal(clock, 100)
})

test('resetLoginBrowserSession clears again if an old session cookie is written back', async () => {
  let clears = 0
  let cookies = [{ name: 'sessionid', value: 'old-session', domain: '.doubao.com' }]
  let closed = 0
  const cdp = {
    async call(method) {
      if (method === 'Network.clearBrowserCookies') {
        clears += 1
        if (clears >= 2) cookies = []
        return {}
      }
      if (method === 'Runtime.evaluate') return { result: { value: 'complete' } }
      if (method === 'Network.getAllCookies') return { cookies }
      return {}
    },
    close() { closed += 1 },
  }
  let clock = 0
  const result = await resetLoginBrowserSession({
    timeoutMs: 3000,
    pollMs: 100,
    now: () => clock,
    sleepImpl: async (ms) => { clock += ms },
    targetsImpl: async () => [{ type: 'page', url: 'https://www.doubao.com/chat/', webSocketDebuggerUrl: 'ws://fake' }],
    openImpl: async () => cdp,
  })
  assert.deepEqual(result, { ok: true, port: 9333, clears: 2 })
  assert.equal(clears, 2)
  assert.equal(closed, 1)
})

test('resetLoginBrowserSession fails typed when old login cookies persist or CDP is unreachable', async () => {
  let clears = 0
  let closed = 0
  const cdp = {
    async call(method) {
      if (method === 'Network.clearBrowserCookies') { clears += 1; return {} }
      if (method === 'Runtime.evaluate') return { result: { value: 'complete' } }
      if (method === 'Network.getAllCookies') return { cookies: [{ name: 'sessionid', value: 'still-old', domain: '.doubao.com' }] }
      return {}
    },
    close() { closed += 1 },
  }
  await assert.rejects(
    resetLoginBrowserSession({
      timeoutMs: 5000,
      targetsImpl: async () => [{ type: 'page', url: 'https://www.doubao.com/chat/', webSocketDebuggerUrl: 'ws://fake' }],
      openImpl: async () => cdp,
    }),
    (err) => {
      assert.equal(err.code, 'LOGIN_RESET_FAILED')
      assert.match(err.message, /没有保存账号/)
      assert.match(err.message, /未进入扫码登录/)
      return true
    },
  )
  assert.equal(clears, 2)
  assert.equal(closed, 1)

  let clock = 0
  let opened = 0
  await assert.rejects(
    resetLoginBrowserSession({
      timeoutMs: 300,
      pollMs: 100,
      now: () => clock,
      sleepImpl: async (ms) => { clock += ms },
      targetsImpl: async () => [],
      openImpl: async () => { opened += 1; return cdp },
    }),
    (err) => err.code === 'LOGIN_RESET_FAILED',
  )
  assert.equal(opened, 0)
  assert.equal(clock, 300)
})

test('awaitFreshBrowserLogin resets before waiting and reset failure prevents waiting', async () => {
  const order = []
  const result = await awaitFreshBrowserLogin({
    port: 9555,
    resetImpl: async (options) => { assert.equal(options.port, 9555); order.push('reset') },
    waitImpl: async (options) => { assert.equal(options.pollMs, 1500); order.push('wait'); return { loggedIn: true } },
  })
  assert.deepEqual(order, ['reset', 'wait'])
  assert.deepEqual(result, { loggedIn: true })

  let waited = 0
  await assert.rejects(
    awaitFreshBrowserLogin({
      resetImpl: async () => { throw Object.assign(new Error('无法清除专用登录浏览器中的已有豆包登录态。'), { code: 'LOGIN_RESET_FAILED' }) },
      waitImpl: async () => { waited += 1; return { loggedIn: true } },
    }),
    (err) => err.code === 'LOGIN_RESET_FAILED',
  )
  assert.equal(waited, 0)

  let touched = 0
  const cancelled = await awaitFreshBrowserLogin({
    shouldStop: () => true,
    resetImpl: async () => { touched += 1 },
    waitImpl: async () => { touched += 1; return { loggedIn: true } },
  })
  assert.deepEqual(cancelled, { loggedIn: false, cancelled: true })
  assert.equal(touched, 0)
})

test('saveCapturedAccount activate=false preserves another active account but keeps an updated active mirror in sync', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dbw-activate-'))
  try {
    const store = createStateStore(join(dir, 'state.json'))
    const a = capturedAccount('session-a1'); a.cookies.uid_tt = 'uid-a'
    const aUpdated = capturedAccount('session-a2'); aUpdated.cookies.uid_tt = 'uid-a'
    const b = capturedAccount('session-b'); b.cookies.uid_tt = 'uid-b'
    await saveCapturedAccount(a, { store })
    const idA = accountIdOf(a)
    assert.equal(accountIdOf((await store.read()).account), idA)
    await saveCapturedAccount(b, { store, activate: false })
    let state = await store.read()
    assert.equal(accountIdOf(state.account), idA, 'a different active account must be preserved')
    assert.equal(state.accounts.length, 2)
    await saveCapturedAccount(aUpdated, { store, activate: false })
    state = await store.read()
    assert.equal(accountIdOf(state.account), idA)
    assert.equal(state.account.cookies.sessionid, 'session-a2', 'active mirror must reflect an update to the active record')
    const storedA = state.accounts.find((account) => accountIdOf(account) === idA)
    assert.equal(storedA.cookies.sessionid, 'session-a2')
    assert.equal(state.accounts.length, 2)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
