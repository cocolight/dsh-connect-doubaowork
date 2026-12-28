/**
 * Read-only importer for Doubao Work desktop profiles on Windows.
 *
 * The desktop client is Chromium-based and stores one cookie jar per profile
 * (Default, Profile N). Cookie values are v10 AES-GCM ciphertext; the data key
 * is sealed to the current Windows user with DPAPI. Decrypted values stay in
 * memory and are never logged or returned in import summaries.
 */
import { createDecipheriv, createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  accountFromPastedCookie, importExistingAccount, saveCapturedAccount,
} from './capture.mjs'
import { mergeRotatedCookies } from './auth-renewal.mjs'
import { accountIdOf } from './identity.mjs'
import { fetchQuota, quotaHasUsableEntitlement, UpstreamError } from './upstream.mjs'

const CHROMIUM_EPOCH_OFFSET_SECONDS = 11644473600
const FALLBACK_CODES = new Set([
  'DESKTOP_IMPORT_UNSUPPORTED', 'DESKTOP_NOT_FOUND', 'DESKTOP_PROFILES_NOT_FOUND',
  'DESKTOP_SQLITE_UNAVAILABLE', 'DESKTOP_KEY_UNAVAILABLE',
])

function desktopError(code, message, cause) {
  const err = new Error(message)
  err.code = code
  if (cause) err.cause = cause
  return err
}

/** Resolve the desktop client's User Data directory; override is intended for tests. */
export function resolveDesktopUserDataDir({
  platform = process.platform,
  localAppData = process.env.LOCALAPPDATA,
  envUserDataDir = process.env.DOUBAOWORK_DESKTOP_USER_DATA_DIR,
  home = homedir(),
} = {}) {
  if (envUserDataDir) return envUserDataDir
  if (platform !== 'win32') {
    throw desktopError('DESKTOP_IMPORT_UNSUPPORTED', '自动扫描桌面端账号目前仅支持 Windows；请使用扫码登录或旧版快照导入。')
  }
  const base = localAppData || (home ? join(home, 'AppData', 'Local') : '')
  if (!base) throw desktopError('DESKTOP_IMPORT_UNSUPPORTED', '无法确定 Windows 本地应用数据目录；请使用扫码登录。')
  return join(base, 'DoubaoWork', 'User Data')
}

/** Discover usable desktop Chromium profiles, Default first then numeric Profile N. */
export function listDesktopProfiles(userDataDir) {
  if (!userDataDir || !existsSync(userDataDir)) {
    throw desktopError('DESKTOP_NOT_FOUND', '未找到本机豆包工作桌面端数据目录；请先打开并登录桌面端，或使用扫码登录。')
  }
  let names
  try { names = readdirSync(userDataDir, { withFileTypes: true }) } catch (err) {
    throw desktopError('DESKTOP_NOT_FOUND', '无法读取本机豆包工作桌面端数据目录；请检查权限后重试。', err)
  }
  const found = []
  for (const entry of names) {
    if (!entry.isDirectory()) continue
    const name = entry.name
    if (name !== 'Default' && !/^Profile \d+$/.test(name)) continue
    const profileDir = join(userDataDir, name)
    if (!existsSync(join(profileDir, 'Network', 'Cookies'))) continue
    found.push({ name, dir: profileDir, dbPath: join(profileDir, 'Network', 'Cookies') })
  }
  found.sort((a, b) => {
    if (a.name === 'Default') return -1
    if (b.name === 'Default') return 1
    return Number(a.name.slice('Profile '.length)) - Number(b.name.slice('Profile '.length))
  })
  return found
}

async function unprotectDpapi(blob) {
  const { execFile } = await import('node:child_process')
  const { promisify } = await import('node:util')
  const run = promisify(execFile)
  const ps = [
    'Add-Type -AssemblyName System.Security;',
    '$b=[Convert]::FromBase64String($env:DBW_DESKTOP_BLOB);',
    '$p=[System.Security.Cryptography.ProtectedData]::Unprotect($b,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser);',
    '[Convert]::ToBase64String($p)',
  ].join(' ')
  const { stdout } = await run('powershell', ['-NoProfile', '-Command', ps], {
    env: { ...process.env, DBW_DESKTOP_BLOB: blob.toString('base64') },
    maxBuffer: 1024 * 1024,
    windowsHide: true,
  })
  return Buffer.from(String(stdout).trim(), 'base64')
}

