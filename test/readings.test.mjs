import test from 'node:test'
import assert from 'node:assert/strict'

import { fetchQuota, fetchPoints, normalizeQuota, parseChatPageModels, quotaHasUsableEntitlement } from '../lib/upstream.mjs'
import { invalidateReadings, readQuota, readPoints, readMenu, readingSnapshot } from '../lib/readings.mjs'

const account = {
  cookies: { uid_tt: '100000000001' },
  identity: {
    source: 'web', userAgent: 'Mozilla/5.0 Chrome/140.0',
    referer: 'https://www.doubao.com/chat/', query: { aid: '497858' },
  },
}

test('normalizeQuota extracts remaining/windows', () => {
  const q = normalizeQuota({ data: { quota_remaining_amount: 80, quota_total_amount: 100, feature_group_name: '套餐', window_limits: [{ total_amount: 100, used_amount: 20, window_type: 4, used_percent: 20, end_time: 1999999999 }] } })
  assert.equal(q.remainingAmount, 80)
  assert.equal(q.windows[0].remaining, 80)
})

test('normalizeQuota parses comma-grouped upstream amounts and distinguishes missing fields from NaN', () => {
  const actual = normalizeQuota({ data: {
    quota_remaining_amount: '6,705',
    member_info: { hasActiveSubscription: false },
    incentive_quota_section: { window_limit_groups: [{
      feature_group_name: '活动赠送额度',
      window_limits: [{ total_amount: '6,900', used_amount: '195', used_percent: 2, window_type: 3, end_time: 1799389430754 }],
    }] },
  } })
  assert.equal(actual.remainingAmount, 6705)
  assert.equal(actual.totalAmount, null, 'missing top-level total must not be fabricated as zero')
  assert.equal(actual.windows.length, 1)
  assert.deepEqual(actual.windows[0], {
    name: '活动赠送额度', windowType: '3', total: 6900, used: 195, remaining: 6705, percent: 2, endTime: 1799389430754,
  })
  for (const value of [actual.remainingAmount, actual.windows[0].total, actual.windows[0].used, actual.windows[0].remaining, actual.windows[0].percent, actual.windows[0].endTime]) {
    assert.ok(Number.isFinite(value), 'normalized quota values must serialize as finite numbers')
  }
  assert.equal(normalizeQuota({ data: { quota_remaining_amount: '6,705.5' } }).remainingAmount, 6705.5)

  const missing = normalizeQuota({ data: {
    quota_remaining_amount: '6,70x', quota_total_amount: 'Infinity',
    window_limits: [{ total_amount: '--', used_amount: '1e309', used_percent: 'NaN%', end_time: 'not-a-time' }],
  } })
  assert.equal(missing.remainingAmount, null)
  assert.equal(missing.totalAmount, null)
  assert.deepEqual({ total: missing.windows[0].total, used: missing.windows[0].used, remaining: missing.windows[0].remaining, percent: missing.windows[0].percent, endTime: missing.windows[0].endTime }, { total: null, used: null, remaining: null, percent: null, endTime: null })
})

test('normalizeQuota preserves a percentage-only plan window without fabricating absolute balances', () => {
  const actual = normalizeQuota({ data: { subscription_quota: {
    feature_group_name: '月度额度',
    window_limits: [{ used_percent: 19, window_type: 4, end_time: 1799999999000 }],
  } } })
  assert.equal(actual.remainingAmount, null, 'absent top-level remaining stays missing')
  assert.equal(actual.totalAmount, null, 'absent top-level total stays missing')
  assert.deepEqual(actual.windows, [{ name: '月度额度', windowType: '4', total: null, used: null, remaining: null, percent: 19, endTime: 1799999999000 }])
  assert.equal(quotaHasUsableEntitlement(actual), true, 'a percentage-only entitlement window remains usable')
})

test('parseChatPageModels extracts office menu entries', () => {
  const menu = { menuConfV2: { mode_list: { item_list: [{ mode_id: '3', default_conversation_mode: 'office', model_list: { item_list: [{ model_item_key: 'work-auto', name: '豆包工作', model_extra_params: { total_window_size: 300000 }, tag_list: [{ tag_text: '倍率 1x' }] }] } }] } } }
  const html = `<html><script>window.__STATE__ = {"modeSelectData":${JSON.stringify(menu)}};</script></html>`
  const models = parseChatPageModels(html)
  assert.equal(models.length, 1)
  assert.equal(models[0].key, 'work-auto')
  assert.equal(models[0].window, 300000)
  assert.equal(models[0].rateText, '倍率 1x')
})

