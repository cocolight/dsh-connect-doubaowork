/**
 * Credential storage seam for account cookies + same-origin identity snapshots.
 *
 * In DSH host runs this delegates to `ctx.credentials` (GrantRecord under
 * `dsh-connect-doubaowork/acc-<accountId>`). CLI scripts use a separate
 * `~/.dsh/doubaowork-credentials.yaml` file so they never touch the host-managed
 * shared `.credentials.yaml`, which is written exclusively by DSH's own locked
 * credential provider.
 */
import { basename } from 'node:path'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { accountIdOf } from './identity.mjs'

export const CREDENTIAL_SCOPE = 'dsh-connect-doubaowork'
export const OWN_KEY_PREFIX = `${CREDENTIAL_SCOPE}/`
const OWN_KEY_LINE = /^  (dsh-connect-doubaowork\/[a-z][a-z0-9-]*):\s*$/

/** DSH record keys must match `^[a-z][a-z0-9-]*$` in each slash-separated segment. */
export function credentialKeyOf(accountId) {
  return `${CREDENTIAL_SCOPE}/acc-${String(accountId || '')}`
}

export function payloadOf(account) {
  return {
    cookies: account?.cookies && typeof account.cookies === 'object' ? account.cookies : {},
    identity: account?.identity && typeof account.identity === 'object' ? account.identity : null,
  }
}

export function accountFromRecord(record) {
  const payload = record?.kind === 'grant' ? record.payload : null
  if (!payload || typeof payload !== 'object') return null
  const cookies = payload.cookies && typeof payload.cookies === 'object' ? payload.cookies : {}
  const identity = payload.identity && typeof payload.identity === 'object' ? payload.identity : null
  return identity ? { cookies, identity } : null
}

/** Adapt the DSH Host `ctx.credentials` service to the store's backend contract. */
export function createHostCredentialBackend(ctx) {
  let creds = ctx?.credentials
  if (!creds && typeof ctx?.get === 'function') {
    try { creds = ctx.get('credentials') } catch { creds = null }
  }
  if (!creds || typeof creds.modifyRecord !== 'function') return null
  return {
    kind: 'host',
    readRecord: (key) => creds.readRecord(key),
    modifyRecord: (key, mutate) => creds.modifyRecord(key, mutate),
    deleteRecord: (key) => creds.deleteRecord(key),
    listRecords: () => creds.listRecords(),
  }
}

/** CLI fallback file: never write the host-managed shared `.credentials.yaml` directly. */
export function defaultCredentialsPath() {
  return join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'doubaowork-credentials.yaml')
}

function parseScalar(text) {
  const value = String(text ?? '').trim()
  if (!value) return null
  if (value.startsWith('"') || value.startsWith("'")) {
    try { return JSON.parse(value) } catch { return null }
  }
  return value
}

function quoteScalar(value) {
  return JSON.stringify(value)
}

/**
 * Split a YAML document into our own `<scope>/<id>` blocks and all other lines.
 * Only lines starting at indent 2 with our exact key prefix are treated as ours.
 */