/** Unseal the Chromium OSCrypt master key from Local State using current-user DPAPI. */
export async function decryptDesktopMasterKey(localStatePath, { unprotectImpl = unprotectDpapi } = {}) {
  let local
  try { local = JSON.parse(readFileSync(localStatePath, 'utf8')) } catch (err) {
    throw desktopError('DESKTOP_KEY_UNAVAILABLE', '无法读取豆包工作桌面端的加密配置；请先打开桌面端并确认当前用户有权访问。', err)
  }
  const encoded = local?.os_crypt?.encrypted_key
  if (typeof encoded !== 'string' || !encoded) {
    throw desktopError('DESKTOP_KEY_UNAVAILABLE', '豆包工作桌面端配置中没有可用的 Cookie 解密密钥。')
  }
  let keyBlob
  try { keyBlob = Buffer.from(encoded, 'base64') } catch (err) {
    throw desktopError('DESKTOP_KEY_UNAVAILABLE', '豆包工作桌面端的加密密钥格式无效。', err)
  }
  if (keyBlob.subarray(0, 5).toString('ascii') !== 'DPAPI') {
    throw desktopError('DESKTOP_KEY_UNAVAILABLE', '当前豆包工作桌面端的密钥封装方式不受支持；请改用扫码登录。')
  }
  let masterKey
  try { masterKey = Buffer.from(await unprotectImpl(keyBlob.subarray(5))) } catch (err) {
    throw desktopError('DESKTOP_KEY_UNAVAILABLE', '无法用当前 Windows 用户解开豆包工作桌面端的 Cookie 密钥；请确认桌面端与 DSH 使用同一 Windows 账号。', err)
  }
  if (masterKey.length !== 32) {
    throw desktopError('DESKTOP_KEY_UNAVAILABLE', '豆包工作桌面端 Cookie 密钥长度不受支持；请改用扫码登录。')
  }
  return masterKey
}

/** Decrypt one Chromium v10 cookie value. Returns null for unsupported/corrupt entries. */
export function decryptCookieValue(encryptedValue, masterKey, hostKey) {
  try {
    const raw = Buffer.from(encryptedValue)
    if (raw.length < 3 + 12 + 16 || raw.subarray(0, 3).toString('ascii') !== 'v10') return null
    const body = raw.subarray(3)
    const nonce = body.subarray(0, 12)
    const tag = body.subarray(body.length - 16)
    const ciphertext = body.subarray(12, body.length - 16)
    const decipher = createDecipheriv('aes-256-gcm', masterKey, nonce)
    decipher.setAuthTag(tag)
    let plain = Buffer.concat([decipher.update(ciphertext), decipher.final()])
    const hostHash = createHash('sha256').update(String(hostKey || '')).digest()
    if (plain.length >= 32 && plain.subarray(0, 32).equals(hostHash)) plain = plain.subarray(32)
    const value = plain.toString('utf8')
    return value || null
  } catch { return null }
}

async function defaultSqlite() {
  try { return (await import('node:sqlite')).DatabaseSync } catch (err) {
    throw desktopError('DESKTOP_SQLITE_UNAVAILABLE', '当前 Node 运行环境不支持内置 SQLite，无法读取豆包工作桌面端账号；请升级 Node 或使用扫码登录。', err)
  }
}

/** Read only the Doubao-domain rows from one desktop profile cookie database. */
export async function readDesktopCookieRows(dbPath, { DatabaseSyncImpl, timeoutMs = 3000 } = {}) {
  const DatabaseSync = DatabaseSyncImpl || await defaultSqlite()
  let db
  try {
    db = new DatabaseSync(dbPath, { readOnly: true, timeout: timeoutMs })
    const statement = db.prepare("SELECT host_key, name, path, expires_utc, is_persistent, encrypted_value FROM cookies WHERE host_key = 'doubao.com' OR host_key LIKE '%.doubao.com'")
    // Chromium stores expiry as WebKit microseconds, which exceed JS safe integers.
    statement.setReadBigInts(true)
    return statement.all().map((row) => ({
      ...row,
      expires_utc: Number(row.expires_utc ?? 0n),
      is_persistent: Number(row.is_persistent ?? 0n),
    }))
  } catch (err) {
    if (err?.code === 'DESKTOP_SQLITE_UNAVAILABLE') throw err
    throw desktopError('DESKTOP_PROFILE_READ_FAILED', '无法只读打开该桌面配置的登录数据库；如桌面端正在运行，可关闭豆包工作后重试或改用扫码登录。', err)
  } finally {
    try { db?.close?.() } catch { /* already closed */ }
  }
}

function cookieHostMatches(hostKey, targetHost) {
  const host = String(hostKey || '').toLowerCase()
  const target = String(targetHost || '').toLowerCase()
  if (!host) return false
  if (host.startsWith('.')) {
    const bare = host.slice(1)
    return target === bare || target.endsWith('.' + bare)
  }
  return target === host
}

