import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openRelayCompletion, findBrowserExecutable, relayAvailability, DEFAULT_CDP_PORT } from '../lib/relay.mjs'

const exe = findBrowserExecutable()
const profileDir = process.argv[2] || mkdtempSync(join(tmpdir(), 'dbw-relay-smoke-'))
console.log(JSON.stringify({ exe: exe || null, profileDir, port: DEFAULT_CDP_PORT, availability: relayAvailability({ profileDir, browserExecutable: exe }) }))
try {
  const res = await openRelayCompletion(null, { prompt: '你好，只回复 OK 两个字母。' }, {
    port: DEFAULT_CDP_PORT,
    profileDir,
    browserExecutable: exe,
    timeoutMs: 60000,
    idleTimeoutMs: 30000,
  })
  const frames = []
  for await (const frame of res.frames) {
    frames.push(frame.event)
    if (frames.length >= 30) break
  }
  console.log('FRAMES:', JSON.stringify(frames))
} catch (err) {
  console.error('RELAY_ERR:', err?.name, err?.code || '', err?.message || String(err))
} finally {
  process.exit(0)
}