function parseDocument(text) {
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  let recordsStart = -1
  let recordsEnd = lines.length
  for (let i = 0; i < lines.length; i++) {
    if (/^records:\s*$/.test(lines[i])) { recordsStart = i; continue }
    if (recordsStart >= 0 && i > recordsStart && /^\S/.test(lines[i]) && lines[i].trim()) { recordsEnd = i; break }
  }
  const blocks = new Map()
  const outside = []
  if (recordsStart < 0) return { lines, blocks, outside, recordsStart, recordsEnd }

  outside.push(...lines.slice(0, recordsStart + 1))
  let i = recordsStart + 1
  while (i < recordsEnd) {
    const m = lines[i].match(OWN_KEY_LINE)
    if (!m) {
      outside.push(lines[i])
      i++
      continue
    }
    const key = m[1]
    let end = i + 1
    while (end < recordsEnd && (lines[end].startsWith('    ') || /^\s*$/.test(lines[end]))) {
      if (lines[end].startsWith('    ')) end++
      else break
    }
    const body = lines.slice(i + 1, end)
    const kindLine = body.find((l) => /^    kind:\s*/.test(l))
    let record = null
    if (kindLine && /^    kind:\s*grant\s*$/.test(kindLine)) {
      const payload = {}
      for (const line of body) {
        const fm = line.match(/^      (cookies|identity):\s*(.+)$/)
        if (!fm) continue
        try { payload[fm[1]] = JSON.parse(parseScalar(fm[2])) } catch { /* ignore malformed */ }
      }
      record = { kind: 'grant', payload }
    }
    blocks.set(key, { start: i, end, record })
    i = end
  }
  outside.push(...lines.slice(recordsEnd))
  return { lines, blocks, outside, recordsStart, recordsEnd }
}

function renderBlock(key, record) {
  const payload = record?.payload ?? {}
  const lines = [
    `  ${key}:`,
    '    kind: grant',
    '    payload:',
  ]
  for (const field of ['cookies', 'identity']) {
    if (payload[field] === undefined || payload[field] === null) continue
    lines.push(`      ${field}: ${quoteScalar(JSON.stringify(payload[field]))}`)
  }
  return lines
}

/** File-backed adapter for CLI scripts, isolated from the host credential document. */
export function createFileCredentialBackend(filePath = defaultCredentialsPath()) {
  if (basename(filePath) === '.credentials.yaml' || basename(filePath) === '.credentials.yml') {
    throw new Error('CLI 凭据后端禁止直接改写宿主共享的 .credentials.yaml，请使用独立文件或 ctx.credentials。')
  }

  async function readDocument() {
    try { return await readFile(filePath, 'utf8') } catch { return 'version: 1\nrecords:\n' }
  }

  async function writeDocument(text) {
    await mkdir(dirname(filePath), { recursive: true })
    const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`
    await writeFile(tmp, text, { encoding: 'utf8', mode: 0o600 })
    await rename(tmp, filePath)
  }

  async function readRecord(key) {
    const { blocks } = parseDocument(await readDocument())
    return blocks.get(key)?.record ?? undefined
  }

  async function replaceBlock(key, mutate) {
    const doc = parseDocument(await readDocument())
    const current = doc.blocks.get(key)?.record ?? undefined
    const next = await mutate(current)
    if (next === undefined) return current
    const rendered = next ? renderBlock(key, next) : []
    const existing = doc.blocks.get(key)
    const nextLines = [...doc.lines]
    if (existing) {
      nextLines.splice(existing.start, existing.end - existing.start, ...rendered)
    } else {
      let insertAt = doc.recordsStart >= 0 ? doc.recordsEnd : nextLines.length
      if (doc.recordsStart < 0) {
        nextLines.push('version: 1', 'records:')
        insertAt = nextLines.length
      }
      while (insertAt > 0 && !nextLines[insertAt - 1].trim()) insertAt--
      nextLines.splice(insertAt, 0, ...rendered)
    }
    // Safety invariant: everything outside our own blocks must stay byte-identical.
    const after = parseDocument(nextLines.join('\n'))
    if (after.outside.join('\n') !== doc.outside.join('\n')) {
      throw new Error('凭据文件更新被拒绝：检测到本插件记录块之外的内容变化。')
    }
    await writeDocument(nextLines.join('\n'))
    return next
  }

  return {
    kind: 'file',
    filePath,
    readRecord,
    modifyRecord: (key, mutate) => replaceBlock(key, mutate),
    deleteRecord: (key) => replaceBlock(key, () => null),
    async listRecords() {
      const { blocks } = parseDocument(await readDocument())
      return [...blocks.entries()].filter(([, v]) => v.record).map(([key]) => ({ key, kind: 'grant' }))
    },
  }
}

export { accountIdOf }
