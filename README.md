# dsh-connect-doubaowork

把本机登录的豆包工作模型接入 [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness)。

本插件吸收了三类开源实践的核心优点，目标是**极低概率触发风控**且**响应快**：

- **同源身份绑定（吸收 `dsh-connect-doubao`）**：Cookie、`User-Agent`、`Referer`、`sec-ch-ua` 与 `query` 必须来自同一来源，禁止混用 web/desktop 身份；不硬编码全局共享的 `device_id / tea_uuid / web_id / fp`。
- **设备隔离与工程纪律（吸收 `dsh-connect-workbuddy`）**：按账号 `sha256(namespace + localSalt + purpose + uid)` 稳定派生设备标识；严格区分本地熔断 (`local: true`) 与服务端拒绝；默认单账号严格串行 (`maxConcurrent = 1`)。
- **轻量协议与速度优化（改良 `dsh-connect-dbwork`）**：
  - 仅依赖宿主提供的 `@deepseek-ai/schemastery`（纯 Node ESM，无其他运行时第三方依赖）；
  - **真增量续接**：`sessionId` 优先，续接轮同时跳过重复的 `system` 与 `toolContract`；
  - **独立空闲超时**：`idleTimeoutMs`（默认 45s）与总 `timeoutMs`（默认 120s）分离；
  - **断流可重试**：将 Node `fetch`/undici 的 `terminated`、`ECONNRESET`、`UND_ERR_*` 归类为 `TRANSPORT`（而非不可重试的 `upstream_error`）；
  - **推理可控**：默认 `medium` 档位、`deepThink` 默认关闭，避免默认拉满最高档；
  - **双轨传输**：默认直连快轨（低延迟），命中 `710022004` 时不原地重试、本地持久化熔断，并支持无缝回退到浏览器 CDP 中继稳轨。

## 当前状态（v0.1.0 最小闭环）

- 已完成真实浏览器 CDP 中继实现（`lib/relay.mjs`，基于 `Fetch.takeResponseBodyAsStream` + `IO.read` 流式读取 SSE），直连命中 `710022004` 时可自动回退；
- 已完成 DSH 宿主接入：`apply()` 注册 `doubaowork` provider、`webServer` 诊断/控制路由（`/status`、`/account`、`/diagnostics`、`/circuit/resume`）；
- 已补齐适配器契约方法（`providerInfo`、`listModels`、`resolveModel`、`prepareCall`、`conversationStats` 等）；
- 已支持多账号池与按账号独立设备指纹隔离（`lib/pool.mjs` + `accounts`/`pool`/`active` 路由），账号级失败（登录失效/风控/限流）自动冷却并切换下一健康账号；
- 已实现只读额度/点数/模型目录刷新与 TTL 缓存（`lib/readings.mjs` + `/readings/*` 路由），以及自包含设置面板 `/panel`；
- 已通过本地端到端冒烟测试（直连流式 + 真增量续接省略 toolContract + 710022004 多账号自动故障切换）；
- 已在 `conversation.composer.dock` 注册只读积分胶囊（展示点数与连接器总数，60 秒轮询，复用 `/readings/points` 的 TTL 缓存，缓存为空时按需惰性加载）；
- 暂不包含每日签到（当前豆包 web 前端未暴露可验证的签到接口，避免猜测上游端点触发风控）；
- 公开仓库严格执行隐私门禁（不包含任何真实 Cookie、token、手机号、uid 或本机路径）。

## 同源身份采集 CLI（v0.1.0 第 3 步）

插件默认使用 `~/.dsh/doubaowork-browser-profile` 专用浏览器 profile。首次登录并采集一次即可：

```bash
# 从浏览器实时抓取 Cookie + 同源请求身份（自动剔除 msToken/a_bogus/web_tab_id）并写入 ~/.dsh/doubaowork-state.json
node scripts/capture-identity.mjs

# 查看已保存账号与当前熔断状态
node scripts/capture-identity.mjs --status

# 人工完成验证后解除本地 710022004 熔断
node scripts/capture-identity.mjs --resume
```

## 常用命令

```bash
# 运行隐私扫描
npm run check:pii

# 运行单元测试
npm test

# 合并门禁（提交前）
npm run check
```

## 目录结构

