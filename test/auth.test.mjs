import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { accountFromPastedCookie, saveCapturedAccount } from '../lib/capture.mjs'
import { createStateStore } from '../lib/store.mjs'
import { accountIdOf, validateIdentity } from '../lib/identity.mjs'

test('accountFromPastedCookie rejects missing cookie/sessionid', () => {
  assert.throws(() => accountFromPastedCookie({ cookie: '' }), /Cookie/)
  assert.throws(() => accountFromPastedCookie({ cookie: 'a=1; b=2' }), /sessionid/)
})

test('accountFromPastedCookie builds valid web/desktop same-origin account', () => {
  const web = accountFromPastedCookie({ cookie: 'sessionid=s1; uid_tt=100000000001; passport_csrf_token=tok', source: 'web' })
  assert.equal(web.cookies.sessionid, 's1')
  assert.equal(web.identity.source, 'web')
  assert.equal(validateIdentity(web).ok, true)
  const desk = accountFromPastedCookie({ cookie: 'sessionid=s2; uid_tt=100000000002', source: 'desktop' })
  assert.equal(desk.identity.source, 'desktop')
  assert.equal(validateIdentity(desk).ok, true)
})

test('saveCapturedAccount upserts account, accounts list, and pool.members', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dbw-auth-'))
  try {
    const store = createStateStore(join(dir, 'state.json'))
    const acc = accountFromPastedCookie({ cookie: 'sessionid=s1; uid_tt=100000000001' })
    const r1 = await saveCapturedAccount(acc, { store })
    await saveCapturedAccount(acc, { store })
    const st = await store.read()
    assert.equal(st.accounts.length, 1)
    assert.equal(st.pool.members.length, 1)
    assert.equal(st.pool.members[0], r1.accountId)
    assert.equal(accountIdOf(st.account), r1.accountId)
    // second distinct account appends
    const acc2 = accountFromPastedCookie({ cookie: 'sessionid=s2; uid_tt=100000000002' })
    const r2 = await saveCapturedAccount(acc2, { store })
    const st2 = await store.read()
    assert.equal(st2.accounts.length, 2)
    assert.equal(st2.pool.members.length, 2)
    assert.notEqual(r1.accountId, r2.accountId)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
