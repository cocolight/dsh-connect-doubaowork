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
    if (state.account) accounts.push(state.account)
    const wanted = new Set()
    for (const account of accounts) {
      if (!account || typeof account !== 'object') continue
      const id = account.id || (isSensitive(account) ? accountIdOf(account) : '')
      if (!id) continue
      wanted.add(id)
      if (!isSensitive(account)) continue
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
    const record = await credentials.readRecord(credentialKeyOf(id))
    const secret = accountFromRecord(record)
    return secret ? { ...account, ...secret } : account
  }

  async function read() {
    if (!migrated) await migrateLegacy()
    const state = await readRaw()
    return {
      ...state,
      account: await hydrateAccount(state.account),
      accounts: await Promise.all((Array.isArray(state.accounts) ? state.accounts : []).map(hydrateAccount)),
    }
  }

  const update = (mutator) => {
    const run = queue.then(async () => {
      const current = await read()
      const next = (await mutator(structuredClone(current))) ?? current
      await saveCredentialsFor(next)
      const safe = {
        ...next,
        account: next.account ? desensitizeAccount(next.account) : null,
        accounts: (Array.isArray(next.accounts) ? next.accounts : []).map(desensitizeAccount),
      }
      await saveState(safe)
      return next
    })
    queue = run.catch(() => {})
    return run
  }

  return { filePath, credentials, read, update }
}