```text
index.js              插件入口（配置、适配器注册、诊断）
lib/
  identity.mjs        同源身份快照校验 + 按账号稳定派生设备 ID
  store.mjs           原子状态存储（默认写入 ~/.dsh/）
  circuit.mjs         710022004 持久化风控熔断器
  channel.mjs         按账号严格串行闸门 + 抖动最小间隔节流
  session.mjs         基于 sessionId 的线程续接表
  prompt.mjs          256 KiB 预算裁剪（续接轮跳过重复 system / toolContract）
  stream.mjs          SSE 帧解析与 TextReconciler
  upstream.mjs        快轨 HTTP/SSE（独立 idleTimeout、terminated 归类）
  relay.mjs           稳轨浏览器 CDP 中继接口
  adapter.mjs         DSH 模型适配器（重试策略、前缀缓冲、诊断）
scripts/check-pii.mjs 公开仓库隐私扫描门禁
scripts/capture-identity.mjs 同源身份抓取与落盘 CLI
test/                 单元测试与本地 mock SSE 测试
```

## 真机联调记录（v0.1.0）

在本机使用真实 Microsoft Edge（`msedge.exe`）与隔离临时 profile 验证了浏览器 CDP 中继链路：
- `relay-smoke.mjs` 能拉起 Edge、打开豆包页面、找到输入框并提交消息、抓取 SSE 流；
- 复制本机已有的 `doubao-browser-profile` 后跑通页面提交流程，上游返回 `710022002`（要求人工验证，证明旧 profile 登录态已过期，但整条 CDP 流式抓取链路正常）；
- 同源身份采集 `captureFromBrowser()` 能真实连接页面重载并读取请求，在未检测到 `sessionid` Cookie 时明确报错退出，符合预期。

实际账号联调前，请先在本机浏览器里登录豆包，再执行：

```bash
node scripts/capture-identity.mjs
```

若要直接验证中继冒烟：

```bash
node scripts/relay-smoke.mjs
```

### 真机联调实测（v0.1.0，真实豆包账号）

- **同源身份采集**：`--import-existing` 读取本机 `~/.dsh/doubao-browser-fingerprint.json` + DPAPI 凭据（34 项 Cookie），通过 `validateIdentity` 校验并落盘；
- **真实只读读取**：`readQuota` / `readPoints` / `readMenu` 打通，成功拉到真实额度、点数与模型目录（含倍率与上下文窗口）；
- **真实直连流式对话**：`DoubaoWorkAdapter` 直连快轨成功返回 `OK`，首字 `ttftMs=1918`、总耗时 `totalMs=2211`；
- **真实真增量续接**：第一轮发送 `bytes=553`（含 system + toolContract），第二轮 `continuation=true` 仅发送 `bytes=35`（省略 system 与 toolContract），真实豆包服务端正确续接并回复 `OK`（`ttftMs=1832`）。

### 回归实测（HEAD `1c4cb7e` + `/accounts` 激活标记修复）

- **本地门禁**：`npm run check` 通过（PII 扫描 + 42/42 单元测试）。
- **只读读取**：`readPoints` 返回 `available=true`、计数 4；`readMenu` 从 `modeModelMenu/menu_item_list` 解析出 23 个模型条目，`/readings/menu` 强制刷新返回 23 条；`readQuota` 首次出现一次瞬时 `fetch failed`，复跑成功（未触发风控）。
- **直连流式对话**：回复 `OK`，分片序列 `block-start → text-delta → block-end → usage → finish`，`ttftMs=2051`、`totalMs=2110`；`finish.reason.kind=stop`。
- **真增量续接**：首轮 `bytes=553`（`ttftMs=2011`、`totalMs=2329`），续接轮 `bytes=35`（`ttftMs=1534`、`totalMs=1840`），两轮均回复 `OK`，未触发 `710022004` 熔断。
- **宿主与设置卡片**：`dsh-connect-doubaowork` 在 DSH 中为 active，`settings.section` 已注册 `dsh-connect-doubaowork`；通过进程内 `apply()` 核对 `/version`、`/status`、`/panel`、`/accounts`、`/account`、`/diagnostics`、`/readings/menu` 均返回 200，设置面板 HTML 不回显 Cookie 明文。回归中发现并修复 `/accounts` 用对象引用而非账号 ID 判断 `active` 的问题（附带单元测试）。

## 安装到 DSH 插件

本项目已按 DeepSeek Harness 官方插件规范实现：
- **宿主入口**（`index.js`）：导出 `name`、`inject = ['llm', 'webServer']`、标准 Schema `Config` 与 `apply(ctx, config)`，用 `ctx.effect` 管理资源清理。
- **LLM 适配器**（`lib/adapter.mjs`）：遵循官方 `StreamChunk` 协议（`block-start` → `text-delta`/`reasoning-delta` → `block-end` → `usage` → `finish`，每个 `block-start` 必有配对 `block-end`；`finish` 永远是最后一个分片）。
- **Web 设置卡片**（`client.js`）：按 `window.__ModuleLoader__.load({ id, factory })` 格式注册 `settings.section` 槽位，展示账号池/熔断/只读额度与刷新按钮。
- **Provider ID 为 `doubaowork-v2`**（避免与已安装的 `dsh-connect-dbwork` 注册的 `doubaowork` 冲突，两者可共存）。

