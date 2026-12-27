import test from 'node:test'
import assert from 'node:assert/strict'

import { candidateAccounts, cooldownOf, markFailure, markSuccess, queryForAccount } from '../lib/pool.mjs'
import { accountIdOf, deriveDeviceId } from '../lib/identity.mjs'
import { UpstreamError } from '../lib/upstream.mjs'

function acc(uid, source = 'web') {
  return {
    cookies: { uid_tt: uid },
    identity: {
      source,
      userAgent: source === 'desktop' ? 'Mozilla/5.0 SamanthaDoubaoWork/2.37' : 'Mozilla/5.0 Chrome/140.0',
      referer: source === 'desktop' ? 'chrome://doubao-chat/' : 'https://www.doubao.com/chat/',
      query: { aid: '497858' },
    },
  }
}

test('per-account queryForAccount derives isolated device_id/web_id', () => {
  const a = acc('100000000001')
  const b = acc('100000000002')
  const salt = 'fixed-test-salt'
  const qa = new URLSearchParams(queryForAccount(a, salt))
  const qb = new URLSearchParams(queryForAccount(b, salt))
  assert.equal(qa.get('device_id'), deriveDeviceId(salt, accountIdOf(a), 'device'))
  assert.equal(qb.get('device_id'), deriveDeviceId(salt, accountIdOf(b), 'device'))
  assert.notEqual(qa.get('device_id'), qb.get('device_id'))
  assert.notEqual(qa.get('web_id'), qb.get('web_id'))
})

test('candidateAccounts puts preferred thread owner first and skips cooling/disabled', () => {
  const a = acc('100000000001')
  const b = acc('100000000002')
  const idA = accountIdOf(a)
  const idB = accountIdOf(b)
  const state = { accounts: [a, b], pool: { enabled: true, members: [idA, idB] } }
  const list = candidateAccounts(state, idB, () => false)
  assert.equal(accountIdOf(list[0]), idB)
  assert.equal(accountIdOf(list[1]), idA)
  const cooled = candidateAccounts(state, idB, (id) => id === idB)
  assert.equal(cooled.length, 1)
  assert.equal(accountIdOf(cooled[0]), idA)
})

test('account-specific failure cools down only that account; network error ignored', () => {
  const id = 'test-acct-' + Date.now()
  markFailure(id, new UpstreamError('risk', { code: '710022004', kind: 'risk' }))
  assert.equal(cooldownOf(id)?.reason, '风控 710022004')
  markSuccess(id)
  assert.equal(cooldownOf(id), undefined)
  markFailure(id, new UpstreamError('net', { code: 'network_error' }))
  assert.equal(cooldownOf(id), undefined)
})
