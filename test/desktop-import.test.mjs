import test from 'node:test'
import assert from 'node:assert/strict'
import { createCipheriv, createHash, randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import {
  cookieJarFromDesktopRows, decryptCookieValue, decryptDesktopMasterKey,
  importDesktopAccounts, importLocalAccounts, listDesktopProfiles, resolveDesktopUserDataDir,
} from '../lib/desktop-import.mjs'
import { accountFromPastedCookie } from '../lib/capture.mjs'
import { accountIdOf } from '../lib/identity.mjs'
import { createStateStore } from '../lib/store.mjs'
import { UpstreamError } from '../lib/upstream.mjs'

const TEST_KEY = Buffer.alloc(32, 0x5a)
const NOW = 1_700_000_000_000
const CHROMIUM_OFFSET = 11644473600

function expectedId(uid) {
  return createHash('sha256').update('uid:' + uid).digest('hex').slice(0, 16)
}

function sealed(value, hostKey, { key = TEST_KEY, hashPrefix = true, prefix = 'v10' } = {}) {
  const nonce = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, nonce)
  let plain = Buffer.from(value, 'utf8')
  if (hashPrefix) plain = Buffer.concat([createHash('sha256').update(hostKey).digest(), plain])
  const ciphertext = Buffer.concat([cipher.update(plain), cipher.final()])
  return Buffer.concat([Buffer.from(prefix, 'ascii'), nonce, ciphertext, cipher.getAuthTag()])
}

function futureUtc(secondsFromNow = 3600) {
  return Math.round((NOW / 1000 + secondsFromNow + CHROMIUM_OFFSET) * 1_000_000)
}

function writeLocalState(userDataDir, { prefix = 'DPAPI' } = {}) {
  mkdirSync(userDataDir, { recursive: true })
  const envelope = Buffer.concat([Buffer.from(prefix, 'ascii'), Buffer.from('opaque-test-key')]).toString('base64')
  writeFileSync(join(userDataDir, 'Local State'), JSON.stringify({ os_crypt: { encrypted_key: envelope } }))
}

function makeProfile(userDataDir, profileName, tag, { loggedIn = true, extraRows = [], corruptSession = false, invalidDb = false } = {}) {
  const profileDir = join(userDataDir, profileName)
  const networkDir = join(profileDir, 'Network')
  mkdirSync(networkDir, { recursive: true })
  const dbPath = join(networkDir, 'Cookies')
  if (invalidDb) {
    writeFileSync(dbPath, 'not a sqlite database')
    return
  }
  const db = new DatabaseSync(dbPath)
  db.exec('CREATE TABLE cookies (host_key TEXT, name TEXT, path TEXT, expires_utc INTEGER, is_persistent INTEGER, encrypted_value BLOB)')
  const insert = db.prepare('INSERT INTO cookies (host_key, name, path, expires_utc, is_persistent, encrypted_value) VALUES (?, ?, ?, ?, ?, ?)')
  const rows = []
  if (loggedIn) {
    rows.push(
      { host_key: '.doubao.com', name: 'sessionid', path: '/', expires_utc: 0, is_persistent: 0, value: 'sess-' + tag },
      { host_key: '.doubao.com', name: 'sessionid_ss', path: '/', expires_utc: 0, is_persistent: 0, value: 'sess-ss-' + tag },
      { host_key: '.doubao.com', name: 'uid_tt', path: '/', expires_utc: 0, is_persistent: 0, value: 'uid-' + tag },
      { host_key: '.doubao.com', name: 'uid_tt_ss', path: '/', expires_utc: 0, is_persistent: 0, value: 'uid-ss-' + tag },
      { host_key: '.doubao.com', name: 'user_token', path: '/', expires_utc: futureUtc(7200), is_persistent: 1, value: 'token-' + tag },
    )
  } else {
    rows.push({ host_key: '.doubao.com', name: 'theme', path: '/', expires_utc: 0, is_persistent: 0, value: 'dark' })
  }
  for (const row of rows) {
    const encrypted = row.corrupt === true ? sealed('x', row.host_key, { key: Buffer.alloc(32, 1) }) : sealed(row.value, row.host_key)
    insert.run(row.host_key, row.name, row.path, row.expires_utc, row.is_persistent, new Uint8Array(encrypted))
  }
  for (const row of extraRows) {
    const encrypted = sealed(row.value, row.host_key)
    insert.run(row.host_key, row.name, row.path, row.expires_utc ?? 0, row.is_persistent ?? 0, new Uint8Array(encrypted))
  }
  db.close()
}

