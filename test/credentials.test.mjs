import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { apply, API_PREFIX } from '../index.js'
import { accountFromPastedCookie, saveCapturedAccount } from '../lib/capture.mjs'
import { createFileCredentialBackend, createHostCredentialBackend, credentialKeyOf, defaultCredentialsPath, payloadOf } from '../lib/credentials.mjs'
import { accountIdOf } from '../lib/identity.mjs'
import { createStateStore } from '../lib/store.mjs'

function memoryCredentialBackend() {
  const records = new Map()
  return {
    records,
    kind: 'host',
    async readRecord(key) { return records.get(key) },
    async modifyRecord(key, mutate) {
      const next = await mutate(records.get(key))
      if (next === undefined) return records.get(key)
      if (next === null || next === undefined) records.delete(key)
      else records.set(key, next)
      return next
    },
    async deleteRecord(key) { records.delete(key) },
    async listRecords() { return [...records.entries()].map(([key, record]) => ({ key, kind: record.kind })) },
  }
}

test('legacy inline cookies migrate into credentials and are removed from state', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dbw-migrate-'))
  try {
    const statePath = join(dir, 'doubaowork-state.json')
    const acc = accountFromPastedCookie({ cookie: 'sessionid=s1; uid_tt=100000000001' })
    const id = accountIdOf(acc)
    writeFileSync(statePath, JSON.stringify({ version: 1, localSalt: 'salt', account: acc, accounts: [acc], models: [], sessions: {}, settings: {} }, null, 2))
    const store = createStateStore(statePath)
    const state = await store.read()
    assert.equal(state.accounts.length, 1)
    assert.equal(state.account.cookies.sessionid, 's1')
    assert.equal(state.account.identity.source, 'web')
    const rawState = readFileSync(statePath, 'utf8')
    assert.equal(rawState.includes('sessionid'), false)
    assert.equal(rawState.includes('uid_tt'), false)
    assert.ok(readFileSync(`${statePath}.bak`, 'utf8').includes('sessionid'))
    const record = await store.credentials.readRecord(credentialKeyOf(id))
    assert.equal(record.kind, 'grant')
    assert.equal(record.payload.cookies.sessionid, 's1')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('host ctx.credentials backend stores secrets outside state and deletes on account removal', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dbw-hostcreds-'))
  try {
    const backend = memoryCredentialBackend()
    const ctx = { credentials: backend }
    const store = createStateStore(join(dir, 'state.json'), { credentials: createHostCredentialBackend(ctx) })
    const acc = accountFromPastedCookie({ cookie: 'sessionid=s2; uid_tt=100000000002' })
    const id = accountIdOf(acc)
    await saveCapturedAccount(acc, { store })
    assert.equal(backend.records.size, 1)
    assert.equal(backend.records.get(credentialKeyOf(id)).payload.cookies.sessionid, 's2')
    assert.equal(readFileSync(join(dir, 'state.json'), 'utf8').includes('sessionid'), false)
    assert.equal((await store.read()).account.cookies.sessionid, 's2')
    await store.update((draft) => {
      draft.accounts = []
      draft.account = null
      return draft
    })
    assert.equal(backend.records.size, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('POST /settings persists through configEditor instead of mutating memory', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dbw-settings-'))
  const prevHome = process.env.DSH_HOME
  process.env.DSH_HOME = dir
  try {
    const edited = []
    const editor = {
      async edit(entry, change) {
        edited.push({ entry, config: change({ maxConcurrent: 1 }, {}) })
      },
    }
    const entry = { id: 'include:dsh-connect-doubaowork' }
    const routes = new Map()
    apply({
      fiber: { entry },
      get(key) { return key === 'configEditor' ? editor : null },
      effect() {},
      llm: { registerAdapter() { return () => {} } },
      webServer: { register(route) { routes.set(route.path, route); return () => {} } },
    }, {})
    const call = async (body) => {
      let status = 0, text = ''
      await routes.get(API_PREFIX + '/settings').handler(
        { method: 'POST', async *[Symbol.asyncIterator]() { yield JSON.stringify(body) } },
        { writeHead(s) { status = s }, end(t) { text = String(t) } },
      )
      return { status, body: JSON.parse(text) }
    }
    const ok = await call({ maxConcurrent: 2 })
    assert.equal(ok.status, 200)
    assert.equal(edited.length, 1)
    assert.deepEqual(edited[0].entry, entry)
    assert.equal(edited[0].config.maxConcurrent, 2)

    const routes2 = new Map()
    apply({
      effect() {},
      llm: { registerAdapter() { return () => {} } },
      webServer: { register(route) { routes2.set(route.path, route); return () => {} } },
    }, {})
    let status = 0
    await routes2.get(API_PREFIX + '/settings').handler(
      { method: 'POST', async *[Symbol.asyncIterator]() { yield JSON.stringify({ maxConcurrent: 3 }) } },
      { writeHead(s) { status = s }, end() {} },
    )
    assert.equal(status, 501)
  } finally {
    if (prevHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevHome
    rmSync(dir, { recursive: true, force: true })
  }
})

test('duplicate account ids are deduped and empty host credentials are backfilled from CLI file', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dbw-repair-'))
  const prevHome = process.env.DSH_HOME
  process.env.DSH_HOME = dir
  try {
    const acc = accountFromPastedCookie({ cookie: 'sessionid=s3; uid_tt=100000000003' })
    const id = accountIdOf(acc)
    const key = credentialKeyOf(id)
    const fallback = createFileCredentialBackend(defaultCredentialsPath())
    await fallback.modifyRecord(key, () => ({ kind: 'grant', payload: payloadOf(acc) }))
    const backend = memoryCredentialBackend()
    backend.records.set(key, { kind: 'grant', payload: {} })
    const statePath = join(dir, 'state.json')
    writeFileSync(statePath, JSON.stringify({
      version: 1,
      localSalt: 'salt',
      account: { id },
      accounts: [{ id }, { id }],
      pool: { enabled: true, members: [id, id] },
    }, null, 2))
    const store = createStateStore(statePath, { credentials: createHostCredentialBackend({ credentials: backend }) })
    const state = await store.read()
    assert.equal(state.accounts.length, 1)
    assert.deepEqual(state.pool.members, [id])
    assert.equal(state.account.cookies.sessionid, 's3')
    assert.equal(backend.records.get(key).payload.cookies.sessionid, 's3')
    assert.equal(readFileSync(statePath, 'utf8').includes('sessionid'), false)
  } finally {
    if (prevHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevHome
    rmSync(dir, { recursive: true, force: true })
  }
})
