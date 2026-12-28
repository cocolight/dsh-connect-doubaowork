import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { apply, API_PREFIX } from '../index.js'
import { accountFromPastedCookie, saveCapturedAccount } from '../lib/capture.mjs'
import { accountIdOf } from '../lib/identity.mjs'
import { invalidateReadings, readingSnapshot } from '../lib/readings.mjs'

test('account pool exposes independent quota and points cached per account, with targeted refresh and validation', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dbw-account-readings-'))
  const prevHome = process.env.DSH_HOME
  process.env.DSH_HOME = dir
  try {
    const routes = new Map()
    const plugin = apply({
      effect() {},
      llm: { registerAdapter() { return () => {} } },
      webServer: { register(route) { routes.set(route.path, route); return () => {} } },
    }, {})
    const accA = accountFromPastedCookie({ cookie: 'sessionid=ra; uid_tt=100000000201' })
    const accB = accountFromPastedCookie({ cookie: 'sessionid=rb; uid_tt=100000000202' })
    await saveCapturedAccount(accA, { store: plugin.store })
    await saveCapturedAccount(accB, { store: plugin.store })
    const idA = accountIdOf(accA)
    const idB = accountIdOf(accB)
    await plugin.store.update((draft) => { draft.account = draft.accounts.find((a) => accountIdOf(a) === idA); return draft })
    const call = async (suffix, method = 'GET', body) => {
      let status = 200
      let text = ''
      const req = { method, url: API_PREFIX + suffix }
      if (body !== undefined) req[Symbol.asyncIterator] = async function* () { yield Buffer.from(JSON.stringify(body)) }
      await routes.get(API_PREFIX + suffix.split('?')[0]).handler(req, { writeHead(code) { status = code }, end(chunk) { text = String(chunk) } })
      return { status, body: JSON.parse(text) }
    }

    const calls = []
    const respond = (uid, path) => {
      if (path.includes('/points/get')) {
        const count = uid === '100000000201' ? 1 : 2
        return new Response(JSON.stringify({ code: 0, data: { points: Array.from({ length: count }, (_, i) => ({ id: 'p' + i })) } }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return new Response(JSON.stringify({ code: 0, data: { quota_remaining_amount: uid === '100000000201' ? '1,011' : '2,022', quota_total_amount: '3,000' } }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    plugin.adapter.fetchImpl = async (url, init = {}) => {
      const cookie = String(init.headers?.cookie || init.headers?.Cookie || '')
      const uid = cookie.includes('uid_tt=100000000201') ? '100000000201' : cookie.includes('uid_tt=100000000202') ? '100000000202' : 'unknown'
      const path = new URL(String(url)).pathname
      calls.push({ uid, path })
      return respond(uid, path)
    }

    // Reading the pool must only inspect cache; no account is contacted just by opening settings.
    const initial = await call('/status')
    assert.equal(initial.status, 200)
    assert.equal(calls.length, 0, 'GET /status must never fan out upstream reads')
    assert.deepEqual(new Set(initial.body.pool.map((row) => row.id)), new Set([idA, idB]))
    assert.equal(initial.body.pool.find((row) => row.id === idA).active, true)
    assert.equal(initial.body.pool.find((row) => row.id === idB).active, false)
    for (const row of initial.body.pool) assert.deepEqual(row.readings, { quota: null, points: null })

    // Refresh the inactive account only, using its identity, not the active account's.
    const quotaB = await call('/readings/quota', 'POST', { force: true, accountId: idB })
    assert.equal(quotaB.status, 200)
    assert.equal(quotaB.body.ok, true)
    assert.equal(quotaB.body.accountId, idB)
    assert.equal(quotaB.body.value.remainingAmount, 2022)
    assert.deepEqual(calls.map((c) => c.uid), ['100000000202'])
    assert.ok(calls[0].path.includes('/quota/summary'))

    let status = await call('/status')
    let rowA = status.body.pool.find((row) => row.id === idA)
    let rowB = status.body.pool.find((row) => row.id === idB)
    assert.equal(rowB.readings.quota.value.remainingAmount, 2022)
    assert.equal(rowB.readings.quota.error, '')
    assert.ok(rowB.readings.quota.at > 0)
    assert.equal(rowB.readings.points, null)
    assert.deepEqual(rowA.readings, { quota: null, points: null }, 'one account refresh must not populate another row')
    assert.equal(status.body.readings.quota, undefined, 'legacy top-level readings still describe only the active account')

    // Refresh active A points; B quota remains independently cached and top-level mirrors A only.
    const pointsA = await call('/readings/points', 'POST', { force: true, accountId: idA })
    assert.equal(pointsA.body.ok, true)
    assert.equal(pointsA.body.accountId, idA)
    assert.equal(pointsA.body.value.count, 1)
    status = await call('/status')
    rowA = status.body.pool.find((row) => row.id === idA)
    rowB = status.body.pool.find((row) => row.id === idB)
    assert.equal(rowA.readings.points.value.count, 1)
    assert.equal(rowA.readings.quota, null)
    assert.equal(rowB.readings.quota.value.remainingAmount, 2022)
    assert.equal(rowB.readings.points, null)
    assert.equal(status.body.readings.points.value.count, 1)

    // Targeted GET reads B points with B's credentials and does not disturb cached values.
    const pointsB = await call('/readings/points?accountId=' + idB)
    assert.equal(pointsB.status, 200)
    assert.equal(pointsB.body.accountId, idB)
    assert.equal(pointsB.body.reading.value.count, 2)
    assert.equal(calls.at(-1).uid, '100000000202')
    status = await call('/status')
    assert.equal(status.body.pool.find((row) => row.id === idB).readings.points.value.count, 2)
    assert.equal(status.body.pool.find((row) => row.id === idA).readings.points.value.count, 1)

    // Failed forced refresh keeps B's stale value and records the error only on B.
    plugin.adapter.fetchImpl = async () => { throw new Error('上游额度暂时不可用') }
    const failed = await call('/readings/quota', 'POST', { force: true, accountId: idB })
    assert.equal(failed.body.ok, false)
    assert.match(failed.body.error, /上游额度暂时不可用/)
    status = await call('/status')
    rowA = status.body.pool.find((row) => row.id === idA)
    rowB = status.body.pool.find((row) => row.id === idB)
    assert.equal(rowB.readings.quota.value.remainingAmount, 2022)
    assert.match(rowB.readings.quota.error, /上游额度暂时不可用/)
    assert.equal(rowA.readings.quota, null)
    assert.equal(rowA.readings.points.value.count, 1)

    // Invalid, unknown, and menu targets are rejected before any upstream call.
    let networkCalls = 0
    plugin.adapter.fetchImpl = async () => { networkCalls += 1; throw new Error('must not be called') }
    const badFormat = await call('/readings/quota', 'POST', { accountId: 'not-an-account' })
    assert.equal(badFormat.status, 400)
    assert.equal(badFormat.body.ok, false)
    const unknown = await call('/readings/quota', 'POST', { accountId: 'ffffffffffffffff' })
    assert.equal(unknown.status, 404)
    assert.equal(unknown.body.ok, false)
    const menuTarget = await call('/readings/menu', 'POST', { force: true, accountId: idB })
    assert.equal(menuTarget.status, 400)
    assert.equal(menuTarget.body.ok, false)
    const unknownGet = await call('/readings/points?accountId=ffffffffffffffff')
    assert.equal(unknownGet.status, 404)
    const badGet = await call('/readings/points?accountId=')
    assert.equal(badGet.status, 400)
    assert.equal(networkCalls, 0)

    // Removing B clears its cached readings; A remains intact.
    const removed = await call('/accounts', 'DELETE', { id: idB })
    assert.equal(removed.status, 200)
    assert.equal(removed.body.removed, idB)
    assert.equal(readingSnapshot(idB).quota.value, null)
    assert.equal(readingSnapshot(idB).points.value, null)
    assert.equal(readingSnapshot(idA).points.value.count, 1)
    status = await call('/status')
    assert.deepEqual(status.body.pool.map((row) => row.id), [idA])
  } finally {
    invalidateReadings()
    if (prevHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevHome
    rmSync(dir, { recursive: true, force: true })
  }
})
