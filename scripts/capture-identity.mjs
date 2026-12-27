#!/usr/bin/env node
/**
 * dsh-connect-doubaowork CLI:
 *   node scripts/capture-identity.mjs            # capture from local browser CDP
 *   node scripts/capture-identity.mjs --status   # show captured account & circuit status
 *   node scripts/capture-identity.mjs --resume   # clear local risk cooldown
 */
import { pathToFileURL } from 'node:url'
import { captureFromBrowser, saveCapturedAccount } from '../lib/capture.mjs'
import { createCircuitBreaker } from '../lib/circuit.mjs'
import { accountIdOf } from '../lib/identity.mjs'
import { createStateStore } from '../lib/store.mjs'

export async function main(argv = process.argv.slice(2)) {
  const store = createStateStore()
  const circuit = createCircuitBreaker()
  if (argv.includes('--help') || argv.includes('-h')) {
    process.stdout.write('Usage: capture-identity.mjs [--status | --resume | --capture]\n')
    return 0
  }
  if (argv.includes('--status')) {
    const state = await store.read()
    if (!state.account) {
      process.stdout.write('account: (not configured)\n')
      return 0
    }
    const id = accountIdOf(state.account)
    const circ = await circuit.status(id)
    process.stdout.write(JSON.stringify({ accountId: id, source: state.account.identity?.source, circuit: circ }, null, 2) + '\n')
    return 0
  }
  if (argv.includes('--resume')) {
    const state = await store.read()
    const id = state.account ? accountIdOf(state.account) : 'default'
    await circuit.resume(id)
    process.stdout.write(`resumed: ${id}\n`)
    return 0
  }
  const account = await captureFromBrowser()
  const saved = await saveCapturedAccount(account, { store })
  process.stdout.write(JSON.stringify({ ok: true, ...saved }, null, 2) + '\n')
  return 0
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main().catch((err) => {
    process.stderr.write(`capture-identity failed: ${err?.message ?? err}\n`)
    process.exit(1)
  })
}