function cookiePathMatches(cookiePath, targetPath) {
  const path = String(cookiePath || '/')
  const target = String(targetPath || '/')
  if (path === target) return true
  if (!target.startsWith(path)) return false
  return path.endsWith('/') || target[path.length] === '/'
}

/**
 * Select the effective Doubao cookie jar for the chat origin. Rows must already
 * contain a decrypted `value`. Same-name cookies use the longest matching path.
 */
export function cookieJarFromDesktopRows(rows, { now = Date.now(), targetHost = 'www.doubao.com', targetPath = '/chat/' } = {}) {
  const selected = new Map()
  const nowSeconds = Math.floor(now / 1000)
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || typeof row.name !== 'string' || !row.name || typeof row.value !== 'string' || !row.value) continue
    if (!cookieHostMatches(row.host_key, targetHost)) continue
    if (!cookiePathMatches(row.path, targetPath)) continue
    const rawExpires = Number(row.expires_utc || 0)
    if (rawExpires > 0) {
      const expiresSeconds = rawExpires / 1_000_000 - CHROMIUM_EPOCH_OFFSET_SECONDS
      if (expiresSeconds <= nowSeconds) continue
    }
    const path = String(row.path || '/')
    const previous = selected.get(row.name)
    if (!previous || path.length > previous.path.length) selected.set(row.name, { path, value: row.value })
  }
  const jar = {}
  for (const name of [...selected.keys()].sort()) jar[name] = selected.get(name).value
  return jar
}

function accountFromDesktopJar(jar, { now = Date.now(), source = 'desktop' } = {}) {
  if (!jar.sessionid && !jar.sessionid_ss) return null
  if (!jar.uid_tt && !jar.uid_tt_ss) return null
  const header = Object.entries(jar).map(([name, value]) => name + '=' + value).join('; ')
  const account = accountFromPastedCookie({ cookie: header, source })
  account.cookies = jar
  account.auth = { version: 1, origin: 'imported', observedAt: now, cookies: {} }
  return account
}

function safeProbeFailure(err) {
  if (err instanceof UpstreamError) {
    if (err.kind === 'auth' || String(err.code) === '401' || String(err.code) === '710012001') return 'auth_rejected'
    if (err.kind === 'risk') return 'risk_limited'
    if (err.kind === 'rate-limit') return 'rate_limited'
    if (err.kind === 'challenge') return 'challenge_required'
    return 'upstream_error'
  }
  return 'network_error'
}

async function probeDesktopAccount(account, { localSalt = '', probeImpl, fetchImpl, now = Date.now } = {}) {
  let candidate = account
  let conflict = false
  const onResponseCookies = async (updates) => {
    const merged = mergeRotatedCookies(candidate, candidate.cookies || {}, updates, now())
    if (merged.conflict || merged.uidChanged) conflict = true
    if (merged.account) candidate = merged.account
  }
  const quota = probeImpl
    ? await probeImpl(account, { localSalt, onResponseCookies })
    : await fetchQuota(account, { localSalt, fetchImpl, onResponseCookies })
  if (conflict) return { status: 'failed', reasonCode: 'identity_conflict' }
  if (!quotaHasUsableEntitlement(quota)) return { status: 'skipped', reasonCode: 'no_entitlement' }
  return { status: 'ok', account: candidate, quota }
}

/**
 * Scan every discovered desktop profile and save only authenticated accounts
 * with usable quota entitlement. One profile's failure never hides other valid
 * accounts. Returned summaries contain no cookie values or encryption material.
 */
