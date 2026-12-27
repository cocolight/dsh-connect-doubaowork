import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createFileCredentialBackend, credentialKeyOf, defaultCredentialsPath } from '../lib/credentials.mjs'

const DOC = [
  'version: 1',
  'records:',
  '  client-connection/browser-session:',
  '    kind: grant',
  '    payload:',
  '      version: 1',
  '      secret: keep-me',
  `  ${credentialKeyOf('a111111111111111')}:`,
  '    kind: grant',
  '    payload:',
  '      cookies: "{\\"sessionid\\":\\"s1\\"}"',
  '      identity: "{\\"source\\":\\"web\\"}"',
  '',
  `  ${credentialKeyOf('b222222222222222')}:`,
  '    kind: grant',
  '    payload:',
  '      cookies: "{\\"sessionid\\":\\"s2\\"}"',
  `  ${credentialKeyOf('c333333333333333')}:`,
  '    kind: grant',
  '    payload:',
  '      cookies: "{\\"sessionid\\":\\"s3\\"}"',
  '  dsh-freecode-connect/direct:',
  '    kind: grant',
  '    payload:',
  '      accessToken: keep-me-too',
  'refs:',
  '  DSH_MODEL_API_KEY: sk-keep',
  '',
].join('\n')

test('CLI file backend refuses to write the host-managed shared .credentials.yaml', () => {
  assert.throws(() => createFileCredentialBackend(join(tmpdir(), '.credentials.yaml')), /禁止直接改写/)
  assert.equal(defaultCredentialsPath().endsWith('doubaowork-credentials.yaml'), true)
})

test('own block updates never alter any other record or refs section', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dbw-filecreds-'))
  const file = join(dir, 'doubaowork-credentials.yaml')
  writeFileSync(file, DOC, 'utf8')
  try {
    const backend = createFileCredentialBackend(file)
    const k1 = credentialKeyOf('a111111111111111')
    const k2 = credentialKeyOf('b222222222222222')
    const k3 = credentialKeyOf('c333333333333333')

    assert.equal((await backend.listRecords()).length, 3)
    assert.equal((await backend.readRecord(k1)).payload.cookies.sessionid, 's1')
    assert.equal((await backend.readRecord(k2)).payload.cookies.sessionid, 's2')

    // modify first, middle and last own blocks
    await backend.modifyRecord(k1, () => ({ kind: 'grant', payload: { cookies: { sessionid: 's1x' }, identity: { source: 'web' } } }))
    await backend.modifyRecord(k2, () => ({ kind: 'grant', payload: { cookies: { sessionid: 's2x' }, identity: { source: 'desktop' } } }))
    await backend.modifyRecord(k3, () => ({ kind: 'grant', payload: { cookies: { sessionid: 's3x' }, identity: { source: 'web' } } }))

    // delete middle own block
    await backend.deleteRecord(k2)
    assert.equal((await backend.readRecord(k2)), undefined)
    assert.equal((await backend.listRecords()).length, 2)

    const text = readFileSync(file, 'utf8')
    assert.ok(text.includes('secret: keep-me'))
    assert.ok(text.includes('accessToken: keep-me-too'))
    assert.ok(text.includes('DSH_MODEL_API_KEY: sk-keep'))
    assert.ok(text.includes('client-connection/browser-session:'))
    assert.ok(text.includes('dsh-freecode-connect/direct:'))
    assert.equal(text.includes('s2x'), false)
    assert.equal((await backend.readRecord(k1)).payload.cookies.sessionid, 's1x')
    assert.equal((await backend.readRecord(k3)).payload.cookies.sessionid, 's3x')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
