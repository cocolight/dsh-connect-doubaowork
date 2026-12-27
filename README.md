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

设置卡片可切换当前账号、移除账号、刷新额度/点数/模型目录与解除本地熔断。其他常用命令：

```bash
node scripts/capture-identity.mjs --status   # 查看已保存账号与熔断状态
node scripts/capture-identity.mjs --resume   # 解除本地风控冷却
node scripts/capture-identity.mjs --help     # 查看全部参数
```

## 致谢

感谢 [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness)，以及参考项目 `dsh-connect-doubao`、`dsh-connect-workbuddy`、`dsh-connect-dbwork`。
