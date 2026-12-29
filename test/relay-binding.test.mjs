import test from 'node:test'
import assert from 'node:assert/strict'

import { relayIdentityCheck } from '../lib/relay.mjs'
import { accountIdOf } from '../lib/identity.mjs'

const target = { cookies: { uid_tt: '100000000001', sessionid: 'session-a' }, identity: { source: 'web', userAgent: 'Chrome', referer: 'https://www.doubao.com/chat/' } }
const browserCookies = [
  { name: 'sessionid', value: 'session-a', domain: '.doubao.com' },
  { name: 'uid_tt', value: '100000000001', domain: '.doubao.com' },
  { name: 'uid_tt', value: 'forged-by-other-domain', domain: '.example.com' },
]

test('relay identity check accepts only a signed-in dedicated browser belonging to the target account', () => {
  const ok = relayIdentityCheck(target, browserCookies)
  assert.equal(ok.ok, true)
  assert.equal(ok.hasSession, true)
  assert.equal(ok.expectedId, accountIdOf(target))
  assert.equal(ok.ownerId, ok.expectedId)

  const other = { cookies: { uid_tt: '100000000002', sessionid: 'session-b' } }
  const mismatch = relayIdentityCheck(other, browserCookies)
  assert.equal(mismatch.ok, false, 'a different signed-in account is rejected before submit')
  assert.equal(mismatch.hasSession, true)
  assert.notEqual(mismatch.ownerId, mismatch.expectedId)
})

test('relay identity check fails closed when browser is logged out or identity evidence is incomplete', () => {
  assert.equal(relayIdentityCheck(target, []).ok, false)
  assert.equal(relayIdentityCheck(target, browserCookies.filter((c) => c.name !== 'sessionid')).ok, false, 'a stale uid without a login session is not authenticated')
  assert.equal(relayIdentityCheck(target, [{ name: 'sessionid', value: 'session-a', domain: '.doubao.com' }, { name: 'uid_tt', value: '100000000001', domain: '.example.com' }]).ok, false, 'cookies from other domains never establish ownership')
  assert.equal(relayIdentityCheck(target, [{ name: 'sessionid', value: 'session-a', domain: '.doubao.com' }]).ok, false, 'session-only profile cannot be matched to a uid-based stored account')
  assert.equal(relayIdentityCheck(target, [{ name: 'sessionid', value: 'rotated-old-session', domain: '.doubao.com' }, { name: 'uid_tt', value: '100000000001', domain: '.doubao.com' }]).ok, true, 'same uid remains matchable after upstream session rotation')
})
