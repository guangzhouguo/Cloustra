# Codex Server 工作台

入口为工作流首页／应用导航的 **Codex Server**。与原桌面连接并行；第一次点“连接主机”才启动独立 stdio `codex app-server`，不会替换桌面 bridge。

- 使用 App 现有项目目录，或创建独立工作目录。新 Session 先本地保存，首次发送才 `thread/start`，后续 `turn/start` 使用固定 nativeThreadId；重启后 `thread/resume`。
- 主机数据位于 `<dataDir>/agent-workbench/`：`codex-server.sqlite` 保存绑定、显示历史和请求回执，`files/<sessionId>/` 为独立工作目录，`codex-home/` 是引擎原生历史。App 显示记录与引擎执行记录各有用途，不把旧桌面历史自动导入。
- 独立 CODEX_HOME 防止桌面扫描并接管线程写入锁。仅 `auth.json` 符号链接到已有主机登录文件，不读取或复制凭据；不支持这种登录来源时明确提示，不索要 API key。系统已有本机 HTTP 代理传给自己的 CLI 子进程，显式代理环境变量优先。
- 模型与强度来自真实 `model/list`，发送使用选择值。主机可在私有数据目录的 `session-defaults.json` 中设置 `permissionMode` 为 `read-only`、`workspace` 或 `full-access`。服务启动时读取该设置，项目原生会话和 Codex Server 新建会话共同采用它。未配置时，Server 沿用工作区写入、额外权限按需请求。会话设置可保存只读／工作区／完全访问；完全访问使用原生 `never` 和 `dangerFullAccess`，只对所选会话的后续回合生效。保存权限不代答已有审批，不改变正在提交或执行的回合；模型及强度仍需空闲才能改。Mini 推理和附件发送沿用本轮固定的权限选择。未支持的 server request 显式拒绝。
- 消息正文、创建编号和发送编号一起校验；提交回执先落盘。不自动重试不确定的原生写入；后台自动读取原线程并恢复状态。客户端同一次不确定提交复用 requestId，草稿与待确认请求在浏览器当前电脑作用域保留。
- 流式通知写入主机状态；活跃前端约 1.2 秒读取一次，页面不可见时暂停。历史回读按原生 turn 对齐，以处理实时 item ID 与持久化 item ID 不同的情况。
- `imageGeneration` 通知和历史回读保留图片来源。原生已保存 `savedPath` 时引用同一原图；旧引擎只有 base64 时，在 `agent-workbench/images/` 保存按内容去重的文件。显示数据库只记路径，HTTP 响应通过共用 `SessionImages` 校验并生成受鉴权保护的图片 URL，不传原始二进制、内部路径或生成提示词。没有有效图片时显示不可用卡片。
- 图片使用现有预览组件，带当前 Server Session 作用域，可打开或加入该 Session 的 M 空间；已在 M 空间的图片打开同一文档。文件批注发送、回执和结果刷新沿用现有文档接口，发送目标为本 Session 的 app-server 原生线程。
- 所有接口走共享 remote contract、鉴权和 CSRF 层；原本地、云端、直连的身份边界不变。

本入口实现 Codex 执行模式与 M 空间。普通 Chat、ChatGPT Work、ZCode 和交互浏览器的适配仍在总体工作台计划中；当前页面没有把这些能力伪装成 Codex 功能。

验证：`tests/codex-server.test.ts`、`tests/codex-server-remote.test.ts`、`tests/codex-server-browser.test.ts`、`tests/codex-server-documents.test.ts`、`tests/codex-server-public.test.ts`。浏览器小视口测试不等于真机软键盘验证。
