/* global window, fetch, document */
/**
 * Browser half of dsh-connect-doubaowork (official DSH client module format).
 *
 * Registers a settings section card via `settings.section` slot with:
 *  - Browser QR login (launches dedicated Edge/Chrome profile, polls status)
 *  - Import from existing local fingerprint + DPAPI credential
 *  - Paste Cookie login (web / desktop same-origin source)
 *  - Account pool switch/remove + read-only quota/points/menu + circuit resume
 */
window.__ModuleLoader__.load({
  id: 'dsh-connect-doubaowork',
  factory: (require) => {
    const React = require('react')
    const h = React.createElement
    const API = '/plugins/dsh-connect-doubaowork'

    const styles = {
      wrap: { display: 'flex', flexDirection: 'column', gap: 12, padding: 16, fontFamily: 'system-ui, sans-serif', fontSize: 13 },
      row: { display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' },
      btn: { padding: '5px 12px', border: '1px solid #d0d7de', borderRadius: 6, background: '#f6f8fa', cursor: 'pointer', fontSize: 13 },
      btnPrimary: { padding: '5px 12px', border: '1px solid #0969da', borderRadius: 6, background: '#0969da', color: '#fff', cursor: 'pointer', fontSize: 13 },
      badge: { padding: '2px 8px', borderRadius: 999, background: '#eef3ff', fontSize: 12 },
      muted: { color: '#57606a', fontSize: 12 },
      card: { border: '1px solid #d0d7de', borderRadius: 8, padding: 12, display: 'flex', flexDirection: 'column', gap: 8 },
      input: { width: '100%', boxSizing: 'border-box', padding: 6, border: '1px solid #d0d7de', borderRadius: 6, fontFamily: 'monospace', fontSize: 12 },
      select: { padding: 5, border: '1px solid #d0d7de', borderRadius: 6, fontSize: 13 },
      noteOk: { color: '#1a7f37', fontSize: 12 },
      noteErr: { color: '#cf222e', fontSize: 12 },
    }

    function request(path, method = 'GET', body) {
      const opts = { method, headers: {} }
      if (body !== undefined) {
        opts.headers['content-type'] = 'application/json'
        opts.body = JSON.stringify(body)
      }
      return fetch(API + path, opts)
        .then(async (r) => {
          const text = await r.text()
          if (!text) {
            return { ok: false, status: r.status, error: r.status === 404 ? '宿主尚未加载新版插件路由（/auth/* 返回 404），请重启 DSH 后再试。' : ('空响应（HTTP ' + r.status + '）') }
          }
          try {
            const data = JSON.parse(text)
            if (data && data.ok === undefined) data.ok = r.ok
            return data
          } catch {
            return { ok: false, status: r.status, error: '非 JSON 响应（HTTP ' + r.status + '）：' + text.slice(0, 120) }
          }
        })
        .catch((e) => ({ ok: false, error: String((e && e.message) || e) }))
    }

    function SettingsSection() {
      const [status, setStatus] = React.useState(null)
      const [busy, setBusy] = React.useState('')
      const [note, setNote] = React.useState(null)
      const [cookieText, setCookieText] = React.useState('')
      const [cookieSource, setCookieSource] = React.useState('web')
      const [authJob, setAuthJob] = React.useState({ status: 'idle', error: '' })
      const pollRef = React.useRef(null)

      const refreshStatus = React.useCallback(() => {
        request('/status').then(setStatus)
      }, [])

      React.useEffect(() => { refreshStatus() }, [refreshStatus])

      const stopPolling = () => {
        if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null }
      }
      React.useEffect(() => () => stopPolling(), [])

      const say = (ok, msg) => setNote({ ok, msg })

      const startBrowserLogin = () => {
        stopPolling()
        setBusy('browser-login')
        say(true, '正在打开浏览器窗口，请在浏览器中扫码登录豆包…')
        request('/auth/browser/start', 'POST', {}).then((res) => {
          if (res && res.ok === false) { setBusy(''); say(false, String(res.error || '启动失败')); return }
          setAuthJob(res.job || { status: 'waiting' })
          pollRef.current = setInterval(() => {
            request('/auth/browser/status').then((st) => {
              const job = (st && st.job) || { status: 'idle' }
              setAuthJob(job)
              if (job.status === 'done') {
                stopPolling(); setBusy(''); say(true, '浏览器登录并采集身份成功'); refreshStatus()
              } else if (job.status === 'error') {
                stopPolling(); setBusy(''); say(false, String(job.error || '登录失败'))
              } else if (job.status === 'idle') {
                stopPolling(); setBusy('')
              }
            })
          }, 1500)
        })
      }

      const cancelBrowserLogin = () => {
        stopPolling()
        request('/auth/browser/cancel', 'POST', {}).then(() => { setBusy(''); setAuthJob({ status: 'idle', error: '' }); say(true, '已取消等待') })
      }

      const importExisting = () => {
        setBusy('import'); say(true, '正在导入本机已有登录态…')
        request('/auth/import-existing', 'POST', {}).then((res) => {
          setBusy('')
          if (!res || res.ok === false) say(false, String((res && res.error) || '导入失败'))
          else { say(true, `已导入账号 ${String(res.accountId || '').slice(0, 8)}…`); refreshStatus() }
        })
      }

      const saveCookie = () => {
        const text = cookieText.trim()
        if (!text) { say(false, '请先粘贴 Cookie'); return }
        setBusy('cookie'); say(true, '正在校验并保存 Cookie…')
        request('/auth/cookie', 'POST', { cookie: text, source: cookieSource }).then((res) => {
          setBusy('')
          if (!res || res.ok === false) say(false, String((res && res.error) || 'Cookie 无效'))
          else { setCookieText(''); say(true, `已保存账号 ${String(res.accountId || '').slice(0, 8)}…`); refreshStatus() }
        })
      }

      const switchAccount = (id) => {
        setBusy('switch')
        request('/account/active', 'POST', { id }).then((res) => { setBusy(''); if (res && res.ok === false) say(false, String(res.error || '切换失败')); else { say(true, '已切换当前账号'); refreshStatus() } })
      }

      const removeAccount = (id) => {
        setBusy('remove')
        request('/accounts', 'DELETE', { id }).then((res) => { setBusy(''); if (res && res.ok === false) say(false, String(res.error || '移除失败')); else { say(true, '已移除账号'); refreshStatus() } })
      }

      const run = (kind, action) => {
        setBusy(kind); say(true, '处理中…')
        action().then((res) => {
          setBusy('')
          if (res && res.ok === false) say(false, String(res.error || '操作失败'))
          else say(true, '已完成')
          refreshStatus()
        })
      }

      if (!status) return h('div', { style: styles.wrap }, '加载中…')
      const cfg = status.config || {}
      const circuit = status.circuit || {}
      const readings = status.readings || {}
      const quota = readings.quota && readings.quota.value
      const points = readings.points && readings.points.value
      const pool = Array.isArray(status.pool) ? status.pool : []
      const modelCount = status.modelCount ?? (Array.isArray(status.models) ? status.models.length : 0)

      const jobLine = authJob && authJob.status !== 'idle'
        ? h('div', { style: styles.muted }, authJob.status === 'waiting' ? '等待浏览器扫码登录…' : authJob.status === 'capturing' ? '正在采集同源身份…' : authJob.status === 'done' ? '登录成功' : (authJob.error || '登录失败'))
        : null

      return h('div', { style: styles.wrap },
        h('div', { style: styles.row },
          h('strong', null, '豆包工作（dsh-connect-doubaowork）'),
          h('span', { style: styles.badge }, status.hasAccount ? '已配置账号' : '未配置账号'),
          h('span', { style: styles.badge }, circuit.open ? `熔断中 ${Math.ceil((circuit.remainingMs || 0) / 60000)} 分钟` : '风控正常')
        ),
        note ? h('div', { style: note.ok ? styles.noteOk : styles.noteErr }, note.msg) : null,
        h('div', { style: styles.card },
          h('div', { style: styles.row }, h('strong', null, '账号登录与身份认证')),
          h('div', { style: styles.muted }, '推荐：点击「唤醒浏览器扫码登录」，在打开的 Edge/Chrome 窗口中完成豆包登录，插件会自动采集同源身份并保存。'),
          h('div', { style: styles.row },
            h('button', { style: styles.btnPrimary, disabled: busy !== '', onClick: startBrowserLogin }, busy === 'browser-login' ? '等待浏览器登录…' : '唤醒浏览器扫码登录'),
            busy === 'browser-login' ? h('button', { style: styles.btn, onClick: cancelBrowserLogin }, '取消等待') : null,
            h('button', { style: styles.btn, disabled: busy !== '', onClick: importExisting }, busy === 'import' ? '导入中…' : '从本机已有登录态导入')
          ),
          jobLine,
          h('div', { style: { ...styles.muted, marginTop: 4 } }, '或者粘贴已登录豆包页面的 Cookie（至少包含 sessionid）：'),
          h('textarea', { style: styles.input, rows: 2, placeholder: 'sessionid=...; passport_csrf_token=...', value: cookieText, onChange: (e) => setCookieText(e.target.value) }),
          h('div', { style: styles.row },
            h('select', { style: styles.select, value: cookieSource, onChange: (e) => setCookieSource(e.target.value) },
              h('option', { value: 'web' }, '网页身份 (web)'),
              h('option', { value: 'desktop' }, '桌面端身份 (desktop)')
            ),
            h('button', { style: styles.btn, disabled: busy !== '', onClick: saveCookie }, busy === 'cookie' ? '保存中…' : '保存 Cookie 登录')
          )
        ),
        h('div', { style: styles.card },
          h('div', { style: styles.muted }, `并发=${cfg.maxConcurrent ?? '-'} · 间隔=${cfg.minIntervalMs ?? '-'}ms · 空闲超时=${cfg.idleTimeoutSeconds ?? '-'}s · 总超时=${cfg.requestTimeoutSeconds ?? '-'}s · 档位=${cfg.defaultEffort ?? '-'} · 深度思考=${cfg.deepThink ? '开' : '关'}`)
        ),
        h('div', { style: styles.card },
          h('div', { style: styles.row }, h('strong', null, '账号池'), h('span', { style: styles.muted }, `共 ${pool.length} 个`)),
          pool.length === 0
            ? h('div', { style: styles.muted }, '尚未配置账号，请使用上方登录入口。')
            : pool.map((a, i) => h('div', { key: a.id || i, style: styles.row },
                h('span', { style: styles.badge }, `${String(a.id || '').slice(0, 8)} · ${a.source || 'unknown'}${a.disabled ? '（禁用）' : ''}${a.cooldown ? '（冷却）' : ''}`),
                h('button', { style: styles.btn, disabled: busy !== '', onClick: () => switchAccount(a.id) }, '设为当前'),
                h('button', { style: styles.btn, disabled: busy !== '', onClick: () => removeAccount(a.id) }, '移除')
              ))
        ),
        h('div', { style: styles.card },
          h('div', { style: styles.row }, h('strong', null, '只读额度与点数')),
          h('div', { style: styles.muted }, `套餐剩余：${quota && quota.remainingAmount !== null && quota.remainingAmount !== undefined ? quota.remainingAmount : '未刷新'} | 额度窗口：${(quota && quota.windows && quota.windows.length) || 0} 个 | 点数/技能：${points ? (points.count ?? 0) : '未刷新'}`),
          h('div', { style: styles.muted }, `模型目录：${modelCount && Array.isArray(status.models) && status.models.length ? modelCount + ' 个（' + status.models.slice(0, 3).map(m => m.name).join(' / ') + '…）' : '未刷新'}`),
          h('div', { style: { ...styles.row, marginTop: 8 } },
            h('button', { style: styles.btn, disabled: busy !== '', onClick: () => run('quota', () => request('/readings/quota', 'POST', { force: true })) }, busy === 'quota' ? '刷新中…' : '刷新额度'),
            h('button', { style: styles.btn, disabled: busy !== '', onClick: () => run('points', () => request('/readings/points', 'POST', { force: true })) }, busy === 'points' ? '刷新中…' : '刷新点数'),
            h('button', { style: styles.btn, disabled: busy !== '', onClick: () => run('menu', () => request('/readings/menu', 'POST', { force: true })) }, busy === 'menu' ? '刷新中…' : '刷新模型目录')
          )
        ),
        h('div', { style: styles.row },
          h('button', { style: styles.btn, disabled: busy !== '', onClick: () => run('resume', () => request('/circuit/resume', 'POST', {})) }, '解除本地风控熔断'),
          h('button', { style: styles.btn, disabled: busy !== '', onClick: () => refreshStatus() }, '刷新状态')
        )
      )
    }

    return {
      name: 'dsh-connect-doubaowork-client',
      inject: ['slots'],
      apply(ctx) {
        const disposers = []
        const register = () => ctx.slots.register({
          name: 'settings.section',
          id: 'dsh-connect-doubaowork',
          order: 37,
          label: () => '豆包工作',
        }, SettingsSection)
        if (typeof ctx.slots.inject === 'function') disposers.push(ctx.slots.inject('settings.section', register))
        else disposers.push(register())
        if (typeof ctx.effect === 'function') {
          ctx.effect(() => () => { for (const d of disposers) { try { d && d() } catch { /* ignore */ } } }, 'dsh-connect-doubaowork: client slots')
        }
      },
    }
  },
})
