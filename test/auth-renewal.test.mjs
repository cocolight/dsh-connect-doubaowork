import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ReadableStream } from 'node:stream/web'

import { createStateStore } from '../lib/store.mjs'
import { accountIdOf } from '../lib/identity.mjs'
import { credentialKeyOf } from '../lib/credentials.mjs'
import {
  cookieFactsFromCdp, parseSetCookieUpdates, mergeRotatedCookies,
  createAuthLifecycle, renewalDueAt, expiryOf,
} from '../lib/auth-renewal.mjs'

const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR

function acc(uid = '100000000001') {
  return {
    cookies: { sessionid: 'old-session', uid_tt: uid },
    identity: { source: 'web', userAgent: 'Mozilla/5.0 Chrome/140.0', referer: 'https://www.doubao.com/chat/', query: { aid: '497858' } },
    auth: { version: 1, origin: 'browser', observedAt: 1000, cookies: {} },
  }
}

async function seeded(expiresAt, now = 1000) {
  const dir = mkdtempSync(join(tmpdir(), 'dbw-auth-'))
  const store = createStateStore(join(dir, 'state.json'))
  const account = acc()
  if (expiresAt) {
    account.auth.observedAt = now
    account.auth.cookies = { sessionid: { expiresAt, session: false }, uid_tt: { expiresAt: expiresAt + DAY, session: false } }
  }
  await store.update((d) => { d.accounts = [account]; d.account = account; d.pool = { enabled: true, members: [accountIdOf(account)] }; return d })
  return { dir, store, account, id: accountIdOf(account) }
}

test('CDP cookie facts keep only allowlisted auth expiries and never values', () => {
  const facts = cookieFactsFromCdp([
    { name: 'sessionid', value: 'secret-session', domain: '.doubao.com', expires: 2000, session: false },
    { name: 'uid_tt', value: 'secret-uid', domain: '.doubao.com', expires: -1, session: true },
    { name: 's_v_web_id', value: 'device', domain: '.doubao.com', expires: 3000 },
    { name: 'sessionid', value: 'other', domain: '.example.com', expires: 4000 },
  ], 1000)
  assert.deepEqual(facts, {
    version: 1, origin: 'browser', observedAt: 1000,
    cookies: {
      sessionid: { expiresAt: 2000000, session: false },
      uid_tt: { expiresAt: null, session: true },
    },
  })
  const text = JSON.stringify(facts)
  assert.equal(text.includes('secret-session'), false)
  assert.equal(text.includes('secret-uid'), false)
  assert.equal(text.includes('device'), false)
})

test('Set-Cookie parsing keeps auth rotation and records deletions', () => {
  const headers = new Headers()
  headers.append('set-cookie', 'sessionid=new-session; Path=/; Max-Age=3600; HttpOnly')
  headers.append('set-cookie', 'uid_tt=still-uid; Path=/; Expires=Wed, 21 Oct 2037 07:28:00 GMT')
  headers.append('set-cookie', 's_v_web_id=tracking; Path=/; Max-Age=3600')
  headers.append('set-cookie', 'sessionid_ss=; Path=/; Max-Age=0')
  const updates = parseSetCookieUpdates(new Response('', { headers }), 1000)
  assert.deepEqual(updates.map((u) => u.name), ['sessionid', 'uid_tt', 'sessionid_ss'])
  assert.equal(updates[0].value, 'new-session')
  assert.equal(updates[0].expiresAt, 1000 + 3600_000)
  assert.equal(updates[2].deleted, true)
})