### 方式一：从 GitHub 安装（pkl/pnpm 直接拉取源码，纯 ESM 无构建步骤）

```bash
# 在 DSH CLI 可用环境下：
dsh plugin --profile desktop add github:cocolight/dsh-connect-doubaowork
# 或锁定 commit：
dsh plugin --profile desktop add github:cocolight/dsh-connect-doubaowork#<commit-sha>
```

### 方式二：手动添加到 profile manifest（与现有插件相同机制）

1. 将本仓库目录链接/安装进 `$DSH_HOME/profiles/desktop/node_modules/dsh-connect-doubaowork`（如在 `~/.dsh/profiles/desktop` 执行 `pnpm add link:/path/to/dsh-connect-doubaowork`）。
2. 在 `~/.dsh/profiles/desktop/package.json` 的 `dsh.profile.bundles` 数组中加入 `dsh-connect-doubaowork`。
3. 该包的 `cordis.patch.yml` 会自动注册插件行 `id: dsh-connect-doubaowork`；用户级 `cordis.patch.yml` 可覆盖配置，例如：

```yaml
- id: dsh-connect-doubaowork
  name: dsh-connect-doubaowork
  config:
    maxConcurrent: 1
    minIntervalMs: 1500
    jitterMs: 500
    idleTimeoutSeconds: 45
    requestTimeoutSeconds: 120
    riskCooldownMinutes: 60
    autoRelayFallback: true
    deepThink: false
    defaultEffort: medium
    cdpPort: 9333
    autoRefreshMinutes: 0
    estimateUsage: true
```

4. 重启 DSH 后，在模型选择器中选择 provider `doubaowork-v2`；设置页左侧出现「豆包工作」卡片。

### 首次使用

```bash
# 导入本机已登录指纹 + DPAPI 凭据（或运行 --login 扫码登录）
node scripts/capture-identity.mjs --import-existing
# 或
node scripts/capture-identity.mjs --login
```

## 声明式配置（`lib/config.mjs`）

所有可调参数均通过导出的 Schemastery `Config`（peerDependency 由宿主提供共享实例）声明并提供默认值；非法配置会在加载时明确报错，DSH 配置检查器可直接投影表单。

## 设置页直接登录（无需命令行）

重启 DSH 后打开「设置 → 豆包工作」卡片，提供两种认证入口：

1. **唤醒浏览器扫码登录（推荐）**：点击按钮后插件会拉起专用 Edge/Chrome profile（`~/.dsh/doubaowork-browser-profile`）并打开 `https://www.doubao.com/chat/`，你在浏览器里扫码/登录即可；插件每 1.5 秒轮询登录态，检测到 `sessionid` 后自动抓取同源请求身份（UA / Referer / sec-ch-ua / query）与 Cookie 并校验落盘，卡片显示成功。
2. **从本机已有登录态导入**：一键读取 `~/.dsh/doubao-browser-fingerprint.json` 与 DPAPI 加密的 `~/.dsh/doubao-credentials-browser.dpapi` 并导入（等价 CLI 的 `--import-existing`）。
登录成功后账号会自动加入账号池，卡片支持切换当前账号、移除账号、刷新只读额度/点数/模型目录与解除本地熔断；页面不会回显任何 Cookie 明文。对应宿主路由：`/auth/browser/start`、`/auth/browser/status`、`/auth/browser/cancel`、`/auth/import-existing`。

## 官方插件规范对齐

- **配置与凭据**：`Config` 为 Schemastery schema；`/settings` 通过 `configEditor` 持久化；账号 Cookie 与同源身份在宿主内由 `ctx.credentials` 以 `dsh-connect-doubaowork/acc-<id>` GrantRecord 保存，CLI 脚本使用独立的 `~/.dsh/doubaowork-credentials.yaml`（绝不直接改写 DSH 共享的 `.credentials.yaml`），`doubaowork-state.json` 仅保留非敏感索引；旧版内联凭据会在首次读取时自动迁移并留下 `.bak` 备份。
- **展示与国际化**：提供 `locale/en.json`、`locale/zh.json`、原创 `icon.svg` 与 `docs/DETAIL*.md` 单图预览；设置卡片全部可见文案通过 Client locale 服务（`zh`/`en`）渲染。
