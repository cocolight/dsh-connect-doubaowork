import { createStateStore } from '../lib/store.mjs'
import { readQuota, readPoints, readMenu } from '../lib/readings.mjs'
import { accountIdOf } from '../lib/identity.mjs'

const store = createStateStore()
const state = await store.read()
const acc = state.account || (state.accounts && state.accounts[0])
if (!acc) { console.log(JSON.stringify({ ok: false, reason: 'no account' })); process.exit(0) }
const id = accountIdOf(acc)
console.log('accountId:', id, 'cookies:', Object.keys(acc.cookies).length)
const opts = { localSalt: state.localSalt, force: true }
try {
  const quota = await readQuota(acc, id, opts)
  console.log('QUOTA:', JSON.stringify(quota).slice(0, 500))
} catch (e) { console.log('QUOTA_ERR:', e.code || '', e.message) }
try {
  const points = await readPoints(acc, id, opts)
  console.log('POINTS:', JSON.stringify({ available: points.available, count: points.count }).slice(0, 300))
} catch (e) { console.log('POINTS_ERR:', e.code || '', e.message) }
try {
  const menu = await readMenu(acc, id, opts)
  console.log('MENU:', JSON.stringify(menu?.slice ? menu.slice(0, 5).map(m => ({ key: m.key, name: m.name, window: m.window, rate: m.rateText })) : menu).slice(0, 600))
} catch (e) { console.log('MENU_ERR:', e.code || '', e.message) }
process.exit(0)