test('rotation merge accepts fresh values, rejects stale and identity-changing ones', () => {
  const a = acc()
  const fresh = mergeRotatedCookies(a, { ...a.cookies }, [{ name: 'sessionid', value: 'new-session', expiresAt: 5000, session: false }], 2000)
  assert.equal(fresh.changed, true)
  assert.equal(fresh.account.cookies.sessionid, 'new-session')
  assert.equal(fresh.account.auth.cookies.sessionid.expiresAt, 5000)
  const newer = fresh.account
  const stale = mergeRotatedCookies(newer, { ...a.cookies }, [{ name: 'sessionid', value: 'older-session', expiresAt: 9000, session: false }], 3000)
  assert.equal(stale.changed, false)
  assert.equal(stale.conflict, true)
  const staleDelete = mergeRotatedCookies(newer, { ...a.cookies }, [{ name: 'sessionid', value: '', deleted: true }], 3000)
  assert.equal(staleDelete.changed, false)
  assert.equal(staleDelete.conflict, true)
  const changedUid = mergeRotatedCookies(a, { ...a.cookies }, [
    { name: 'uid_tt', value: '100000009999', session: false },
    { name: 'sessionid', value: 'another', session: false },
  ], 2000)
  assert.equal(changedUid.changed, false)
  assert.equal(changedUid.uidChanged, true)
  const removed = mergeRotatedCookies(a, { ...a.cookies }, [{ name: 'sessionid', value: '', deleted: true }], 2000)
  assert.equal(removed.changed, true)
  assert.equal(removed.deletedAuth, true)
  assert.equal(removed.account.auth.invalid, 'cookie_removed')
})

