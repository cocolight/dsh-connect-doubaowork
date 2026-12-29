/**
 * Windows state-store hardening: transient rename retry, recovery-backed
 * in-place fallback, corrupt-file recovery and serialized updates.
 * All files live in isolated OS temp directories and are removed in finally.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readdir, readFile, rename, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createStateStore } from '../lib/store.mjs'

function memoryCredentials() {
  const records = new Map()
  return {
    kind: 'memory',
    readRecord: async (key) => records.get(key),
    modifyRecord: async (key, mutate) => {
      const next = await mutate(records.get(key))
      if (next) records.set(key, next)
      else records.delete(key)
      return next
    },
    deleteRecord: async (key) => { records.delete(key) },
    listRecords: async () => [],
  }
}

function err(code) {
  return Object.assign(new Error(code + ' simulated rename failure'), { code, syscall: 'rename' })
}

async function seedState(path, settings) {
  const store = createStateStore(path, { credentials: memoryCredentials() })
  await store.update((draft) => { draft.settings = settings; return draft })
}

async function readStored(path) {
  return JSON.parse(await readFile(path, 'utf8'))
}

test('Windows rename retries transient EPERM and keeps the atomic path', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dbw-store-retry-'))
  try {
    const target = join(dir, 'state.json')
    const calls = { renames: 0, writes: [], sleeps: [] }
    let failures = 2
    const fsOps = {
      writeFile: async (path, ...rest) => { calls.writes.push(path); return writeFile(path, ...rest) },
      rename: async (from, to) => {
        calls.renames += 1
        if (failures > 0) { failures -= 1; throw err('EPERM') }
        return rename(from, to)
      },
    }
    const store = createStateStore(target, {
      credentials: memoryCredentials(), platform: 'win32', fsOps,
      windowsRenameRetryDelaysMs: [7, 11, 13], sleep: async (ms) => { calls.sleeps.push(ms) },
    })
    await store.update((draft) => { draft.settings = { phase: 'updated' }; return draft })
    assert.equal(calls.renames, 3)
    assert.deepEqual(calls.sleeps, [7, 11])
    assert.equal(calls.writes.some((path) => path === target), false, 'atomic success must not overwrite in place')
    assert.deepEqual((await readStored(target)).settings, { phase: 'updated' })
    assert.deepEqual(await readdir(dir), ['state.json'])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('exhausted rename retries fall back in place with a recovery copy and clean up temp files', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dbw-store-fallback-'))
  try {
    const target = join(dir, 'state.json')
    const recovery = target + '.recovery'
    await seedState(target, { phase: 'seed' })
    const calls = { renames: 0, writes: [], unlinks: [], sleeps: [] }
    const fsOps = {
      writeFile: async (path, ...rest) => { calls.writes.push(path); return writeFile(path, ...rest) },
      rename: async () => { calls.renames += 1; throw err('EPERM') },
      unlink: async (path) => { calls.unlinks.push(path); return unlink(path) },
    }
    const store = createStateStore(target, {
      credentials: memoryCredentials(), platform: 'win32', fsOps,
      windowsRenameRetryDelaysMs: [0, 0, 0], sleep: async (ms) => { calls.sleeps.push(ms) },
    })
    await store.update((draft) => { draft.settings = { phase: 'fallback' }; return draft })
    assert.equal(calls.renames, 4, 'initial rename plus three retries')
    assert.equal(calls.writes.includes(recovery), true, 'recovery copy is written before overwrite')
    assert.equal(calls.writes.at(-1), target, 'target is the last direct write')
    assert.deepEqual((await readStored(target)).settings, { phase: 'fallback' })
    assert.equal(calls.unlinks.includes(recovery), true)
    assert.equal(calls.unlinks.filter((path) => path.endsWith('.tmp')).length, 1)
    assert.deepEqual(await readdir(dir), ['state.json'])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('failed in-place fallback reports the error, preserves state and cleans its temporary file', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dbw-store-failed-'))
  try {
    const target = join(dir, 'state.json')
    await seedState(target, { phase: 'seed' })
    const fsOps = {
      rename: async () => { throw err('EPERM') },
      writeFile: async (path, ...rest) => {
        if (path === target) throw err('EACCES')
        return writeFile(path, ...rest)
      },
    }
    const store = createStateStore(target, {
      credentials: memoryCredentials(), platform: 'win32', fsOps,
      windowsRenameRetryDelaysMs: [0], sleep: async () => {},
    })
    await assert.rejects(() => store.update((draft) => { draft.settings = { phase: 'never' }; return draft }), (error) => error.code === 'EACCES')
    assert.deepEqual((await readStored(target)).settings, { phase: 'seed' })
    assert.equal((await readStored(target + '.recovery')).settings.phase, 'seed')
    assert.deepEqual((await readdir(dir)).sort(), ['state.json', 'state.json.recovery'])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('corrupt main state recovers a complete non-sensitive recovery snapshot, otherwise uses main', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dbw-store-recover-'))
  try {
    const target = join(dir, 'state.json')
    const recovery = target + '.recovery'
    await writeFile(target, '{ broken', 'utf8')
    await writeFile(recovery, JSON.stringify({ version: 1, localSalt: 'recovered-salt', accounts: [], settings: { recovered: true } }), 'utf8')
    const store = createStateStore(target, { credentials: memoryCredentials() })
    const recovered = await store.read()
    assert.equal(recovered.localSalt, 'recovered-salt')
    assert.deepEqual(recovered.settings, { recovered: true })
    await writeFile(target, JSON.stringify({ version: 1, localSalt: 'main-salt', accounts: [], settings: { main: true } }), 'utf8')
    const main = await store.read()
    assert.equal(main.localSalt, 'main-salt')
    assert.deepEqual(main.settings, { main: true }, 'a valid main file always wins over stale recovery')
    await writeFile(recovery, JSON.stringify({ version: 1, account: { cookies: { sid: 'must-not-load' } }, accounts: [], settings: { unsafe: true } }), 'utf8')
    await writeFile(target, 'still broken', 'utf8')
    const rejectedUnsafe = await createStateStore(target, { credentials: memoryCredentials() }).read()
    assert.equal(rejectedUnsafe.settings.unsafe, undefined)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('non-retryable rename errors and non-Windows platforms do not trigger in-place fallback', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dbw-store-no-fallback-'))
  try {
    const target = join(dir, 'state.json')
    let renames = 0
    let directWrites = 0
    const fsOps = {
      rename: async () => { renames += 1; throw err('EIO') },
      writeFile: async (path, ...rest) => { if (path === target) directWrites += 1; return writeFile(path, ...rest) },
    }
    const winStore = createStateStore(target, { credentials: memoryCredentials(), platform: 'win32', fsOps, windowsRenameRetryDelaysMs: [0, 0], sleep: async () => {} })
    await assert.rejects(() => winStore.update((draft) => draft), (error) => error.code === 'EIO')
    assert.equal(renames, 1, 'EIO is not a transient Windows sharing error')
    assert.equal(directWrites, 0)
    assert.deepEqual(await readdir(dir), [], 'failed non-retryable rename still cleans its temporary file')

    // Non-Windows platforms keep the strict atomic-only behavior for EPERM too.
    const linuxFs = { rename: async () => { throw err('EPERM') } }
    const linuxStore = createStateStore(target, { credentials: memoryCredentials(), platform: 'linux', fsOps: linuxFs, sleep: async () => {} })
    await assert.rejects(() => linuxStore.update((draft) => { draft.settings = { x: 1 }; return draft }), (error) => error.code === 'EPERM')
    assert.equal(directWrites, 0)
    assert.equal(renames, 1)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('serialized concurrent updates persist every increment in order', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dbw-store-queue-'))
  try {
    const target = join(dir, 'state.json')
    const store = createStateStore(target, { credentials: memoryCredentials() })
    await Promise.all(Array.from({ length: 8 }, () => store.update((draft) => {
      draft.settings.count = (draft.settings.count ?? 0) + 1
      return draft
    })))
    assert.equal((await readStored(target)).settings.count, 8)
    assert.deepEqual(await readdir(dir), ['state.json'])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

