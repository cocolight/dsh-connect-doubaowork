/**
 * Atomic, serialized JSON state store.
 * Keeps non-sensitive plugin state out of the repo; default path lives under ~/.dsh/.
 * Account cookies and same-origin identity snapshots live in the DSH credential
 * store (ctx.credentials in Host, ~/.dsh/.credentials.yaml for CLI), never here.
 */
import { copyFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { createLocalSalt } from './identity.mjs'
import {
  accountFromRecord,
  accountIdOf,
  createFileCredentialBackend,
  defaultCredentialsPath,
  credentialKeyOf,
  payloadOf,
} from './credentials.mjs'

export function defaultStatePath() {
  return join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'doubaowork-state.json')
}

export function defaultState() {
  return {
    version: 1,
    localSalt: createLocalSalt(),
    account: null,
    accounts: [],
    pool: { enabled: true, members: [] },
    models: [],
    sessions: {},
    settings: {},
  }
}

function isSensitive(account) {
  return Boolean(account && (account.cookies || account.identity))
}

function desensitizeAccount(account) {
  if (!account || typeof account !== 'object') return account
  const { cookies, identity, ...safe } = account
  return { ...safe, id: safe.id || accountIdOf(account) }
}

export function createStateStore(filePath = defaultStatePath(), options = {}) {
  const credentials = options.credentials ?? createFileCredentialBackend(join(dirname(filePath), 'doubaowork-credentials.yaml'))
  let queue = Promise.resolve()
  let migrated = false
  const fallback = defaultState()

  async function readRaw() {
    try {
      const raw = await readFile(filePath, 'utf8')
      const parsed = JSON.parse(raw)
      if (!parsed || typeof parsed !== 'object') return fallback
      return {
        ...fallback,
        ...parsed,
        sessions: parsed.sessions && typeof parsed.sessions === 'object' ? parsed.sessions : {},
        settings: parsed.settings && typeof parsed.settings === 'object' ? parsed.settings : {},
      }
    } catch {
      return fallback
    }
  }

  async function saveState(state) {
    await mkdir(dirname(filePath), { recursive: true })
    const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`
    await writeFile(tmp, JSON.stringify(state, null, 2), { encoding: 'utf8', mode: 0o600 })
    await rename(tmp, filePath)
  }

  async function saveCredentialsFor(state) {
    const accounts = [...(Array.isArray(state.accounts) ? state.accounts : [])]
    // `account` mirrors the active entry from `accounts`. Writing both copies
    // blindly lets a stale mirror overwrite freshly rotated cookies, so write
    // each account id once and prefer the canonical pool entry.
    const accountIds = new Set()
    for (const a of accounts) if (a && typeof a === 'object') accountIds.add(a.id || (isSensitive(a) ? accountIdOf(a) : ''))
    if (state.account && !accountIds.has(state.account.id || (isSensitive(state.account) ? accountIdOf(state.account) : ''))) accounts.push(state.account)
    const wanted = new Set()
    const written = new Set()
    for (const account of accounts) {
      if (!account || typeof account !== 'object') continue
      const id = account.id || (isSensitive(account) ? accountIdOf(account) : '')
      if (!id) continue
      wanted.add(id)
      if (written.has(id)) continue
      if (!isSensitive(account)) continue
      written.add(id)
      const payload = payloadOf(account)
      await credentials.modifyRecord(credentialKeyOf(id), () => ({ kind: 'grant', payload }))
    }
    const listed = typeof credentials.listRecords === 'function' ? await credentials.listRecords() : []
    for (const rec of listed) {
      const key = String(rec.key || '')
      if (!key.startsWith('dsh-connect-doubaowork/')) continue
      const id = key.slice('dsh-connect-doubaowork/'.length).replace(/^acc-/, '')
      if (!wanted.has(id)) await credentials.deleteRecord(key)
    }
  }

  /** One-time migration of legacy inline cookies/identity into the credential store. */
  async function migrateLegacy() {
    const state = await readRaw()
    const legacy = [state.account, ...(Array.isArray(state.accounts) ? state.accounts : [])]
      .filter(isSensitive)
    if (!legacy.length) { migrated = true; return }
    try { await copyFile(filePath, `${filePath}.bak`) } catch { /* missing file */ }
    for (const account of legacy) {
      const id = account.id || accountIdOf(account)
      await credentials.modifyRecord(credentialKeyOf(id), () => ({ kind: 'grant', payload: payloadOf(account) }))
    }
    const safe = {
      ...state,
      account: state.account ? desensitizeAccount(state.account) : null,
      accounts: (Array.isArray(state.accounts) ? state.accounts : []).map(desensitizeAccount),
    }
    await saveState(safe)
    migrated = true
  }

  async function hydrateAccount(account) {
    if (!account || typeof account !== 'object') return account
    const id = account.id || ''
    if (!id) return account
    const key = credentialKeyOf(id)
    const record = await credentials.readRecord(key)
    let secret = accountFromRecord(record)
    if (!secret && credentials.kind === 'host') {
      // One-time repair for a host credential record left empty by an earlier migration.
      const fallback = createFileCredentialBackend(defaultCredentialsPath())
      const backup = accountFromRecord(await fallback.readRecord(key))
      if (backup) {
        try {
          await credentials.modifyRecord(key, () => ({ kind: 'grant', payload: payloadOf(backup) }))
          secret = backup
        } catch { /* keep going without host repair */ }
      }
    }
    return secret ? { ...account, ...secret } : account
  }

  function dedupeState(state) {
    const seen = new Set()
    const accounts = (Array.isArray(state.accounts) ? state.accounts : []).filter((a) => {
      const id = a?.id || (isSensitive(a) ? accountIdOf(a) : '')
      if (!id || seen.has(id)) return false
      seen.add(id)
      return true
    })
    const members = Array.isArray(state.pool?.members)
      ? [...new Set(state.pool.members)]
      : state.pool?.members
    const changed = accounts.length !== (state.accounts?.length ?? 0)
      || (members && members.length !== state.pool.members.length)
    return { state: { ...state, accounts, pool: members ? { ...state.pool, members } : state.pool }, changed }
  }

  async function read() {
    if (!migrated) await migrateLegacy()
    const state = await readRaw()
    const clean = dedupeState(state)
    if (clean.changed) await saveState(clean.state)
    return {
      ...clean.state,
      account: await hydrateAccount(clean.state.account),
      accounts: await Promise.all(clean.state.accounts.map(hydrateAccount)),
    }
  }

  const update = (mutator) => {
    const run = queue.then(async () => {
      const current = await read()
      const next = dedupeState((await mutator(structuredClone(current))) ?? current).state
      await saveCredentialsFor(next)
      const safe = {
        ...next,
        account: next.account ? desensitizeAccount(next.account) : null,
        accounts: next.accounts.map(desensitizeAccount),
      }
      await saveState(safe)
      return next
    })
    queue = run.catch(() => {})
    return run
  }

  return { filePath, credentials, read, update }
}
