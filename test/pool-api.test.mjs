import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { apply, API_PREFIX } from '../index.js'
import { accountFromPastedCookie, saveCapturedAccount } from '../lib/capture.mjs'
import { accountIdOf } from '../lib/identity.mjs'
import { clearAllCooldowns, cooldownOf, markFailure } from '../lib/pool.mjs'
import { UpstreamError } from '../lib/upstream.mjs'

async function openPanel() {
  const dir = mkdtempSync(join(tmpdir(), 'dbw-pool-api-'))
  const prev = process.env.DSH_HOME
  process.env.DSH_HOME = dir
  const routes = new Map()
  const disposeFns = []
  const plugin = apply({
    effect(fn) { disposeFns.push(fn()); return () => {} },
    llm: { registerAdapter() {} },
    webServer: { register(route) { routes.set(route.path, route); return () => routes.delete(route.path) } },
  }, {})
  const call = async (suffix, method = 'GET', body) => {
    let status = 200; let text = ''
    const req = { method, url: API_PREFIX + suffix }
    if (body !== undefined) req[Symbol.asyncIterator] = async function* () { yield Buffer.from(JSON.stringify(body)) }
    await routes.get(API_PREFIX + suffix).handler(req, { writeHead(code) { status = code }, end(chunk) { text += String(chunk) } })
    return { status, body: text ? JSON.parse(text) : null, text }
  }
  return { dir, plugin, call, close() {
    clearAllCooldowns()
    for (const fn of disposeFns.splice(0)) fn?.()
    if (prev === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = prev
    rmSync(dir, { recursive: true, force: true })
  } }
}

test('status projects layered login/routing facts and auto-switch is persisted without leaking credentials', async () => {
  const h = await openPanel()
  try {
    const a = accountFromPastedCookie({ cookie: 'sessionid=status-secret-a; uid_tt=100000000301' })
    const b = accountFromPastedCookie({ cookie: 'sessionid=status-secret-b; uid_tt=100000000302' })
    const idA = accountIdOf(a); const idB = accountIdOf(b)
    await saveCapturedAccount(a, { store: h.plugin.store })
    await saveCapturedAccount(b, { store: h.plugin.store })
    await h.call('/account/active', 'POST', { id: idA })
    let res = await h.call('/status')
    assert.equal(res.body.poolEnabled, true)
    let rowA = res.body.pool.find((x) => x.id === idA)
    let rowB = res.body.pool.find((x) => x.id === idB)
    assert.equal(rowA.active, true)
    assert.equal(rowA.inPool, true)
    assert.equal(rowA.status.code, 'active')
    assert.equal(rowA.login.state, 'unknown')
    assert.equal(rowA.login.proactive, false)
    assert.equal(rowA.login.browserBacked, false)
    assert.equal(rowA.eligible, true)
    assert.equal(rowB.active, false)
    assert.equal(rowB.status.code, 'standby')
    assert.equal(rowB.eligible, true)
    assert.equal(res.text.includes('status-secret-a'), false)
    assert.equal(res.text.includes('sessionid'), false)
    assert.equal(res.text.includes('uid_tt'), false)

    const toggled = await h.call('/pool/auto-switch', 'POST', { enabled: false })
    assert.equal(toggled.body.enabled, false)
    res = await h.call('/status')
    assert.equal(res.body.poolEnabled, false)
    const bad = await h.call('/pool/auto-switch', 'POST', { enabled: 'no' })
    assert.equal(bad.status, 400)

    h.plugin.auth.noteAuthFailure(idB)
    res = await h.call('/status')
    rowB = res.body.pool.find((x) => x.id === idB)
    assert.equal(rowB.status.code, 'login-invalid')
    assert.equal(rowB.login.state, 'rejected')
    assert.equal(rowB.eligible, false)
    h.plugin.auth.noteAccountSaved(idB, b)
    rowB = (await h.call('/status')).body.pool.find((x) => x.id === idB)
    assert.equal(rowB.status.code, 'standby')
    assert.equal(rowB.eligible, true)

    h.plugin.adapter.fetchImpl = async () => new Response(JSON.stringify({ error_code: 710012001 }), { status: 401, headers: { 'content-type': 'application/json' } })
    const denied = await h.call('/readings/quota', 'POST', { force: true, accountId: idB })
    assert.equal(denied.body.ok, false)
    rowB = (await h.call('/status')).body.pool.find((x) => x.id === idB)
    assert.equal(rowB.status.code, 'login-invalid', 'metadata auth rejection stops routing')
    h.plugin.auth.noteAccountSaved(idB, b)

    const rate = new UpstreamError('rate', { code: '710022005', kind: 'rate-limit' })
    markFailure(idA, rate); markFailure(idB, rate)
    res = await h.call('/status')
    rowA = res.body.pool.find((x) => x.id === idA)
    assert.equal(rowA.status.code, 'cooling')
    assert.equal(rowA.cooldown.kind, 'rate-limit')
    assert.equal(rowA.eligible, false)
    await h.call('/circuit/resume', 'POST', { id: idA })
    assert.equal(cooldownOf(idA), undefined)
    assert.ok(cooldownOf(idB)?.until > Date.now(), 'resuming A must not clear B')
    res = await h.call('/status')
    assert.equal(res.body.pool.find((x) => x.id === idA).status.code, 'active')
    assert.equal(res.body.pool.find((x) => x.id === idB).status.code, 'cooling')
  } finally { h.close() }
})
