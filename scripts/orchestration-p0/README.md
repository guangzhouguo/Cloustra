# Codex P0 协议探针

这是一次可重复的、显式启用的兼容性验证，不是生产调度器。设计决定见
[ADR 0001](../../docs/multi-agent/decisions/0001-codex-control-plane.md)。

## 离线检查

需要 Node.js 24.9 或更高版本，不需要模型凭据：

```sh
node --test scripts/orchestration-p0/*.node-test.mjs
node --check scripts/orchestration-p0/probe.mjs
node --check scripts/orchestration-p0/mcp-fixture.mjs
```

`*.node-test.mjs` 使用 Node 内置测试运行器，避免被项目 Vitest 当作空测试套件执行。
生产源码、Vitest 配置和依赖没有因本探针而更改。

## 真实验证

先确认目标二进制及需要保留的现有进程 PID。使用新的运行目录：

```sh
mkdir -p .local
node scripts/orchestration-p0/probe.mjs \
  --live \
  --codex /absolute/path/to/codex \
  --run-dir /absolute/path/to/new-private-run-directory \
  --protect-pid 12345
```

`--protect-pid` 可重复指定。省略时，报告中既有进程身份检查为 `null`，不能声称已验证保留。不带 `--live` 只打印用法；目录已存在则退出，不覆盖、不续跑旧请求。每次运行会使用当前用户已经配置的 Codex 身份、消耗正常模型额度，并创建合成测试会话记录。探针不复制凭据、不改登录配置。

脚本只创建自己的 detached stdio App Server 和只读工作目录，所有后续线程请求都受本次线程白名单约束。关闭时只处理自己持有的进程组。不连接、重启或修改日常桌面服务。

## 验证内容

1. JSON-RPC 初始化、请求关联、通知、错误与关闭。
2. 有效配置、专用持久化线程与只读 sandbox。
3. 结构化最终结果及 `threadId` / `turnId` / `final_answer` 绑定。
4. 模型实际执行 MCP；独立 fixture 生成随机 proof，防止把模型自述当作执行成功。
5. 受管进程停止、重新启动、恢复同一线程并精确读取旧产物；工具没有重放。
6. host 发起后续轮次，模型使用恢复的上下文。
7. 工具开始执行后中断轮次；延迟结果出现后轮次仍是 interrupted，并可再启动新轮。
8. 活跃轮次的 steer：旧 turn ID 被拒绝，正确 ID 在同一轮产生更新后的最终结果。

固定的测试工具通过进程级
`mcp_servers.p0_probe.omit_tools_from=["deferred","code_mode"]`
直接暴露给模型。当前安装版本的默认延迟发现路径出现过未支持的工具调用，不能以目录发现成功替代执行验证，也不能把本配置推广为所有版本、模型的通用保证。

`wait_probe` 仅等待 15 秒并返回合成数据。探针设置 `BUTLER_P0_IGNORE_CANCEL=1`，有意允许无副作用工具在取消后返回，用来检查轮次是否被错误恢复。这不是可复制到业务工具的取消实现。

## 报告与故障处理

- `report.json`：私有运行摘要、能力检查、受管进程和线程标识、脱敏事件元数据。
- `checkpoint.json`：发请求前记录客户端消息 ID、输入摘要和未知状态；收到响应后绑定 turn ID，终态另行记录。
- `fixture.jsonl`：合成工具独立执行证据。
- `stderr-*.log`：底层私有诊断，不提交仓库。

运行目录权限为 `0700`，日志/报告为 `0600`。只把去掉线程 ID、PID、用户路径和原始输出的摘要放进版本控制。不要提交 `.local`。

超时或断线保留 `delivery: unknown`，不会自动重发。`clientUserMessageId` 是关联线索，本探针没有证明其服务端幂等语义。失败后先查报告及专用线程历史，再决定是否开一个新的合成实验；不要把重跑应用到真实业务动作。

事件 allowlist 是探针的越界检测，不是执行前的权限边界；实际权限仍依赖进程配置、sandbox、工具实现和默认拒绝的服务器请求。未覆盖持久化调度、活跃 socket 重连、线程级 MCP 隔离、任意副作用中途崩溃，以及共享桌面写入协议。
