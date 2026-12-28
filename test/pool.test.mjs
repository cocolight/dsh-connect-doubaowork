import test from 'node:test'
import assert from 'node:assert/strict'

import { candidateAccounts, clearAllCooldowns, clearCooldown, cooldownOf, markFailure, markSuccess, queryForAccount, selectCandidates } from '../lib/pool.mjs'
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

test('selectCandidates tiers thread owner, active default, then stable member order and honours pool policy', () => {
  const a = acc('100000000011')
  const b = acc('100000000012')
  const c = acc('100000000013')
  const d = acc('100000000014')
  d.disabled = true
  const e = acc('100000000015')
  const ids = [a, b, c, d, e].map(accountIdOf)
  const state = { accounts: [a, b, c, d, e], account: c }
  for (const enabled of [true, false]) {
    state.pool = { enabled, members: [ids[0], ids[1], ids[2], ids[3]] }
    const fromThread = selectCandidates(state, { threadAccountId: ids[1], activeAccountId: ids[2] }).map(accountIdOf)
    if (enabled) assert.deepEqual(fromThread, [ids[1], ids[2], ids[0]])
    else assert.deepEqual(fromThread, [ids[1]], 'without auto-switch an existing thread never borrows a standby')
    const fresh = selectCandidates(state, { activeAccountId: ids[2] }).map(accountIdOf)
    if (enabled) assert.deepEqual(fresh, [ids[2], ids[0], ids[1]])
    else assert.deepEqual(fresh, [ids[2]], 'a new thread uses only its default when auto-switch is off')
  }
  state.pool.enabled = true
  const blocked = selectCandidates(state, { threadAccountId: ids[1], activeAccountId: ids[2], isUnavailable: (id) => id === ids[1] || id === ids[2] })
  assert.deepEqual(blocked.map(accountIdOf), [ids[0]])
})

test('clearing one pool cooldown leaves other accounts cooling', () => {
  clearAllCooldowns()
  const a = 'pool-clear-a-' + Date.now()
  const b = 'pool-clear-b-' + Date.now()
  markFailure(a, new UpstreamError('rate', { code: '710022005', kind: 'rate-limit' }))
  markFailure(b, new UpstreamError('challenge', { code: '710010702', kind: 'challenge' }))
  assert.equal(cooldownOf(a)?.kind, 'rate-limit')
  assert.equal(cooldownOf(b)?.kind, 'challenge')
  clearCooldown(a)
  assert.equal(cooldownOf(a), undefined)
  assert.ok(cooldownOf(b)?.until > Date.now())
  clearAllCooldowns()
})
