# Mac 管家 · 本机连接

这个插件把已有的 Mac Butler MCP 接口装入支持本地执行的桌面会话。工具请求通过 stdio 和 `127.0.0.1` 到达本机，不使用网页操作、复制粘贴、Cloudflare 或公网 MCP 地址。模型推理仍由所选模型服务提供。

插件只引用本机已有授权文件，不复制令牌，也不扩大范围。它提供查询权限、提交计划、查看状态、修订、继续、核对和停止七个工具；每日执行次数、有效期和代码合同继续由 Mac Butler 校验。验收保留在 Mac Butler。撤销原授权也会使本机连接失效。

## 准备和安装

先启动目标 Mac Butler 开发实例，并在「GPT 计划 → 连接与执行范围」确认已有授权。随后从开发仓库运行：

```sh
node scripts/package-local-chat-plugin.mjs \
  --host-root /absolute/path/to/running/mac-butler \
  --data-dir /absolute/path/to/running/mac-butler/.local/development \
  --output /absolute/path/to/private/mac-butler-plugin
codex plugin marketplace add /absolute/path/to/private/mac-butler-plugin
codex plugin add mac-butler-local@mac-butler-local
```

输出目录必须尚不存在。打包会核对运行实例与授权配置，复制其已构建的 MCP 程序，并保留原文件和任务。生成的包含本机绝对路径，应私有保存，不用于上传公共目录。安装不重启 ChatGPT、不改模型设置，也不会发送任务。

安装后，在支持本地执行的桌面会话中选择「Mac 管家 · 本机连接」，先请求“只读取当前允许执行的任务”。工具结果返回后才确认客户端接入成功。CLI 安装或协议测试不等同于普通 Chat 已可使用；普通 Chat 若不提供本地执行环境，该插件不会为它添加这一环境。原有远程插件可继续独立使用。

## 思考强度

「极高」对应客户端所支持的 Extra High / `xhigh`。它由模型选择器和客户端偏好控制，插件不能强制普通 Chat 保持该设置。`~/.codex/config.toml` 中的 `model_reasoning_effort` 只说明对应本地运行时的默认值，不能作为普通 Chat 全局设置的证据；已有会话和单独选择的模型也可能覆盖默认值。

参考：[本机插件](https://developers.openai.com/plugins/deploy/desktop-only)、[插件打包](https://developers.openai.com/plugins/build/plugins)、[MCP 连接](https://learn.chatgpt.com/docs/extend/mcp)、[模型与思考强度](https://learn.chatgpt.com/docs/models)。
