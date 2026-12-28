#!/usr/bin/env node
/**
 * dsh-connect-doubaowork CLI:
 *   node scripts/capture-identity.mjs                 # capture from local browser CDP
 *   node scripts/capture-identity.mjs --status        # show captured account & circuit status
 *   node scripts/capture-identity.mjs --resume        # clear local risk cooldown
 *   node scripts/capture-identity.mjs --login         # open dedicated browser profile for QR login
 *   node scripts/capture-identity.mjs --import-existing  # import every valid local desktop profile
 */
import { pathToFileURL } from 'node:url'
import { captureFromBrowser, captureVerifiedAccount, openLoginBrowser, saveCapturedAccount } from '../lib/capture.mjs'
import { importLocalAccounts } from '../lib/desktop-import.mjs'
import { createCircuitBreaker } from '../lib/circuit.mjs'
import { accountIdOf } from '../lib/identity.mjs'
import { createStateStore } from '../lib/store.mjs'

export async function main(argv = process.argv.slice(2)) {
  const store = createStateStore()
  const circuit = createCircuitBreaker()
  if (argv.includes('--help') || argv.includes('-h')) {
    process.stdout.write('Usage: capture-identity.mjs [--status | --resume | --login | --import-existing]\n')
    return 0
  }
  if (argv.includes('--status')) {
    const state = await store.read()
    const acc = state.account || (state.accounts && state.accounts[0])
    if (!acc) {
      process.stdout.write('account: (not configured)\n')
      return 0
    }
    const id = accountIdOf(acc)
    const circ = await circuit.status(id)
    process.stdout.write(JSON.stringify({ accountId: id, source: acc.identity?.source, circuit: circ, accounts: (state.accounts || []).length }, null, 2) + '\n')
    return 0
  }
  if (argv.includes('--resume')) {
    const state = await store.read()
    const id = state.account ? accountIdOf(state.account) : 'default'
    await circuit.resume(id)
    process.stdout.write(`resumed: ${id}\n`)
    return 0
  }
  if (argv.includes('--login')) {
    const state = await store.read()
    process.stdout.write('正在清除专用浏览器窗口的旧登录态并打开扫码登录；请重新扫码，看到成功提示前保持窗口打开...\n')
    const res = await openLoginBrowser({ waitMs: 180_000, fresh: true })
    if (!res.loggedIn) { process.stderr.write('登录未完成或超时。\n'); return 1 }
    process.stdout.write('检测到登录标记，正在采集并校验登录态（请保持窗口打开）...\n')
    const verified = await captureVerifiedAccount({ localSalt: state.localSalt ?? '' })
    const saved = await saveCapturedAccount(verified.account, { store })
    process.stdout.write(JSON.stringify({ ok: true, verification: verified.verification, ...saved }, null, 2) + '\n')
    return 0
  }
  if (argv.includes('--import-existing')) {
    const result = await importLocalAccounts({ store })
    process.stdout.write(JSON.stringify(result, null, 2) + '\n')
    return 0
  }
  const state = await store.read()
  const verified = await captureVerifiedAccount({
    localSalt: state.localSalt ?? '',
    captureImpl: () => captureFromBrowser(),
  })
  const saved = await saveCapturedAccount(verified.account, { store })
  process.stdout.write(JSON.stringify({ ok: true, verification: verified.verification, ...saved }, null, 2) + '\n')
  return 0
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main().catch((err) => {
    process.stderr.write(`capture-identity failed: ${err?.message ?? err}\n`)
    process.exit(1)
  })
}