export async function importDesktopAccounts({
  store,
  localSalt,
  userDataDir,
  platform = process.platform,
  localAppData,
  envUserDataDir,
  onSaved = () => {},
  now = Date.now,
  unprotectImpl,
  DatabaseSyncImpl,
  probeImpl,
  fetchImpl,
} = {}) {
  if (!store) throw new TypeError('缺少账号状态存储。')
  const dir = userDataDir || resolveDesktopUserDataDir({ platform, localAppData, envUserDataDir })
  const profiles = listDesktopProfiles(dir)
  if (!profiles.length) {
    throw desktopError('DESKTOP_PROFILES_NOT_FOUND', '未找到可读取的豆包工作桌面端用户配置；请先打开并登录桌面端，或使用扫码登录。')
  }
  const state = await store.read()
  const salt = localSalt === undefined ? String(state.localSalt || '') : String(localSalt || '')
  const existingIds = new Set()
  for (const account of state.accounts || []) {
    if (typeof account?.id === 'string' && account.id) existingIds.add(account.id)
    if (account?.cookies) existingIds.add(accountIdOf(account))
  }
  const masterKey = await decryptDesktopMasterKey(join(dir, 'Local State'), unprotectImpl ? { unprotectImpl } : {})
  const seenIds = new Set()
  const accounts = []
  let saved = 0
  let skipped = 0
  let failed = 0

  for (const profile of profiles) {
    let candidate = null
    try {
      const rows = await readDesktopCookieRows(profile.dbPath, DatabaseSyncImpl ? { DatabaseSyncImpl } : {})
      const decrypted = []
      for (const row of rows) {
        const value = decryptCookieValue(row.encrypted_value, masterKey, row.host_key)
        if (value !== null) decrypted.push({ ...row, value })
      }
      const jar = cookieJarFromDesktopRows(decrypted, { now: now() })
      candidate = accountFromDesktopJar(jar, { now: now() })
      if (!candidate) {
        accounts.push({ profile: profile.name, status: 'skipped', reasonCode: 'not_logged_in' })
        skipped += 1
        continue
      }
    } catch (err) {
      if (FALLBACK_CODES.has(err?.code)) throw err
      accounts.push({ profile: profile.name, status: 'failed', reasonCode: err?.code || 'profile_read_failed' })
      failed += 1
      continue
    }

    const id = accountIdOf(candidate)
    if (seenIds.has(id)) {
      accounts.push({ profile: profile.name, accountId: id, status: 'skipped', reasonCode: 'duplicate_profile' })
      skipped += 1
      continue
    }
    seenIds.add(id)

    let outcome
    try {
      outcome = await probeDesktopAccount(candidate, { localSalt: salt, probeImpl, fetchImpl, now })
    } catch (err) {
      const reasonCode = safeProbeFailure(err)
      outcome = { status: reasonCode === 'auth_rejected' ? 'skipped' : 'failed', reasonCode }
    }
    if (outcome.status !== 'ok') {
      accounts.push({ profile: profile.name, accountId: id, status: outcome.status, reasonCode: outcome.reasonCode })
      if (outcome.status === 'skipped') skipped += 1
      else failed += 1
      continue
    }

    try {
      await saveCapturedAccount(outcome.account, { store, activate: false })
      try { onSaved(id, outcome.account) } catch { /* notification must not hide a successful save */ }
      const updated = existingIds.has(id)
      accounts.push({
        profile: profile.name,
        accountId: id,
        source: 'desktop',
        status: updated ? 'updated' : 'imported',
        remainingAmount: outcome.quota.remainingAmount ?? null,
        windowCount: Array.isArray(outcome.quota.windows) ? outcome.quota.windows.length : 0,
      })
      saved += 1
    } catch (err) {
      accounts.push({ profile: profile.name, accountId: id, status: 'failed', reasonCode: 'save_failed' })
      failed += 1
    }
  }

  return { ok: true, mode: 'desktop', scanned: profiles.length, saved, skipped, failed, accounts }
}

/**
 * User-facing local import: prefer all desktop profiles, otherwise fall back to
 * the legacy single-snapshot importer. Legacy files are never merged into a
 * successful desktop scan because they may be an older snapshot of one account.
 */
export async function importLocalAccounts({
  store,
  onSaved = () => {},
  legacyImport = importExistingAccount,
  platform = process.platform,
  localAppData,
  envUserDataDir,
  ...deps
} = {}) {
  let dir
  try {
    dir = resolveDesktopUserDataDir({ platform, localAppData, envUserDataDir })
    const profiles = listDesktopProfiles(dir)
    if (!profiles.length) throw desktopError('DESKTOP_PROFILES_NOT_FOUND', '未找到可读取的豆包工作桌面端用户配置。')
  } catch (err) {
    if (!FALLBACK_CODES.has(err?.code)) throw err
    const saved = await legacyImport({ store })
    try { onSaved(saved.accountId, undefined) } catch { /* notification only */ }
    return {
      ok: true, mode: 'legacy', accountId: saved.accountId, source: saved.source,
      scanned: 0, saved: 1, skipped: 0, failed: 0,
      accounts: [{ profile: 'legacy', accountId: saved.accountId, source: saved.source, status: 'imported' }],
    }
  }
  try {
    return await importDesktopAccounts({ store, userDataDir: dir, platform, localAppData, envUserDataDir, onSaved, ...deps })
  } catch (err) {
    if (!FALLBACK_CODES.has(err?.code)) throw err
    const saved = await legacyImport({ store })
    try { onSaved(saved.accountId, undefined) } catch { /* notification only */ }
    return {
      ok: true, mode: 'legacy', accountId: saved.accountId, source: saved.source,
      scanned: 0, saved: 1, skipped: 0, failed: 0,
      accounts: [{ profile: 'legacy', accountId: saved.accountId, source: saved.source, status: 'imported' }],
    }
  }
}
