/* global window, fetch, document */
/**
 * Browser half of dsh-connect-doubaowork (official DSH client module format).
 *
 * Registers a settings section card via `settings.section` slot.
 * All requests are same-origin to the plugin's own host routes.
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
      badge: { padding: '2px 8px', borderRadius: 999, background: '#eef3ff', fontSize: 12 },
      muted: { color: '#57606a', fontSize: 12 },
      card: { border: '1px solid #d0d7de', borderRadius: 8, padding: 12 },
    }

    function request(path, method = 'GET', body) {
      const opts = { method, headers: {} }
      if (body !== undefined) {
        opts.headers['content-type'] = 'application/json'
        opts.body = JSON.stringify(body)
      }
      return fetch(API + path, opts).then((r) => r.json()).catch((e) => ({ ok: false, error: String(e && e.message || e) }))
    }

    function SettingsSection() {
      const [status, setStatus] = React.useState(null)
      const [busy, setBusy] = React.useState('')
      const [note, setNote] = React.useState('')

      const refreshStatus = React.useCallback(() => {
        request('/status').then(setStatus)
      }, [])

      React.useEffect(() => { refreshStatus() }, [refreshStatus])

      const run = (kind, action) => {
        setBusy(kind)
        setNote('')
        action().then((res) => {
          setBusy('')
          if (res && res.ok === false) setNote(String(res.error || '操作失败'))
          else setNote('已完成')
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

      return h('div', { style: styles.wrap },
        h('div', { style: styles.row },
          h('strong', null, '豆包工作（dsh-connect-doubaowork）'),
          h('span', { style: styles.badge }, status.hasAccount ? '已配置账号' : '未配置账号'),
          h('span', { style: styles.badge }, circuit.open ? `熔断中 ${Math.ceil((circuit.remainingMs || 0) / 60000)} 分钟` : '风控正常')
        ),
        h('div', { style: styles.card },
          h('div', { style: styles.muted }, `并发=${cfg.maxConcurrent ?? '-'} · 间隔=${cfg.minIntervalMs ?? '-'}ms · 空闲超时=${cfg.idleTimeoutSeconds ?? '-'}s · 总超时=${cfg.requestTimeoutSeconds ?? '-'}s · 档位=${cfg.defaultEffort ?? '-'} · 深度思考=${cfg.deepThink ? '开' : '关'}`)
        ),
        h('div', { style: styles.card },
          h('div', { style: styles.row }, h('strong', null, '账号池'), h('span', { style: styles.muted }, `共 ${pool.length} 个`)),
          pool.length === 0
            ? h('div', { style: styles.muted }, '尚未配置账号；请运行 npm run capture 或在 CLI 中导入身份。')
            : h('div', { style: styles.row }, pool.map((a, i) => h('span', { key: a.id || i, style: styles.badge }, `${a.source || 'unknown'}${a.disabled ? '（禁用）' : ''}${a.cooldown ? '（冷却）' : ''}`)))
        ),
        h('div', { style: styles.card },
          h('div', { style: styles.row }, h('strong', null, '只读额度与点数')),
          h('div', { style: styles.muted }, `套餐剩余：${quota && quota.remainingAmount !== null && quota.remainingAmount !== undefined ? quota.remainingAmount : '未刷新'} | 额度窗口：${(quota && quota.windows && quota.windows.length) || 0} 个 | 点数条数：${points ? (points.count ?? 0) : '未刷新'}`),
          h('div', { style: { ...styles.row, marginTop: 8 } },
            h('button', { style: styles.btn, disabled: busy !== '', onClick: () => run('quota', () => request('/readings/quota', 'POST', { force: true })) }, busy === 'quota' ? '刷新中…' : '刷新额度'),
            h('button', { style: styles.btn, disabled: busy !== '', onClick: () => run('points', () => request('/readings/points', 'POST', { force: true })) }, busy === 'points' ? '刷新中…' : '刷新点数'),
            h('button', { style: styles.btn, disabled: busy !== '', onClick: () => run('menu', () => request('/readings/menu', 'POST', { force: true })) }, busy === 'menu' ? '刷新中…' : '刷新模型目录')
          )
        ),
        h('div', { style: styles.row },
          h('button', { style: styles.btn, disabled: busy !== '', onClick: () => run('resume', () => request('/circuit/resume', 'POST', {})) }, '解除本地风控熔断'),
          h('button', { style: styles.btn, disabled: busy !== '', onClick: () => refreshStatus() }, '刷新状态'),
          note ? h('span', { style: styles.muted }, note) : null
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
