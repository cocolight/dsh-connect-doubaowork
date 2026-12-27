/**
 * Atomic, serialized JSON state store.
 * Keeps plugin state out of the repo; default path lives under ~/.dsh/.
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { createLocalSalt } from './identity.mjs'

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

export function createStateStore(filePath = defaultStatePath()) {
  let queue = Promise.resolve()

  async function read() {
    try {
      const raw = await readFile(filePath, 'utf8')
      const parsed = JSON.parse(raw)
      if (!parsed || typeof parsed !== 'object') return defaultState()
      return {
        ...defaultState(),
        ...parsed,
        sessions: parsed.sessions && typeof parsed.sessions === 'object' ? parsed.sessions : {},
        settings: parsed.settings && typeof parsed.settings === 'object' ? parsed.settings : {},
      }
    } catch {
      return defaultState()
    }
  }

  async function writeAtomic(state) {
    await mkdir(dirname(filePath), { recursive: true })
    const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`
    await writeFile(tmp, JSON.stringify(state, null, 2), { encoding: 'utf8', mode: 0o600 })
    await rename(tmp, filePath)
  }

  function update(mutator) {
    const run = queue.then(async () => {
      const current = await read()
      const next = (await mutator(structuredClone(current))) ?? current
      await writeAtomic(next)
      return next
    })
    queue = run.catch(() => {})
    return run
  }

  return { filePath, read, update }
}