test('passive rotation atomically updates active mirror and credential without exposing values', async () => {
  const { dir, store, account, id } = await seeded()
  try {
    const lifecycle = createAuthLifecycle({ store, now: () => 5000 })
    const outcome = await lifecycle.applyResponseCookies(id, { ...account.cookies }, [
      { name: 'sessionid', value: 'rotated-secret', expiresAt: 99000, session: false },
    ])
    assert.equal(outcome.changed, true)
    const state = await store.read()
    assert.equal(state.accounts[0].cookies.sessionid, 'rotated-secret')
    assert.equal(state.account.cookies.sessionid, 'rotated-secret')
    assert.equal(state.accounts[0].auth.cookies.sessionid.expiresAt, 99000)
    assert.equal(lifecycle.describe(state.accounts[0]).state, 'valid')
    const record = await store.credentials.readRecord(credentialKeyOf(id))
    assert.equal(record.payload.cookies.sessionid, 'rotated-secret')
    assert.equal(readFileSync(join(dir, 'state.json'), 'utf8').includes('rotated-secret'), false)

    // A concurrent stale response must not undo the rotation; it only flags a conflict.
    const stale = await lifecycle.applyResponseCookies(id, { ...account.cookies }, [
      { name: 'sessionid', value: 'stale-secret', expiresAt: 88000, session: false },
    ])
    assert.equal(stale.changed, false)
    assert.equal(stale.conflict, true)
    assert.equal((await store.read()).accounts[0].cookies.sessionid, 'rotated-secret')
    assert.equal(lifecycle.describe((await store.read()).accounts[0]).reasonCode, 'rotation_conflict')
    lifecycle.dispose()
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('auth failure is sticky and survives reload of cleared cookie state', async () => {
  const { dir, store, account, id } = await seeded()
  try {
    const lifecycle = createAuthLifecycle({ store })
    lifecycle.noteAuthFailure(id)
    assert.equal(lifecycle.isRoutable(account), false)
    assert.equal(lifecycle.describe(account).state, 'rejected')
    lifecycle.noteAccountSaved(id, account)
    assert.equal(lifecycle.isRoutable(account), true)
    await lifecycle.applyResponseCookies(id, { ...account.cookies }, [{ name: 'sessionid', value: '', deleted: true }])
    assert.equal(lifecycle.isRoutable(account), false)
    assert.equal(lifecycle.describe(account).state, 'expired')
    const reloaded = createAuthLifecycle({ store })
    const stored = (await store.read()).accounts[0]
    assert.equal(stored.cookies.sessionid, undefined)
    assert.equal(reloaded.isRoutable(stored), false)
    assert.equal(reloaded.describe(stored).reasonCode, 'cookie_removed')
    reloaded.dispose(); lifecycle.dispose()
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('due window is bounded and proactive renewal verifies and stores same-account cookies', async () => {
  let now = 1_000_000
  const expiresAt = now + 5 * 60_000
  const { dir, store, account, id } = await seeded(expiresAt, now)
  try {
    assert.equal(expiryOf(account), expiresAt)
    assert.ok(renewalDueAt(account) <= now)
    let calls = 0
    const renewer = async ({ accountId }) => {
      calls += 1
      const refreshed = { ...account, cookies: { ...account.cookies, sessionid: 'browser-renewed' }, auth: { ...account.auth, observedAt: now, cookies: { sessionid: { expiresAt: now + 7 * DAY, session: false } } } }
      assert.equal(accountId, id)
      return { status: 'renewed', account: refreshed }
    }
    const lifecycle = createAuthLifecycle({ store, browserRenewer: renewer, now: () => now, setTimer: () => ({ unref() {} }), clearTimer: () => {} })
    assert.equal(lifecycle.describe(account).proactive, true)
    await lifecycle.checkNow()
    assert.equal(calls, 1)
    const after = await store.read()
    assert.equal(after.accounts[0].cookies.sessionid, 'browser-renewed')
    assert.equal(after.account.cookies.sessionid, 'browser-renewed')
    assert.equal(lifecycle.describe(after.accounts[0]).state, 'valid')
    assert.ok(lifecycle.describe(after.accounts[0]).lastRenewedAt > 0)
    lifecycle.dispose()
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('a success cannot keep an expired credential routable past its known expiry', async () => {
  let now = 1_000_000
  const { dir, store, account, id } = await seeded(now + 30_000, now)
  try {
    const lifecycle = createAuthLifecycle({ store, now: () => now })
    lifecycle.noteSuccess(id)
    assert.equal(lifecycle.describe(account).state, 'valid')
    now += 31_000
    assert.equal(lifecycle.describe(account).state, 'expired')
    assert.equal(lifecycle.describe(account).reasonCode, 'cookie_expiry')
    assert.equal(lifecycle.isRoutable(account), false)
    lifecycle.dispose()
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('renewal is single-flight, respects busy accounts, and never overwrites on mismatch', async () => {
  let now = 1_000_000
  const { dir, store, account, id } = await seeded(now + 5 * 60_000, now)
  try {
    let calls = 0
    let release
    const gate = new Promise((resolve) => { release = resolve })
    let busy = true
    const renewer = async () => {
      calls += 1
      if (calls === 1) await gate
      if (calls === 1) {
        return { status: 'renewed', account: { ...account, cookies: { ...account.cookies, sessionid: 'renewed-once' }, auth: { ...account.auth, observedAt: now, cookies: { sessionid: { expiresAt: now + 7 * DAY, session: false } } } } }
      }
      return { status: 'mismatch' }
    }
    const timers = []
    const lifecycle = createAuthLifecycle({
      store, browserRenewer: renewer, now: () => now, isBusy: () => busy,
      setTimer: (fn, ms) => { const t = { fn, ms, unref() { return this } }; timers.push(t); return t }, clearTimer: () => {},
    })
    await lifecycle.checkNow()
    assert.equal(calls, 0, 'busy account waits')
    const postponed = lifecycle.describe(account)
    assert.ok(postponed.nextAttemptAt > now)
    busy = false
    now = postponed.nextAttemptAt + 1
    const first = lifecycle.checkNow()
    const second = lifecycle.checkNow()
    await new Promise((r) => setTimeout(r, 5))
    release()
    await Promise.all([first, second])
    assert.equal(calls, 1, 'only one renewal may fly per account')
    assert.equal((await store.read()).account.cookies.sessionid, 'renewed-once')

    const other = acc('100000000002')
    await store.update((d) => { d.accounts.push({ ...other, auth: { ...other.auth, observedAt: now, cookies: { sessionid: { expiresAt: now + 5 * 60_000, session: false } } } }); return d })
    // First account is valid with a far expiry; the second is due and the renewer reports mismatch.
    now += 1
    await lifecycle.checkNow()
    const state = await store.read()
    assert.equal(state.accounts[1].cookies.sessionid, 'old-session')
    assert.equal(lifecycle.describe(state.accounts[1]).reasonCode, 'browser_account_mismatch')
    assert.equal(lifecycle.isRoutable(state.accounts[1]), true)
    lifecycle.dispose()
    assert.equal(timers.length >= 0, true)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