async function withTempDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'dbw-desktop-'))
  try { return await fn(dir) } finally { rmSync(dir, { recursive: true, force: true }) }
}

test('decrypts Chromium v10 cookies with optional host-hash prefix and rejects unsupported ciphertext', () => {
  const host = '.doubao.com'
  const withPrefix = sealed('cookie-value', host)
  assert.equal(decryptCookieValue(withPrefix, TEST_KEY, host), 'cookie-value')
  const withoutPrefix = sealed('plain-value', host, { hashPrefix: false })
  assert.equal(decryptCookieValue(withoutPrefix, TEST_KEY, host), 'plain-value')
  assert.equal(decryptCookieValue(withPrefix, Buffer.alloc(32, 9), host), null)
  assert.equal(decryptCookieValue(sealed('x', host, { prefix: 'v11' }), TEST_KEY, host), null)
  assert.equal(decryptCookieValue(Buffer.from('short'), TEST_KEY, host), null)
})

test('decryptDesktopMasterKey unseals the injected DPAPI blob and reports invalid envelopes', async () => {
  await withTempDir(async (dir) => {
    writeLocalState(dir)
    let blobSeen = ''
    const key = await decryptDesktopMasterKey(join(dir, 'Local State'), {
      unprotectImpl: async (blob) => { blobSeen = blob.toString('utf8'); return Buffer.from(TEST_KEY) },
    })
    assert.equal(blobSeen, 'opaque-test-key')
    assert.deepEqual(key, TEST_KEY)
    await assert.rejects(
      decryptDesktopMasterKey(join(dir, 'Local State'), { unprotectImpl: async () => Buffer.alloc(16) }),
      (err) => err.code === 'DESKTOP_KEY_UNAVAILABLE',
    )
    writeLocalState(dir, { prefix: 'NOPE!' })
    await assert.rejects(decryptDesktopMasterKey(join(dir, 'Local State')), (err) => err.code === 'DESKTOP_KEY_UNAVAILABLE')
  })
})

test('lists Default then numeric desktop profiles and resolves Windows User Data path', async () => {
  await withTempDir(async (dir) => {
    writeLocalState(dir)
    for (const name of ['Profile 10', 'Profile 2', 'Default', 'Profile 3', 'Crashpad']) {
      if (name === 'Crashpad') { mkdirSync(join(dir, name)); continue }
      makeProfile(dir, name, name)
    }
    assert.deepEqual(listDesktopProfiles(dir).map((p) => p.name), ['Default', 'Profile 2', 'Profile 3', 'Profile 10'])
    assert.equal(resolveDesktopUserDataDir({ platform: 'win32', localAppData: 'C:/LocalAppData', envUserDataDir: '' }), join('C:/LocalAppData', 'DoubaoWork', 'User Data'))
    assert.throws(() => resolveDesktopUserDataDir({ platform: 'linux', envUserDataDir: '' }), (err) => err.code === 'DESKTOP_IMPORT_UNSUPPORTED')
    assert.throws(() => listDesktopProfiles(join(dir, 'missing')), (err) => err.code === 'DESKTOP_NOT_FOUND')
  })
})

test('cookieJarFromDesktopRows selects applicable unexpired cookies and longest matching path', () => {
  const rows = [
    { host_key: '.doubao.com', name: 'sessionid', path: '/', expires_utc: 0, value: 's' },
    { host_key: '.doubao.com', name: 'sessionid', path: '/drive-iframe', expires_utc: 0, value: 'wrong-if' },
    { host_key: 'www.doubao.com', name: 'gd_random', path: '/', expires_utc: 0, value: 'root' },
    { host_key: 'www.doubao.com', name: 'gd_random', path: '/drive-iframe', expires_utc: 0, value: 'iframe' },
    { host_key: 'www.doubao.com', name: 'pref', path: '/', expires_utc: 0, value: 'root-pref' },
    { host_key: 'www.doubao.com', name: 'pref', path: '/chat', expires_utc: 0, value: 'chat-pref' },
    { host_key: 'api.doubao.com', name: 'api_only', path: '/', expires_utc: 0, value: 'no' },
    { host_key: 'evil-doubao.com', name: 'evil', path: '/', expires_utc: 0, value: 'no' },
    { host_key: '.doubao.com', name: 'old', path: '/', expires_utc: Math.round((NOW / 1000 - 60 + CHROMIUM_OFFSET) * 1_000_000), value: 'expired' },
    { host_key: '.doubao.com', name: 'future', path: '/', expires_utc: futureUtc(60), value: 'future' },
  ]
  const jar = cookieJarFromDesktopRows(rows, { now: NOW })
  assert.deepEqual(jar, { future: 'future', gd_random: 'root', pref: 'chat-pref', sessionid: 's' })
})

