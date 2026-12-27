#!/usr/bin/env node
/**
 * dsh-connect-doubaowork CLI:
 *   node scripts/capture-identity.mjs                 # capture from local browser CDP
 *   node scripts/capture-identity.mjs --status        # show captured account & circuit status
 *   node scripts/capture-identity.mjs --resume        # clear local risk cooldown
 *   node scripts/capture-identity.mjs --login         # open dedicated browser profile for QR login
 *   node scripts/capture-identity.mjs --import-existing  # adopt existing fingerprint + DPAPI creds
 */
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { accountFromFingerprint, captureFromBrowser, decryptDpapiCredential, openLoginBrowser, parseCookieHeader, saveCapturedAccount } from '../lib/capture.mjs'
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
    process.stdout.write('正在打开专用浏览器窗口，请在窗口中扫码登录豆包（完成后自动继续采集）...\n')
    const res = await openLoginBrowser({ waitMs: 180_000 })
    if (!res.loggedIn) { process.stderr.write('登录未完成或超时。\n'); return 1 }
    process.stdout.write('检测到登录态，开始采集同源身份...\n')
    const account = await captureFromBrowser()
    const saved = await saveCapturedAccount(account, { store })
    process.stdout.write(JSON.stringify({ ok: true, ...saved }, null, 2) + '\n')
    return 0
  }
  if (argv.includes('--import-existing')) {
    const dshHome = process.env.DSH_HOME || join(homedir(), '.dsh')
    const fpPath = join(dshHome, 'doubao-browser-fingerprint.json')
    const dpapiPath = join(dshHome, 'doubao-credentials-browser.dpapi')
    if (!existsSync(fpPath)) throw new Error('找不到已有指纹文件：' + fpPath)
    if (!existsSync(dpapiPath)) throw new Error('找不到已有凭据文件：' + dpapiPath)
    const fingerprint = JSON.parse(readFileSync(fpPath, 'utf8'))
    const creds = await decryptDpapiCredential(dpapiPath)
    let cookies = creds?.cookies || creds?.cookieJar || creds?.jar || null
    if (!cookies && Array.isArray(creds?.pairs)) {
      cookies = {}
      for (const pair of creds.pairs) {
        if (Array.isArray(pair) && pair.length >= 2 && typeof pair[0] === 'string') cookies[pair[0]] = String(pair[1])
      }
    }
    if (!cookies && typeof creds?.header === 'string') cookies = parseCookieHeader(creds.header)
    cookies = cookies || {}
    const account = { cookies, identity: accountFromFingerprint(fingerprint).identity }
    const saved = await saveCapturedAccount(account, { store })
    process.stdout.write(JSON.stringify({ ok: true, ...saved }, null, 2) + '\n')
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
