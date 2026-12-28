import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { apply, API_PREFIX } from '../index.js'
import { accountFromPastedCookie, saveCapturedAccount } from '../lib/capture.mjs'
import { credentialKeyOf } from '../lib/credentials.mjs'
import { accountIdOf } from '../lib/identity.mjs'
import { createStateStore } from '../lib/store.mjs'

async function request(route, method, body) {
  let status = 0
  let text = ''
  const req = { method }
  req[Symbol.asyncIterator] = async function* () {
    if (body !== undefined) yield Buffer.from(JSON.stringify(body), 'utf8')
  }
  await route.handler(req, {
    writeHead(code) { status = code },
    end(chunk) { text = String(chunk) },
  })
  return { status, body: text ? JSON.parse(text) : null }
}

async function withPlugin(run) {
  const dir = mkdtempSync(join(tmpdir(), 'dbw-nickname-'))
  const prevHome = process.env.DSH_HOME
  process.env.DSH_HOME = dir
  const routes = new Map()
  const plugin = apply({
    effect() {},
    llm: { registerAdapter() { return () => {} } },
    webServer: { register(route) { routes.set(route.path, route); return () => {} } },
  }, {})
  try {
    await run({ plugin, dir, route: (suffix) => {
      const found = routes.get(API_PREFIX + suffix)
      assert.ok(found, 'missing route ' + suffix)
      return found
    } })
  } finally {
    if (prevHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevHome
    rmSync(dir, { recursive: true, force: true })
  }
}

test('account nicknames persist in non-sensitive state, project through status and support upstream fallback and clearing', async () => {
  await withPlugin(async ({ plugin, route }) => {
    const a1 = accountFromPastedCookie({ cookie: 'sessionid=nickname-secret-one; uid_tt=100000000001' })
    const a2 = accountFromPastedCookie({ cookie: 'sessionid=nickname-secret-two; uid_tt=100000000002' })
    await saveCapturedAccount(a1, { store: plugin.store })
    await saveCapturedAccount(a2, { store: plugin.store })
    const id1 = accountIdOf(a1)
    const id2 = accountIdOf(a2)
    assert.match(id1, /^[0-9a-f]{16}$/)
    assert.notEqual(id1, id2)
    // Simulate a future upstream-readable nickname on the second account; no live API exposes this today.
    await plugin.store.update((draft) => {
      draft.accounts.find((account) => account.id === id2).nickname = '上游昵称'
      return draft
    })
    const credentialBefore = await plugin.store.credentials.readRecord(credentialKeyOf(id1))
    assert.ok(credentialBefore && credentialBefore.payload.cookies.sessionid === 'nickname-secret-one')

    const getStatus = async () => (await request(route('/status'), 'GET')).body
    const byId = (status, id) => status.pool.find((row) => row.id === id)
    let status = await getStatus()
    assert.equal(byId(status, id1).nickname, '')
    assert.equal(byId(status, id1).customNickname, false)
    assert.equal(byId(status, id2).nickname, '上游昵称')
    assert.equal(byId(status, id2).customNickname, false)

    const rename = (body) => request(route('/accounts/rename'), 'POST', body)
    let response = await rename({ id: id1, nickname: '  主账号  ' })
    assert.equal(response.status, 200)
    assert.deepEqual(response.body, { ok: true, accountId: id1, nickname: '主账号' })
    response = await rename({ id: id2, nickname: '自定义名称' })
    assert.equal(response.status, 200)
    status = await getStatus()
    assert.equal(byId(status, id1).nickname, '主账号')
    assert.equal(byId(status, id1).customNickname, true)
    assert.equal(byId(status, id2).nickname, '自定义名称', 'local alias overrides the upstream-readable name')
    assert.equal(byId(status, id2).customNickname, true)
    for (const row of status.pool) {
      assert.equal(Object.keys(row).some((key) => /cookie|identity|sessionid/i.test(key)), false)
      assert.equal(JSON.stringify(row).includes('nickname-secret'), false)
    }

    // Persisted aliases are ordinary preferences in the state file, not additions to the credential payload.
    const credentialAfter = await plugin.store.credentials.readRecord(credentialKeyOf(id1))
    assert.deepEqual(credentialAfter, credentialBefore)
    const rawState = readFileSync(plugin.store.filePath, 'utf8')
    assert.equal(rawState.includes('nickname-secret'), false)
    const parsed = JSON.parse(rawState)
    assert.deepEqual(parsed.settings.accountNicknames, { [id1]: '主账号', [id2]: '自定义名称' })
    assert.equal(parsed.accounts.some((account) => account.cookies || account.identity), false)
    const reloaded = createStateStore(plugin.store.filePath, { credentials: plugin.store.credentials })
    const persisted = await reloaded.read()
    assert.deepEqual(persisted.settings.accountNicknames, { [id1]: '主账号', [id2]: '自定义名称' })
    assert.equal((await getStatus()).pool.find((row) => row.id === id1).nickname, '主账号', 'status sees aliases from durable state')

    // Clearing the first removes its alias; clearing the second exposes its upstream-readable nickname again.
    response = await rename({ id: id1, nickname: '' })
    assert.equal(response.status, 200)
    status = await getStatus()
    assert.equal(byId(status, id1).nickname, '')
    assert.equal(byId(status, id1).customNickname, false)
    response = await rename({ id: id2, nickname: '   ' })
    assert.equal(response.status, 200)
    status = await getStatus()
    assert.equal(byId(status, id2).nickname, '上游昵称')
    assert.equal(byId(status, id2).customNickname, false)
    assert.deepEqual((await plugin.store.read()).settings.accountNicknames, {})
  })
})

test('rename rejects invalid ids and nicknames without mutating state, accepts 32 Unicode characters and deletes aliases with the account', async () => {
  await withPlugin(async ({ plugin, route }) => {
    const a1 = accountFromPastedCookie({ cookie: 'sessionid=nickname-secret-three; uid_tt=100000000003' })
    const a2 = accountFromPastedCookie({ cookie: 'sessionid=nickname-secret-four; uid_tt=100000000004' })
    await saveCapturedAccount(a1, { store: plugin.store })
    await saveCapturedAccount(a2, { store: plugin.store })
    const id1 = accountIdOf(a1)
    const id2 = accountIdOf(a2)
    const renameRoute = route('/accounts/rename')
    const rename = (body) => request(renameRoute, 'POST', body)
    const snapshot = async () => (await plugin.store.read()).settings.accountNicknames

    assert.equal((await request(renameRoute, 'GET')).status, 405)
    const invalidBodies = [
      undefined, {}, { id: '', nickname: '有效' }, { id: 'ABC123', nickname: '有效' }, { id: id1.toUpperCase(), nickname: '有效' },
      { id: id1.slice(0, 15), nickname: '有效' }, { id: id1 + '0', nickname: '有效' }, { id: 'g'.repeat(16), nickname: '有效' },
      { id: id1 }, { id: id1, nickname: null }, { id: id1, nickname: 42 }, { id: id1, nickname: ['有效'] }, { id: id1, nickname: { value: '有效' } },
      { id: id1, nickname: 'bad\u0000name' }, { id: id1, nickname: 'bad\nname' }, { id: id1, nickname: 'bad\tname' }, { id: id1, nickname: 'bad\u007fname' },
      { id: id1, nickname: '😀'.repeat(33) }, { id: id1, nickname: '字'.repeat(33) },
    ]
    for (const body of invalidBodies) {
      const response = await rename(body)
      assert.equal(response.status, 400, 'expected 400 for ' + JSON.stringify(body))
      assert.equal(response.body.ok, false)
      assert.equal(typeof response.body.error, 'string')
      assert.deepEqual((await snapshot()) || {}, {})
    }
    const absent = await rename({ id: '0000000000000000', nickname: '有效' })
    assert.equal(absent.status, 404)
    assert.equal(absent.body.ok, false)
    assert.deepEqual((await snapshot()) || {}, {})
    assert.equal((await plugin.store.read()).settings.accountNicknames, undefined, 'rejected calls do not even create the alias map')

    // Exactly 32 Unicode code points (including emoji) are accepted after trimming outer spaces.
    const longest = '😀'.repeat(32)
    let response = await rename({ id: id1, nickname: '   ' + longest + '   ' })
    assert.equal(response.status, 200)
    assert.equal(response.body.nickname, longest)
    response = await rename({ id: id2, nickname: '备用账号' })
    assert.equal(response.status, 200)
    assert.deepEqual(await snapshot(), { [id1]: longest, [id2]: '备用账号' })
    let status = (await request(route('/status'), 'GET')).body
    assert.equal(status.pool.find((row) => row.id === id1).nickname, longest)

    // DELETE removes only the removed account's alias; reimporting the same id starts unnamed.
    const removed = await request(route('/accounts'), 'DELETE', { id: id1 })
    assert.equal(removed.status, 200)
    assert.deepEqual(await snapshot(), { [id2]: '备用账号' })
    status = (await request(route('/status'), 'GET')).body
    assert.equal(status.pool.some((row) => row.id === id1), false)
    const rawAfterDelete = readFileSync(plugin.store.filePath, 'utf8')
    assert.equal(Object.prototype.hasOwnProperty.call(JSON.parse(rawAfterDelete).settings.accountNicknames, id1), false)
    await saveCapturedAccount(a1, { store: plugin.store })
    status = (await request(route('/status'), 'GET')).body
    assert.equal(status.pool.find((row) => row.id === id1).nickname, '')
    assert.equal(status.pool.find((row) => row.id === id1).customNickname, false)
    assert.deepEqual(await snapshot(), { [id2]: '备用账号' })
  })
})
