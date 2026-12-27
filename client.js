/* global window, fetch, document */
/**
 * Browser half of dsh-connect-doubaowork (official DSH client module format).
 *
 * Registers a settings section card via `settings.section` slot with:
 *  - Browser QR login (launches dedicated Edge/Chrome profile, polls status)
 *  - Import from existing local fingerprint + DPAPI credential
 *  - Account pool switch/remove + read-only quota/points/menu + circuit resume
 * Also registers a read-only points capsule in `conversation.composer.dock`.
 * All visible copy is routed through the Client locale service.
 */
window.__ModuleLoader__.load({
  id: 'dsh-connect-doubaowork',
  factory: (require) => {
    const React = require('react')
    const h = React.createElement
    const API = '/plugins/dsh-connect-doubaowork'
    const LOCALE_NS = 'dsh-connect-doubaowork'
    const CAPSULE_SETTINGS_EVENT = 'dsh-connect-doubaowork:settings'

    const zh = {
      title: '豆包工作',
      heading: '豆包工作（dsh-connect-doubaowork）',
      configured: '已配置账号',
      unconfigured: '未配置账号',
      riskNormal: '风控正常',
      circuitOpen: '熔断中 {minutes} 分钟',
      loginTitle: '账号登录与身份认证',
      loginHint: '点击「唤醒浏览器扫码登录」在打开的 Edge/Chrome 窗口中完成豆包登录，或从本机已有登录态导入；插件会自动采集同源身份并保存。',
      browserLogin: '唤醒浏览器扫码登录',
      browserLoginWaiting: '等待浏览器登录…',
      cancelWaiting: '取消等待',
      importExisting: '从本机已有登录态导入',
      importing: '导入中…',
      startingBrowserLogin: '正在打开浏览器窗口，请在浏览器中扫码登录豆包…',
      importingExisting: '正在导入本机已有登录态…',
      importedAccount: '已导入账号 {id}…',
      importFailed: '导入失败',
      startFailed: '启动失败',
      cancelled: '已取消等待',
      loginOk: '浏览器登录并采集身份成功',
      waitBrowserLogin: '等待浏览器扫码登录…',
      capturingIdentity: '正在采集同源身份…',
      loginSuccess: '登录成功',
      loginFailed: '登录失败',
      jobWaiting: '等待浏览器扫码登录…',
      jobCapturing: '正在采集同源身份…',
      jobDone: '登录成功',
      switchFailed: '切换失败',
      switched: '已切换当前账号',
      removeFailed: '移除失败',
      removed: '已移除账号',
      processing: '处理中…',
      done: '已完成',
      operationFailed: '操作失败',
      loading: '加载中…',
      configSummary: '并发={maxConcurrent} · 间隔={minIntervalMs}ms · 空闲超时={idleTimeoutSeconds}s · 总超时={requestTimeoutSeconds}s · 档位={defaultEffort} · 深度思考={deepThink}',
      on: '开',
      off: '关',
      poolTitle: '账号池',
      poolCount: '共 {count} 个',
      poolEmpty: '尚未配置账号，请使用上方登录入口。',
      accountDisabled: '（禁用）',
      accountCooling: '（冷却）',
      setActive: '设为当前',
      remove: '移除',
      quotaTitle: '只读额度与点数',
      quotaLine: '套餐剩余：{remaining} | 额度窗口：{windows} 个 | 点数/技能：{points}',
      notRefreshed: '未刷新',
      modelCatalog: '模型目录：{text}',
      modelCatalogPreview: '{count} 个（{names}…）',
      refreshQuota: '刷新额度',
      refreshPoints: '刷新点数',
      refreshMenu: '刷新模型目录',
      refreshing: '刷新中…',
      resumeCircuit: '解除本地风控熔断',
      refreshStatus: '刷新状态',
      pointsCapsule: '豆包积分',
      pointsCapsuleTitle: '豆包工作点数与技能：{count}（点数 {points} · 连接器 {connectors}）',
      pointsCapsuleUnavailable: '豆包积分：未刷新',
      pointsCapsuleError: '豆包积分：{error}',
      pointsCapsuleToggle: '显示输入框积分胶囊',
      emptyResponse: '空响应（HTTP {status}）',
      legacyRouteHint: '宿主尚未加载新版插件路由（/auth/* 返回 404），请重启 DSH 后再试。',
      nonJsonResponse: '非 JSON 响应（HTTP {status}）：{snippet}',
    }

    const en = {
      title: 'Doubao Work',
      heading: 'Doubao Work (dsh-connect-doubaowork)',
      configured: 'Account configured',
      unconfigured: 'No account',
      riskNormal: 'Risk control normal',
      circuitOpen: 'Circuit open for {minutes} min',
      loginTitle: 'Account sign-in and identity',
      loginHint: 'Click "Open browser QR login" and sign in to Doubao in the Edge/Chrome window, or import an existing local login. The plugin captures and saves the same-origin identity automatically.',
      browserLogin: 'Open browser QR login',
      browserLoginWaiting: 'Waiting for browser sign-in…',
      cancelWaiting: 'Cancel wait',
      importExisting: 'Import existing local login',
      importing: 'Importing…',
      startingBrowserLogin: 'Opening the browser window. Scan the QR code in the browser to sign in to Doubao…',
      importingExisting: 'Importing existing local login…',
      importedAccount: 'Imported account {id}…',
      importFailed: 'Import failed',
      startFailed: 'Failed to start',
      cancelled: 'Wait cancelled',
      loginOk: 'Browser sign-in and identity capture succeeded',
      waitBrowserLogin: 'Waiting for browser QR sign-in…',
      capturingIdentity: 'Capturing same-origin identity…',
      loginSuccess: 'Sign-in succeeded',
      loginFailed: 'Sign-in failed',
      jobWaiting: 'Waiting for browser QR sign-in…',
      jobCapturing: 'Capturing same-origin identity…',
      jobDone: 'Sign-in succeeded',
      switchFailed: 'Switch failed',
      switched: 'Active account switched',
      removeFailed: 'Removal failed',
      removed: 'Account removed',
      processing: 'Working…',
      done: 'Done',
      operationFailed: 'Operation failed',
      loading: 'Loading…',
      configSummary: 'Concurrency={maxConcurrent} · Interval={minIntervalMs}ms · Idle timeout={idleTimeoutSeconds}s · Request timeout={requestTimeoutSeconds}s · Effort={defaultEffort} · Deep think={deepThink}',
      on: 'On',
      off: 'Off',
      poolTitle: 'Account pool',
      poolCount: '{count} total',
      poolEmpty: 'No account configured. Use a sign-in option above.',
      accountDisabled: ' (disabled)',
      accountCooling: ' (cooling)',
      setActive: 'Set active',
      remove: 'Remove',
      quotaTitle: 'Read-only quota and points',
      quotaLine: 'Plan remaining: {remaining} | Quota windows: {windows} | Points/skills: {points}',
      notRefreshed: 'Not refreshed',
      modelCatalog: 'Model catalog: {text}',
      modelCatalogPreview: '{count} ({names}…)',
      refreshQuota: 'Refresh quota',
      refreshPoints: 'Refresh points',
      refreshMenu: 'Refresh model catalog',
      refreshing: 'Refreshing…',
      resumeCircuit: 'Resume local risk circuit',
      refreshStatus: 'Refresh status',
      pointsCapsule: 'Doubao points',
      pointsCapsuleTitle: 'Doubao Work points and skills: {count} (points {points} · connectors {connectors})',
      pointsCapsuleUnavailable: 'Doubao points: unavailable',
      pointsCapsuleError: 'Doubao points: {error}',
      pointsCapsuleToggle: 'Show points capsule in composer',
      emptyResponse: 'Empty response (HTTP {status})',
      legacyRouteHint: 'Host has not loaded the new plugin routes (/auth/* returned 404). Restart DSH and try again.',
      nonJsonResponse: 'Non-JSON response (HTTP {status}): {snippet}',
    }

    const format = (template, vars) => String(template ?? '').replace(/\{(\w+)\}/g, (_, key) => String(vars?.[key] ?? ''))
    const translate = (t) => (key, vars) => format(t(key), vars)

    const styles = {
      wrap: { display: 'flex', flexDirection: 'column', gap: 12, padding: 16, fontFamily: 'system-ui, sans-serif', fontSize: 13 },
      row: { display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' },
      btn: { padding: '5px 12px', border: '1px solid #d0d7de', borderRadius: 6, background: '#f6f8fa', cursor: 'pointer', fontSize: 13 },
      btnPrimary: { padding: '5px 12px', border: '1px solid #0969da', borderRadius: 6, background: '#0969da', color: '#fff', cursor: 'pointer', fontSize: 13 },
      badge: { padding: '2px 8px', borderRadius: 999, background: '#eef3ff', fontSize: 12 },
      muted: { color: '#57606a', fontSize: 12 },
      card: { border: '1px solid #d0d7de', borderRadius: 8, padding: 12, display: 'flex', flexDirection: 'column', gap: 8 },
      noteOk: { color: '#1a7f37', fontSize: 12 },
      noteErr: { color: '#cf222e', fontSize: 12 },
    }

    function request(path, t, method = 'GET', body) {
      const opts = { method, headers: {} }
      if (body !== undefined) {
        opts.headers['content-type'] = 'application/json'
        opts.body = JSON.stringify(body)
      }
      return fetch(API + path, opts)
        .then(async (r) => {
          const text = await r.text()
          if (!text) {
            return { ok: false, status: r.status, error: t(r.status === 404 ? 'legacyRouteHint' : 'emptyResponse', { status: r.status }) }
          }
          try {
            const data = JSON.parse(text)
            if (data && data.ok === undefined) data.ok = r.ok
            return data
          } catch {
            return { ok: false, status: r.status, error: t('nonJsonResponse', { status: r.status, snippet: text.slice(0, 120) }) }
          }
        })
        .catch((e) => ({ ok: false, error: String((e && e.message) || e) }))
    }

    function SettingsSection({ t: rawT }) {
      const t = translate(rawT)
      const [status, setStatus] = React.useState(null)
      const [busy, setBusy] = React.useState('')
      const [note, setNote] = React.useState(null)
      const [authJob, setAuthJob] = React.useState({ status: 'idle', error: '' })
      const pollRef = React.useRef(null)

      const refreshStatus = React.useCallback(() => {
        request('/status', t).then(setStatus)
      }, [])

      React.useEffect(() => { refreshStatus() }, [refreshStatus])

      const stopPolling = () => {
        if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null }
      }
      React.useEffect(() => () => stopPolling(), [])

      const say = (ok, msg) => setNote({ ok, msg })

      const emitSettings = (nextConfig) => {
        if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function' || typeof window.CustomEvent !== 'function') return
        window.dispatchEvent(new window.CustomEvent(CAPSULE_SETTINGS_EVENT, { detail: nextConfig }))
      }

      const toggleCapsule = () => {
        if (!status) return
        const next = (status.config || {}).showPointsCapsule === false
        setBusy('capsule')
        request('/settings', t, 'POST', { showPointsCapsule: next }).then((res) => {
          setBusy('')
          if (res && res.ok === false) say(false, String(res.error || t('operationFailed')))
          else { say(true, t('done')); emitSettings(res && res.config) }
          refreshStatus()
        })
      }

      const startBrowserLogin = () => {
        stopPolling()
        setBusy('browser-login')
        say(true, t('startingBrowserLogin'))
        request('/auth/browser/start', t, 'POST', {}).then((res) => {
          if (res && res.ok === false) { setBusy(''); say(false, String(res.error || t('startFailed'))); return }
          setAuthJob(res.job || { status: 'waiting' })
          pollRef.current = setInterval(() => {
            request('/auth/browser/status', t).then((st) => {
              const job = (st && st.job) || { status: 'idle' }
              setAuthJob(job)
              if (job.status === 'done') {
                stopPolling(); setBusy(''); say(true, t('loginOk')); refreshStatus()
              } else if (job.status === 'error') {
                stopPolling(); setBusy(''); say(false, String(job.error || t('loginFailed')))
              } else if (job.status === 'idle') {
                stopPolling(); setBusy('')
              }
            })
          }, 1500)
        })
      }

      const cancelBrowserLogin = () => {
        stopPolling()
        request('/auth/browser/cancel', t, 'POST', {}).then(() => { setBusy(''); setAuthJob({ status: 'idle', error: '' }); say(true, t('cancelled')) })
      }

      const importExisting = () => {
        setBusy('import'); say(true, t('importingExisting'))
        request('/auth/import-existing', t, 'POST', {}).then((res) => {
          setBusy('')
          if (!res || res.ok === false) say(false, String((res && res.error) || t('importFailed')))
          else { say(true, t('importedAccount', { id: String(res.accountId || '').slice(0, 8) })); refreshStatus() }
        })
      }

      const switchAccount = (id) => {
        setBusy('switch')
        request('/account/active', t, 'POST', { id }).then((res) => { setBusy(''); if (res && res.ok === false) say(false, String(res.error || t('switchFailed'))); else { say(true, t('switched')); refreshStatus() } })
      }

      const removeAccount = (id) => {
        setBusy('remove')
        request('/accounts', t, 'DELETE', { id }).then((res) => { setBusy(''); if (res && res.ok === false) say(false, String(res.error || t('removeFailed'))); else { say(true, t('removed')); refreshStatus() } })
      }

      const run = (kind, action) => {
        setBusy(kind); say(true, t('processing'))
        action().then((res) => {
          setBusy('')
          if (res && res.ok === false) say(false, String(res.error || t('operationFailed')))
          else say(true, t('done'))
          refreshStatus()
        })
      }

      if (!status) return h('div', { style: styles.wrap }, t('loading'))
      const cfg = status.config || {}
      const circuit = status.circuit || {}
      const readings = status.readings || {}
      const quota = readings.quota && readings.quota.value
      const points = readings.points && readings.points.value
      const pool = Array.isArray(status.pool) ? status.pool : []
      const modelCount = status.modelCount ?? (Array.isArray(status.models) ? status.models.length : 0)
      const notRefreshed = t('notRefreshed')

      const jobLine = authJob && authJob.status !== 'idle'
        ? h('div', { style: styles.muted }, authJob.status === 'waiting' ? t('jobWaiting') : authJob.status === 'capturing' ? t('jobCapturing') : authJob.status === 'done' ? t('jobDone') : (authJob.error || t('loginFailed')))
        : null

      const catalogText = modelCount && Array.isArray(status.models) && status.models.length
        ? t('modelCatalogPreview', { count: modelCount, names: status.models.slice(0, 3).map(m => m.name).join(' / ') })
        : notRefreshed

      return h('div', { style: styles.wrap },
        h('div', { style: styles.row },
          h('strong', null, t('heading')),
          h('span', { style: styles.badge }, status.hasAccount ? t('configured') : t('unconfigured')),
          h('span', { style: styles.badge }, circuit.open ? t('circuitOpen', { minutes: Math.ceil((circuit.remainingMs || 0) / 60000) }) : t('riskNormal'))
        ),
        note ? h('div', { style: note.ok ? styles.noteOk : styles.noteErr }, note.msg) : null,
        h('div', { style: styles.card },
          h('div', { style: styles.row }, h('strong', null, t('loginTitle'))),
          h('div', { style: styles.muted }, t('loginHint')),
          h('div', { style: styles.row },
            h('button', { style: styles.btnPrimary, disabled: busy !== '', onClick: startBrowserLogin }, busy === 'browser-login' ? t('browserLoginWaiting') : t('browserLogin')),
            busy === 'browser-login' ? h('button', { style: styles.btn, onClick: cancelBrowserLogin }, t('cancelWaiting')) : null,
            h('button', { style: styles.btn, disabled: busy !== '', onClick: importExisting }, busy === 'import' ? t('importing') : t('importExisting'))
          ),
          jobLine
        ),
        h('div', { style: styles.card },
          h('div', { style: styles.muted }, t('configSummary', {
            maxConcurrent: cfg.maxConcurrent ?? '-',
            minIntervalMs: cfg.minIntervalMs ?? '-',
            idleTimeoutSeconds: cfg.idleTimeoutSeconds ?? '-',
            requestTimeoutSeconds: cfg.requestTimeoutSeconds ?? '-',
            defaultEffort: cfg.defaultEffort ?? '-',
            deepThink: cfg.deepThink ? t('on') : t('off'),
          }))
          ,
          h('label', { style: { ...styles.row, alignItems: 'center', gap: 6, cursor: 'pointer' } },
            h('input', {
              type: 'checkbox',
              checked: cfg.showPointsCapsule !== false,
              disabled: busy !== '',
              onChange: toggleCapsule,
            }),
            t('pointsCapsuleToggle')
          )
        ),
        h('div', { style: styles.card },
          h('div', { style: styles.row }, h('strong', null, t('poolTitle')), h('span', { style: styles.muted }, t('poolCount', { count: pool.length }))),
          pool.length === 0
            ? h('div', { style: styles.muted }, t('poolEmpty'))
            : pool.map((a, i) => h('div', { key: a.id || i, style: styles.row },
                h('span', { style: styles.badge }, `${String(a.id || '').slice(0, 8)} · ${a.source || 'unknown'}${a.disabled ? t('accountDisabled') : ''}${a.cooldown ? t('accountCooling') : ''}`),
                h('button', { style: styles.btn, disabled: busy !== '', onClick: () => switchAccount(a.id) }, t('setActive')),
                h('button', { style: styles.btn, disabled: busy !== '', onClick: () => removeAccount(a.id) }, t('remove'))
              ))
        ),
        h('div', { style: styles.card },
          h('div', { style: styles.row }, h('strong', null, t('quotaTitle'))),
          h('div', { style: styles.muted }, t('quotaLine', {
            remaining: quota && quota.remainingAmount !== null && quota.remainingAmount !== undefined ? quota.remainingAmount : notRefreshed,
            windows: (quota && quota.windows && quota.windows.length) || 0,
            points: points ? (points.count ?? 0) : notRefreshed,
          })),
          h('div', { style: styles.muted }, t('modelCatalog', { text: catalogText })),
          h('div', { style: { ...styles.row, marginTop: 8 } },
            h('button', { style: styles.btn, disabled: busy !== '', onClick: () => run('quota', () => request('/readings/quota', t, 'POST', { force: true })) }, busy === 'quota' ? t('refreshing') : t('refreshQuota')),
            h('button', { style: styles.btn, disabled: busy !== '', onClick: () => run('points', () => request('/readings/points', t, 'POST', { force: true })) }, busy === 'points' ? t('refreshing') : t('refreshPoints')),
            h('button', { style: styles.btn, disabled: busy !== '', onClick: () => run('menu', () => request('/readings/menu', t, 'POST', { force: true })) }, busy === 'menu' ? t('refreshing') : t('refreshMenu'))
          )
        ),
        h('div', { style: styles.row },
          h('button', { style: styles.btn, disabled: busy !== '', onClick: () => run('resume', () => request('/circuit/resume', t, 'POST', {})) }, t('resumeCircuit')),
          h('button', { style: styles.btn, disabled: busy !== '', onClick: () => refreshStatus() }, t('refreshStatus'))
        )
      )
    }

    const capsuleStyle = {
      padding: '2px 8px',
      borderRadius: 999,
      border: '1px solid rgba(127, 127, 127, 0.35)',
      background: 'transparent',
      color: 'inherit',
      fontSize: 11,
      fontFamily: 'system-ui, sans-serif',
    }

    function PointsCapsule({ t: rawT }) {
      const t = translate(rawT)
      const [enabled, setEnabled] = React.useState(true)
      const [points, setPoints] = React.useState(null)
      const [error, setError] = React.useState('')
      const tRef = React.useRef(t)
      tRef.current = t
      React.useEffect(() => {
        let alive = true
        const applySettings = (cfg) => {
          if (!alive || !cfg || typeof cfg.showPointsCapsule !== 'boolean') return
          setEnabled(cfg.showPointsCapsule)
        }
        const loadStatus = () => request('/status', tRef.current).then((res) => applySettings(res && res.config))
        const load = () => request('/readings/points', tRef.current).then((res) => {
          if (!alive) return
          const value = res && res.reading && res.reading.value
          const fresh = value && typeof value.count === 'number' ? value : null
          setPoints(fresh)
          setError(fresh ? '' : String((res && res.reading && res.reading.error) || (res && res.error) || '').slice(0, 120))
        })
        void loadStatus()
        void load()
        const timer = setInterval(load, 60_000)
        const statusTimer = setInterval(loadStatus, 60_000)
        const onSettings = (ev) => applySettings(ev && ev.detail)
        const canListen = typeof window !== 'undefined' && typeof window.addEventListener === 'function'
        if (canListen) window.addEventListener(CAPSULE_SETTINGS_EVENT, onSettings)
        return () => {
          alive = false
          clearInterval(timer)
          clearInterval(statusTimer)
          if (canListen && typeof window.removeEventListener === 'function') window.removeEventListener(CAPSULE_SETTINGS_EVENT, onSettings)
        }
      }, [])
      if (!enabled) return null
      if (!points) {
        const title = error ? t('pointsCapsuleError', { error }) : t('pointsCapsuleUnavailable')
        return h('span', { style: capsuleStyle, title }, t('pointsCapsuleUnavailable'))
      }
      const title = t('pointsCapsuleTitle', {
        count: points.count,
        points: points.pointsCount ?? 0,
        connectors: points.connectorsCount ?? 0,
      })
      return h('span', { style: capsuleStyle, title }, `${t('pointsCapsule')} ${points.count}`)
    }

    return {
      name: 'dsh-connect-doubaowork-client',
      inject: ['slots', 'locale'],
      apply(ctx) {
        const disposers = []
        if (typeof ctx.locale?.register === 'function') {
          disposers.push(ctx.locale.register(LOCALE_NS, { zh, en }))
        }
        const rawT = typeof ctx.locale?.bind === 'function' ? ctx.locale.bind(LOCALE_NS) : (key) => zh[key] ?? key
        const t = translate(rawT)
        const register = () => ctx.slots.register({
          name: 'settings.section',
          id: 'dsh-connect-doubaowork',
          order: 37,
          label: () => t('title'),
          locale: LOCALE_NS,
          inject: () => ({ t: rawT }),
        }, SettingsSection)
        if (typeof ctx.slots.inject === 'function') disposers.push(ctx.slots.inject('settings.section', register))
        else disposers.push(register())
        const registerCapsule = () => ctx.slots.register({
          name: 'conversation.composer.dock',
          id: 'dsh-connect-doubaowork-points',
          order: 12,
          label: () => t('pointsCapsule'),
          locale: LOCALE_NS,
          inject: () => ({ t: rawT }),
        }, PointsCapsule)
        if (typeof ctx.slots.inject === 'function') disposers.push(ctx.slots.inject('conversation.composer.dock', registerCapsule))
        else disposers.push(registerCapsule())
        if (typeof ctx.effect === 'function') {
          ctx.effect(() => () => { for (const d of disposers) { try { d && d() } catch { /* ignore */ } } }, 'dsh-connect-doubaowork: client slots')
        }
      },
    }
  },
})
