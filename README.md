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
   - 打开 DSH「设置 → 豆包工作」卡片，点击按钮唤醒浏览器扫码登录，或一键导入本机已有登录态；
   - 或使用命令行：

```bash
node scripts/capture-identity.mjs --login
# 或导入本机已有登录态：
node scripts/capture-identity.mjs --import-existing
```

2. 在模型选择器中选择 provider `doubaowork-v2`，即可对话。

设置页的「豆包工作」分为五个标签页：

- **账号**：浏览器扫码登录、导入本机已有登录态、切换或移除账号池成员、刷新额度/点数。
- **模型**：刷新模型目录，设置哪些模型显示到对话框、每个模型允许的推理强度与默认强度；也可以调整新模型的全局兜底强度。
- **能力**：开关深度思考、风控时自动切换到 CDP 中继、估算用量，并查看插件已接入的能力。
- **诊断**：查看账号身份、熔断、通道、中继、上一轮请求和只读快照，可刷新状态或解除本地熔断。
- **SDK**：只读查看 provider id、版本、HTTP 路由和 CLI 命令等接入参考。

> 模型页的「支持图片」仅向宿主声明模型能力，用来放开附件入口；当前适配器仍只发送文本，图片不会被上传、转发或被模型理解。关闭某个已启用的推理强度后，若已有会话仍选中该档位，请在输入框重新选择强度后再发送。

其他常用命令：

```bash
node scripts/capture-identity.mjs --status   # 查看已保存账号与熔断状态
node scripts/capture-identity.mjs --resume   # 解除本地风控冷却
node scripts/capture-identity.mjs --help     # 查看全部参数
```

## 致谢

感谢 [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness)，以及参考项目 `dsh-connect-doubao`、`dsh-connect-workbuddy`、`dsh-connect-dbwork`。