test('readQuota / readPoints cache with TTL and reflect snapshot', async () => {
  const id = 'acct-read-' + Date.now()
  let calls = 0
  const fetchImpl = async () => { calls += 1; return new Response(JSON.stringify({ data: { quota_remaining_amount: 10, quota_total_amount: 20, points: [{ id: 'p1' }] } }), { status: 200, headers: { 'content-type': 'application/json' } }) }
  const acc = { ...account, }
  const q1 = await readQuota(acc, id, { fetchImpl })
  assert.equal(q1.remainingAmount, 10)
  const p1 = await readPoints(acc, id, { fetchImpl })
  assert.equal(p1.count, 1)
  await readQuota(acc, id, { fetchImpl })
  assert.equal(calls, 2)
  const snap = readingSnapshot(id)
  assert.equal(snap.quota.value.remainingAmount, 10)
  invalidateReadings(id)
  assert.equal(readingSnapshot(id).quota.value, null)
})

test('readings remain isolated by account and kind, and invalidating one account keeps the other', async () => {
  const stamp = Date.now()
  const idA = 'acct-iso-a-' + stamp
  const idB = 'acct-iso-b-' + stamp
  const calls = { a: 0, b: 0 }
  const respond = (remaining, points) => new Response(JSON.stringify({ data: {
    quota_remaining_amount: remaining, quota_total_amount: 100,
    points: Array.from({ length: points }, (_, i) => ({ id: 'p' + i })),
  } }), { status: 200, headers: { 'content-type': 'application/json' } })
  const fetchA = async () => { calls.a += 1; return respond(10, 1) }
  const fetchB = async () => { calls.b += 1; return respond(20, 2) }

  const [quotaA, quotaB] = await Promise.all([
    readQuota({ ...account, cookies: { uid_tt: '100000000101' } }, idA, { fetchImpl: fetchA }),
    readQuota({ ...account, cookies: { uid_tt: '100000000102' } }, idB, { fetchImpl: fetchB }),
  ])
  assert.equal(quotaA.remainingAmount, 10)
  assert.equal(quotaB.remainingAmount, 20)
  const [pointsA, pointsB] = await Promise.all([
    readPoints({ ...account, cookies: { uid_tt: '100000000101' } }, idA, { fetchImpl: fetchA }),
    readPoints({ ...account, cookies: { uid_tt: '100000000102' } }, idB, { fetchImpl: fetchB }),
  ])
  assert.equal(pointsA.count, 1)
  assert.equal(pointsB.count, 2)
  assert.deepEqual(calls, { a: 2, b: 2 }, 'each account and kind performs its own read')

  await readQuota({ ...account, cookies: { uid_tt: '100000000101' } }, idA, { fetchImpl: fetchA })
  assert.equal(calls.a, 2, 'a fresh quota read reuses only its own cached slot')
  assert.equal(readingSnapshot(idA).points.value.count, 1)
  assert.equal(readingSnapshot(idB).points.value.count, 2)

  invalidateReadings(idA)
  assert.equal(readingSnapshot(idA).quota.value, null)
  assert.equal(readingSnapshot(idA).points.value, null)
  assert.equal(readingSnapshot(idB).quota.value.remainingAmount, 20, 'other account cache must survive')
  assert.equal(readingSnapshot(idB).points.value.count, 2)
  invalidateReadings(idB)
})

test('an in-flight reading invalidated while loading cannot repopulate the cleared account cache', async () => {
  const id = 'acct-invalidate-race-' + Date.now()
  let release
  const fetchImpl = () => new Promise((resolve) => { release = resolve })
  const pending = readQuota(account, id, { fetchImpl })
  assert.equal(typeof release, 'function', 'fetch must be waiting before invalidation')
  invalidateReadings(id)
  release(new Response(JSON.stringify({ data: { quota_remaining_amount: 55, quota_total_amount: 100 } }), { status: 200, headers: { 'content-type': 'application/json' } }))
  const result = await pending
  assert.equal(result.remainingAmount, 55, 'the original caller still receives its response')
  const snap = readingSnapshot(id)
  assert.equal(snap.quota.value, null, 'stale in-flight result must not be written back')
  assert.equal(snap.quota.at, 0)
  assert.equal(snap.quota.error, '')
  invalidateReadings(id)
})

test('readMenu parses model catalog from page html', async () => {
  const id = 'acct-menu-' + Date.now()
  const menu = { menuConfV2: { mode_list: { item_list: [{ mode_id: '3', model_list: { item_list: [{ model_item_key: 'm-fast', name: 'Fast' }] } }] } } }
  const fetchImpl = async () => new Response(`<script>{"modeSelectData":${JSON.stringify(menu)}}</script>`, { status: 200 })
  const models = await readMenu(account, id, { fetchImpl })
  assert.equal(models[0].key, 'm-fast')
})