test('importDesktopAccounts saves every valid desktop profile, merges rotation, and preserves active account', async () => {
  await withTempDir(async (dir) => {
    writeLocalState(dir)
    makeProfile(dir, 'Default', 'a')
    makeProfile(dir, 'Profile 2', 'b')
    makeProfile(dir, 'Profile 3', 'c')
    const store = createStateStore(join(dir, 'state.json'))
    const old = accountFromPastedCookie({ cookie: 'sessionid=old-session; uid_tt=uid-old', source: 'web' })
    await (await import('../lib/capture.mjs')).saveCapturedAccount(old, { store })
    const oldId = accountIdOf(old)
    const probes = []
    const savedCallbacks = []
    const probeImpl = async (account, options) => {
      const uid = account.cookies.uid_tt
      probes.push(uid)
      if (uid === 'uid-a') {
        await options.onResponseCookies([{ name: 'sessionid', value: 'rotated-a', expiresAt: NOW + 100000, session: false, deleted: false }])
        return { remainingAmount: 12, totalAmount: 20, windows: [{ remaining: 12, total: 20 }] }
      }
      if (uid === 'uid-b') return { remainingAmount: 0, totalAmount: 10, windows: [{ remaining: 0, total: 10 }] }
      return { remainingAmount: null, totalAmount: null, windows: [{ remaining: null, total: null }] }
    }
    const common = { store, userDataDir: dir, unprotectImpl: async () => Buffer.from(TEST_KEY), probeImpl, now: () => NOW, onSaved: (id, account) => savedCallbacks.push([id, account.identity.source]) }
    const result = await importDesktopAccounts(common)
    assert.equal(result.ok, true)
    assert.equal(result.mode, 'desktop')
    assert.equal(result.scanned, 3)
    assert.equal(result.saved, 3)
    assert.equal(result.skipped, 0)
    assert.equal(result.failed, 0)
    assert.deepEqual(result.accounts.map((a) => [a.profile, a.status, a.accountId, a.remainingAmount, a.windowCount]), [
      ['Default', 'imported', expectedId('uid-a'), 12, 1],
      ['Profile 2', 'imported', expectedId('uid-b'), 0, 1],
      ['Profile 3', 'imported', expectedId('uid-c'), null, 1],
    ])
    assert.deepEqual(probes, ['uid-a', 'uid-b', 'uid-c'])
    assert.deepEqual(savedCallbacks, [[expectedId('uid-a'), 'desktop'], [expectedId('uid-b'), 'desktop'], [expectedId('uid-c'), 'desktop']])
    const summaryText = JSON.stringify(result)
    for (const secretFragment of ['sess-a', 'rotated-a', 'uid-a', 'token-a', 'opaque-test-key']) {
      assert.equal(summaryText.includes(secretFragment), false, 'summary must not leak ' + secretFragment)
    }

    let state = await store.read()
    assert.equal(state.accounts.length, 4)
    assert.equal(accountIdOf(state.account), oldId, 'existing active account must remain default')
    assert.equal(state.pool.members.length, 4)
    const a = state.accounts.find((x) => accountIdOf(x) === expectedId('uid-a'))
    assert.equal(a.identity.source, 'desktop')
    assert.equal(a.cookies.sessionid, 'rotated-a')
    assert.equal(a.auth.origin, 'imported')

    const second = await importDesktopAccounts(common)
    assert.equal(second.saved, 3)
    assert.deepEqual(second.accounts.map((x) => x.status), ['updated', 'updated', 'updated'])
    state = await store.read()
    assert.equal(state.accounts.length, 4, 're-import updates existing desktop records by account ID')
    assert.equal(accountIdOf(state.account), oldId)
  })
})

