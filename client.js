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
    // Points records from upstream do not expose balances, expiry, usage or check-in data yet.
    // Keep the legacy points metric/details/refresh code dormant until those fields are available.
    const SHOW_POINTS = false
    const EFFORT_LABEL_KEYS = { low: 'effortLow', medium: 'effortMedium', high: 'effortHigh', xhigh: 'effortXhigh', max: 'effortMax' }
    const RUNTIME_CONFIG_FIELDS = [
      { key: 'maxConcurrent', labelKey: 'runtimeMaxConcurrent', hintKey: 'runtimeMaxConcurrentHint', min: 1, max: 4, unitKey: '' },
      { key: 'minIntervalMs', labelKey: 'runtimeMinIntervalMs', hintKey: 'runtimeMinIntervalMsHint', min: 0, max: 60000, unitKey: 'runtimeUnitMs' },
      { key: 'jitterMs', labelKey: 'runtimeJitterMs', hintKey: 'runtimeJitterMsHint', min: 0, max: 15000, unitKey: 'runtimeUnitMs' },
      { key: 'idleTimeoutSeconds', labelKey: 'runtimeIdleTimeoutSeconds', hintKey: 'runtimeIdleTimeoutSecondsHint', min: 5, max: 600, unitKey: 'runtimeUnitSeconds' },
      { key: 'requestTimeoutSeconds', labelKey: 'runtimeRequestTimeoutSeconds', hintKey: 'runtimeRequestTimeoutSecondsHint', min: 10, max: 1800, unitKey: 'runtimeUnitSeconds' },
    ]

    const zh = {
      title: '豆包工作',
      tabsAria: '设置分类',
      tabAccount: '账号',
      tabModels: '模型',
      tabCapabilities: '能力',
      tabDiagnostics: '诊断',
      tabSdk: 'SDK',
      loginTitle: '账号登录与身份认证',
      loginHint: '点击「唤醒浏览器扫码登录」会先退出专用 Edge/Chrome 窗口里已有的豆包登录态，再要求重新扫码（手机 Firefox 可扫码，但不能作为专用登录窗口），或从本机已有登录态导入。只有账号已登录且上游返回可用订阅或额度窗口时才会保存；仅登录但没有可用额度的账号会报错且不保存。看到成功提示前请保持窗口打开。',
      browserLogin: '唤醒浏览器扫码登录',
      browserLoginWaiting: '等待浏览器登录…',
      cancelWaiting: '取消等待',
      importExisting: '从本机已有登录态导入',
      importing: '导入中…',
      startingBrowserLogin: '正在清理专用 Edge/Chrome 窗口的旧登录态并打开扫码页面，请重新扫码登录豆包；看到成功提示前请不要关闭窗口…',
      importingExisting: '正在扫描本机豆包工作账号并验证登录态与额度…',
      importedAccount: '已导入账号 {id}…',
      importedLocalAccounts: '已从本机豆包工作导入 {saved} 个账号',
      importedLocalPartial: '已从本机豆包工作导入 {saved} 个账号；跳过 {skipped} 个，失败 {failed} 个',
      importedLocalNone: '未找到可导入的有效账号（跳过 {skipped} 个，失败 {failed} 个）',
      importFailed: '导入失败',
      startFailed: '启动失败',
      cancelled: '已取消等待',
      loginOk: '浏览器登录验证通过并已保存账号',
      jobWaiting: '等待浏览器扫码登录…',
      jobCapturing: '正在采集并校验登录态与可用额度，请保持浏览器窗口打开…',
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
      poolSummary: '可用 {available} · 待处理 {attention} · 冷却 {cooling} · 禁用 {disabled}',
      summaryAvailable: '可用 {count}',
      summaryAttention: '待处理 {count}',
      summaryCooling: '冷却 {count}',
      summaryDisabled: '禁用 {count}',
      poolAutoSwitch: '自动切换',
      poolAutoSwitchOn: '已开启',
      poolAutoSwitchOff: '已关闭',
      poolAutoSwitchHint: '新对话优先使用默认账号；账号失效、限流或正忙时，才在本轮尚未输出内容前换用可用成员。',
      accountDefault: '默认账号',
      accountStandby: '备用可用',
      accountTitle: '豆包账号',
      nicknameSet: '设置昵称',
      nicknameEdit: '编辑昵称',
      nicknameInputLabel: '账号昵称',
      nicknamePlaceholder: '输入昵称（最多 32 个字符）',
      nicknameSave: '保存',
      nicknameCancel: '取消',
      nicknameSaved: '昵称已保存',
      nicknameCleared: '已清除昵称',
      nicknameTooLong: '昵称不能超过 32 个字符',
      renameFailed: '重命名失败',
      accountSourceWeb: '网页登录',
      accountSourceDesktop: '桌面端',
      accountSourceUnknown: '未知来源',
      statusDisabled: '已禁用',
      statusCooling: '冷却中',
      statusRenewing: '正在续期',
      statusLoginInvalid: '登录已失效',
      statusLoginExpired: '登录已过期',
      statusOutOfPool: '未加入池',
      cooldownRisk: '风控熔断',
      cooldownRateLimit: '上游限流',
      cooldownChallenge: '需要人工验证',
      cooldownGeneric: '暂时不可用',
      cooldownHint: '{reason}，约剩 {time}。',
      loginInvalidHint: '登录已失效，请重新登录后再试。',
      loginExpiredHint: '登录已过期，请重新登录后再试。',
      loginExpiredByServer: '上游已清除登录 Cookie，请重新登录。',
      loginIdentityChanged: '上游账号标识发生变化，已停止使用该凭据，请重新登录。',
      metricQuota: '剩余额度',
      metricQuotaTotal: '剩余总额度',
      quotaSourceGift: '赠送',
      quotaSourceMonthly: '月度额度',
      quotaSourceDaily: '每日额度',
      quotaSourceOther: '其他额度',
      quotaBurnAria: '{source}剩余额度比例',
      quotaUsedPercent: '已用 {value}%',
      quotaBalanceUnknown: '未返回余额',
      loginExpiresLabel: '登录过期时间：{time}',
      loginExpiresUnknownLabel: '登录过期时间未知',
      metricPoints: '点数/技能',
      metricRecordsUnit: '条',
      metricPointsShort: '点数 {points} · 技能 {connectors}',
      missingShort: '未返回',
      notFetchedShort: '未刷新',
      detailsMore: '更多明细',
      detailsRemoveTitle: '移除账号',
      detailsQuotaTitle: '额度窗口（{count}）',
      detailsPointsTitle: '点数与技能',
      loginDetailsTitle: '登录保障',
      loginProactive: '可提前续期（复用已打开的专用登录浏览器）',
      loginRotationOnly: '仅响应续签，无法提前续期',
      loginExpiresAt: '预计到期：{time}',
      loginExpiryUnknown: '到期时间未知',
      loginLastVerified: '最近核验：{time}',
      loginLastRenewed: '最近续期：{time}',
      loginRenewalIssue: '续期提示：{reason}',
      renewBrowserUnavailable: '专用登录浏览器当前不可用，稍后自动重试。',
      renewBrowserLoggedOut: '专用浏览器已退出该账号，本次未能续期。',
      renewBrowserMismatch: '专用浏览器当前登录的是其他账号，未覆盖已有凭据。',
      renewRotationConflict: '检测到并发续签冲突，已保留较新的凭据。',
      durationMinutes: '{minutes} 分钟',
      durationHoursMinutes: '{hours} 小时 {minutes} 分钟',
      confirmRemove: '再次点击确认移除',
      removeHint: '移除后该账号的缓存额度与点数会被清除。',
      accountDisabled: '（禁用）',
      accountCooling: '（冷却）',
      currentAccount: '当前账号',
      switchToActive: '切换为当前账号',
      switchUnavailable: '当前状态暂不可切换',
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
      capabilityRelay: '优先使用受控浏览器中继',
      capabilityRiskSwitch: '风控自动切换中继或账号',
      capabilityRiskSwitchHint: '默认关闭：风控立即熔断并结束本轮。开启后允许自动回退：默认先直连，直连触发风控且尚未输出内容时，先尝试同一账号已绑定的受控中继；中继不可用或也触发风控时，再按账号池规则尝试下一个可用账号。每个触发风控的账号仍会熔断；中继不匹配不会发送，也不会反向从风控中继重试直连。',
      capabilityRelayHint: '自动切换的子选项，父项关闭时不可用。关闭时由直连作为初始入口；开启后从一开始就优先经真实浏览器页面提交，发送前仍校验专用浏览器登录账号与目标一致，不匹配时本地拒绝、不会借用其他账号。',
      capabilityTaskFallback: '工作任务 tool_local 兜底（实验性）',
      capabilityTaskFallbackHint: '默认关闭：只用文本围栏桥接。开启后，仅当路径一未产生合法工具调用时，才尝试豆包工作任务本地通道，把 tool_local 文件操作映射为本轮已声明的 DSH 工具调用；运行时的 .sessions/ 记账可能由插件本地完成，业务文件仍完全由 DSH 宿主执行。上游协议可能变动并触发风控，请谨慎开启。',
      capabilityEstimate: '估算用量',
      capabilityEstimateHint: '根据文本估算 token 用量用于展示，不代表上游计费统计。',
      runtimeTitle: '运行配置（高级）',
      runtimeHint: '调整对话请求的并发、节流与超时。保存后仅影响后续请求，不会中断正在进行的回复。',
      runtimeRiskHint: '调高并发或缩短间隔可能增加上游风控风险；不确定时请保持默认值。',
      runtimeMaxConcurrent: '单账号最大并发',
      runtimeMaxConcurrentHint: '同一账号同时进行的请求数。默认 1，范围 1–4。',
      runtimeMinIntervalMs: '请求最小间隔',
      runtimeMinIntervalMsHint: '同一账号相邻请求的最小间隔。默认 1500 毫秒，范围 0–60000。',
      runtimeJitterMs: '间隔抖动',
      runtimeJitterMsHint: '在最小间隔上增加的随机等待上限。默认 500 毫秒，范围 0–15000。',
      runtimeIdleTimeoutSeconds: '流空闲超时',
      runtimeIdleTimeoutSecondsHint: '流连续无数据多久后断开。默认 45 秒，范围 5–600。',
      runtimeRequestTimeoutSeconds: '请求总超时',
      runtimeRequestTimeoutSecondsHint: '单次请求的总时限。默认 120 秒，范围 10–1800。',
      runtimeUnitMs: '毫秒',
      runtimeUnitSeconds: '秒',
      runtimeSave: '保存运行配置',
      runtimeSaving: '保存中…',
      runtimeSaved: '运行配置已保存',
      runtimeInteger: '{field} 必须是整数',
      runtimeRange: '{field} 必须在 {min}–{max} 之间',
      capabilitiesImplemented: '已接入能力',
      capabilitiesImageNote: '图片附件目前仅有按模型能力声明，没有实际的图片上传或视觉请求传输。',
      capAuthBrowser: '浏览器扫码登录',
      capAuthImport: '导入本机已有登录态',
      capPool: '多账号池与隔离身份',
      capReadings: '只读额度、点数与模型目录',
      capRelay: '风控时 CDP 中继兜底',
      capContinuation: '豆包线程真增量续接',
      capTools: '文本围栏桥接工具调用（实验性）',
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
      diagTrafficTitle: '请求路径统计（本次运行）',
      diagTrafficLine: '账号 {account} · {transport} · 尝试 {attempts} · 成功 {successes}（{successRate}%）· 风控 {risks}（{riskRate}%）· 其他失败 {otherFailures}',
      diagTrafficEmpty: '尚无请求记录',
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
      loginHint: 'Click "Open browser QR login" to log the dedicated Edge/Chrome window out of any existing Doubao session and sign in again by scanning the QR code (Firefox can scan the QR code on your phone, but cannot serve as the dedicated sign-in window), or import an existing local login. An account is saved only when it is authenticated and the upstream returns a usable subscription or quota window; a signed-in account with no usable entitlement is rejected and not saved. Keep the window open until success is reported.',
      browserLogin: 'Open browser QR login',
      browserLoginWaiting: 'Waiting for browser sign-in…',
      cancelWaiting: 'Cancel wait',
      importExisting: 'Import existing local login',
      importing: 'Importing…',
      startingBrowserLogin: 'Clearing any existing sign-in in the dedicated Edge/Chrome window and opening the QR sign-in page. Scan the QR code to sign in to Doubao again, and keep the window open until success is reported…',
      importingExisting: 'Scanning local Doubao Work accounts and verifying login and quota…',
      importedAccount: 'Imported account {id}…',
      importedLocalAccounts: 'Imported {saved} accounts from Doubao Work',
      importedLocalPartial: 'Imported {saved} accounts from Doubao Work; {skipped} skipped and {failed} failed',
      importedLocalNone: 'No usable accounts found to import ({skipped} skipped, {failed} failed)',
      importFailed: 'Import failed',
      startFailed: 'Failed to start',
      cancelled: 'Wait cancelled',
      loginOk: 'Browser sign-in verified and the account was saved',
      jobWaiting: 'Waiting for browser QR sign-in…',
      jobCapturing: 'Capturing and verifying the login session and usable quota. Keep the browser window open…',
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
      poolSummary: '{available} available · {attention} need attention · {cooling} cooling · {disabled} disabled',
      summaryAvailable: '{count} available',
      summaryAttention: '{count} need attention',
      summaryCooling: '{count} cooling',
      summaryDisabled: '{count} disabled',
      poolAutoSwitch: 'Auto switch',
      poolAutoSwitchOn: 'On',
      poolAutoSwitchOff: 'Off',
      poolAutoSwitchHint: 'New chats prefer the default account. Only before any visible output, a failed, rate-limited or busy account is replaced by an available member.',
      accountDefault: 'Default account',
      accountStandby: 'Available standby',
      accountTitle: 'Doubao account',
      nicknameSet: 'Set nickname',
      nicknameEdit: 'Edit nickname',
      nicknameInputLabel: 'Account nickname',
      nicknamePlaceholder: 'Enter nickname (up to 32 characters)',
      nicknameSave: 'Save',
      nicknameCancel: 'Cancel',
      nicknameSaved: 'Nickname saved',
      nicknameCleared: 'Nickname cleared',
      nicknameTooLong: 'Nickname cannot exceed 32 characters',
      renameFailed: 'Rename failed',
      accountSourceWeb: 'Web sign-in',
      accountSourceDesktop: 'Desktop',
      accountSourceUnknown: 'Unknown source',
      statusDisabled: 'Disabled',
      statusCooling: 'Cooling down',
      statusRenewing: 'Renewing',
      statusLoginInvalid: 'Sign-in invalid',
      statusLoginExpired: 'Sign-in expired',
      statusOutOfPool: 'Not in pool',
      cooldownRisk: 'Risk-control circuit open',
      cooldownRateLimit: 'Upstream rate limit',
      cooldownChallenge: 'Manual verification required',
      cooldownGeneric: 'Temporarily unavailable',
      cooldownHint: '{reason}, about {time} remaining.',
      loginInvalidHint: 'Sign-in is no longer valid. Sign in again before retrying.',
      loginExpiredHint: 'Sign-in has expired. Sign in again before retrying.',
      loginExpiredByServer: 'Upstream cleared the login cookie. Sign in again.',
      loginIdentityChanged: 'Upstream account identity changed; this credential is no longer used. Sign in again.',
      metricQuota: 'Remaining quota',
      metricQuotaTotal: 'Total remaining',
      quotaSourceGift: 'Gifted',
      quotaSourceMonthly: 'Monthly',
      quotaSourceDaily: 'Daily',
      quotaSourceOther: 'Other',
      quotaBurnAria: 'Remaining share: {source}',
      quotaUsedPercent: 'Used {value}%',
      quotaBalanceUnknown: 'Balance not returned',
      loginExpiresLabel: 'Sign-in expires: {time}',
      loginExpiresUnknownLabel: 'Sign-in expiry unknown',
      metricPoints: 'Points / skills',
      metricRecordsUnit: 'records',
      metricPointsShort: 'points {points} · skills {connectors}',
      missingShort: 'Not returned',
      notFetchedShort: 'Not refreshed',
      detailsMore: 'More details',
      detailsRemoveTitle: 'Remove account',
      detailsQuotaTitle: 'Quota windows ({count})',
      detailsPointsTitle: 'Points and skills',
      loginDetailsTitle: 'Sign-in protection',
      loginProactive: 'Can renew early via the already-open dedicated sign-in browser',
      loginRotationOnly: 'Response rotation only; no early renewal',
      loginExpiresAt: 'Estimated expiry: {time}',
      loginExpiryUnknown: 'Expiry time unknown',
      loginLastVerified: 'Last verified: {time}',
      loginLastRenewed: 'Last renewed: {time}',
      loginRenewalIssue: 'Renewal note: {reason}',
      renewBrowserUnavailable: 'The dedicated sign-in browser is unavailable; will retry automatically later.',
      renewBrowserLoggedOut: 'The dedicated browser is signed out of this account, so this renewal did not run.',
      renewBrowserMismatch: 'The dedicated browser is signed in to another account; existing credentials were not overwritten.',
      renewRotationConflict: 'A concurrent renewal conflict was detected; the newer credentials were kept.',
      durationMinutes: '{minutes} min',
      durationHoursMinutes: '{hours} h {minutes} min',
      confirmRemove: 'Click again to confirm removal',
      removeHint: 'Removing clears this account’s cached quota and points.',
      accountDisabled: ' (disabled)',
      accountCooling: ' (cooling)',
      currentAccount: 'Current account',
      switchToActive: 'Switch to this account',
      switchUnavailable: 'Unavailable in the current state',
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
      capabilityRelay: 'Prefer controlled browser relay',
      capabilityRiskSwitch: 'Auto-switch relay or account on risk control',
      capabilityRiskSwitchHint: 'Off by default: risk immediately trips the circuit and ends the turn. When enabled, automatic fallback is allowed: direct access is tried first, and a risk response before any visible output first tries the controlled relay bound to the same account; if that relay is unavailable or also hits risk, the next eligible pool account may be tried. Every flagged account is still tripped; a relay account mismatch never sends and risk on relay never retries direct.',
      capabilityRelayHint: 'Child option of automatic risk switching; unavailable while the parent is off. When off, direct access is the initial route. When on, requests prefer the real browser page from the start and still verify that its signed-in account matches the target before sending; a mismatch is rejected locally and never borrows another account.',
      capabilityTaskFallback: 'Work-task tool_local fallback (experimental)',
      capabilityTaskFallbackHint: 'Off by default: only the text fence bridge is used. When enabled, if path one produces no valid tool call, the Doubao work-task local channel is tried and tool_local file operations are mapped to DSH tools declared for this turn. Runtime .sessions/ bookkeeping may be written locally; business files are still executed only by the DSH host. Upstream protocol may change and trigger risk control; enable with care.',
      capabilityEstimate: 'Estimate token usage',
      capabilityEstimateHint: 'Estimates token usage from text for display; it is not upstream billing data.',
      runtimeTitle: 'Runtime settings (advanced)',
      runtimeHint: 'Adjust concurrency, pacing and timeouts for chat requests. Saved values affect later requests only; replies already in progress are not interrupted.',
      runtimeRiskHint: 'Raising concurrency or shortening intervals may increase upstream risk-control exposure. Keep the defaults if unsure.',
      runtimeMaxConcurrent: 'Max concurrency per account',
      runtimeMaxConcurrentHint: 'Requests allowed at once for one account. Default 1; range 1–4.',
      runtimeMinIntervalMs: 'Minimum request interval',
      runtimeMinIntervalMsHint: 'Minimum gap between requests for one account. Default 1500 ms; range 0–60000.',
      runtimeJitterMs: 'Interval jitter',
      runtimeJitterMsHint: 'Maximum random delay added to the minimum interval. Default 500 ms; range 0–15000.',
      runtimeIdleTimeoutSeconds: 'Stream idle timeout',
      runtimeIdleTimeoutSecondsHint: 'Disconnect after a stream produces no data for this long. Default 45 s; range 5–600.',
      runtimeRequestTimeoutSeconds: 'Request timeout',
      runtimeRequestTimeoutSecondsHint: 'Total time limit for one request. Default 120 s; range 10–1800.',
      runtimeUnitMs: 'ms',
      runtimeUnitSeconds: 's',
      runtimeSave: 'Save runtime settings',
      runtimeSaving: 'Saving…',
      runtimeSaved: 'Runtime settings saved',
      runtimeInteger: '{field} must be an integer',
      runtimeRange: '{field} must be between {min} and {max}',
      capabilitiesImplemented: 'Implemented capabilities',
      capabilitiesImageNote: 'Image attachments currently have a per-model capability declaration only; there is no actual image upload or vision request transport.',
      capAuthBrowser: 'Browser QR sign-in',
      capAuthImport: 'Import an existing local login',
      capPool: 'Account pool with isolated identities',
      capReadings: 'Read-only quota, points and model catalog',
      capRelay: 'CDP relay fallback on risk control',
      capContinuation: 'True incremental continuation of Doubao threads',
      capTools: 'Experimental fenced tool bridging',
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
      diagTrafficTitle: 'Request paths (this run)',
      diagTrafficLine: 'account {account} · {transport} · attempts {attempts} · successes {successes} ({successRate}%) · risk {risks} ({riskRate}%) · other failures {otherFailures}',
      diagTrafficEmpty: 'No request attempts recorded yet',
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
      settingsHeader: { display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 },
      title: { margin: 0, fontSize: 20, lineHeight: 1.3, fontWeight: 700, letterSpacing: '-0.01em' },
      feedbackSlot: { display: 'flex', alignItems: 'center', minHeight: 32, minWidth: 0 },
      feedback: { display: 'inline-flex', alignItems: 'flex-start', gap: 6, minWidth: 0, maxWidth: '100%', padding: '4px 10px', borderRadius: 6, border: '1px solid transparent', fontSize: 12.5, lineHeight: 1.5, overflowWrap: 'anywhere' },
      feedbackOk: { color: '#1a7f37', background: '#dafbe1', borderColor: '#aceebb' },
      feedbackErr: { color: '#cf222e', background: '#ffebe9', borderColor: '#ffcecb' },
      row: { display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' },
      btn: { padding: '5px 12px', border: '1px solid #d0d7de', borderRadius: 6, background: '#f6f8fa', cursor: 'pointer', fontSize: 13 },
      btnPrimary: { padding: '5px 12px', border: '1px solid #0969da', borderRadius: 6, background: '#0969da', color: '#fff', cursor: 'pointer', fontSize: 13 },
      badge: { padding: '2px 8px', borderRadius: 999, background: '#eef3ff', fontSize: 12 },
      badgeActive: { padding: '2px 8px', borderRadius: 999, background: '#dafbe1', color: '#116329', fontSize: 12, fontWeight: 600 },
      muted: { color: '#57606a', fontSize: 12 },
      card: { border: '1px solid #d0d7de', borderRadius: 8, padding: 12, display: 'flex', flexDirection: 'column', gap: 8 },
      accountCard: { border: '1px solid #d0d7de', borderRadius: 10, padding: 14, display: 'flex', flexDirection: 'column', gap: 12, background: '#fff' },
      accountCardActive: { border: '1px solid #54aeff', boxShadow: 'inset 3px 0 0 #0969da' },
      accountHead: { display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', justifyContent: 'space-between' },
      accountIdentity: { display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' },
      accountId: { fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace', fontSize: 14, fontWeight: 650 },
      chip: { padding: '2px 9px', borderRadius: 999, fontSize: 12, fontWeight: 600, whiteSpace: 'nowrap' },
      chipMuted: { padding: '2px 9px', borderRadius: 999, background: '#eaeef2', color: '#57606a', fontSize: 12 },
      alertStrip: { padding: '8px 10px', borderRadius: 6, fontSize: 12, lineHeight: 1.5 },
      metricGrid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 10 },
      metricTile: { border: '1px solid #d8dee4', borderRadius: 8, padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0, background: '#f6f8fa' },
      metricLabel: { color: '#57606a', fontSize: 12, fontWeight: 600 },
      metricValue: { color: '#1f2328', fontSize: 24, lineHeight: 1.25, fontWeight: 700, overflowWrap: 'anywhere' },
      metricValueMuted: { color: '#6e7781', fontSize: 16, lineHeight: 1.4, fontWeight: 600 },
      metricHint: { color: '#57606a', fontSize: 12, lineHeight: 1.45 },
      details: { borderTop: '1px solid #eaeef2', paddingTop: 8 },
      detailsSummary: { cursor: 'pointer', color: '#57606a', fontSize: 12, fontWeight: 600 },
      detailsBody: { display: 'flex', flexDirection: 'column', gap: 10, paddingTop: 8 },
      detailsSection: { display: 'flex', flexDirection: 'column', gap: 3 },
      detailsTitle: { color: '#1f2328', fontSize: 12, fontWeight: 650 },
      actions: { display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', borderTop: '1px solid #eaeef2', paddingTop: 10 },
      btnDanger: { padding: '5px 12px', border: '1px solid #ff8182', borderRadius: 6, background: '#fff', color: '#cf222e', cursor: 'pointer', fontSize: 13 },
      summaryBar: { display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', justifyContent: 'space-between', padding: '8px 10px', borderRadius: 8, background: '#f6f8fa', fontSize: 12 },
      switchLabel: { display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer', fontSize: 13 },
      tabs: { display: 'flex', flexWrap: 'wrap', gap: 4, borderBottom: '1px solid #d0d7de' },
      tab: { padding: '6px 12px', border: 'none', borderBottom: '2px solid transparent', background: 'transparent', cursor: 'pointer', fontSize: 13, color: '#57606a' },
      tabActive: { padding: '6px 12px', border: 'none', borderBottom: '2px solid #0969da', background: 'transparent', cursor: 'pointer', fontSize: 13, color: '#0969da', fontWeight: 600 },
      panel: { display: 'flex', flexDirection: 'column', gap: 12 },
      checkRow: { display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' },
      capChild: { marginLeft: 18, paddingLeft: 12, borderLeft: '2px solid #d0d7de', display: 'flex', flexDirection: 'column', gap: 6 },
      checkbox: { margin: 0, accentColor: '#0969da', flex: '0 0 auto' },
      optionLabel: { color: '#57606a', fontSize: 12, whiteSpace: 'nowrap' },
      optionsDisabled: { opacity: 0.55 },
      select: { padding: '3px 6px', border: '1px solid #d0d7de', borderRadius: 6, background: '#fff', fontSize: 13 },
      modelRow: { border: '1px solid #d0d7de', borderRadius: 8, padding: '8px 10px', display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 },
      modelLine: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px 12px', minWidth: 0 },
      modelVisibility: { display: 'inline-flex', alignItems: 'center', flex: '0 0 auto', cursor: 'pointer' },
      modelName: { flex: '1 1 160px', minWidth: 0, fontSize: 13, lineHeight: 1.45, overflowWrap: 'anywhere' },
      optionsRow: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px 16px', minWidth: 0 },
      effortGroup: { display: 'inline-flex', flexWrap: 'wrap', alignItems: 'center', gap: '4px 8px', minWidth: 0 },
      defaultControl: { display: 'inline-flex', alignItems: 'center', gap: 6, whiteSpace: 'nowrap' },
      runtimeSummary: { cursor: 'pointer', fontSize: 13, fontWeight: 600, color: '#1f2328' },
      runtimeGrid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '10px 14px' },
      runtimeField: { display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 },
      runtimeFieldHead: { display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 },
      runtimeFieldLabel: { fontSize: 12.5, fontWeight: 600, color: '#1f2328' },
      runtimeInput: { width: '100%', boxSizing: 'border-box', padding: '4px 8px', border: '1px solid #d0d7de', borderRadius: 6, background: '#fff', fontSize: 13, color: '#1f2328' },
      runtimeInputInvalid: { borderColor: '#cf222e' },
      runtimeError: { color: '#cf222e', fontSize: 11.5, lineHeight: 1.4 },
      warning: { color: '#9a6700', fontSize: 12 },
      code: { margin: 0, padding: 10, borderRadius: 6, background: '#f6f8fa', border: '1px solid #d0d7de', fontSize: 12, whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace' },
    }

    const ACCOUNT_CSS = `
.dbw-acc-root {
  --dbw-surface: var(--dsw-alias-settings-card-fill, var(--dsw-alias-card-fill, #fffdfa));
  --dbw-subtle: color-mix(in srgb, var(--dsw-alias-label-primary, #1d1c19) 4.5%, var(--dbw-surface));
  --dbw-border: var(--dsw-alias-settings-card-stroke, var(--dsw-alias-border-l2, rgba(38, 35, 30, .11)));
  --dbw-hairline: var(--dsw-alias-border-l1, rgba(38, 35, 30, .07));
  --dbw-text: var(--dsw-alias-label-primary, #1d1c19);
  --dbw-text-2: var(--dsw-alias-label-secondary, #65625b);
  --dbw-text-3: color-mix(in srgb, var(--dsw-alias-label-tertiary, #8d8980) 72%, var(--dsw-alias-label-primary, #1d1c19));
  --dbw-accent: color-mix(in srgb, var(--dsw-alias-state-business-primary, #4d6bfe) 88%, var(--dsw-alias-label-primary, #1d1c19));
  --dbw-hover: var(--dsw-alias-interactive-bg-hover, rgba(38, 35, 30, .055));
  --dbw-active: var(--dsw-alias-interactive-bg-active, rgba(38, 35, 30, .09));
  --dbw-error: color-mix(in srgb, var(--dsw-alias-state-error-primary, #c9372c) 86%, var(--dsw-alias-label-primary, #1d1c19));
  --dbw-warn: color-mix(in srgb, var(--dsw-alias-state-warn-label, var(--dsw-alias-state-warn-primary, #8f5b00)) 68%, var(--dsw-alias-label-primary, #1d1c19));
  --dbw-success: var(--dsw-alias-state-success-primary, #16803c);
  --dbw-radius: var(--dsw-radius-xl, 16px);
  --dbw-radius-sm: var(--dsw-radius-md, 10px);
  color: var(--dbw-text);
  display: flex;
  flex-direction: column;
  gap: 20px;
  font-family: inherit;
  line-height: 1.45;
}
.dbw-acc-root, .dbw-acc-root * { box-sizing: border-box; }
.dbw-acc-root button { font-family: inherit; }
.dbw-acc-panel {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 18px 20px;
  border: 1px solid var(--dbw-border);
  border-radius: var(--dbw-radius);
  background: var(--dbw-surface);
  box-shadow: 0 1px 2px rgba(24, 22, 18, .035);
}
.dbw-acc-panel-head { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 10px; }
.dbw-acc-panel-title { font-size: 15px; font-weight: 650; letter-spacing: -0.005em; color: var(--dbw-text); }
.dbw-acc-panel-count { font-size: 12px; color: var(--dbw-text-3); font-variant-numeric: tabular-nums; }
.dbw-acc-panel-hint { margin: 0; font-size: 12.5px; line-height: 1.65; color: var(--dbw-text-2); max-width: 76ch; }
.dbw-acc-login-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 8px; }
.dbw-acc-job { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: var(--dbw-text-2); }
.dbw-acc-job::before { content: ''; width: 5px; height: 5px; border-radius: 50%; background: var(--dbw-accent); flex: none; }
.dbw-acc-job.is-error { color: var(--dbw-error); }
.dbw-acc-job.is-error::before { background: var(--dbw-error); }
.dbw-acc-pool { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
.dbw-acc-pool-head { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: flex-start; gap: 12px 24px; padding: 0 2px; }
.dbw-acc-pool-heading { display: flex; flex-direction: column; gap: 5px; min-width: min(100%, 300px); flex: 1 1 320px; }
.dbw-acc-pool-title-row { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 10px; }
.dbw-acc-pool-title { font-size: 16px; font-weight: 650; letter-spacing: -0.01em; color: var(--dbw-text); }
.dbw-acc-pool-count { font-size: 12px; color: var(--dbw-text-3); font-variant-numeric: tabular-nums; }
.dbw-acc-pool-hint { margin: 0; font-size: 12.5px; line-height: 1.6; color: var(--dbw-text-2); max-width: 68ch; }
.dbw-acc-pool-controls { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 8px 16px; flex: 0 1 auto; }
.dbw-acc-summary { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 2px; }
.dbw-acc-count { display: inline-flex; align-items: center; gap: 6px; padding: 3px 7px; border-radius: 999px; font-size: 12px; font-weight: 500; color: var(--dbw-text-2); white-space: nowrap; }
.dbw-acc-count-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--dbw-tone, var(--dbw-text-3)); box-shadow: 0 0 0 3px color-mix(in srgb, var(--dbw-tone, var(--dbw-text-3)) 12%, transparent); flex: none; }
.dbw-acc-count[data-kind="available"] { --dbw-tone: var(--dbw-success); }
.dbw-acc-count[data-kind="attention"] { --dbw-tone: var(--dbw-error); }
.dbw-acc-count[data-kind="cooling"] { --dbw-tone: var(--dbw-warn); }
.dbw-acc-count[data-kind="disabled"] { --dbw-tone: var(--dbw-text-3); }
.dbw-acc-count[data-zero="true"] { color: var(--dbw-text-3); }
.dbw-acc-count[data-zero="true"] .dbw-acc-count-dot { box-shadow: none; opacity: .55; }
.dbw-acc-switch-control {
  display: inline-flex; align-items: center; gap: 8px;
  margin: -4px -6px; padding: 4px 6px; border: 0; border-radius: 8px;
  background: transparent; color: var(--dbw-text-2);
  font-family: inherit; font-size: 12.5px; font-weight: 500; line-height: 1.4; white-space: nowrap; cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease;
  -webkit-appearance: none; appearance: none;
}
.dbw-acc-switch {
  position: relative; display: block; flex: none; width: 36px; height: 20px; border-radius: 999px;
  background: var(--dsw-alias-border-l3, #d4cfc5);
  transition: background-color 140ms ease;
}
.dbw-acc-switch::after {
  content: ''; position: absolute; top: 2px; left: 2px; width: 16px; height: 16px; border-radius: 50%;
  background: var(--dsw-static-neutral-00, #fff);
  box-shadow: 0 1px 2px rgba(20, 18, 14, .18), 0 0 0 .5px rgba(20, 18, 14, .06);
  transition: transform 140ms ease;
}
.dbw-acc-switch-control[aria-checked="true"] .dbw-acc-switch { background: var(--dsw-alias-button-primary-fill, var(--dbw-accent)); }
.dbw-acc-switch-control[aria-checked="true"] .dbw-acc-switch::after { transform: translateX(16px); background: var(--dsw-alias-label-primary-foreground, var(--dsw-alias-bg-base, #fff)); }
.dbw-acc-switch-control:hover:not(:disabled) { color: var(--dbw-text); }
.dbw-acc-switch-control:hover:not(:disabled) .dbw-acc-switch { background: color-mix(in srgb, var(--dsw-alias-border-l4, #b9b3a8) 88%, var(--dbw-text)); }
.dbw-acc-switch-control[aria-checked="true"]:hover:not(:disabled) .dbw-acc-switch { background: var(--dsw-alias-button-primary-hover, var(--dbw-accent)); }
.dbw-acc-switch-control:active:not(:disabled) { background: var(--dbw-hover); }
.dbw-acc-switch-control:disabled { opacity: .5; cursor: default; }
.dbw-acc-switch-control:focus-visible { outline: 2px solid var(--dsw-focus-ring-color, var(--dbw-accent)); outline-offset: 2px; }
.dbw-acc-empty { padding: 22px 18px; border: 1px dashed var(--dbw-border); border-radius: var(--dbw-radius); text-align: center; font-size: 13px; color: var(--dbw-text-3); }
.dbw-acc-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 320px), 1fr)); gap: 12px; align-items: stretch; }
.dbw-acc-card {
  position: relative; min-width: 0;
  display: flex; flex-direction: column; gap: 10px;
  padding: 14px;
  border: 1px solid var(--dbw-border);
  border-radius: 14px;
  background: var(--dbw-surface);
  box-shadow: 0 1px 2px rgba(24, 22, 18, .035), 0 10px 24px -22px rgba(24, 22, 18, .24);
  transition: background-color 140ms ease, border-color 140ms ease, box-shadow 140ms ease;
}
@media (hover: hover) {
  .dbw-acc-card:hover { border-color: color-mix(in srgb, var(--dbw-text) 17%, var(--dbw-border)); box-shadow: 0 1px 2px rgba(24, 22, 18, .04), 0 12px 26px -20px rgba(24, 22, 18, .24); }
}
.dbw-acc-card[data-default="true"] {
  background: color-mix(in srgb, var(--dbw-accent) 3%, var(--dbw-surface));
  border-color: color-mix(in srgb, var(--dbw-accent) 26%, var(--dbw-border));
}
.dbw-acc-card[data-default="true"]::before {
  content: ''; position: absolute; left: -1px; top: 14px; bottom: 14px; width: 3px;
  border-radius: 0 3px 3px 0; background: var(--dbw-accent);
}
.dbw-acc-card[data-status="disabled"] { background: color-mix(in srgb, var(--dbw-text) 2%, var(--dbw-surface)); }
.dbw-acc-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; min-width: 0; }
.dbw-acc-ident { display: flex; align-items: center; gap: 10px; min-width: 0; flex: 1 1 auto; }
.dbw-acc-avatar {
  flex: none; width: 36px; height: 36px; padding: 0; border: 0; display: grid; place-items: center;
  border-radius: 10px; color: var(--dbw-text-3); background: var(--dbw-subtle);
  cursor: pointer; -webkit-appearance: none; appearance: none;
  transition: background-color 120ms ease, color 120ms ease, opacity 120ms ease;
}
.dbw-acc-avatar svg { pointer-events: none; }
.dbw-acc-avatar[data-active="true"] { color: var(--dbw-success); background: color-mix(in srgb, var(--dbw-success) 10%, var(--dbw-surface)); cursor: default; }
.dbw-acc-avatar[data-active="false"]:disabled { opacity: .5; cursor: default; }
@media (hover: hover) {
  .dbw-acc-avatar[data-active="false"]:hover:not(:disabled) { color: var(--dbw-text-2); background: var(--dbw-hover); }
}
.dbw-acc-avatar[data-active="false"]:active:not(:disabled) { background: var(--dbw-active); }
.dbw-acc-avatar:focus-visible { outline: 2px solid var(--dsw-focus-ring-color, var(--dbw-accent)); outline-offset: 2px; }
.dbw-acc-ident-text { display: flex; flex-direction: column; gap: 2px; min-width: 0; flex: 1 1 auto; }
.dbw-acc-nickname {
  display: inline-flex; align-items: center; gap: 4px; max-width: 100%;
  margin-left: -4px; padding: 1px 4px; border: 0; border-radius: 6px;
  background: transparent; color: var(--dbw-text); font-size: 14px; font-weight: 650; line-height: 1.35;
  text-align: left; cursor: pointer; transition: background-color 120ms ease, color 120ms ease;
  -webkit-appearance: none; appearance: none;
}
.dbw-acc-nickname-text { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dbw-acc-nickname svg { flex: none; color: var(--dbw-text-3); opacity: 0; transition: opacity 120ms ease; }
.dbw-acc-nickname.is-empty { color: var(--dbw-text-2); font-size: 12.5px; font-weight: 500; }
.dbw-acc-nickname.is-empty svg { opacity: .85; }
.dbw-acc-nickname:hover:not(:disabled), .dbw-acc-nickname:focus-visible { background: var(--dbw-hover); color: var(--dbw-text); }
.dbw-acc-nickname:hover:not(:disabled) svg, .dbw-acc-nickname:focus-visible svg { opacity: 1; }
.dbw-acc-nickname:focus-visible, .dbw-acc-rename-input:focus-visible { outline: 2px solid var(--dsw-focus-ring-color, var(--dbw-accent)); outline-offset: 2px; }
.dbw-acc-real-id {
  display: block; min-width: 0; color: var(--dbw-text-3);
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 11px; line-height: 1.45; letter-spacing: .01em;
  overflow-wrap: anywhere; user-select: all;
}
.dbw-acc-head-quota { flex: 0 0 auto; max-width: 48%; min-width: 0; display: flex; flex-direction: column; align-items: flex-end; gap: 1px; text-align: right; }
.dbw-acc-rename { display: flex; flex-direction: column; gap: 5px; width: 100%; min-width: 0; }
.dbw-acc-rename-row { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; min-width: 0; }
.dbw-acc-rename-input {
  flex: 1 1 140px; min-width: 0; max-width: 220px; height: 30px; padding: 0 8px;
  border: 1px solid var(--dbw-border); border-radius: 7px;
  background: var(--dbw-surface); color: var(--dbw-text); font-family: inherit; font-size: 12.5px; line-height: 1.4;
}
.dbw-acc-rename-input::placeholder { color: var(--dbw-text-3); }
.dbw-acc-rename-input[aria-invalid="true"] { border-color: var(--dbw-error); }
.dbw-acc-rename-input:disabled { opacity: .55; cursor: default; }
.dbw-acc-rename-error { color: var(--dbw-error); font-size: 11px; line-height: 1.5; overflow-wrap: anywhere; }
.dbw-acc-issue {
  --dbw-tone: var(--dbw-warn);
  display: flex; align-items: flex-start; gap: 6px;
  padding: 6px 8px; border-radius: 8px;
  font-size: 11.5px; line-height: 1.5; color: var(--dbw-tone);
  background: color-mix(in srgb, var(--dbw-tone) 8%, transparent);
  border: 1px solid color-mix(in srgb, var(--dbw-tone) 14%, transparent);
  overflow-wrap: anywhere;
}
.dbw-acc-issue[data-tone="error"] { --dbw-tone: var(--dbw-error); }
.dbw-acc-issue svg { flex: none; margin-top: 2px; }
.dbw-acc-quota {
  display: flex; flex-direction: column; gap: 10px; min-width: 0;
  padding: 10px 0; border-top: 1px solid var(--dbw-hairline); border-bottom: 1px solid var(--dbw-hairline);
}
.dbw-acc-head-quota .dbw-acc-metric-time { max-width: 100%; }
.dbw-acc-quota-value {
  color: var(--dbw-text); font-size: 24px; line-height: 1.15; font-weight: 650;
  letter-spacing: -0.02em; font-variant-numeric: tabular-nums; overflow-wrap: anywhere;
}
.dbw-acc-head-quota.is-empty .dbw-acc-quota-value { color: var(--dbw-text-3); font-size: 12px; line-height: 1.5; font-weight: 450; letter-spacing: 0; font-variant-numeric: normal; }
.dbw-acc-metric-time { color: var(--dbw-text-3); font-size: 11px; line-height: 1.45; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.dbw-acc-reading-error { display: flex; align-items: flex-start; gap: 5px; margin-top: 2px; color: var(--dbw-error); font-size: 11.5px; line-height: 1.5; overflow-wrap: anywhere; }
.dbw-acc-reading-error svg { flex: none; margin-top: 1px; }
.dbw-acc-quota-windows { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.dbw-acc-quota-source {
  --dbw-tone: var(--dbw-success);
  display: flex; flex-direction: column; gap: 5px; min-width: 0;
  padding: 8px 9px; border-radius: 9px; background: var(--dbw-subtle);
}
.dbw-acc-quota-source[data-tone="error"] { --dbw-tone: var(--dbw-error); }
.dbw-acc-quota-source-head { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; min-width: 0; }
.dbw-acc-quota-source-name { min-width: 0; color: var(--dbw-text); font-size: 12px; font-weight: 600; line-height: 1.45; overflow-wrap: anywhere; }
.dbw-acc-quota-source-remaining { flex: none; color: var(--dbw-text); font-size: 12.5px; font-weight: 650; line-height: 1.45; font-variant-numeric: tabular-nums; white-space: nowrap; }
.dbw-acc-quota-source-remaining.is-missing { color: var(--dbw-text-3); font-size: 11px; font-weight: 450; }
.dbw-acc-burn { position: relative; display: block; width: 100%; height: 6px; border-radius: 999px; overflow: hidden; background: color-mix(in srgb, var(--dbw-text) 9%, transparent); }
.dbw-acc-burn-fill { display: block; height: 100%; border-radius: inherit; background: var(--dbw-tone); transition: width 180ms ease, background-color 140ms ease; }
.dbw-acc-burn-meta { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 2px 10px; color: var(--dbw-text-3); font-size: 11px; line-height: 1.5; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.dbw-acc-burn-expiry, .dbw-acc-burn-percent { min-width: 0; }
.dbw-acc-burn-percent { flex: none; margin-left: auto; white-space: nowrap; }
.dbw-acc-foot { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px 8px; min-width: 0; }
.dbw-acc-login-expiry {
  display: inline-flex; align-items: center; gap: 5px; flex: 1 1 170px; min-width: 0;
  color: var(--dbw-text-2); font-size: 11.5px; line-height: 1.5; font-variant-numeric: tabular-nums; overflow-wrap: anywhere;
}
.dbw-acc-login-expiry svg { flex: none; color: var(--dbw-text-3); }
.dbw-acc-login-expiry.is-unknown { color: var(--dbw-text-3); }
.dbw-acc-actions { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 4px; flex: 0 1 auto; margin-left: auto; min-width: 0; }
.dbw-acc-btn {
  display: inline-flex; align-items: center; justify-content: center; gap: 4px;
  height: 28px; padding: 0 8px; border: 0; border-radius: 8px;
  background: transparent; color: var(--dbw-text-2);
  font-size: 12px; font-weight: 500; line-height: 1; white-space: nowrap; cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease, border-color 120ms ease;
  -webkit-appearance: none; appearance: none;
}
.dbw-acc-btn svg { flex: none; }
.dbw-acc-btn-refresh { color: var(--dbw-text); background: var(--dbw-subtle); }
.dbw-acc-btn-accent { color: var(--dbw-accent); background: color-mix(in srgb, var(--dbw-accent) 10%, transparent); font-weight: 600; }
.dbw-acc-btn-danger { height: 28px; border: 1px solid color-mix(in srgb, var(--dbw-error) 22%, transparent); color: var(--dbw-error); background: transparent; }
.dbw-acc-btn-danger.is-armed { background: color-mix(in srgb, var(--dbw-error) 11%, transparent); border-color: color-mix(in srgb, var(--dbw-error) 34%, transparent); font-weight: 600; }
@media (hover: hover) {
  .dbw-acc-btn:hover:not(:disabled) { background: var(--dbw-hover); color: var(--dbw-text); }
  .dbw-acc-btn-accent:hover:not(:disabled) { background: color-mix(in srgb, var(--dbw-accent) 16%, transparent); color: var(--dbw-accent); }
  .dbw-acc-btn-danger:hover:not(:disabled) { background: color-mix(in srgb, var(--dbw-error) 9%, transparent); color: var(--dbw-error); border-color: color-mix(in srgb, var(--dbw-error) 28%, transparent); }
  .dbw-acc-btn-primary:hover:not(:disabled) { background: var(--dsw-alias-button-primary-hover, var(--dbw-accent)); color: var(--dsw-alias-label-primary-foreground, #fff); }
  .dbw-acc-btn-outline:hover:not(:disabled) { background: var(--dbw-hover); }
}
.dbw-acc-btn:active:not(:disabled) { background: var(--dbw-active); color: var(--dbw-text); }
.dbw-acc-btn-danger:active:not(:disabled) { color: var(--dbw-error); background: color-mix(in srgb, var(--dbw-error) 12%, transparent); }
.dbw-acc-btn:disabled { opacity: .45; cursor: default; }
.dbw-acc-btn:focus-visible, .dbw-acc-btn-primary:focus-visible, .dbw-acc-btn-outline:focus-visible { outline: 2px solid var(--dsw-focus-ring-color, var(--dbw-accent)); outline-offset: 2px; }
.dbw-acc-btn-primary {
  display: inline-flex; align-items: center; justify-content: center; gap: 6px;
  height: 34px; padding: 0 15px; border: 0; border-radius: 9px;
  background: var(--dsw-alias-button-primary-fill, var(--dbw-accent));
  color: var(--dsw-alias-label-primary-foreground, #fff);
  font-size: 13px; font-weight: 600; line-height: 1; white-space: nowrap; cursor: pointer;
  transition: background-color 120ms ease, opacity 120ms ease;
  -webkit-appearance: none; appearance: none;
}
.dbw-acc-btn-primary:active:not(:disabled) { background: color-mix(in srgb, var(--dsw-alias-button-primary-fill, var(--dbw-accent)) 88%, #000); }
.dbw-acc-btn-primary:disabled { opacity: .5; cursor: default; }
.dbw-acc-btn-outline {
  display: inline-flex; align-items: center; justify-content: center; gap: 6px;
  height: 34px; padding: 0 14px; border: 1px solid var(--dbw-border); border-radius: 9px;
  background: transparent; color: var(--dbw-text);
  font-size: 13px; font-weight: 500; line-height: 1; white-space: nowrap; cursor: pointer;
  transition: background-color 120ms ease, opacity 120ms ease;
  -webkit-appearance: none; appearance: none;
}
.dbw-acc-btn-outline:active:not(:disabled) { background: var(--dbw-active); }
.dbw-acc-btn-outline:disabled { opacity: .45; cursor: default; }
.dbw-acc-details { min-width: 0; }
.dbw-acc-details > summary {
  display: inline-flex; align-items: center; gap: 3px;
  width: auto; max-width: 100%; padding: 1px 4px 1px 0;
  list-style: none; cursor: pointer; user-select: none;
  font-size: 12px; font-weight: 500; color: var(--dbw-text-2); border-radius: 6px;
  transition: color 120ms ease;
}
.dbw-acc-details > summary::-webkit-details-marker { display: none; }
.dbw-acc-details > summary::marker { content: ''; }
.dbw-acc-details > summary:hover { color: var(--dbw-text); }
.dbw-acc-details > summary:focus-visible { outline: 2px solid var(--dsw-focus-ring-color, var(--dbw-accent)); outline-offset: 2px; }
.dbw-acc-chevron { transition: transform 140ms ease; color: var(--dbw-text-3); }
.dbw-acc-details[open] .dbw-acc-chevron { transform: rotate(180deg); }
.dbw-acc-detail-body { display: flex; flex-direction: column; gap: 12px; padding: 8px 0 2px; }
.dbw-acc-detail-section { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.dbw-acc-detail-title { color: var(--dbw-text-3); font-size: 11.5px; font-weight: 600; letter-spacing: .02em; }
.dbw-acc-detail-list { display: flex; flex-direction: column; gap: 4px; color: var(--dbw-text-2); font-size: 12px; line-height: 1.6; }
.dbw-acc-detail-line { overflow-wrap: anywhere; }
.dbw-acc-detail-pairs { display: flex; flex-wrap: wrap; gap: 4px 20px; color: var(--dbw-text-2); font-size: 12px; line-height: 1.6; }
.dbw-acc-window { display: flex; flex-direction: column; gap: 4px; padding: 8px 10px; border-radius: 9px; background: var(--dbw-subtle); }
.dbw-acc-window-head { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: baseline; gap: 2px 12px; }
.dbw-acc-window-name { color: var(--dbw-text); font-size: 12.5px; font-weight: 600; overflow-wrap: anywhere; }
.dbw-acc-window-remaining { color: var(--dbw-text); font-size: 12px; font-weight: 600; font-variant-numeric: tabular-nums; white-space: nowrap; }
.dbw-acc-window-meta { display: flex; flex-wrap: wrap; gap: 2px 12px; color: var(--dbw-text-3); font-size: 11.5px; line-height: 1.55; font-variant-numeric: tabular-nums; }
.dbw-acc-renewal-note { display: flex; align-items: flex-start; gap: 6px; margin-top: 2px; color: var(--dbw-warn); font-size: 12px; line-height: 1.55; overflow-wrap: anywhere; }
.dbw-acc-renewal-note svg { flex: none; margin-top: 2px; }
.dbw-acc-danger-zone { display: flex; flex-direction: column; align-items: flex-start; gap: 8px; margin-top: 2px; padding-top: 12px; border-top: 1px solid var(--dbw-hairline); }
.dbw-acc-danger-zone > .dbw-acc-detail-title { color: var(--dbw-text-2); }
.dbw-acc-danger-hint { margin: 0; color: var(--dbw-text-3); font-size: 12px; line-height: 1.6; overflow-wrap: anywhere; }
.dbw-acc-spin { animation: dbw-acc-spin 850ms linear infinite; }
@keyframes dbw-acc-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) {
  .dbw-acc-root *, .dbw-acc-root *::before, .dbw-acc-root *::after { transition-duration: .01ms !important; }
  .dbw-acc-spin { animation: none; }
  .dbw-acc-chevron, .dbw-acc-switch::after { transition: none; }
}
@media (max-width: 460px) {
  .dbw-acc-panel { padding: 16px; }
  .dbw-acc-card { padding: 12px; }
  .dbw-acc-avatar { width: 34px; height: 34px; }
  .dbw-acc-quota-value { font-size: 22px; }
  .dbw-acc-actions { gap: 2px; }
  .dbw-acc-btn { padding: 0 7px; }
}
`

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

    function AccountIcon({ name, size = 16, className, style }) {
      const shapes = {
        user: [['circle', { cx: 12, cy: 8, r: 4 }], ['path', { d: 'M4 21a8 8 0 0 1 16 0' }]],
        web: [['circle', { cx: 12, cy: 12, r: 9 }], ['path', { d: 'M3 12h18' }], ['path', { d: 'M12 3c2.6 2.6 3.8 5.6 3.8 9s-1.2 6.4-3.8 9c-2.6-2.6-3.8-5.6-3.8-9S9.4 5.6 12 3Z' }]],
        desktop: [['rect', { x: 3, y: 4, width: 18, height: 12, rx: 2 }], ['path', { d: 'M8 20h8' }], ['path', { d: 'M12 16v4' }]],
        clock: [['circle', { cx: 12, cy: 12, r: 9 }], ['path', { d: 'M12 7v5l3 2' }]],
        edit: [['path', { d: 'M12 20h9' }], ['path', { d: 'M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z' }]],
        refresh: [['path', { d: 'M20 11a8 8 0 1 0-2.34 5.66' }], ['path', { d: 'M20 4v7h-7' }]],
        check: [['path', { d: 'M20 6 9 17l-5-5' }]],
        chevron: [['path', { d: 'm6 9 6 6 6-6' }]],
        warning: [['path', { d: 'm10.3 3.9-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.7-3.1l-8-14a2 2 0 0 0-3.4 0Z' }], ['path', { d: 'M12 9v4' }], ['path', { d: 'M12 17h.01' }]],
        trash: [['path', { d: 'M3 6h18' }], ['path', { d: 'M8 6V4h8v2' }], ['path', { d: 'M19 6l-1 14H6L5 6' }], ['path', { d: 'M10 11v5' }], ['path', { d: 'M14 11v5' }]],
      }
      return h('svg', {
        viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor', strokeWidth: 1.8,
        strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true', focusable: 'false', className: className || undefined, style: style || undefined,
      }, (shapes[name] || shapes.user).map(([tag, attrs], index) => h(tag, { key: index, ...attrs })))
    }

    function AccountTab({ t, onNote }) {
      const [status, setStatus] = React.useState(null)
      const [busyKeys, setBusyKeys] = React.useState(() => new Set())
      const [authJob, setAuthJob] = React.useState({ status: 'idle', error: '' })
      const [confirmRemove, setConfirmRemove] = React.useState('')
      const [renamingId, setRenamingId] = React.useState('')
      const [renameDraft, setRenameDraft] = React.useState('')
      const [renameError, setRenameError] = React.useState('')
      const pollRef = React.useRef(null)
      const busyRef = React.useRef(new Set())
      const statusSeqRef = React.useRef(0)

      // Each control owns only its operation key. Different buttons can be busy
      // at the same time without toggling the visual state of unrelated controls.
      const isBusy = (key) => busyKeys.has(key)
      const beginBusy = (key) => {
        if (busyRef.current.has(key)) return false
        const next = new Set(busyRef.current)
        next.add(key)
        busyRef.current = next
        setBusyKeys(next)
        return true
      }
      const endBusy = (key) => {
        if (!busyRef.current.has(key)) return
        const next = new Set(busyRef.current)
        next.delete(key)
        busyRef.current = next
        setBusyKeys(next)
      }

      const refreshStatus = React.useCallback(() => {
        const seq = ++statusSeqRef.current
        request('/status', t).then((res) => {
          // Concurrent refreshes can finish out of order; only the newest
          // status request may publish a snapshot.
          if (seq === statusSeqRef.current) setStatus(res)
        })
      }, [])

      React.useEffect(() => { refreshStatus() }, [refreshStatus])

      const stopPolling = () => {
        if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null }
      }
      React.useEffect(() => () => stopPolling(), [])
      const say = onNote

      const startBrowserLogin = () => {
        if (!beginBusy('browser-login')) return
        stopPolling()
        say(true, t('startingBrowserLogin'))
        request('/auth/browser/start', t, 'POST', {}).then((res) => {
          if (res && res.ok === false) { endBusy('browser-login'); say(false, String(res.error || t('startFailed'))); return }
          setAuthJob(res.job || { status: 'waiting' })
          pollRef.current = setInterval(() => {
            request('/auth/browser/status', t).then((st) => {
              const job = (st && st.job) || { status: 'idle' }
              setAuthJob(job)
              if (job.status === 'done') {
                stopPolling(); endBusy('browser-login'); say(true, t('loginOk')); refreshStatus()
              } else if (job.status === 'error') {
                stopPolling(); endBusy('browser-login'); say(false, String(job.error || t('loginFailed')))
              } else if (job.status === 'idle') {
                stopPolling(); endBusy('browser-login')
              }
            })
          }, 1500)
        })
      }

      const cancelBrowserLogin = () => {
        stopPolling()
        request('/auth/browser/cancel', t, 'POST', {}).then(() => { endBusy('browser-login'); setAuthJob({ status: 'idle', error: '' }); say(true, t('cancelled')) })
      }

      const importExisting = () => {
        if (!beginBusy('import')) return
        say(true, t('importingExisting'))
        request('/auth/import-existing', t, 'POST', {}).then((res) => {
          endBusy('import')
          if (!res || res.ok === false) say(false, String((res && res.error) || t('importFailed')))
          else if (res.mode === 'desktop') {
            const saved = Number(res.saved || 0)
            const skipped = Number(res.skipped || 0)
            const failed = Number(res.failed || 0)
            if (saved > 0 && (skipped > 0 || failed > 0)) say(true, t('importedLocalPartial', { saved, skipped, failed }))
            else if (saved > 0) say(true, t('importedLocalAccounts', { saved }))
            else say(false, t('importedLocalNone', { skipped, failed }))
            if (saved > 0) refreshStatus()
          } else { say(true, t('importedAccount', { id: String(res.accountId || '').slice(0, 8) })); refreshStatus() }
        })
      }

      const switchAccount = (id) => {
        const key = 'switch:' + id
        if (!beginBusy(key)) return
        request('/account/active', t, 'POST', { id }).then((res) => { endBusy(key); if (res && res.ok === false) say(false, String(res.error || t('switchFailed'))); else { say(true, t('switched')); refreshStatus() } })
      }

      const removeAccount = (id) => {
        const key = 'remove:' + id
        if (!beginBusy(key)) return
        request('/accounts', t, 'DELETE', { id }).then((res) => { endBusy(key); setConfirmRemove(''); if (res && res.ok === false) say(false, String(res.error || t('removeFailed'))); else { say(true, t('removed')); refreshStatus() } })
      }

      const beginRename = (account) => {
        setConfirmRemove('')
        setRenamingId(String(account.id || ''))
        setRenameDraft(typeof account.nickname === 'string' ? account.nickname : '')
        setRenameError('')
      }
      const cancelRename = () => {
        setRenamingId('')
        setRenameDraft('')
        setRenameError('')
      }
      const saveRename = (account) => {
        const id = String(account.id || '')
        const key = 'rename:' + id
        const nickname = String(renameDraft || '').trim()
        if (Array.from(nickname).length > 32) {
          const message = t('nicknameTooLong')
          setRenameError(message); say(false, message)
          return
        }
        if (!beginBusy(key)) return
        request('/accounts/rename', t, 'POST', { id, nickname }).then((res) => {
          endBusy(key)
          if (!res || res.ok === false) {
            const message = String((res && res.error) || t('renameFailed'))
            setRenameError(message); say(false, message)
            return
          }
          cancelRename()
          say(true, nickname ? t('nicknameSaved') : t('nicknameCleared'))
          refreshStatus()
        })
      }

      const toggleAutoSwitch = (enabled) => {
        if (!beginBusy('pool')) return
        request('/pool/auto-switch', t, 'POST', { enabled }).then((res) => {
          endBusy('pool')
          if (res && res.ok === false) say(false, String(res.error || t('operationFailed')))
          else say(true, t('done'))
          refreshStatus()
        })
      }

      const run = (kind, action) => {
        if (!beginBusy(kind)) return
        say(true, t('processing'))
        action().then((res) => {
          endBusy(kind)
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
      const formatDuration = (ms) => {
        const totalMinutes = Math.max(1, Math.ceil(Math.max(0, Number(ms) || 0) / 60000))
        if (totalMinutes < 60) return t('durationMinutes', { minutes: totalMinutes })
        return t('durationHoursMinutes', { hours: Math.floor(totalMinutes / 60), minutes: totalMinutes % 60 })
      }
      const errorLine = (snap) => snap && snap.error
        ? h('div', { key: 'error', role: 'status', className: 'dbw-acc-reading-error' },
            h(AccountIcon, { name: 'warning', size: 13 }),
            h('span', null, t('readingFailed', { error: String(snap.error).slice(0, 160) })))
        : null
      const quotaWindowView = (window) => {
        const name = String(window.name || t('quotaWindowUnnamed'))
        const remaining = isNumber(window.remaining) ? t('quotaWindowRemaining', { value: formatAmount(window.remaining) }) : ''
        const meta = []
        if (isNumber(window.total)) meta.push(t('quotaWindowTotal', { value: formatAmount(window.total) }))
        if (isNumber(window.used)) meta.push(t('quotaWindowUsed', { value: formatAmount(window.used) }))
        if (isNumber(window.percent)) meta.push(t('quotaWindowPercent', { value: formatAmount(window.percent) }))
        const expiry = isNumber(window.endTime) && Number(window.endTime) > 0 ? formatReadingTime(Number(window.endTime)) : ''
        if (expiry) meta.push(t('quotaWindowExpires', { time: expiry }))
        if (!remaining && !meta.length) meta.push(t('quotaWindowNoValues'))
        return { name, remaining, meta }
      }
      const sourceLabel = (source) => source === 'web' ? t('accountSourceWeb') : source === 'desktop' ? t('accountSourceDesktop') : t('accountSourceUnknown')
      // Upstream names observed so far: windowType 3 = campaign gift, windowType 4 = monthly_quota.
      // Unknown windows keep their readable upstream name instead of being mislabelled as a plan balance.
      const quotaSourceInfo = (window) => {
        const raw = String(window && window.name || '').trim()
        const key = raw.toLowerCase()
        const type = String(window && window.windowType || '')
        if (type === '3' || /赠送|活动|gift|bonus|incentive/.test(key)) return { key: 'gift', label: t('quotaSourceGift') }
        if (type === '4' || /monthly|月度|包月|月额/.test(key)) return { key: 'monthly', label: t('quotaSourceMonthly') }
        if (/daily|每日|日额/.test(key)) return { key: 'daily', label: t('quotaSourceDaily') }
        return { key: 'other', label: raw && !/^[a-z0-9_-]+$/i.test(raw) ? raw : t('quotaSourceOther') }
      }
      const quotaWindowBurn = (window) => {
        const remainingValue = isNumber(window && window.remaining) ? Number(window.remaining) : null
        const totalValue = isNumber(window && window.total) && Number(window.total) > 0 ? Number(window.total) : null
        const percentValue = isNumber(window && window.percent) ? Number(window.percent) : null
        let ratio = null
        if (remainingValue !== null && totalValue !== null) ratio = Math.max(0, Math.min(1, remainingValue / totalValue))
        else if (percentValue !== null) ratio = Math.max(0, Math.min(1, 1 - percentValue / 100))
        const expiresAt = isNumber(window && window.endTime) && Number(window.endTime) > 0 ? Number(window.endTime) : null
        const now = Date.now()
        const healthy = ratio !== null && ratio >= 0.30 && expiresAt !== null && expiresAt - now > 24 * 60 * 60 * 1000
        return { ratio, percent: ratio === null ? null : Math.round(ratio * 100), expiresAt, tone: healthy ? 'ok' : 'error' }
      }
      // Some quota plans return only a used percentage. Derive a remaining balance for the card header
      // only when one window represents the whole visible quota, rather than inventing a total across windows.
      const quotaHeaderRemainingPercent = (windows) => {
        if (!Array.isArray(windows) || windows.length !== 1) return null
        const window = windows[0]
        if (!window || typeof window !== 'object' || !isNumber(window.percent)) return null
        const used = Number(window.percent)
        if (used < 0 || used > 100) return null
        return Math.round((1 - used / 100) * 100)
      }
      const codeOf = (a) => String(a.status && a.status.code || (a.disabled ? 'disabled' : a.cooldown ? 'cooling' : a.active ? 'active' : 'standby'))
      const cooldownReason = (kind) => kind === 'risk' ? t('cooldownRisk') : kind === 'rate-limit' ? t('cooldownRateLimit') : kind === 'challenge' ? t('cooldownChallenge') : t('cooldownGeneric')
      const issueOf = (a, code, login) => {
        if (code === 'cooling' && a.cooldown) {
          const ms = Number(a.cooldown.remainingMs) || Math.max(0, Number(a.cooldown.until || 0) - Date.now())
          return { tone: 'warn', text: t('cooldownHint', { reason: cooldownReason(a.cooldown.kind), time: formatDuration(ms) }) }
        }
        if (login && (login.state === 'rejected' || login.state === 'expired')) {
          if (login.reasonCode === 'cookie_removed') return { tone: 'error', text: t('loginExpiredByServer') }
          if (login.reasonCode === 'identity_changed') return { tone: 'error', text: t('loginIdentityChanged') }
          return { tone: 'error', text: login.state === 'expired' ? t('loginExpiredHint') : t('loginInvalidHint') }
        }
        return null
      }
      const renewalIssue = (login) => {
        const reason = login && login.reasonCode
        if (reason === 'browser_unavailable') return t('renewBrowserUnavailable')
        if (reason === 'browser_logged_out') return t('renewBrowserLoggedOut')
        if (reason === 'browser_account_mismatch') return t('renewBrowserMismatch')
        if (reason === 'rotation_conflict') return t('renewRotationConflict')
        return ''
      }
      const jobFailed = Boolean(authJob && !['idle', 'waiting', 'capturing', 'done'].includes(authJob.status))
      const jobLine = authJob && authJob.status !== 'idle'
        ? h('div', { role: jobFailed ? 'alert' : 'status', className: 'dbw-acc-job' + (jobFailed ? ' is-error' : '') }, authJob.status === 'waiting' ? t('jobWaiting') : authJob.status === 'capturing' ? t('jobCapturing') : authJob.status === 'done' ? t('jobDone') : (authJob.error || t('loginFailed')))
        : null
      const counts = { available: 0, attention: 0, cooling: 0, disabled: 0 }
      for (const a of pool) {
        const code = codeOf(a)
        if (code === 'disabled') counts.disabled += 1
        else if (code === 'cooling') counts.cooling += 1
        else if (code === 'login-invalid' || code === 'login-expired' || code === 'out-of-pool') counts.attention += 1
        else counts.available += 1
      }
      const autoSwitch = status.poolEnabled !== false
      const summaryItems = [
        { kind: 'available', count: counts.available, key: 'summaryAvailable' },
        { kind: 'attention', count: counts.attention, key: 'summaryAttention' },
        { kind: 'cooling', count: counts.cooling, key: 'summaryCooling' },
        { kind: 'disabled', count: counts.disabled, key: 'summaryDisabled' },
      ]
      return h('div', { className: 'dbw-acc-root' },
        h('style', { key: 'account-style' }, ACCOUNT_CSS),
        h('section', { className: 'dbw-acc-panel dbw-acc-login', 'aria-label': t('loginTitle') },
          h('div', { className: 'dbw-acc-panel-head' }, h('div', { className: 'dbw-acc-panel-title' }, t('loginTitle'))),
          h('p', { className: 'dbw-acc-panel-hint' }, t('loginHint')),
          h('div', { className: 'dbw-acc-login-actions' },
            h('button', { type: 'button', className: 'dbw-acc-btn-primary', disabled: isBusy('browser-login'), 'aria-busy': isBusy('browser-login') ? 'true' : undefined, onClick: startBrowserLogin }, isBusy('browser-login') ? t('browserLoginWaiting') : t('browserLogin')),
            isBusy('browser-login') ? h('button', { type: 'button', className: 'dbw-acc-btn-outline', onClick: cancelBrowserLogin }, t('cancelWaiting')) : null,
            h('button', { type: 'button', className: 'dbw-acc-btn-outline', disabled: isBusy('import'), 'aria-busy': isBusy('import') ? 'true' : undefined, onClick: importExisting }, isBusy('import') ? t('importing') : t('importExisting'))
          ),
          jobLine
        ),
        h('section', { className: 'dbw-acc-pool', 'aria-label': t('poolTitle') },
          h('div', { className: 'dbw-acc-pool-head' },
            h('div', { className: 'dbw-acc-pool-heading' },
              h('div', { className: 'dbw-acc-pool-title-row' },
                h('strong', { className: 'dbw-acc-pool-title' }, t('poolTitle')),
                h('span', { className: 'dbw-acc-pool-count' }, t('poolCount', { count: pool.length }))
              ),
              h('p', { className: 'dbw-acc-pool-hint' }, t('poolAutoSwitchHint'))
            ),
            pool.length ? h('div', { className: 'dbw-acc-pool-controls' },
              h('div', { className: 'dbw-acc-summary', role: 'group', 'aria-label': t('poolSummary', counts) },
                summaryItems.map((item) => h('span', {
                  key: item.kind, className: 'dbw-acc-count', 'data-kind': item.kind, 'data-zero': item.count === 0 ? 'true' : undefined,
                },
                  h('span', { className: 'dbw-acc-count-dot', 'aria-hidden': 'true' }),
                  h('span', null, t(item.key, { count: item.count }))
                ))
              ),
              h('button', {
                type: 'button', role: 'switch', className: 'dbw-acc-switch-control', 'aria-checked': autoSwitch ? 'true' : 'false',
                disabled: isBusy('pool'), 'aria-busy': isBusy('pool') ? 'true' : undefined, onClick: () => toggleAutoSwitch(!autoSwitch),
              },
                h('span', { className: 'dbw-acc-switch', 'aria-hidden': 'true' }),
                h('span', null, t('poolAutoSwitch') + ' · ' + t(autoSwitch ? 'poolAutoSwitchOn' : 'poolAutoSwitchOff'))
              )
            ) : null
          ),
          pool.length === 0
            ? h('div', { className: 'dbw-acc-empty' }, t('poolEmpty'))
            : h('div', { className: 'dbw-acc-grid' }, pool.map((a, i) => {
                const rowReadings = a.readings || {}
                const quotaSnap = rowReadings.quota || null
                const pointsSnap = rowReadings.points || null
                const fullId = String(a.id || '')
                const code = codeOf(a)
                const login = a.login || null
                const issue = issueOf(a, code, login)
                const quotaBusyKey = 'quota:' + fullId
                const switchBusyKey = 'switch:' + fullId
                const removeBusyKey = 'remove:' + fullId
                const renameBusyKey = 'rename:' + fullId
                const quota = quotaSnap && quotaSnap.value && typeof quotaSnap.value === 'object' ? quotaSnap.value : null
                const windows = quota && Array.isArray(quota.windows) ? quota.windows : []
                let remaining = quota && isNumber(quota.remainingAmount) ? Number(quota.remainingAmount) : null
                if (remaining === null && windows.length > 0 && windows.every((window) => isNumber(window.remaining))) {
                  remaining = windows.reduce((sum, window) => sum + Number(window.remaining), 0)
                }
                const remainingPercent = quota && remaining === null ? quotaHeaderRemainingPercent(windows) : null
                const quotaValue = quota ? (remaining !== null ? formatAmount(remaining) : remainingPercent !== null ? formatAmount(remainingPercent) + '%' : t('missingShort')) : (quotaSnap && quotaSnap.error ? t('readingUnavailable') : t('notFetchedShort'))
                const quotaMuted = !quota || (remaining === null && remainingPercent === null)
                const quotaReadAt = quotaSnap && quotaSnap.at ? t('readingUpdatedAt', { time: formatReadingTime(quotaSnap.at) }) : ''

                // Points UI is intentionally dormant: upstream exposes record counts only, not balances/expiry/usage/check-in.
                let points = null
                let pointCount = null
                let connectorCount = null
                let pointsValue = ''
                let pointsMuted = true
                let pointsReadAt = ''
                if (SHOW_POINTS) {
                  points = pointsSnap && pointsSnap.value && typeof pointsSnap.value === 'object' ? pointsSnap.value : null
                  if (points && points.available !== false) {
                    const hasCount = (name) => Object.prototype.hasOwnProperty.call(points, name)
                    pointCount = hasCount('pointsCount') ? (isNumber(points.pointsCount) ? Number(points.pointsCount) : null) : (Array.isArray(points.points) ? points.points.length : null)
                    connectorCount = hasCount('connectorsCount') ? (isNumber(points.connectorsCount) ? Number(points.connectorsCount) : null) : (Array.isArray(points.connectors) ? points.connectors.length : null)
                  }
                  pointsValue = points
                    ? (pointCount === null && connectorCount === null ? t('missingShort') : t('metricPointsShort', {
                        points: pointCount === null ? t('missingShort') : formatAmount(pointCount),
                        connectors: connectorCount === null ? t('missingShort') : formatAmount(connectorCount),
                      }))
                    : (pointsSnap && pointsSnap.error ? t('readingUnavailable') : t('notFetchedShort'))
                  pointsMuted = !points || (pointCount === null && connectorCount === null)
                  pointsReadAt = pointsSnap && pointsSnap.at ? t('readingUpdatedAt', { time: formatReadingTime(pointsSnap.at) }) : ''
                }

                const detailBlocks = []
                if (quota) {
                  const block = [h('div', { key: 'quota-title', className: 'dbw-acc-detail-title' }, t('detailsQuotaTitle', { count: windows.length }))]
                  if (windows.length) {
                    block.push(h('div', { key: 'quota-windows', className: 'dbw-acc-detail-list' }, windows.map((window, index) => {
                      const view = quotaWindowView(window)
                      return h('div', { key: 'window-' + index, className: 'dbw-acc-window' },
                        h('div', { className: 'dbw-acc-window-head' },
                          h('span', { className: 'dbw-acc-window-name' }, view.name),
                          view.remaining ? h('span', { className: 'dbw-acc-window-remaining' }, view.remaining) : null
                        ),
                        view.meta.length ? h('div', { className: 'dbw-acc-window-meta' }, view.meta.map((part, partIndex) => h('span', { key: partIndex }, part))) : null
                      )
                    })))
                  }
                  detailBlocks.push(h('div', { key: 'quota-details', className: 'dbw-acc-detail-section' }, block))
                }
                if (SHOW_POINTS && points) {
                  const parts = []
                  if (points.available === false) parts.push(t('pointsUpstreamMissing'))
                  else {
                    parts.push(pointCount === null ? t('pointsRecordsMissing') : t('pointsRecordsOnly', { value: formatAmount(pointCount) }))
                    parts.push(connectorCount === null ? t('skillsConnectorsMissing') : t('skillsConnectorsOnly', { value: formatAmount(connectorCount) }))
                  }
                  detailBlocks.push(h('div', { key: 'points-details', className: 'dbw-acc-detail-section' },
                    h('div', { className: 'dbw-acc-detail-title' }, t('detailsPointsTitle')),
                    h('div', { className: 'dbw-acc-detail-pairs' }, parts.map((part, index) => h('span', { key: index, className: 'dbw-acc-detail-line' }, part)))
                  ))
                }
                if (login) {
                  const loginLines = [t(login.proactive ? 'loginProactive' : 'loginRotationOnly')]
                  loginLines.push(isNumber(login.expiresAt) && Number(login.expiresAt) > 0 ? t('loginExpiresAt', { time: formatReadingTime(Number(login.expiresAt)) }) : t('loginExpiryUnknown'))
                  if (login.lastVerifiedAt) loginLines.push(t('loginLastVerified', { time: formatReadingTime(login.lastVerifiedAt) }))
                  if (login.lastRenewedAt) loginLines.push(t('loginLastRenewed', { time: formatReadingTime(login.lastRenewedAt) }))
                  const renewalNote = renewalIssue(login)
                  detailBlocks.push(h('div', { key: 'login-details', className: 'dbw-acc-detail-section' },
                    h('div', { className: 'dbw-acc-detail-title' }, t('loginDetailsTitle')),
                    h('div', { className: 'dbw-acc-detail-list' }, loginLines.map((line, index) => h('div', { key: 'login-' + index, className: 'dbw-acc-detail-line' }, line))),
                    renewalNote ? h('div', { key: 'login-renewal-issue', className: 'dbw-acc-renewal-note', role: 'status' }, h(AccountIcon, { name: 'warning', size: 14 }), h('span', null, t('loginRenewalIssue', { reason: renewalNote }))) : null
                  ))
                }

                const quotaBusy = isBusy(quotaBusyKey)
                const switchBusy = isBusy(switchBusyKey)
                const removeBusy = isBusy(removeBusyKey)
                const renameBusy = isBusy(renameBusyKey)
                const removeArmed = confirmRemove === a.id
                const nickname = typeof a.nickname === 'string' ? a.nickname.trim() : ''
                const sourceName = sourceLabel(a.source)
                const iconName = a.source === 'web' ? 'web' : a.source === 'desktop' ? 'desktop' : 'user'
                const titleText = (nickname || sourceName) + ' · ' + fullId
                const renaming = renamingId === a.id
                const renameErrorId = 'dbw-acc-rename-error-' + fullId
                const hasLoginExpiry = Boolean(login && isNumber(login.expiresAt) && Number(login.expiresAt) > 0)
                const loginExpiryText = hasLoginExpiry ? t('loginExpiresLabel', { time: formatReadingTime(Number(login.expiresAt)) }) : t('loginExpiresUnknownLabel')
                const switchable = !a.active && a.eligible === true
                const avatarLabel = a.active
                  ? t('currentAccount') + ' · ' + sourceName
                  : (switchable ? t('switchToActive') : t('switchUnavailable')) + ' · ' + sourceName
                const avatarTitle = switchable ? avatarLabel + ' · ' + fullId : avatarLabel
                detailBlocks.push(h('div', { key: 'remove-details', className: 'dbw-acc-danger-zone', role: 'group', 'aria-label': t('detailsRemoveTitle') },
                  h('div', { className: 'dbw-acc-detail-title' }, t('detailsRemoveTitle')),
                  h('p', { className: 'dbw-acc-danger-hint' }, t('removeHint')),
                  h('button', {
                    type: 'button', className: 'dbw-acc-btn dbw-acc-btn-danger' + (removeArmed ? ' is-armed' : ''), disabled: removeBusy,
                    'aria-busy': removeBusy ? 'true' : undefined,
                    'aria-label': (removeArmed ? t('confirmRemove') : t('remove')) + ' · ' + fullId,
                    onClick: () => removeArmed ? removeAccount(a.id) : setConfirmRemove(a.id),
                  }, h(AccountIcon, { name: 'trash', size: 14 }), h('span', null, removeArmed ? t('confirmRemove') : t('remove')))
                ))

                return h('article', { key: a.id || i, className: 'dbw-acc-card', 'data-status': code, 'data-default': a.active ? 'true' : 'false', 'aria-label': titleText },
                  h('header', { className: 'dbw-acc-head' },
                    h('div', { className: 'dbw-acc-ident' },
                      h('button', {
                        type: 'button', className: 'dbw-acc-avatar',
                        'data-source': a.source === 'desktop' ? 'desktop' : a.source === 'web' ? 'web' : 'unknown',
                        'data-active': a.active ? 'true' : 'false',
                        'aria-label': avatarTitle, title: avatarTitle,
                        'aria-current': a.active ? 'true' : undefined,
                        'aria-busy': switchBusy ? 'true' : undefined,
                        disabled: a.active || !switchable || switchBusy,
                        onClick: () => { if (switchable) switchAccount(a.id) },
                      }, h(AccountIcon, { name: iconName, size: 18 })),
                      h('div', { className: 'dbw-acc-ident-text' },
                        renaming ? h('form', {
                          className: 'dbw-acc-rename',
                          onSubmit: (event) => { if (event && event.preventDefault) event.preventDefault(); saveRename(a) },
                        },
                          h('div', { className: 'dbw-acc-rename-row' },
                            h('input', {
                              className: 'dbw-acc-rename-input', type: 'text', value: renameDraft, maxLength: 32,
                              autoFocus: true,
                              placeholder: t('nicknamePlaceholder'), 'aria-label': t('nicknameInputLabel'),
                              'aria-invalid': renameError ? 'true' : undefined, 'aria-describedby': renameError ? renameErrorId : undefined,
                              disabled: renameBusy,
                              onChange: (event) => setRenameDraft(event && event.target ? String(event.target.value || '') : ''),
                              onKeyDown: (event) => { if (event && event.key === 'Escape') { if (event.preventDefault) event.preventDefault(); cancelRename() } },
                            }),
                            h('button', { type: 'submit', className: 'dbw-acc-btn dbw-acc-btn-accent', disabled: renameBusy, 'aria-busy': renameBusy ? 'true' : undefined }, t('nicknameSave')),
                            h('button', { type: 'button', className: 'dbw-acc-btn', disabled: renameBusy, onClick: cancelRename }, t('nicknameCancel'))
                          ),
                          renameError ? h('div', { id: renameErrorId, className: 'dbw-acc-rename-error', role: 'alert' }, renameError) : null
                        ) : h('button', {
                          type: 'button', className: 'dbw-acc-nickname' + (nickname ? '' : ' is-empty'),
                          title: t(nickname ? 'nicknameEdit' : 'nicknameSet') + ' · ' + fullId,
                          'aria-label': t(nickname ? 'nicknameEdit' : 'nicknameSet') + ' · ' + fullId,
                          onClick: () => beginRename(a),
                        },
                          h('span', { className: 'dbw-acc-nickname-text' }, nickname || t('nicknameSet')),
                          h(AccountIcon, { name: 'edit', size: 12 })
                        ),
                        h('span', { className: 'dbw-acc-real-id', title: fullId }, fullId)
                      )
                    ),
                    h('div', { className: 'dbw-acc-head-quota' + (quotaMuted ? ' is-empty' : ''), 'data-metric': 'quota', role: 'group', 'aria-label': t('metricQuotaTotal') },
                      h('div', { className: 'dbw-acc-quota-value' }, quotaValue),
                      quotaReadAt ? h('div', { className: 'dbw-acc-metric-time' }, quotaReadAt) : null
                    )
                  ),
                  errorLine(quotaSnap),
                  issue ? h('div', { role: 'status', className: 'dbw-acc-issue', 'data-tone': issue.tone }, h(AccountIcon, { name: 'warning', size: 14 }), h('span', null, issue.text)) : null,
                  windows.length ? h('div', { className: 'dbw-acc-quota', role: 'group', 'aria-label': fullId + ' · ' + t('quotaTitle') },
                    h('div', { className: 'dbw-acc-quota-windows' }, windows.map((window, index) => {
                      const source = quotaSourceInfo(window)
                      const burn = quotaWindowBurn(window)
                      const hasSourceRemaining = isNumber(window.remaining)
                      const expiresText = burn.expiresAt !== null ? t('quotaWindowExpires', { time: formatReadingTime(burn.expiresAt) }) : t('loginExpiryUnknown')
                      const usedText = isNumber(window.percent) ? t('quotaUsedPercent', { value: formatAmount(window.percent) }) : ''
                      const ariaText = burn.percent === null ? t('quotaBalanceUnknown') : String(burn.percent) + '%'
                      return h('div', { key: 'quota-source-' + index, className: 'dbw-acc-quota-source', 'data-source': source.key, 'data-tone': burn.tone },
                        h('div', { className: 'dbw-acc-quota-source-head' },
                          h('span', { className: 'dbw-acc-quota-source-name' }, source.label),
                          h('span', { className: 'dbw-acc-quota-source-remaining' + (hasSourceRemaining ? '' : ' is-missing') }, hasSourceRemaining ? formatAmount(window.remaining) : t('missingShort'))
                        ),
                        h('div', {
                          className: 'dbw-acc-burn', role: 'progressbar', 'aria-label': t('quotaBurnAria', { source: source.label }),
                          'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': burn.percent === null ? undefined : burn.percent, 'aria-valuetext': ariaText,
                        }, h('span', { className: 'dbw-acc-burn-fill', style: { width: (burn.ratio === null ? 0 : burn.percent) + '%' } })),
                        h('div', { className: 'dbw-acc-burn-meta' },
                          h('span', { className: 'dbw-acc-burn-expiry' }, expiresText),
                          usedText ? h('span', { className: 'dbw-acc-burn-percent' }, usedText) : null
                        )
                      )
                    }))
                  ) : null,
                  h('div', { className: 'dbw-acc-foot' },
                    h('div', { className: 'dbw-acc-login-expiry' + (hasLoginExpiry ? '' : ' is-unknown'), title: loginExpiryText },
                      h(AccountIcon, { name: 'clock', size: 14 }),
                      h('span', null, loginExpiryText)
                    ),
                    h('div', { className: 'dbw-acc-actions' },
                      h('button', {
                        type: 'button', className: 'dbw-acc-btn dbw-acc-btn-refresh', disabled: quotaBusy, 'aria-busy': quotaBusy ? 'true' : undefined,
                        'aria-label': t('refreshQuota') + ' · ' + fullId, onClick: () => run(quotaBusyKey, () => request('/readings/quota', t, 'POST', { force: true, accountId: a.id })),
                      }, h(AccountIcon, { name: 'refresh', size: 14, className: quotaBusy ? 'dbw-acc-spin' : undefined }), h('span', null, quotaBusy ? t('refreshing') : t('refreshQuota')))
                    )
                  ),
                  detailBlocks.length ? h('details', { className: 'dbw-acc-details' },
                    h('summary', null,
                      h('span', null, t('detailsMore')),
                      h(AccountIcon, { name: 'chevron', size: 15, className: 'dbw-acc-chevron' })
                    ),
                    h('div', { className: 'dbw-acc-detail-body' }, detailBlocks)
                  ) : null
                )
              }))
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

    function ModelsTab({ t, refreshModelCatalog, onNote }) {
      const [data, setData] = React.useState(null)
      const [busy, setBusy] = React.useState('')
      const [pending, setPending] = React.useState({})
      const [loadError, setLoadError] = React.useState('')
      const say = onNote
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
          loadError ? h('button', { type: 'button', style: styles.btn, onClick: loadModels }, t('refreshMenu')) : h('span', { style: styles.muted }, t('loading'))
        )
      }
      const models = Array.isArray(data.catalog) ? data.catalog : []
      const visibleCount = models.filter((m) => profileOf(m).visible).length
      return h('div', { style: styles.panel },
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
          const hiddenTitle = !current.visible ? t('hiddenModelOptionsHint') : undefined
          const optionTitle = (hint) => hiddenTitle ? hint + ' · ' + hiddenTitle : hint
          const optionLabelStyle = optionsDisabled ? { ...styles.checkRow, ...styles.optionsDisabled } : styles.checkRow
          const metadata = [t('modelKeyLabel', { key: model.key })]
          if (model.rateText) metadata.push(String(model.rateText))
          if (model.window > 0) metadata.push(t('modelWindow', { window: model.window }))
          return h('div', { key: model.key, 'data-model-key': model.key, style: styles.modelRow, 'aria-busy': rowPending ? 'true' : undefined },
            h('div', { style: styles.modelLine },
              h('label', { style: styles.modelVisibility, title: lastVisible ? t('lastVisibleHint') : t('showInPicker') },
                h('input', {
                  type: 'checkbox', 'aria-label': t('showInPicker'), style: styles.checkbox,
                  checked: current.visible, disabled: rowBusy || lastVisible,
                  onChange: (ev) => savePreference(model, current, { visible: ev.target.checked }),
                })
              ),
              h('strong', { style: styles.modelName, title: metadata.join(' · ') }, model.name),
              h('label', { style: optionLabelStyle, title: optionTitle(t('imageDeclarationShort')) },
                h('input', {
                  type: 'checkbox', style: styles.checkbox, checked: current.supportsImages, disabled: optionsDisabled,
                  onChange: (ev) => savePreference(model, current, { supportsImages: ev.target.checked }),
                }),
                h('span', null, t('supportsImages'))
              ),
              h('label', { style: optionLabelStyle, title: optionTitle(t('deepThinkHint')) },
                h('input', {
                  type: 'checkbox', style: styles.checkbox, checked: current.deepThink === true, disabled: optionsDisabled,
                  onChange: (ev) => savePreference(model, current, { deepThink: ev.target.checked }),
                }),
                h('span', null, t('deepThink'))
              )
            ),
            h('div', {
              role: 'group', 'aria-label': model.name, 'aria-disabled': optionsDisabled ? 'true' : undefined, title: hiddenTitle,
              style: optionsDisabled ? { ...styles.optionsRow, ...styles.optionsDisabled } : styles.optionsRow,
            },
              h('div', { role: 'group', 'aria-label': t('allowedEfforts'), style: styles.effortGroup },
                h('span', { style: styles.optionLabel }, t('allowedEfforts')),
                (model.levels || []).map((level) => {
                  const checked = current.efforts.includes(level)
                  const lastEffort = checked && current.efforts.length <= 1
                  return h('label', { key: level, style: styles.checkRow, title: lastEffort ? t('lastEffortHint') : '' },
                    h('input', { type: 'checkbox', style: styles.checkbox, checked, disabled: optionsDisabled || lastEffort, onChange: (ev) => toggleEffort(model, current, level, ev.target.checked) }),
                    h('span', null, effortLabel(t, level))
                  )
                })
              ),
              h('label', { style: styles.defaultControl },
                h('span', { style: styles.optionLabel }, t('defaultEffort')),
                h('select', { style: styles.select, disabled: optionsDisabled, value: current.defaultEffort, onChange: (ev) => savePreference(model, current, { defaultEffort: ev.target.value }) },
                  current.efforts.map((level) => h('option', { key: level, value: level }, effortLabel(t, level)))
                )
              )
            )
          )
        })
      )
    }

    function RuntimeConfigForm({ t, config, disabled, saving, say, onSave }) {
      const readDraft = (source) => {
        const draft = {}
        for (const field of RUNTIME_CONFIG_FIELDS) {
          const value = source ? source[field.key] : undefined
          draft[field.key] = value === undefined || value === null ? '' : String(value)
        }
        return draft
      }
      const [draft, setDraft] = React.useState(() => readDraft(config))
      const [errors, setErrors] = React.useState({})
      const dirtyRef = React.useRef(false)

      React.useEffect(() => {
        if (!dirtyRef.current) setDraft(readDraft(config))
      }, [config?.maxConcurrent, config?.minIntervalMs, config?.jitterMs, config?.idleTimeoutSeconds, config?.requestTimeoutSeconds])

      const update = (key, value) => {
        dirtyRef.current = true
        setDraft((prev) => ({ ...prev, [key]: value }))
        if (errors[key]) {
          const next = { ...errors }
          delete next[key]
          setErrors(next)
        }
      }

      const submit = (ev) => {
        if (ev?.preventDefault) ev.preventDefault()
        if (disabled) return
        const values = {}
        const nextErrors = {}
        let firstError = ''
        for (const field of RUNTIME_CONFIG_FIELDS) {
          const raw = String(draft[field.key] ?? '').trim()
          const value = Number(raw)
          const label = t(field.labelKey)
          let message = ''
          if (raw === '' || !Number.isFinite(value) || !Number.isInteger(value)) {
            message = t('runtimeInteger', { field: label })
          } else if (value < field.min || value > field.max) {
            message = t('runtimeRange', { field: label, min: field.min, max: field.max })
          }
          if (message) {
            nextErrors[field.key] = message
            if (!firstError) firstError = message
          } else {
            values[field.key] = value
          }
        }
        setErrors(nextErrors)
        if (firstError) {
          say(false, firstError)
          return
        }
        Promise.resolve(onSave(values)).then((result) => {
          if (!result || !result.ok) return
          dirtyRef.current = false
          setDraft(readDraft(result.config || values))
        })
      }

      return h('details', { style: styles.card, 'data-runtime-form': 'true' },
        h('summary', { style: styles.runtimeSummary }, t('runtimeTitle')),
        h('p', { style: { ...styles.muted, margin: 0 } }, t('runtimeHint')),
        h('div', { role: 'note', style: styles.warning }, '⚠ ' + t('runtimeRiskHint')),
        h('form', { onSubmit: submit, noValidate: true, style: { display: 'flex', flexDirection: 'column', gap: 10 } },
          h('div', { style: styles.runtimeGrid },
            RUNTIME_CONFIG_FIELDS.map((field) => {
              const error = errors[field.key]
              return h('label', { key: field.key, style: styles.runtimeField },
                h('span', { style: styles.runtimeFieldHead },
                  h('span', { style: styles.runtimeFieldLabel }, t(field.labelKey)),
                  field.unitKey ? h('span', { style: styles.muted }, t(field.unitKey)) : null
                ),
                h('input', {
                  type: 'number', 'data-runtime-key': field.key, 'aria-label': t(field.labelKey),
                  'aria-invalid': error ? 'true' : undefined, min: field.min, max: field.max, step: 1,
                  value: draft[field.key] ?? '', disabled, style: error ? { ...styles.runtimeInput, ...styles.runtimeInputInvalid } : styles.runtimeInput,
                  onChange: (ev) => update(field.key, ev.target.value),
                }),
                h('span', { style: styles.muted }, t(field.hintKey)),
                error ? h('span', { role: 'alert', style: styles.runtimeError }, error) : null
              )
            })
          ),
          h('div', { style: styles.row },
            h('button', { type: 'submit', style: styles.btnPrimary, disabled }, saving ? t('runtimeSaving') : t('runtimeSave'))
          )
        )
      )
    }

    function CapabilitiesTab({ t, onNote }) {
      const [status, setStatus] = React.useState(null)
      const [version, setVersion] = React.useState(null)
      const [busy, setBusy] = React.useState('')
      const say = onNote
      const refresh = React.useCallback(() => {
        request('/status', t).then(setStatus)
      }, [])
      React.useEffect(() => {
        refresh()
        request('/version', t).then((res) => { if (res && res.ok !== false) setVersion(res) })
      }, [refresh])

      const toggle = (key, checked, patch) => {
        setBusy(key)
        request('/settings', t, 'POST', patch || { [key]: checked }).then((res) => {
          setBusy('')
          if (res && res.ok === false) say(false, String(res.error || t('operationFailed')))
          else { say(true, t('done')); refresh() }
        })
      }
      if (!status) return h('div', { style: styles.panel }, t('loading'))
      const cfg = status.config || {}
      const saveRuntime = (values) => {
        if (busy !== '') return Promise.resolve({ ok: false })
        setBusy('runtime')
        say(true, t('runtimeSaving'))
        return request('/settings', t, 'POST', values).then((res) => {
          setBusy('')
          if (!res || res.ok === false) {
            const error = String((res && res.error) || t('operationFailed'))
            say(false, error)
            return { ok: false, error }
          }
          const saved = res.config && typeof res.config === 'object' && !Array.isArray(res.config) ? res.config : values
          const effective = { ...cfg, ...saved }
          setStatus((prev) => prev ? { ...prev, config: { ...(prev.config || {}), ...effective } } : prev)
          say(true, t('runtimeSaved'))
          refresh()
          return { ok: true, config: effective }
        })
      }
      const definitions = [
        {
          key: 'autoSwitchOnRisk', title: 'capabilityRiskSwitch', hint: 'capabilityRiskSwitchHint', checked: cfg.autoSwitchOnRisk === true,
          children: [{ key: 'preferRelay', title: 'capabilityRelay', hint: 'capabilityRelayHint', checked: cfg.preferRelay === true }],
        },
        { key: 'taskModeFallback', title: 'capabilityTaskFallback', hint: 'capabilityTaskFallbackHint', checked: cfg.taskModeFallback === true },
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
        definitions.map((def) => {
          const children = Array.isArray(def.children) ? def.children : []
          const childLocked = busy !== '' || !def.checked
          return h('div', { key: def.key, style: styles.card, role: children.length ? 'group' : undefined, 'aria-label': children.length ? t(def.title) : undefined },
            h('label', { style: styles.checkRow },
              h('input', {
                type: 'checkbox', checked: def.checked, disabled: busy !== '', 'aria-controls': children.length ? children.map((child) => 'dbw-cap-' + child.key).join(' ') : undefined,
                onChange: (ev) => {
                  const checked = ev.target.checked
                  if (children.length && !checked) toggle(def.key, checked, { [def.key]: false, ...Object.fromEntries(children.map((child) => [child.key, false])) })
                  else toggle(def.key, checked)
                },
              }),
              h('strong', null, t(def.title))
            ),
            h('div', { style: styles.muted }, t(def.hint)),
            children.length ? h('div', { style: { ...styles.capChild, ...(childLocked ? styles.optionsDisabled : {}) } },
              children.map((child) => h('div', { key: child.key, id: 'dbw-cap-' + child.key, 'data-capability-child': child.key, style: { display: 'flex', flexDirection: 'column', gap: 4 } },
                h('label', { style: { ...styles.checkRow, ...(childLocked ? { cursor: 'default' } : {}) } },
                  h('input', { type: 'checkbox', checked: child.checked && def.checked, disabled: childLocked, onChange: (ev) => { if (!childLocked) toggle(child.key, ev.target.checked) } }),
                  h('span', { style: { fontWeight: 600 } }, t(child.title))
                ),
                h('div', { style: styles.muted }, t(child.hint))
              ))
            ) : null
          )
        }),
        h(RuntimeConfigForm, { t, config: cfg, disabled: busy !== '', saving: busy === 'runtime', say, onSave: saveRuntime }),
        h('div', { style: styles.card },
          h('strong', null, t('capabilitiesImplemented')),
          h('ul', { style: { margin: 0, paddingLeft: 18 } },
            capKeys.map((id) => h('li', { key: id }, capLabelKeys[id] ? t(capLabelKeys[id]) : id))
          )
        ),
        h('div', { role: 'note', style: styles.warning }, '⚠ ' + t('capabilitiesImageNote'))
      )
    }

    function DiagnosticsTab({ t, onNote }) {
      const [data, setData] = React.useState(null)
      const [busy, setBusy] = React.useState('')
      const say = onNote
      const load = React.useCallback(() => {
        request('/diagnostics', t).then((res) => {
          if (!res || res.ok === false) { say(false, String((res && res.error) || t('operationFailed'))); return }
          setData(res)
        })
      }, [])
      React.useEffect(() => { load() }, [load])

      const refresh = () => {
        setBusy('refresh'); onNote(null)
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

      if (!data) return h('div', { style: styles.panel }, h('button', { type: 'button', style: styles.btn, disabled: busy !== '', onClick: refresh }, t('diagRefresh')))
      const cfg = data.config || {}
      const channel = data.channel || {}
      const relay = data.relay || {}
      const circuit = data.circuit || {}
      const identity = data.identity || {}
      const lastTurn = data.lastTurn
      const traffic = Array.isArray(data.traffic) ? data.traffic : []
      return h('div', { style: styles.panel },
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
          h('strong', null, t('diagTrafficTitle')),
          traffic.length
            ? traffic.map((row) => h('div', { key: String(row.account || '') + ':' + String(row.transport || ''), style: styles.muted }, t('diagTrafficLine', {
                account: String(row.account || '-').slice(0, 8), transport: row.transport || '-', attempts: row.attempts ?? 0,
                successes: row.successes ?? 0, successRate: row.successRate ?? 0, risks: row.risks ?? 0, riskRate: row.riskRate ?? 0,
                otherFailures: row.otherFailures ?? 0,
              })))
            : h('div', { style: styles.muted }, t('diagTrafficEmpty'))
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

    function SdkTab({ t, onNote }) {
      const [version, setVersion] = React.useState(null)
      const [error, setError] = React.useState('')
      React.useEffect(() => {
        request('/version', t).then((res) => {
          if (!res || res.ok === false) {
            const message = String((res && res.error) || t('operationFailed'))
            setError(message)
            onNote(false, message)
            return
          }
          setVersion(res)
        })
      }, [])
      if (!version) return h('div', { style: styles.panel }, error ? null : t('loading'))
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
      const [feedback, setFeedback] = React.useState(null)
      const safeTab = TAB_IDS.includes(activeTab) ? activeTab : 'account'
      const activeTabRef = React.useRef(safeTab)
      activeTabRef.current = safeTab
      const selectTab = (next) => {
        if (next === safeTab) return
        activeTabRef.current = next
        setActiveTab(next)
        setFeedback(null)
      }
      const onNote = (ok, msg) => {
        if (activeTabRef.current !== safeTab) return
        setFeedback(ok == null ? null : { ok, msg })
      }
      const onTabKeyDown = (ev, index) => {
        let next
        if (ev.key === 'ArrowRight') next = (index + 1) % TAB_IDS.length
        else if (ev.key === 'ArrowLeft') next = (index - 1 + TAB_IDS.length) % TAB_IDS.length
        else if (ev.key === 'Home') next = 0
        else if (ev.key === 'End') next = TAB_IDS.length - 1
        if (next === undefined) return
        ev.preventDefault()
        selectTab(TAB_IDS[next])
        const siblings = ev.currentTarget && ev.currentTarget.parentElement ? ev.currentTarget.parentElement.children : null
        if (siblings && siblings[next] && typeof siblings[next].focus === 'function') siblings[next].focus()
      }
      const ActivePanel = TAB_COMPONENTS[safeTab]
      const feedbackFailed = Boolean(feedback && !feedback.ok)
      const feedbackMessage = feedback ? h('div', {
        style: { ...styles.feedback, ...(feedbackFailed ? styles.feedbackErr : styles.feedbackOk) },
      }, h(AccountIcon, { name: feedbackFailed ? 'warning' : 'check', size: 14, style: { flex: 'none', marginTop: 2 } }), h('span', null, feedback.msg)) : null
      return h('div', { style: styles.wrap },
        h('div', { style: styles.settingsHeader },
          h('strong', { style: styles.title }, t('title')),
          h('div', {
            role: feedbackFailed ? 'alert' : 'status', 'aria-live': feedbackFailed ? 'assertive' : 'polite', 'aria-atomic': 'true',
            'data-feedback': feedback ? (feedbackFailed ? 'error' : 'success') : 'empty', style: styles.feedbackSlot,
          }, feedbackMessage)
        ),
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
            onClick: () => selectTab(id),
            onKeyDown: (ev) => onTabKeyDown(ev, index),
          }, t(TAB_LABEL_KEYS[id])))
        ),
        h('div', { role: 'tabpanel', id: 'dw-tabpanel-' + safeTab, 'aria-labelledby': 'dw-tab-' + safeTab, style: styles.panel },
          h(ActivePanel, { t, refreshModelCatalog, onNote })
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