test('parseChatPageModels supports new modeModelMenu.menu_item_list shape', () => {
  const items = [
    { model_item_key: 'auto_tier_fast', name: '较快', default_mode: '3' },
    { model_item_key: 'seed-2-2-preview', name: '豆包 2.2 Turbo', default_mode: '3', model_extra_params: { total_window_size: 256000 }, tag_list: [{ tag_text: '限时优惠' }], reasoning_effort_config: { default_level: '5', option_list: [{ level: 3 }, { level: 4 }, { level: 5 }] } },
  ]
  const blob = JSON.stringify({ config: { modeSelectConfig: { menu_item_list: items } } }).replace(/"/g, '\\"')
  const html = `<script>window.__DATA__={\"modeModelMenu\":{}};window.__X__="${blob}";</script>`
  const html2 = `<script>{"modeModelMenu":{"request":{"page_scene":"web_conversation"},"config":{"modeSelectConfig":{"menu_item_list":${JSON.stringify(items)}}}}}</script>`
  const models = parseChatPageModels(html2)
  assert.ok(models && models.length === 2)
  assert.equal(models[0].key, 'auto_tier_fast')
  assert.equal(models[1].name, '豆包 2.2 Turbo')
  assert.equal(models[1].window, 256000)
  assert.equal(models[1].rateText, '限时优惠')
  assert.deepEqual(models[1].levels, ['low', 'medium', 'high'])
  assert.equal(models[1].defaultEffort, 'high')
})

test('fetchPoints counts points + connectors from data', async () => {
  const id = 'acct-points-' + Date.now()
  const fetchImpl = async () => new Response(JSON.stringify({ data: { status: 'complete', points: [{ id: 1 }], connectors: [{ id: 2 }, { id: 3 }] } }), { status: 200, headers: { 'content-type': 'application/json' } })
  const p = await readPoints(account, id, { fetchImpl })
  assert.equal(p.count, 3)
  assert.equal(p.pointsCount, 1)
  assert.equal(p.connectorsCount, 2)
})

test('fetchPoints keeps point records and skill connectors separate for the real upstream shape', async () => {
  const fetchImpl = async () => new Response(JSON.stringify({ code: 0, data: { status: 'complete', points: [], connectors: [{ connector: { name: 'a' } }, { connector: { name: 'b' } }, { connector: { name: 'c' } }, { connector: { name: 'd' } }] } }), { status: 200, headers: { 'content-type': 'application/json' } })
  const points = await readPoints(account, 'acct-points-shape-' + Date.now(), { fetchImpl })
  assert.equal(points.available, true)
  assert.equal(points.pointsCount, 0, 'zero point records is not an unrefreshed reading')
  assert.equal(points.connectorsCount, 4)
  assert.equal(points.count, 4, 'legacy total remains compatible but must not be displayed as a point balance')
  assert.equal(points.status, 'complete')
})

test('fetchPoints marks an omitted list as unavailable instead of counting it as zero', async () => {
  const fetchImpl = async () => new Response(JSON.stringify({ data: { status: 'complete', connectors: [{ id: 1 }, { id: 2 }] } }), { status: 200, headers: { 'content-type': 'application/json' } })
  const points = await readPoints(account, 'acct-points-partial-' + Date.now(), { fetchImpl })
  assert.equal(points.available, true)
  assert.equal(points.pointsCount, null, 'omitted points must not be fabricated as zero')
  assert.equal(points.connectorsCount, 2)
  assert.deepEqual(points.points, [], 'legacy arrays remain compatible')

  const emptyImpl = async () => new Response(JSON.stringify({ data: { status: 'complete' } }), { status: 200, headers: { 'content-type': 'application/json' } })
  const missing = await fetchPoints(account, { fetchImpl: emptyImpl })
  assert.equal(missing.available, false)
  assert.equal(missing.pointsCount, null)
  assert.equal(missing.connectorsCount, null)
})

test('failed readings back off briefly and recover on force refresh', async () => {
  const id = 'acct-backoff-' + Date.now()
  let calls = 0
  const failing = async () => { calls += 1; throw new Error('瞬时网络失败') }
  await assert.rejects(() => readPoints(account, id, { fetchImpl: failing }), /瞬时网络失败/)
  const throttled = await readPoints(account, id, { fetchImpl: failing })
  assert.equal(throttled, undefined, 'backed-off read returns cached value without hitting upstream')
  assert.equal(calls, 1, 'repeated reads within the error backoff window must not hit upstream')
  const snap = readingSnapshot(id)
  assert.equal(snap.points.value, null)
  assert.equal(snap.points.error, '瞬时网络失败')
  assert.ok(snap.points.errorAt > 0)

  const ok = async () => new Response(JSON.stringify({ data: { points: [{ id: 'p1' }, { id: 'p2' }] } }), { status: 200, headers: { 'content-type': 'application/json' } })
  const p = await readPoints(account, id, { fetchImpl: ok, force: true })
  assert.equal(p.count, 2)
  assert.equal(readingSnapshot(id).points.error, '')
  assert.equal(readingSnapshot(id).points.errorAt, 0)
  invalidateReadings(id)
})