test('importDesktopAccounts isolates skipped and failed profiles while importing usable ones', async () => {
  await withTempDir(async (dir) => {
    writeLocalState(dir)
    makeProfile(dir, 'Default', 'good')
    makeProfile(dir, 'Profile 2', 'none', { loggedIn: false })
    makeProfile(dir, 'Profile 3', 'noent')
    makeProfile(dir, 'Profile 10', 'auth')
    makeProfile(dir, 'Profile 11', 'net')
    makeProfile(dir, 'Profile 12', 'broken', { invalidDb: true })
    const store = createStateStore(join(dir, 'state.json'))
    const probes = []
    const probeImpl = async (account) => {
      const uid = account.cookies.uid_tt
      probes.push(uid)
      if (uid === 'uid-good') return { remainingAmount: 5, windows: [{ remaining: 5 }] }
      if (uid === 'uid-noent') return { remainingAmount: 0, totalAmount: null, windows: [] }
      if (uid === 'uid-auth') throw new UpstreamError('expired', { code: '710012001', kind: 'auth' })
      if (uid === 'uid-net') throw new TypeError('fetch failed')
      throw new Error('unexpected probe')
    }
    const result = await importDesktopAccounts({ store, userDataDir: dir, unprotectImpl: async () => Buffer.from(TEST_KEY), probeImpl, now: () => NOW })
    assert.equal(result.scanned, 6)
    assert.equal(result.saved, 1)
    assert.equal(result.skipped, 3)
    assert.equal(result.failed, 2)
    assert.deepEqual(result.accounts.map((a) => [a.profile, a.status, a.reasonCode || '']), [
      ['Default', 'imported', ''],
      ['Profile 2', 'skipped', 'not_logged_in'],
      ['Profile 3', 'skipped', 'no_entitlement'],
      ['Profile 10', 'skipped', 'auth_rejected'],
      ['Profile 11', 'failed', 'network_error'],
      ['Profile 12', 'failed', 'DESKTOP_PROFILE_READ_FAILED'],
    ])
    assert.deepEqual(probes, ['uid-good', 'uid-noent', 'uid-auth', 'uid-net'])
    const state = await store.read()
    assert.deepEqual(state.accounts.map((a) => accountIdOf(a)), [expectedId('uid-good')])
    assert.equal(accountIdOf(state.account), expectedId('uid-good'), 'first usable account becomes active when none existed')
  })
})

test('importDesktopAccounts deduplicates the same account across profiles and deduplicates only by uid', async () => {
  await withTempDir(async (dir) => {
    writeLocalState(dir)
    makeProfile(dir, 'Default', 'same')
    makeProfile(dir, 'Profile 2', 'same')
    makeProfile(dir, 'Profile 3', 'other')
    const store = createStateStore(join(dir, 'state.json'))
    let probes = 0
    const result = await importDesktopAccounts({
      store, userDataDir: dir, unprotectImpl: async () => Buffer.from(TEST_KEY), now: () => NOW,
      probeImpl: async () => { probes += 1; return { remainingAmount: 1, windows: [{ remaining: 1 }] } },
    })
    assert.equal(result.scanned, 3)
    assert.equal(result.saved, 2)
    assert.equal(result.skipped, 1)
    assert.deepEqual(result.accounts.map((a) => [a.profile, a.status, a.reasonCode || '']), [
      ['Default', 'imported', ''],
      ['Profile 2', 'skipped', 'duplicate_profile'],
      ['Profile 3', 'imported', ''],
    ])
    assert.equal(probes, 2)
    const state = await store.read()
    assert.equal(state.accounts.length, 2)
  })
})

test('importLocalAccounts prefers desktop profiles and falls back to the single legacy snapshot when unsupported', async () => {
  let legacyCalls = 0
  let callbackId = ''
  const legacyImport = async () => { legacyCalls += 1; return { accountId: 'legacy1234567890', source: 'web' } }
  const fallback = await importLocalAccounts({
    store: {}, platform: 'linux', envUserDataDir: '', legacyImport, onSaved: (id) => { callbackId = id },
  })
  assert.equal(legacyCalls, 1)
  assert.equal(callbackId, 'legacy1234567890')
  assert.deepEqual(fallback, {
    ok: true, mode: 'legacy', accountId: 'legacy1234567890', source: 'web',
    scanned: 0, saved: 1, skipped: 0, failed: 0,
    accounts: [{ profile: 'legacy', accountId: 'legacy1234567890', source: 'web', status: 'imported' }],
  })
  await withTempDir(async (dir) => {
    const missing = await importLocalAccounts({
      store: {}, platform: 'win32', localAppData: dir, envUserDataDir: '', legacyImport,
    })
    assert.equal(missing.mode, 'legacy')
    assert.equal(legacyCalls, 2)
    writeLocalState(dir)
    makeProfile(dir, 'Default', 'desk')
    const store = createStateStore(join(dir, 'state.json'))
    const desktop = await importLocalAccounts({
      store, userDataDir: dir, envUserDataDir: dir, unprotectImpl: async () => Buffer.from(TEST_KEY),
      now: () => NOW, legacyImport,
      probeImpl: async () => ({ remainingAmount: 3, windows: [{ remaining: 3 }] }),
    })
    assert.equal(desktop.mode, 'desktop')
    assert.equal(desktop.saved, 1)
    assert.equal(legacyCalls, 2, 'legacy snapshot is not merged into a successful desktop scan')
  })
})
