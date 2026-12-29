# dsh-connect-doubaowork

把本机豆包工作模型接入 [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness)。

## 安装

需要 Node.js >= 20、DSH >= 0.3.0-rc.1。

```bash
dsh plugin --profile desktop add dsh-connect-doubaowork
```

## 设置

在 DSH 模型选择器选择 `doubaowork-v2` 即可对话；账号、模型与能力在「设置 → 豆包工作」中管理。

## 登录

打开「设置 → 豆包工作」，用 Edge/Chrome 浏览器扫码登录，或一键导入本机已有登录态；扫码后保持窗口打开，直到提示登录成功。

## 兼容性

支持标准模式与 Flash 精简预设「精简混合 v3.5 balance」下的文件读取等工具调用，实际文件操作由 DSH 宿主执行；当前仅发送文本，不传输图片。

## 致谢

感谢 [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness)，以及参考项目 `dsh-connect-doubao`、`dsh-connect-workbuddy`、`dsh-connect-dbwork`。
