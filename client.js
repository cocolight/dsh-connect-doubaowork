/* global window, fetch */
/**
 * Browser half of dsh-connect-doubaowork (official DSH client module format).
 *
 * Registers one settings section card with five tabs: Account, Models,
 * Capabilities, Diagnostics and SDK.
 * All visible copy is routed through the Client locale service.
 */
window.__ModuleLoader__.load({
  id: 'dsh-connect-doubaowork',
  factory: (require) => {
    const React = require('react')
    const h = React.createElement
    const API = '/plugins/dsh-connect-doubaowork'
    const LOCALE_NS = 'dsh-connect-doubaowork'
    const PROVIDER = 'doubaowork-v2'
    const EFFORT_LABEL_KEYS = { low: 'effortLow', medium: 'effortMedium', high: 'effortHigh', xhigh: 'effortXhigh', max: 'effortMax' }

    const zh = {
      title: '豆包工作',
      tabsAria: '设置分类',
      tabAccount: '账号',
      tabModels: '模型',
      tabCapabilities: '能力',
      tabDiagnostics: '诊断',
      tabSdk: 'SDK',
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
      jobWaiting: '等待浏览器扫码登录…',
      jobCapturing: '正在采集同源身份…',
      jobDone: '登录成功',
      loginFailed: '登录失败',
      switchFailed: '切换失败',
      switched: '已切换当前账号',
      removeFailed: '移除失败',
      removed: '已移除账号',
      processing: '处理中…',
      done: '已完成',
      catalogSyncFailed: '模型设置已保存，但对话模型列表尚未同步；请重试或重启 DSH。',
      operationFailed: '操作失败',
      loading: '加载中…',
      on: '开',
      off: '关',
      poolTitle: '账号池',
      poolCount: '共 {count} 个',
      poolEmpty: '尚未配置账号，请使用上方登录入口。',
      accountDisabled: '（禁用）',
      accountCooling: '（冷却）',
      currentAccount: '当前账号',
      setActive: '设为当前',
      remove: '移除',
      accountQuotaLine: '额度：套餐剩余 {remaining} · 额度窗口 {windows} 个',
      accountPointsLine: '点数/技能：{points}',
      remainingQuota: '剩余额度：{remaining}',
      quotaUpstreamMissing: '上游未返回',
      quotaNotFetched: '额度：未刷新，点击「刷新额度」读取。',
      pointsNotFetched: '点数与技能：未刷新，点击「刷新点数」读取。',
      pointsUpstreamMissing: '点数与技能：上游未返回相应列表。',
      pointsRecordsOnly: '点数记录：{value} 条',
      pointsRecordsMissing: '点数记录：上游未返回',
      skillsConnectorsOnly: '技能/连接器：{value} 个',
      skillsConnectorsMissing: '技能/连接器：上游未返回',
      readingUnavailable: '暂无可用数据',
      quotaWindowTitle: '额度窗口（{count}）',
      quotaWindowUnnamed: '额度窗口',
      quotaWindowRemaining: '剩余 {value}',
      quotaWindowTotal: '总额 {value}',
      quotaWindowUsed: '已用 {value}',
      quotaWindowPercent: '上游比例 {value}%',
      quotaWindowExpires: '到期 {time}',
      quotaWindowNoValues: '上游未返回明细数值',
      readingUpdatedAt: '读取于 {time}',
      readingFailed: '读取失败：{error}',
      quotaTitle: '只读额度与点数',
      quotaLine: '套餐剩余：{remaining} | 额度窗口：{windows} 个 | 点数/技能：{points}',
      notRefreshed: '未刷新',
      refreshQuota: '刷新额度',
      refreshPoints: '刷新点数',
      refreshing: '刷新中…',
      emptyResponse: '空响应（HTTP {status}）',
      legacyRouteHint: '宿主尚未加载新版插件路由（/auth/* 返回 404），请重启 DSH 后再试。',
      nonJsonResponse: '非 JSON 响应（HTTP {status}）：{snippet}',
      effortLow: '低',
      effortMedium: '中',
      effortHigh: '高',
      effortXhigh: '超高',
      effortMax: '最高',
      modelsSummary: '模型目录：{count} 个 · 显示到对话框 {visible} 个',
      modelsFallbackHint: '尚未取得上游模型目录，当前使用兜底模型；配置账号后可刷新目录。',
      modelKeyLabel: '模型标识：{key}',
      modelWindow: '上下文 {window}',
      showInPicker: '显示到对话框',
      supportsImages: '支持图片',
      deepThink: '深度思考',
      deepThinkHint: '深度思考按模型独立保存，只影响使用该模型的请求；实际效果取决于上游是否支持。',
      hiddenModelOptionsHint: '已从对话框隐藏；重新显示后可编辑其他选项。',
      declarationOnly: '仅声明',
      allowedEfforts: '可用推理强度',
      defaultEffort: '默认强度',
      lastVisibleHint: '至少需要保留一个显示到对话框的模型',
      lastEffortHint: '至少需要保留一个可用推理强度',
      globalDefaultEffort: '新模型的兜底默认强度',
      globalDefaultHint: '模型没有上游默认档位且尚未单独配置时使用。',
      imageDeclarationNotice: '「支持图片」仅向宿主声明模型能力，以放开图片附件入口；当前适配器仍只发送文本，图片不会被上传、转发或被模型理解。',
      imageDeclarationShort: '仅能力声明，当前不发送图片',
      refreshMenu: '刷新模型目录',
      upstreamLevelsHint: '可选档位只来自上游模型目录公布的推理强度；没有公布时提供全部五档。',
      unsupportedEffortHint: '关闭某个档位后，如果已有会话仍选中它，请回到对话重新选择强度后再发送。',
      capabilityRelay: '风控时自动切换 CDP 中继',
      capabilityRelayHint: '直连触发豆包风控时改用受控浏览器页面提交；关闭后不会自动走中继。',
      capabilityEstimate: '估算用量',
      capabilityEstimateHint: '根据文本估算 token 用量用于展示，不代表上游计费统计。',
      capabilitiesImplemented: '已接入能力',
      capabilitiesImageNote: '图片附件目前仅有按模型能力声明，没有实际的图片上传或视觉请求传输。',
      capAuthBrowser: '浏览器扫码登录',
      capAuthImport: '导入本机已有登录态',
      capPool: '多账号池与隔离身份',
      capReadings: '只读额度、点数与模型目录',
      capRelay: '风控时 CDP 中继兜底',
      capContinuation: '豆包线程真增量续接',
      capTools: '文本信封桥接工具调用',
      capModelPrefs: '按模型显示、图片声明、深度思考与推理档位',
      capDiagnostics: '运行诊断快照',
      capSdk: '接入信息参考',
      diagProviderLine: 'Provider {provider} · 版本 {version} · {registered}',
      diagRegisteredYes: '已注册到模型路由',
      diagRegisteredNo: '未注册到模型路由',
      diagIdentityOk: '身份快照有效',
      diagIdentityInvalid: '身份快照无效：{reason}',
      diagChannelTitle: '通道',
      diagChannelLine: '运行 {started} · 完成 {completed} · 排队 {queued} · 忙拒绝 {busyRefusals} · 限速等待 {throttledMs}ms',
      diagRelayTitle: '中继',
      diagRelayLine: '中继可用：{available} · 已找到浏览器：{browser} · 本地登录态：{cookies}',
      diagAvailable: '是',
      diagUnavailable: '否',
      diagLastTurnTitle: '上一轮请求',
      diagLastTurnLine: '账号 {account} · {transport}{continuation} · {bytes} bytes · 首字 {ttftMs}ms · 总耗时 {totalMs}ms · 结果 {reason}',
      diagContinuation: ' · 真增量续接',
      diagDiagnosticsTitle: '运行状态',
      diagSessions: '近 7 天活跃会话：{count}',
      diagReadingsTitle: '只读快照',
      diagReadingQuota: '额度',
      diagReadingPoints: '点数',
      diagReadingMenu: '模型目录',
      diagReadingOk: '正常（{time}）',
      diagReadingError: '错误：{error}',
      diagReadingMissing: '尚未读取',
      diagRuntimeConfig: '运行配置',
      diagRefresh: '刷新诊断',
      resumeCircuit: '解除本地风控熔断',
      configured: '已配置账号',
      unconfigured: '未配置账号',
      riskNormal: '风控正常',
      circuitOpen: '熔断中 {minutes} 分钟',
      configSummary: '并发={maxConcurrent} · 间隔={minIntervalMs}ms · 空闲超时={idleTimeoutSeconds}s · 总超时={requestTimeoutSeconds}s · 兜底档位={defaultEffort} · 深度思考默认={deepThink}',
      sdkTitle: '接入信息与命令参考',
      sdkIntro: '以下信息用于排查或在脚本中对接本插件；本页只读展示，不包含账号凭据。',
      sdkVersion: '插件版本',
      sdkProvider: 'Provider ID',
      sdkApiPrefix: 'HTTP 前缀',
      sdkCapabilities: '能力标识',
      sdkRoutes: 'HTTP 路由',
      sdkCli: 'CLI 命令',
      sdkInstall: '安装命令',
    }

    const en = {
      title: 'Doubao Work',
      tabsAria: 'Settings categories',
      tabAccount: 'Account',
      tabModels: 'Models',
      tabCapabilities: 'Capabilities',
      tabDiagnostics: 'Diagnostics',
      tabSdk: 'SDK',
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
      jobWaiting: 'Waiting for browser QR sign-in…',
      jobCapturing: 'Capturing same-origin identity…',
      jobDone: 'Sign-in succeeded',
      loginFailed: 'Sign-in failed',
      switchFailed: 'Switch failed',
      switched: 'Active account switched',
      removeFailed: 'Removal failed',
      removed: 'Account removed',
      processing: 'Working…',
      done: 'Done',
      catalogSyncFailed: 'Model settings were saved, but the chat model list has not synced yet. Retry or restart DSH.',
      operationFailed: 'Operation failed',
      loading: 'Loading…',
      on: 'On',
      off: 'Off',
      poolTitle: 'Account pool',
      poolCount: '{count} total',
      poolEmpty: 'No account configured. Use a sign-in option above.',
      accountDisabled: ' (disabled)',
      accountCooling: ' (cooling)',
      currentAccount: 'Current account',
      setActive: 'Set active',
      remove: 'Remove',
      accountQuotaLine: 'Quota: plan remaining {remaining} · {windows} windows',
      accountPointsLine: 'Points/skills: {points}',
      remainingQuota: 'Remaining quota: {remaining}',
      quotaUpstreamMissing: 'not returned by upstream',
      quotaNotFetched: 'Quota: not refreshed; click "Refresh quota".',
      pointsNotFetched: 'Points and skills: not refreshed; click "Refresh points".',
      pointsUpstreamMissing: 'Points and skills: upstream did not return the lists.',
      pointsRecordsOnly: 'Point records: {value}',
      pointsRecordsMissing: 'Point records: not returned by upstream',
      skillsConnectorsOnly: 'Skills/connectors: {value}',
      skillsConnectorsMissing: 'Skills/connectors: not returned by upstream',
      readingUnavailable: 'No data available',
      quotaWindowTitle: 'Quota windows ({count})',
      quotaWindowUnnamed: 'Quota window',
      quotaWindowRemaining: 'remaining {value}',
      quotaWindowTotal: 'total {value}',
      quotaWindowUsed: 'used {value}',
      quotaWindowPercent: 'upstream percentage {value}%',
      quotaWindowExpires: 'expires {time}',
      quotaWindowNoValues: 'upstream returned no detail values',
      readingUpdatedAt: 'Read at {time}',
      readingFailed: 'Read failed: {error}',
      quotaTitle: 'Read-only quota and points',
      quotaLine: 'Plan remaining: {remaining} | Quota windows: {windows} | Points/skills: {points}',
      notRefreshed: 'Not refreshed',
      refreshQuota: 'Refresh quota',
      refreshPoints: 'Refresh points',
      refreshing: 'Refreshing…',
      emptyResponse: 'Empty response (HTTP {status})',
      legacyRouteHint: 'Host has not loaded the plugin routes (/auth/* returned 404). Restart DSH and try again.',
      nonJsonResponse: 'Non-JSON response (HTTP {status}): {snippet}',
      effortLow: 'Low',
      effortMedium: 'Medium',
      effortHigh: 'High',
      effortXhigh: 'Extra high',
      effortMax: 'Maximum',
      modelsSummary: 'Model catalog: {count} · shown in chat: {visible}',
      modelsFallbackHint: 'No upstream model catalog has been fetched, so the fallback model is in use. Configure an account and refresh the catalog.',
      modelKeyLabel: 'Model ID: {key}',
      modelWindow: 'Context {window}',
      showInPicker: 'Show in chat',
      supportsImages: 'Allow image attachments',
      deepThink: 'Deep thinking',
      deepThinkHint: 'Deep thinking is saved per model and only affects requests to that model. Whether it has an effect depends on upstream support.',
      hiddenModelOptionsHint: 'Hidden from chat; show this model again to edit its other options.',
      declarationOnly: 'declaration only',
      allowedEfforts: 'Allowed reasoning efforts',
      defaultEffort: 'Default effort',
      lastVisibleHint: 'Keep at least one model visible in chat',
      lastEffortHint: 'Keep at least one reasoning effort enabled',
      globalDefaultEffort: 'Fallback default effort for new models',
      globalDefaultHint: 'Used when a model has no upstream default and no per-model default is stored.',
      imageDeclarationNotice: '"Allow image attachments" only declares model capability to the host so the attachment entry is enabled. This adapter still sends text only; images are not uploaded, forwarded or understood by the model.',
      imageDeclarationShort: 'Capability declaration only; images are not sent',
      refreshMenu: 'Refresh model catalog',
      upstreamLevelsHint: 'Options come only from reasoning levels published by the upstream model catalog; all five levels are shown when none are published.',
      unsupportedEffortHint: 'If an existing conversation still has a disabled effort selected, reselect its reasoning effort before sending again.',
      capabilityRelay: 'Automatic CDP relay fallback on risk control',
      capabilityRelayHint: 'Submits through a controlled browser page when direct access triggers Doubao risk control; when off, no automatic relay is used.',
      capabilityEstimate: 'Estimate token usage',
      capabilityEstimateHint: 'Estimates token usage from text for display; it is not upstream billing data.',
      capabilitiesImplemented: 'Implemented capabilities',
      capabilitiesImageNote: 'Image attachments currently have a per-model capability declaration only; there is no actual image upload or vision request transport.',
      capAuthBrowser: 'Browser QR sign-in',
      capAuthImport: 'Import an existing local login',
      capPool: 'Account pool with isolated identities',
      capReadings: 'Read-only quota, points and model catalog',
      capRelay: 'CDP relay fallback on risk control',
      capContinuation: 'True incremental continuation of Doubao threads',
      capTools: 'Tool calls bridged through a text envelope',
      capModelPrefs: 'Per-model visibility, image declaration, deep thinking and reasoning levels',
      capDiagnostics: 'Runtime diagnostics snapshot',
      capSdk: 'Integration reference',
      diagProviderLine: 'Provider {provider} · version {version} · {registered}',
      diagRegisteredYes: 'registered with model routing',
      diagRegisteredNo: 'not registered with model routing',
      diagIdentityOk: 'identity snapshot valid',
      diagIdentityInvalid: 'identity snapshot invalid: {reason}',
      diagChannelTitle: 'Channel',
      diagChannelLine: 'started {started} · completed {completed} · queued {queued} · busy refusals {busyRefusals} · throttle wait {throttledMs}ms',
      diagRelayTitle: 'Relay',
      diagRelayLine: 'relay available: {available} · browser found: {browser} · local login present: {cookies}',
      diagAvailable: 'yes',
      diagUnavailable: 'no',
      diagLastTurnTitle: 'Last request',
      diagLastTurnLine: 'account {account} · {transport}{continuation} · {bytes} bytes · first token {ttftMs}ms · total {totalMs}ms · result {reason}',
      diagContinuation: ' · incremental continuation',
      diagDiagnosticsTitle: 'Runtime status',
      diagSessions: 'Active sessions in the last 7 days: {count}',
      diagReadingsTitle: 'Read-only snapshots',
      diagReadingQuota: 'Quota',
      diagReadingPoints: 'Points',
      diagReadingMenu: 'Model catalog',
      diagReadingOk: 'OK ({time})',
      diagReadingError: 'Error: {error}',
      diagReadingMissing: 'Not loaded',
      diagRuntimeConfig: 'Runtime configuration',
      diagRefresh: 'Refresh diagnostics',
      resumeCircuit: 'Resume local risk circuit',
      configured: 'Account configured',
      unconfigured: 'No account',
      riskNormal: 'Risk control normal',
      circuitOpen: 'Circuit open for {minutes} min',
      configSummary: 'Concurrency={maxConcurrent} · Interval={minIntervalMs}ms · Idle timeout={idleTimeoutSeconds}s · Request timeout={requestTimeoutSeconds}s · Fallback effort={defaultEffort} · Default deep thinking={deepThink}',
      sdkTitle: 'Integration information and command reference',
      sdkIntro: 'Use this read-only reference for troubleshooting or scripting against the plugin. It contains no account credentials.',
      sdkVersion: 'Plugin version',
      sdkProvider: 'Provider ID',
      sdkApiPrefix: 'HTTP prefix',
      sdkCapabilities: 'Capability identifiers',
      sdkRoutes: 'HTTP routes',
      sdkCli: 'CLI commands',
      sdkInstall: 'Install command',
    }

    const format = (template, vars) => String(template ?? '').replace(/\{(\w+)\}/g, (_, key) => String(vars?.[key] ?? ''))
    const translate = (t) => (key, vars) => format(t(key), vars)

    const styles = {
      wrap: { display: 'flex', flexDirection: 'column', gap: 12, padding: 16, fontFamily: 'system-ui, sans-serif', fontSize: 13 },
      row: { display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' },
      btn: { padding: '5px 12px', border: '1px solid #d0d7de', borderRadius: 6, background: '#f6f8fa', cursor: 'pointer', fontSize: 13 },
      btnPrimary: { padding: '5px 12px', border: '1px solid #0969da', borderRadius: 6, background: '#0969da', color: '#fff', cursor: 'pointer', fontSize: 13 },
      badge: { padding: '2px 8px', borderRadius: 999, background: '#eef3ff', fontSize: 12 },
      badgeActive: { padding: '2px 8px', borderRadius: 999, background: '#dafbe1', color: '#116329', fontSize: 12, fontWeight: 600 },
      muted: { color: '#57606a', fontSize: 12 },
      card: { border: '1px solid #d0d7de', borderRadius: 8, padding: 12, display: 'flex', flexDirection: 'column', gap: 8 },
      accountCard: { border: '1px solid #d0d7de', borderRadius: 8, padding: 10, display: 'flex', flexDirection: 'column', gap: 8 },
      accountReadings: { display: 'flex', flexDirection: 'column', gap: 4 },
      noteOk: { color: '#1a7f37', fontSize: 12 },
      noteErr: { color: '#cf222e', fontSize: 12 },
      tabs: { display: 'flex', flexWrap: 'wrap', gap: 4, borderBottom: '1px solid #d0d7de' },
      tab: { padding: '6px 12px', border: 'none', borderBottom: '2px solid transparent', background: 'transparent', cursor: 'pointer', fontSize: 13, color: '#57606a' },
      tabActive: { padding: '6px 12px', border: 'none', borderBottom: '2px solid #0969da', background: 'transparent', cursor: 'pointer', fontSize: 13, color: '#0969da', fontWeight: 600 },
      panel: { display: 'flex', flexDirection: 'column', gap: 12 },
      checkRow: { display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' },
      fieldRow: { display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center' },
      modelOptions: { display: 'flex', flexDirection: 'column', gap: 8 },
      optionsDisabled: { opacity: 0.55 },
      select: { padding: '3px 6px', border: '1px solid #d0d7de', borderRadius: 6, background: '#fff', fontSize: 13 },
      modelRow: { border: '1px solid #d0d7de', borderRadius: 8, padding: 10, display: 'flex', flexDirection: 'column', gap: 8 },
      warning: { color: '#9a6700', fontSize: 12 },
      code: { margin: 0, padding: 10, borderRadius: 6, background: '#f6f8fa', border: '1px solid #d0d7de', fontSize: 12, whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace' },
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

    const effortLabel = (t, id) => t(EFFORT_LABEL_KEYS[id] || id)

    function Note({ note }) {
      return note ? h('div', { role: note.ok ? 'status' : 'alert', style: note.ok ? styles.noteOk : styles.noteErr }, note.msg) : null
    }

    function AccountTab({ t }) {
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

      if (!status) return h('div', { style: styles.panel }, t('loading'))
      const pool = Array.isArray(status.pool) ? status.pool : []
      const isNumber = (value) => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value))
      const formatReadingTime = (at) => {
        if (!at || !Number.isFinite(Number(at))) return ''
        try { return new Date(Number(at)).toLocaleString() } catch { return String(at) }
      }
      const formatAmount = (value) => isNumber(value) ? Number(value).toLocaleString('en-US', { maximumFractionDigits: 20 }) : ''
      const readSuffix = (snap) => {
        const time = snap && snap.at ? formatReadingTime(snap.at) : ''
        return time ? ' · ' + t('readingUpdatedAt', { time }) : ''
      }
      const errorLine = (snap) => snap && snap.error
        ? h('div', { key: 'error', role: 'status', style: styles.warning }, '⚠ ' + t('readingFailed', { error: String(snap.error).slice(0, 160) }))
        : null
      const quotaWindowLine = (window) => {
        const parts = []
        if (isNumber(window.remaining)) parts.push(t('quotaWindowRemaining', { value: formatAmount(window.remaining) }))
        if (isNumber(window.total)) parts.push(t('quotaWindowTotal', { value: formatAmount(window.total) }))
        if (isNumber(window.used)) parts.push(t('quotaWindowUsed', { value: formatAmount(window.used) }))
        if (isNumber(window.percent)) parts.push(t('quotaWindowPercent', { value: formatAmount(window.percent) }))
        const expiry = isNumber(window.endTime) && Number(window.endTime) > 0 ? formatReadingTime(Number(window.endTime)) : ''
        if (expiry) parts.push(t('quotaWindowExpires', { time: expiry }))
        return String(window.name || t('quotaWindowUnnamed')) + ': ' + (parts.length ? parts.join(' · ') : t('quotaWindowNoValues'))
      }
      const quotaReadingLines = (snap) => {
        const quota = snap && snap.value
        const error = errorLine(snap)
        if (!quota || typeof quota !== 'object') {
          return [h('div', { key: 'value', style: styles.muted }, error ? t('readingUnavailable') : t('quotaNotFetched')), error]
        }
        const windows = Array.isArray(quota.windows) ? quota.windows : []
        let remaining = isNumber(quota.remainingAmount) ? Number(quota.remainingAmount) : null
        if (remaining === null && windows.length === 1 && isNumber(windows[0].remaining)) remaining = Number(windows[0].remaining)
        const main = t('remainingQuota', { remaining: remaining === null ? t('quotaUpstreamMissing') : formatAmount(remaining) }) + readSuffix(snap)
        const out = [h('div', { key: 'value', style: styles.muted }, main)]
        if (windows.length) {
          out.push(h('div', { key: 'windows-title', style: styles.muted }, t('quotaWindowTitle', { count: windows.length })))
          windows.forEach((window, index) => out.push(h('div', { key: 'window-' + index, style: { ...styles.muted, paddingLeft: 10 } }, quotaWindowLine(window))))
        }
        if (error) out.push(error)
        return out
      }
      const pointsReadingLines = (snap) => {
        const points = snap && snap.value
        const error = errorLine(snap)
        if (!points || typeof points !== 'object') {
          return [h('div', { key: 'value', style: styles.muted }, error ? t('readingUnavailable') : t('pointsNotFetched')), error]
        }
        let pointCount = null
        let connectorCount = null
        if (points.available !== false) {
          const hasCount = (name) => Object.prototype.hasOwnProperty.call(points, name)
          pointCount = hasCount('pointsCount') ? (isNumber(points.pointsCount) ? Number(points.pointsCount) : null) : (Array.isArray(points.points) ? points.points.length : null)
          connectorCount = hasCount('connectorsCount') ? (isNumber(points.connectorsCount) ? Number(points.connectorsCount) : null) : (Array.isArray(points.connectors) ? points.connectors.length : null)
        }
        const main = [
          pointCount === null ? t('pointsRecordsMissing') : t('pointsRecordsOnly', { value: formatAmount(pointCount) }),
          connectorCount === null ? t('skillsConnectorsMissing') : t('skillsConnectorsOnly', { value: formatAmount(connectorCount) }),
        ].join(' · ') + readSuffix(snap)
        return [h('div', { key: 'value', style: styles.muted }, main), error]
      }
      const jobLine = authJob && authJob.status !== 'idle'
        ? h('div', { style: styles.muted }, authJob.status === 'waiting' ? t('jobWaiting') : authJob.status === 'capturing' ? t('jobCapturing') : authJob.status === 'done' ? t('jobDone') : (authJob.error || t('loginFailed')))
        : null

      return h('div', { style: styles.panel },
        h(Note, { note }),
        h('div', { style: styles.card },
          h('div', { style: styles.row }, h('strong', null, t('loginTitle'))),
          h('div', { style: styles.muted }, t('loginHint')),
          h('div', { style: styles.row },
            h('button', { type: 'button', style: styles.btnPrimary, disabled: busy !== '', onClick: startBrowserLogin }, busy === 'browser-login' ? t('browserLoginWaiting') : t('browserLogin')),
            busy === 'browser-login' ? h('button', { type: 'button', style: styles.btn, onClick: cancelBrowserLogin }, t('cancelWaiting')) : null,
            h('button', { type: 'button', style: styles.btn, disabled: busy !== '', onClick: importExisting }, busy === 'import' ? t('importing') : t('importExisting'))
          ),
          jobLine
        ),
        h('div', { style: styles.card },
          h('div', { style: styles.row }, h('strong', null, t('poolTitle')), h('span', { style: styles.muted }, t('poolCount', { count: pool.length }))),
          pool.length === 0
            ? h('div', { style: styles.muted }, t('poolEmpty'))
            : pool.map((a, i) => {
                const rowReadings = a.readings || {}
                const quotaSnap = rowReadings.quota || null
                const pointsSnap = rowReadings.points || null
                const shortId = String(a.id || '').slice(0, 8)
                const quotaBusyKey = 'quota:' + a.id
                const pointsBusyKey = 'points:' + a.id
                return h('div', { key: a.id || i, style: styles.accountCard },
                  h('div', { style: styles.row },
                    a.active ? h('span', { style: styles.badgeActive }, t('currentAccount')) : null,
                    h('span', { style: styles.badge }, shortId + ' · ' + (a.source || 'unknown') + (a.disabled ? t('accountDisabled') : '') + (a.cooldown ? t('accountCooling') : '')),
                    h('button', { type: 'button', style: styles.btn, disabled: busy !== '', onClick: () => switchAccount(a.id) }, t('setActive')),
                    h('button', { type: 'button', style: styles.btn, disabled: busy !== '', onClick: () => removeAccount(a.id) }, t('remove'))
                  ),
                  h('div', { style: styles.accountReadings, role: 'group', 'aria-label': shortId + ' · ' + t('quotaTitle') },
                    quotaReadingLines(quotaSnap),
                    pointsReadingLines(pointsSnap)
                  ),
                  h('div', { style: styles.row },
                    h('button', { type: 'button', style: styles.btn, disabled: busy !== '', onClick: () => run(quotaBusyKey, () => request('/readings/quota', t, 'POST', { force: true, accountId: a.id })) }, busy === quotaBusyKey ? t('refreshing') : t('refreshQuota')),
                    h('button', { type: 'button', style: styles.btn, disabled: busy !== '', onClick: () => run(pointsBusyKey, () => request('/readings/points', t, 'POST', { force: true, accountId: a.id })) }, busy === pointsBusyKey ? t('refreshing') : t('refreshPoints'))
                  )
                )
              })
        )
      )
    }

    function normalizePreference(model, current, patch) {
      const next = { ...current, ...patch }
      next.efforts = (model.levels || []).filter((level) => next.efforts.includes(level))
      if (!next.defaultEffort || !next.efforts.includes(next.defaultEffort)) {
        next.defaultEffort = (model.defaultEffort && next.efforts.includes(model.defaultEffort)) ? model.defaultEffort : next.efforts[0]
      }
      return { visible: next.visible, supportsImages: next.supportsImages, deepThink: next.deepThink === true, efforts: next.efforts, defaultEffort: next.defaultEffort }
    }

    function ModelsTab({ t, refreshModelCatalog }) {
      const [data, setData] = React.useState(null)
      const [busy, setBusy] = React.useState('')
      const [pending, setPending] = React.useState({})
      const [note, setNote] = React.useState(null)
      const [loadError, setLoadError] = React.useState('')
      const say = (ok, msg) => setNote({ ok, msg })
      const anyPending = Object.keys(pending).length > 0
      const notifyCatalog = (expected) => {
        if (typeof refreshModelCatalog !== 'function') return Promise.resolve(false)
        return Promise.resolve()
          .then(() => refreshModelCatalog(expected))
          .then((ok) => ok !== false, () => false)
          .then((ok) => {
            if (!ok) say(false, t('catalogSyncFailed'))
            return ok
          })
      }
      const loadModels = React.useCallback(() => {
        setLoadError('')
        request('/models', t).then((res) => {
          if (!res || res.ok === false) {
            const error = String((res && res.error) || t('operationFailed'))
            setLoadError(error); say(false, error); return
          }
          setData(res)
        })
      }, [])
      React.useEffect(() => { loadModels() }, [loadModels])
      React.useEffect(() => { void notifyCatalog() }, [])

      const refreshCatalog = () => {
        if (busy !== '' || anyPending) return
        setBusy('refresh'); say(true, t('processing'))
        const synced = notifyCatalog()
        request('/readings/menu', t, 'POST', { force: true }).then((res) => {
          if (res && res.ok === false) { setBusy(''); say(false, String(res.error || t('operationFailed'))); return }
          request('/models', t).then((view) => {
            setBusy('')
            if (view && view.ok === false) say(false, String(view.error || t('operationFailed')))
            else { setData(view); synced.then((ok) => { if (ok) say(true, t('done')) }) }
          })
        })
      }

      const saveGlobalDefault = (next) => {
        if (busy !== '' || anyPending) return
        setBusy('global')
        const synced = notifyCatalog()
        request('/settings', t, 'POST', { defaultEffort: next }).then((res) => {
          if (res && res.ok === false) { setBusy(''); say(false, String(res.error || t('operationFailed'))); return }
          request('/models', t).then((view) => {
            setBusy('')
            if (view && view.ok === false) say(false, String(view.error || t('operationFailed')))
            else { setData(view); synced.then((ok) => { if (ok) say(true, t('done')) }) }
          })
        })
      }

      const profileOf = (model) => {
        const stored = data && data.effective && data.effective[model.key]
        if (stored) return stored
        return { key: model.key, visible: true, supportsImages: false, deepThink: Boolean(data && data.inheritedDeepThink), efforts: model.levels || [], defaultEffort: model.defaultEffort || (data && data.globalDefaultEffort) || (model.levels && model.levels[0]) }
      }

      const savePreference = (model, current, patch) => {
        const key = model.key
        if (busy !== '' || pending[key]) return
        const previous = current
        const preference = normalizePreference(model, current, patch)
        setPending((prev) => ({ ...prev, [key]: true }))
        setData((prev) => prev ? { ...prev, effective: { ...(prev.effective || {}), [key]: { key, ...preference } } } : prev)
        request('/model-preferences', t, 'POST', { key: model.key, preference }).then((res) => {
          setPending((prev) => {
            if (!(key in prev)) return prev
            const rest = { ...prev }
            delete rest[key]
            return rest
          })
          const saved = res && res.ok !== false && res.effective ? res.effective[key] : null
          if (!saved) {
            setData((prev) => prev ? { ...prev, effective: { ...(prev.effective || {}), [key]: previous } } : prev)
            say(false, String((res && res.error) || t('operationFailed')))
            return
          }
          setData((prev) => prev ? { ...prev, effective: { ...(prev.effective || {}), [key]: saved } } : prev)
          say(true, t('done'))
          void notifyCatalog({ key: saved.key || key, visible: saved.visible })
        })
      }

      const toggleEffort = (model, current, level, checked) => {
        let efforts
        if (checked) {
          const wanted = new Set(current.efforts.concat([level]))
          efforts = (model.levels || []).filter((candidate) => wanted.has(candidate))
        } else {
          efforts = current.efforts.filter((candidate) => candidate !== level)
        }
        if (!efforts.length) return
        let defaultEffort = current.defaultEffort
        if (!efforts.includes(defaultEffort)) defaultEffort = (model.defaultEffort && efforts.includes(model.defaultEffort)) ? model.defaultEffort : efforts[0]
        savePreference(model, current, { efforts, defaultEffort })
      }

      if (!data) {
        return h('div', { style: styles.panel },
          h(Note, { note }),
          loadError ? h('button', { type: 'button', style: styles.btn, onClick: loadModels }, t('refreshMenu')) : h('span', { style: styles.muted }, t('loading'))
        )
      }
      const models = Array.isArray(data.catalog) ? data.catalog : []
      const visibleCount = models.filter((m) => profileOf(m).visible).length
      return h('div', { style: styles.panel },
        h(Note, { note }),
        h('div', { style: styles.row },
          h('strong', null, t('modelsSummary', { count: models.length, visible: visibleCount })),
          h('button', { type: 'button', style: styles.btn, disabled: busy !== '' || anyPending, onClick: refreshCatalog }, busy === 'refresh' ? t('refreshing') : t('refreshMenu'))
        ),
        h('div', { style: styles.card },
          h('div', { style: styles.muted }, t('upstreamLevelsHint')),
          h('div', { style: styles.muted }, t('unsupportedEffortHint')),
          h('div', { style: styles.muted }, t('deepThinkHint'))
        ),
        models.length === 1 && models[0].key === 'work-auto' ? h('div', { style: styles.muted }, t('modelsFallbackHint')) : null,
        h('div', { role: 'note', style: styles.warning }, '⚠ ' + t('imageDeclarationNotice')),
        h('div', { style: styles.card },
          h('label', { style: styles.row },
            h('strong', null, t('globalDefaultEffort')),
            h('select', { style: styles.select, disabled: busy !== '' || anyPending, value: data.globalDefaultEffort || 'medium', onChange: (ev) => saveGlobalDefault(ev.target.value) },
              h('option', { value: 'low' }, effortLabel(t, 'low')),
              h('option', { value: 'medium' }, effortLabel(t, 'medium')),
              h('option', { value: 'high' }, effortLabel(t, 'high')),
              h('option', { value: 'xhigh' }, effortLabel(t, 'xhigh')),
              h('option', { value: 'max' }, effortLabel(t, 'max'))
            )
          ),
          h('div', { style: styles.muted }, t('globalDefaultHint'))
        ),
        models.map((model) => {
          const current = profileOf(model)
          const rowPending = Boolean(pending[model.key])
          const rowBusy = busy !== '' || rowPending
          const lastVisible = current.visible && visibleCount <= 1
          const optionsDisabled = rowBusy || !current.visible
          return h('div', { key: model.key, style: styles.modelRow, 'aria-busy': rowPending ? 'true' : undefined },
            h('div', { style: styles.row },
              h('strong', null, model.name),
              model.rateText ? h('span', { style: styles.badge }, model.rateText) : null,
              model.window > 0 ? h('span', { style: styles.muted }, t('modelWindow', { window: model.window })) : null
            ),
            h('div', { style: styles.muted }, t('modelKeyLabel', { key: model.key })),
            h('div', { style: styles.fieldRow },
              h('label', { style: styles.checkRow, title: lastVisible ? t('lastVisibleHint') : '' },
                h('input', { type: 'checkbox', checked: current.visible, disabled: rowBusy || lastVisible, onChange: (ev) => savePreference(model, current, { visible: ev.target.checked }) }),
                h('span', null, t('showInPicker'))
              )
            ),
            !current.visible ? h('div', { role: 'note', style: styles.muted }, t('hiddenModelOptionsHint')) : null,
            h('div', { role: 'group', 'aria-label': model.name, 'aria-disabled': optionsDisabled ? 'true' : undefined, style: optionsDisabled ? { ...styles.modelOptions, ...styles.optionsDisabled } : styles.modelOptions },
              h('div', { style: styles.fieldRow },
                h('label', { style: styles.checkRow, title: t('imageDeclarationShort') },
                  h('input', { type: 'checkbox', checked: current.supportsImages, disabled: optionsDisabled, onChange: (ev) => savePreference(model, current, { supportsImages: ev.target.checked }) }),
                  h('span', null, t('supportsImages')),
                  h('span', { style: styles.badge }, t('declarationOnly'))
                ),
                h('label', { style: styles.checkRow, title: t('deepThinkHint') },
                  h('input', { type: 'checkbox', checked: current.deepThink === true, disabled: optionsDisabled, onChange: (ev) => savePreference(model, current, { deepThink: ev.target.checked }) }),
                  h('span', null, t('deepThink'))
                )
              ),
              h('div', { style: styles.fieldRow },
                h('span', { style: styles.muted }, t('allowedEfforts')),
                (model.levels || []).map((level) => {
                  const checked = current.efforts.includes(level)
                  const lastEffort = checked && current.efforts.length <= 1
                  return h('label', { key: level, style: styles.checkRow, title: lastEffort ? t('lastEffortHint') : '' },
                    h('input', { type: 'checkbox', checked, disabled: optionsDisabled || lastEffort, onChange: (ev) => toggleEffort(model, current, level, ev.target.checked) }),
                    h('span', null, effortLabel(t, level))
                  )
                }),
                h('label', { style: styles.checkRow },
                  h('span', { style: styles.muted }, t('defaultEffort')),
                  h('select', { style: styles.select, disabled: optionsDisabled, value: current.defaultEffort, onChange: (ev) => savePreference(model, current, { defaultEffort: ev.target.value }) },
                    current.efforts.map((level) => h('option', { key: level, value: level }, effortLabel(t, level)))
                  )
                )
              )
            )
          )
        })
      )
    }

    function CapabilitiesTab({ t }) {
      const [status, setStatus] = React.useState(null)
      const [version, setVersion] = React.useState(null)
      const [busy, setBusy] = React.useState('')
      const [note, setNote] = React.useState(null)
      const say = (ok, msg) => setNote({ ok, msg })
      const refresh = React.useCallback(() => {
        request('/status', t).then(setStatus)
      }, [])
      React.useEffect(() => {
        refresh()
        request('/version', t).then((res) => { if (res && res.ok !== false) setVersion(res) })
      }, [refresh])

      const toggle = (key, checked) => {
        setBusy(key)
        request('/settings', t, 'POST', { [key]: checked }).then((res) => {
          setBusy('')
          if (res && res.ok === false) say(false, String(res.error || t('operationFailed')))
          else { say(true, t('done')); refresh() }
        })
      }
      if (!status) return h('div', { style: styles.panel }, t('loading'))
      const cfg = status.config || {}
      const definitions = [
        { key: 'autoRelayFallback', title: 'capabilityRelay', hint: 'capabilityRelayHint', checked: cfg.autoRelayFallback !== false },
        { key: 'estimateUsage', title: 'capabilityEstimate', hint: 'capabilityEstimateHint', checked: cfg.estimateUsage !== false },
      ]
      const capKeys = (version && Array.isArray(version.capabilities) && version.capabilities.length)
        ? version.capabilities
        : ['auth.browser', 'auth.import-existing', 'pool', 'readings', 'relay.cdp-fallback', 'continuation.incremental', 'tools.bridged', 'model.preferences', 'diagnostics', 'sdk.info']
      const capLabelKeys = {
        'auth.browser': 'capAuthBrowser', 'auth.import-existing': 'capAuthImport', pool: 'capPool', readings: 'capReadings',
        'relay.cdp-fallback': 'capRelay', 'continuation.incremental': 'capContinuation', 'tools.bridged': 'capTools',
        'model.preferences': 'capModelPrefs', diagnostics: 'capDiagnostics', 'sdk.info': 'capSdk',
      }
      return h('div', { style: styles.panel },
        h(Note, { note }),
        definitions.map((def) => h('div', { key: def.key, style: styles.card },
          h('label', { style: styles.checkRow },
            h('input', { type: 'checkbox', checked: def.checked, disabled: busy !== '', onChange: (ev) => toggle(def.key, ev.target.checked) }),
            h('strong', null, t(def.title))
          ),
          h('div', { style: styles.muted }, t(def.hint))
        )),
        h('div', { style: styles.card },
          h('strong', null, t('capabilitiesImplemented')),
          h('ul', { style: { margin: 0, paddingLeft: 18 } },
            capKeys.map((id) => h('li', { key: id }, capLabelKeys[id] ? t(capLabelKeys[id]) : id))
          )
        ),
        h('div', { role: 'note', style: styles.warning }, '⚠ ' + t('capabilitiesImageNote'))
      )
    }

    function DiagnosticsTab({ t }) {
      const [data, setData] = React.useState(null)
      const [busy, setBusy] = React.useState('')
      const [note, setNote] = React.useState(null)
      const say = (ok, msg) => setNote({ ok, msg })
      const load = React.useCallback(() => {
        request('/diagnostics', t).then((res) => {
          if (!res || res.ok === false) { say(false, String((res && res.error) || t('operationFailed'))); return }
          setData(res)
        })
      }, [])
      React.useEffect(() => { load() }, [load])

      const refresh = () => {
        setBusy('refresh'); setNote(null)
        request('/diagnostics', t).then((res) => {
          setBusy('')
          if (!res || res.ok === false) { say(false, String((res && res.error) || t('operationFailed'))); return }
          setData(res)
        })
      }
      const resumeCircuit = () => {
        setBusy('resume'); say(true, t('processing'))
        request('/circuit/resume', t, 'POST', {}).then((res) => {
          setBusy('')
          if (res && res.ok === false) say(false, String(res.error || t('operationFailed')))
          else { say(true, t('done')); load() }
        })
      }
      const yesNo = (value) => value ? t('diagAvailable') : t('diagUnavailable')
      const formatTime = (at) => {
        if (!at || !Number.isFinite(Number(at))) return ''
        try { return new Date(Number(at)).toLocaleString() } catch { return String(at) }
      }
      const readingLine = (kind, labelKey) => {
        const snap = data && data.readings && data.readings[kind]
        if (!snap) return t(labelKey) + ': ' + t('diagReadingMissing')
        if (snap.error) return t(labelKey) + ': ' + t('diagReadingError', { error: String(snap.error).slice(0, 160) })
        if (snap.at) return t(labelKey) + ': ' + t('diagReadingOk', { time: formatTime(snap.at) })
        return t(labelKey) + ': ' + t('diagReadingMissing')
      }

      if (!data) return h('div', { style: styles.panel }, h(Note, { note }), h('button', { type: 'button', style: styles.btn, disabled: busy !== '', onClick: refresh }, t('diagRefresh')))
      const cfg = data.config || {}
      const channel = data.channel || {}
      const relay = data.relay || {}
      const circuit = data.circuit || {}
      const identity = data.identity || {}
      const lastTurn = data.lastTurn
      return h('div', { style: styles.panel },
        h(Note, { note }),
        h('div', { style: styles.card },
          h('div', { style: styles.muted }, t('diagProviderLine', {
            provider: data.provider || '-', version: data.version || '-', registered: data.registered ? t('diagRegisteredYes') : t('diagRegisteredNo'),
          })),
          h('div', { style: styles.row },
            h('span', { style: styles.badge }, data.hasAccount ? t('configured') : t('unconfigured')),
            h('span', { style: styles.badge }, identity.ok ? t('diagIdentityOk') : t('diagIdentityInvalid', { reason: identity.reason || '-' })),
            h('span', { style: styles.badge }, circuit.open ? t('circuitOpen', { minutes: Math.ceil((circuit.remainingMs || 0) / 60000) }) : t('riskNormal'))
          )
        ),
        h('div', { style: styles.card },
          h('strong', null, t('diagChannelTitle')),
          h('div', { style: styles.muted }, t('diagChannelLine', {
            started: channel.started ?? 0, completed: channel.completed ?? 0, queued: channel.queued ?? 0, busyRefusals: channel.busyRefusals ?? 0, throttledMs: channel.throttledMs ?? 0,
          })),
          h('strong', null, t('diagRelayTitle')),
          h('div', { style: styles.muted }, t('diagRelayLine', {
            available: yesNo(relay.available), browser: yesNo(relay.hasBrowser), cookies: yesNo(relay.hasCookies),
          }))
        ),
        h('div', { style: styles.card },
          h('strong', null, t('diagLastTurnTitle')),
          lastTurn ? h('div', { style: styles.muted }, t('diagLastTurnLine', {
            account: lastTurn.account || '-', transport: lastTurn.transport || '-', continuation: lastTurn.continuation ? t('diagContinuation') : '',
            bytes: lastTurn.bytes ?? '-', ttftMs: lastTurn.ttftMs ?? '-', totalMs: lastTurn.totalMs ?? '-', reason: lastTurn.reason || '-',
          })) : h('div', { style: styles.muted }, t('notRefreshed')),
          h('div', { style: styles.muted }, t('diagSessions', { count: (data.sessions && data.sessions.active) ?? 0 })),
          h('strong', null, t('diagReadingsTitle')),
          h('div', { style: styles.muted }, readingLine('quota', 'diagReadingQuota')),
          h('div', { style: styles.muted }, readingLine('points', 'diagReadingPoints')),
          h('div', { style: styles.muted }, readingLine('menu', 'diagReadingMenu'))
        ),
        h('div', { style: styles.card },
          h('strong', null, t('diagRuntimeConfig')),
          h('div', { style: styles.muted }, t('configSummary', {
            maxConcurrent: cfg.maxConcurrent ?? '-', minIntervalMs: cfg.minIntervalMs ?? '-', idleTimeoutSeconds: cfg.idleTimeoutSeconds ?? '-',
            requestTimeoutSeconds: cfg.requestTimeoutSeconds ?? '-', defaultEffort: cfg.defaultEffort ?? '-', deepThink: cfg.deepThink ? t('on') : t('off'),
          }))
        ),
        h('div', { style: styles.row },
          h('button', { type: 'button', style: styles.btn, disabled: busy !== '', onClick: resumeCircuit }, t('resumeCircuit')),
          h('button', { type: 'button', style: styles.btn, disabled: busy !== '', onClick: refresh }, busy === 'refresh' ? t('refreshing') : t('diagRefresh'))
        )
      )
    }

    function SdkTab({ t }) {
      const [version, setVersion] = React.useState(null)
      const [error, setError] = React.useState('')
      React.useEffect(() => {
        request('/version', t).then((res) => {
          if (!res || res.ok === false) { setError(String((res && res.error) || t('operationFailed'))); return }
          setVersion(res)
        })
      }, [])
      if (!version) return h('div', { style: styles.panel }, error ? h('div', { role: 'alert', style: styles.noteErr }, error) : t('loading'))
      const capabilities = Array.isArray(version.capabilities) ? version.capabilities : []
      const routes = [
        'GET       /plugins/dsh-connect-doubaowork/status',
        'GET       /plugins/dsh-connect-doubaowork/diagnostics',
        'GET       /plugins/dsh-connect-doubaowork/version',
        'GET       /plugins/dsh-connect-doubaowork/models',
        'POST      /plugins/dsh-connect-doubaowork/model-preferences',
        'GET|POST  /plugins/dsh-connect-doubaowork/settings',
        'GET|POST  /plugins/dsh-connect-doubaowork/readings/{quota,points,menu}',
        'POST      /plugins/dsh-connect-doubaowork/auth/browser/start',
        'GET       /plugins/dsh-connect-doubaowork/auth/browser/status',
        'POST      /plugins/dsh-connect-doubaowork/auth/browser/cancel',
        'POST      /plugins/dsh-connect-doubaowork/auth/import-existing',
        'GET|POST|DELETE /plugins/dsh-connect-doubaowork/accounts',
        'POST      /plugins/dsh-connect-doubaowork/account/active',
        'GET|POST  /plugins/dsh-connect-doubaowork/account',
        'POST      /plugins/dsh-connect-doubaowork/circuit/resume',
        'GET       /plugins/dsh-connect-doubaowork/panel',
      ].join('\n')
      const cli = [
        'node scripts/capture-identity.mjs --login',
        'node scripts/capture-identity.mjs --import-existing',
        'node scripts/capture-identity.mjs --status',
        'node scripts/capture-identity.mjs --resume',
        'node scripts/capture-identity.mjs --help',
      ].join('\n')
      return h('div', { style: styles.panel },
        h('strong', null, t('sdkTitle')),
        h('div', { style: styles.muted }, t('sdkIntro')),
        h('div', { style: styles.card },
          h('div', { style: styles.row }, h('span', { style: styles.muted }, t('sdkVersion')), h('code', null, version.version || '-')),
          h('div', { style: styles.row }, h('span', { style: styles.muted }, t('sdkProvider')), h('code', null, version.provider || 'doubaowork-v2')),
          h('div', { style: styles.row }, h('span', { style: styles.muted }, t('sdkApiPrefix')), h('code', null, version.apiPrefix || '/plugins/dsh-connect-doubaowork'))
        ),
        h('div', { style: styles.card },
          h('strong', null, t('sdkCapabilities')),
          h('div', { style: styles.row }, capabilities.map((id) => h('span', { key: id, style: styles.badge }, h('code', null, id))))
        ),
        h('div', { style: styles.card }, h('strong', null, t('sdkRoutes')), h('pre', { style: styles.code }, routes)),
        h('div', { style: styles.card }, h('strong', null, t('sdkCli')), h('pre', { style: styles.code }, cli)),
        h('div', { style: styles.card }, h('strong', null, t('sdkInstall')), h('pre', { style: styles.code }, 'dsh plugin --profile desktop add github:cocolight/dsh-connect-doubaowork'))
      )
    }

    const TAB_IDS = ['account', 'models', 'capabilities', 'diagnostics', 'sdk']
    const TAB_LABEL_KEYS = { account: 'tabAccount', models: 'tabModels', capabilities: 'tabCapabilities', diagnostics: 'tabDiagnostics', sdk: 'tabSdk' }
    const TAB_COMPONENTS = { account: AccountTab, models: ModelsTab, capabilities: CapabilitiesTab, diagnostics: DiagnosticsTab, sdk: SdkTab }

    function SettingsSection({ t: rawT, refreshModelCatalog }) {
      const t = translate(rawT)
      const [activeTab, setActiveTab] = React.useState('account')
      const safeTab = TAB_IDS.includes(activeTab) ? activeTab : 'account'
      const onTabKeyDown = (ev, index) => {
        let next
        if (ev.key === 'ArrowRight') next = (index + 1) % TAB_IDS.length
        else if (ev.key === 'ArrowLeft') next = (index - 1 + TAB_IDS.length) % TAB_IDS.length
        else if (ev.key === 'Home') next = 0
        else if (ev.key === 'End') next = TAB_IDS.length - 1
        if (next === undefined) return
        ev.preventDefault()
        setActiveTab(TAB_IDS[next])
        const siblings = ev.currentTarget && ev.currentTarget.parentElement ? ev.currentTarget.parentElement.children : null
        if (siblings && siblings[next] && typeof siblings[next].focus === 'function') siblings[next].focus()
      }
      const ActivePanel = TAB_COMPONENTS[safeTab]
      return h('div', { style: styles.wrap },
        h('div', { style: styles.row }, h('strong', null, t('title'))),
        h('div', { role: 'tablist', 'aria-label': t('tabsAria'), style: styles.tabs },
          TAB_IDS.map((id, index) => h('button', {
            key: id,
            type: 'button',
            role: 'tab',
            id: 'dw-tab-' + id,
            'aria-selected': safeTab === id ? 'true' : 'false',
            'aria-controls': 'dw-tabpanel-' + id,
            tabIndex: safeTab === id ? 0 : -1,
            style: safeTab === id ? styles.tabActive : styles.tab,
            onClick: () => setActiveTab(id),
            onKeyDown: (ev) => onTabKeyDown(ev, index),
          }, t(TAB_LABEL_KEYS[id])))
        ),
        h('div', { role: 'tabpanel', id: 'dw-tabpanel-' + safeTab, 'aria-labelledby': 'dw-tab-' + safeTab, style: styles.panel },
          h(ActivePanel, { t, refreshModelCatalog })
        )
      )
    }

    return {
      name: 'dsh-connect-doubaowork-client',
      inject: ['slots', 'locale', 'modelDirectories'],
      apply(ctx) {
        const disposers = []
        const directories = ctx.modelDirectories
        const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
        const catalogContains = (key) => {
          const snapshot = directories && directories.catalogState && typeof directories.catalogState.getSnapshot === 'function'
            ? directories.catalogState.getSnapshot()
            : null
          if (!snapshot || snapshot.status !== 'ready' || !snapshot.value) return null
          const group = (snapshot.value.groups || []).find((entry) => entry.id === PROVIDER)
          return Boolean(group && group.models && group.models.some((model) => model.id === key))
        }
        const refreshModelCatalog = async (expected) => {
          if (!directories || typeof directories.refreshCatalog !== 'function') return false
          for (let attempt = 0; attempt < 3; attempt += 1) {
            let refreshed = false
            try {
              await directories.refreshCatalog()
              refreshed = true
            } catch { /* retry below; Host events remain an additional refresh path */ }
            if (refreshed) {
              const contains = catalogContains(expected && expected.key)
              if (!expected && contains !== null) return true
              if (expected && contains !== null && contains === Boolean(expected.visible)) return true
            }
            if (attempt < 2) await delay(40 * (attempt + 1))
          }
          return false
        }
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
          inject: () => ({ t: rawT, refreshModelCatalog }),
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
