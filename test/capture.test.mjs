import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { buildAccountFromSnapshot, cookiesFromCdp, parseCookieHeader, pickIdentityQuery, saveCapturedAccount } from '../lib/capture.mjs'
import { createStateStore } from '../lib/store.mjs'
import { validateIdentity } from '../lib/identity.mjs'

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
