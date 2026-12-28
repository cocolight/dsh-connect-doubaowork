# dsh-connect-doubaowork

把本机登录的豆包工作模型接入 [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness)。

## 安装

需要 Node.js >= 20、DSH >= 0.3.0-rc.1。

方式一：命令行安装（推荐）

```bash
dsh plugin --profile desktop add github:cocolight/dsh-connect-doubaowork
# 或锁定版本：
dsh plugin --profile desktop add github:cocolight/dsh-connect-doubaowork#<commit-sha>
```

方式二：手动安装

1. 将本仓库安装或链接到 `$DSH_HOME/profiles/desktop/node_modules/dsh-connect-doubaowork`（例如在 `~/.dsh/profiles/desktop` 执行 `pnpm add link:/path/to/dsh-connect-doubaowork`）。
2. 在 `~/.dsh/profiles/desktop/package.json` 的 `dsh.profile.bundles` 中加入 `dsh-connect-doubaowork`。
3. 重启 DSH。

## 使用

1. 登录账号（二选一）：
   - 打开 DSH「设置 → 豆包工作」卡片，点击按钮唤醒浏览器扫码登录，或一键导入本机已有登录态。专用扫码登录窗口只支持基于 CDP 的 Edge/Chrome；手机上的 Firefox 可以扫码，但不能作为专用登录窗口。**每次点击扫码登录都会先退出专用窗口已有的豆包登录态并清理豆包页面存储，要求重新扫码，不会复用旧账号**。扫码后请保持窗口打开：插件会等待登录 Cookie 完成轮换，并用只读额度接口校验，界面提示成功后才保存且可以关闭窗口；校验期间关闭窗口会提示本次登录未保存，需要重新扫码；
   - 登录校验还会检查账号权益：只有上游返回至少一个额度窗口，或存在正的剩余额度时才算可用。若账号仅仅“已登录”但没有任何额度窗口且剩余为 0，会明确提示没有可用订阅或额度并且不保存；仍有额度窗口的已耗尽账号允许保存并如实显示 0；
   - **“从本机已有登录态导入”在 Windows 上会自动扫描豆包工作桌面端的多个用户配置（`Default`、`Profile N`）**：使用当前 Windows 用户通过 DPAPI/AES-GCM 在内存中只读解密各 profile 的 Cookie，不修改桌面端数据、不把密钥或 Cookie 写入日志。每个 profile 分别用桌面端同源身份只读探测额度，只有登录有效且存在可用权益的账号才会保存；一次可导入多个不同账号，并保留当前默认账号不变。
   - 自动扫描依赖 Node 内置的 `node:sqlite`（通常需要 Node 22.5 及以上）；不支持的环境、没有桌面端数据或旧快照场景会回退到原有单账号导入。桌面端正在运行导致某个 profile 数据库暂时无法读取时，可关闭豆包工作后重试；单个 profile 失败不会阻止其他账号导入。旧版单快照文件不会与成功的桌面扫描合并导入，已有旧记录也不会自动删除，确认重复后可在账号列表手动移除；
   - 或使用命令行：

```bash
node scripts/capture-identity.mjs --login
# 或导入本机已有登录态：
node scripts/capture-identity.mjs --import-existing
```

2. 在模型选择器中选择 provider `doubaowork-v2`，即可对话。

设置页的「豆包工作」分为五个标签页：

- **账号**：浏览器扫码登录、从本机豆包工作桌面端批量导入多个已登录账号或旧快照回退、切换默认账号或移除成员、刷新额度/点数。卡片按“状态 → 关键指标 → 可展开明细”分层展示；账号池可关闭自动切换。
- **模型**：刷新模型目录，设置哪些模型显示到对话框、每个模型允许的推理强度与默认强度；也可以调整新模型的全局兜底强度。
- **能力**：开关深度思考、风控时自动切换到 CDP 中继、估算用量，并查看插件已接入的能力。
- **诊断**：查看账号身份、熔断、通道、中继、上一轮请求和只读快照，可刷新状态或解除本地熔断。
- **SDK**：只读查看 provider id、版本、HTTP 路由和 CLI 命令等接入参考。

> 模型页的「支持图片」仅向宿主声明模型能力，用来放开附件入口；当前适配器仍只发送文本，图片不会被上传、转发或被模型理解。关闭某个已启用的推理强度后，若已有会话仍选中该档位，请在输入框重新选择强度后再发送。

### 账号池如何切换与续期

- 新对话优先使用默认账号；已有对话优先留在原账号。仅在本轮尚未输出任何可见内容前，认证失效、限流、人工验证或账号正忙时才会换用可用成员。换号成功后该对话归属新账号，不自动切回；已经输出半截答案后不会拼接另一个账号的内容。
- 登录续期是尽力而为，不是永久免登录。成功的直连响应若轮换登录 Cookie，会自动更新凭据；从插件专用浏览器采集且已知到期时间的账号，在到期前会尝试复用已打开的专用登录浏览器续期，浏览器关闭时不会在后台冷启动它。桌面端、手动粘贴和导入的账号只能依赖响应续签，到期或上游判定失效后需要重新登录。上游撤销登录、要求验证码或浏览器已退出登录时，仍需人工处理。
- 如果旧版本曾保存了浏览器刚登录时的过渡凭据并已提示失效，旧会话无法在浏览器关闭后自动补齐；更新后请重新扫码一次。旧条目的账号 ID 由登录 Cookie 派生，若该 Cookie 也发生了轮换，新登录会生成新的账号条目，旧的失效条目可能保留；确认新账号额度正常后可手动移除旧条目。
- 旧版本若已保存了“已登录但没有可用额度窗口”的浏览器账号，不会自动删除；确认无需使用后可在账号列表手动移除。后台主动续期只复用专用浏览器现有登录态，不会强制退出登录或清理用户数据。

其他常用命令：

```bash
node scripts/capture-identity.mjs --status   # 查看已保存账号与熔断状态
node scripts/capture-identity.mjs --resume   # 解除本地风控冷却
node scripts/capture-identity.mjs --help     # 查看全部参数
```

## 致谢

感谢 [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness)，以及参考项目 `dsh-connect-doubao`、`dsh-connect-workbuddy`、`dsh-connect-dbwork`。
