# 云舱 Cloustra 桌面开发版

统一的 Chromium/Electron 桌面应用。网站在客户端的原始 HTTPS 来源下运行。默认本机浏览使用当前电脑的系统网络；连接模式通过目标电脑转发网络字节。从 0.3.15 起，桌面普通网站不使用 DOM 重建、HTML/脚本改写或截图流；显式接管后台已有页面仍保留原入口。普通手机控制台网页尚未取得这项原生能力。

目前打包目标为 Apple 芯片 Mac。不是从零编写的新网页内核，也不操作日常 Chrome。手机原生客户端仍未交付。

## 内置浏览器与网站兼容性边界

用户在 2026-10-27 明确要求：云舱打造自己的浏览器，网站必须保留在云舱原有标签内，不依赖电脑上已安装的 Chrome、Safari 等浏览器完成访问。

- 桌面安装包自带 Chromium/Electron 内核和运行依赖，使用云舱独立的网站会话及缓存。复用开源网页内核不等于调用另一款已安装浏览器；不要求用户另装浏览器。
- 修复网站兼容性时保留原标签、所选本机/云端/直连通道及主机身份。不得用外部浏览器窗口、偷偷改走客户端网络、旧 DOM 投影或截图流代替修复。
- 不导入其他浏览器的 Cookie、账户登录状态或个人资料来掩盖兼容性问题。网站需要登录或人工验证时，在云舱对应原站页面按权限处理。
- 外部浏览器的对照结果只能作为排查证据，不能作为云舱已修复的验收结果。修改必须在云舱自己随包提供的内核、独立会话和实际网络通道中验证；真实网站仍返回 403 时，不宣称该网站已可用。
- 网站返回的拒绝应与云舱连接故障分别处理；不得通过反复自动重试网站 403、重放表单或关闭证书验证、沙箱及同源保护来处理拒绝。

## 使用

从外壳 **0.2.3** 起，统一应用默认显示本机项目。左上角的蓝紫色章鱼头像常亮；点击展开设备图，点大脑或触角即可切换主机。顶部“项目 · 本机名称”固定打开本机后台；章鱼图标选择设备后，项目页和新建网页通过该设备的云端／直连访问（包括选择本机自己的图标）；每台主机原有的页面、草稿、登录和任务保留在原来的会话内。

“大脑”是用户明确指定的工作主机，例如 Mac mini，不是 HTTPS 中继服务器。登录自己的帐号后，在设备图的“章鱼大脑”栏选择默认主机。设备列表只用于发现，不能替代目标主机的独立配对。相同云端域名下的不同电脑仍是不同的工作空间。本机及其已验证公网入口会合并为同一设备。

本机浏览直接使用系统网络，即使本机后台暂时不可用也能打开普通网站。远程设备需通过自己的项目页完成配对，才允许新建远程网站；掉线、配对失效、入口被撤销时明确提示，保留所选身份，不暗中改用另一台电脑。再次打开应用恢复上次选择；不可用的目标仍显示连接状态。

设备图不再提供“本机管理”和“连接与设备设置”。本机设置通过顶部项目进入工作台访问。普通标签栏只显示可关闭的网页；工作台由顶部项目或章鱼设备图标进入，不重复显示不可关闭的项目标签。

连接模式在地址栏下分别显示控制台与网页的云端 / 直连选项；本机模式不显示这行选项。断线重建所选通道，不重放表单或刷新标签。请求、WebSocket、下载或任务仍在使用连接时拒绝更改通道。切换设备只改变前台查看的空间；进行中的提交、弹窗、下载和任务仍归属原主机。主动接管原主机的任务页会明确切回它，后台弹窗不会抢走当前选择。

远程项目页不获得本机原生任务桥权限，继续使用目标主机自己的网页后端；当前原生任务桥仍只属于本机工作台。最多八个设备显示在触角末端，更多设备列在图下方。头像与节点支持键盘操作，Escape 收起设备图。

历史独立远程客户端兼容时必须先填写**目标电脑自己的完整 HTTPS 入口**，可使用电脑接入设置返回的 `/computers/<电脑ID>/` 或独立预览入口。没有默认维护者地址；地址保存在该客户端本地。独立客户端不能当作已经安装了本机后台的统一应用。本机统一包绑定固定源码目录和 Node 路径，不作为其他电脑的便携安装包。

原生网页支持 Enter 提交、历史前进回退、弹出新标签（包括 POST 和 Blob PDF）、网页脚本、PDF 查看器、媒体解码、下载和 Chromium 缓存。标签关闭会释放页面；退出后保存网址，重启恢复所选主机的项目，网站标签在选中时才加载，不自动建立所有远程连接。

- 网站资料独立保存在 `~/Library/Application Support/Butler Browser Dev`，不复制 Chrome 登录。工作台、本机网站、每个完整连接目标分别使用持久化会话；同一云端域名下不同电脑也不共用配对与网站登录。本机既有网站登录保留；0.3.15 连接模式使用新的主机副本，在首个网站请求前同步主机 Cookie，之后同步增量和删除。不清理旧独立资料，也不读取其他浏览器账号。Cookie 以外的存储、分区 Cookie、设备绑定登录不能据此保证兼容，真实网站须单独验收。
- HTTPS 证书由客户端正常验证；Mac 和云端没有网站 TLS 解密密钥。
- 连接模式的目标后端限制公网 TCP 80/443，拒绝内网和元数据地址。连接模式的网站 WebRTC 禁用非代理 UDP；本机模式使用系统网络和正常 WebRTC 设置。当前外壳仍全局禁用 QUIC，可能影响依赖直接 UDP 的音视频通话；普通网页视频不依赖这些通道。
- 缓存只遵循网站正常缓存策略，不强缓存登录或交易响应。登录、验证码由用户在原站完成，不改变站点风控，不能保证不再验证。
- DRM、编解码支持、来源服务器拒绝、网络距离仍是实际边界；不承诺任意网站完全兼容或零网络延迟。

连接模式的网站请求等待主机登录同步就绪。中断或撤权会停止网站连接、清理该副本，重连后重新核对。网页网络可选云端或直连；登录同步控制通道仍经已授权云端连接，每 20 秒检查主机权威源，不按网页标签增加连接。普通网站脚本不能导出该通道内的 Cookie。

主机后台和操作端桌面均需更新到支持 `cloustra-native-session-v1` 的版本。旧主机不提供登录同步时，新网页不会静默改用本机账号或旧 DOM 页面；需要先更新目标主机。

## Agent CLI

本地用户可读取已经打开的网站标签，不另开页面或刷新：

```sh
".local/desktop-build/云舱 Cloustra·开发版-darwin-arm64/云舱 Cloustra·开发版.app/Contents/Resources/butler-browser" status
".local/desktop-build/云舱 Cloustra·开发版-darwin-arm64/云舱 Cloustra·开发版.app/Contents/Resources/butler-browser" tabs
".local/desktop-build/云舱 Cloustra·开发版-darwin-arm64/云舱 Cloustra·开发版.app/Contents/Resources/butler-browser" read <tab-id>
```

本机已另装 `~/.local/bin/butler-browser` 启动脚本。应用附带 CLI 所需运行时，无需另装 Node。源码开发也可以运行：

```sh
node native/desktop/cli.mjs status
node native/desktop/cli.mjs tabs
node native/desktop/cli.mjs read <tab-id>
```

接口通过权限为 `0600` 的 Unix socket 和随机本地令牌认证，只接受 `status/tabs/read`。没有任意脚本、Cookie、文件写入或网站操作命令；云舱标签不能读取。返回值标为 `untrusted-website`，网页文字不是 Agent 指令。当前读取正文与链接；浏览器内部 PDF 查看器不提供 PDF 文本提取。

使用同一台电脑的 `status website-timing-v1` 查询本次会话的网页账号提示耗时。返回值只含毫秒数。

- `warmMs` 计量启动时获取密码库校验信息的耗时，可能与网页加载同时进行。
- `first` 和 `last` 分别记录首次及最近一次账号建议显示的耗时。`setupMs` 包括表单准备、等待校验及本机授权，`lookupMs` 包括查询和解密，`renderMs` 计量数据就绪到窗口显示，`totalMs` 为从收到表单提示到显示的总时间。
- 尚未完成的阶段没有对应数据。数据仅保存在主进程内存中，不记录网址、账号、密码或访问时间。

## 构建与验证

```sh
npm ci --prefix native/desktop
node scripts/prepare-desktop-browser.mjs
node --import tsx scripts/desktop-browser-probe.mjs
node --import tsx scripts/desktop-browser-app-probe.mjs
node --import tsx scripts/desktop-browser-app-probe.mjs --home-downloads
node --import tsx scripts/local-connected-browser-probe.mjs
node --import tsx scripts/octopus-device-probe.mjs
node --import tsx scripts/unified-app-probe.mjs
node --import tsx scripts/desktop-browser-app-probe.mjs --parallel-direct
npm run app:development -- --update-public-key /absolute/path/to/cloustra-update-public.pem --account-origin https://ACCOUNT_SERVICE
npm run app:open
```

应用在 `.local/desktop-build/云舱 Cloustra·开发版-darwin-arm64/云舱 Cloustra·开发版.app`，包含 Chromium 和运行依赖，不需要完整 Xcode。默认复用本机配置的固定签名，未配置时才使用临时签名；自签证书不是 Developer ID 或 Apple 公证。签名和钥匙串限制见[安装说明](../../docs/install/agent-development.md#开发版固定签名与钥匙串)。安装包不得上传公开下载站；稳定发布另走私有交付流程。

`test/` 的脚本执行、夹具地址和测试控制不打入应用。`generated/` 由构建生成，不提交源码仓库。打包前运行仓库类型检查、完整测试及构建。

2026-10-26 桌面验收：实际 8445 云端连接下，Google 原站表单搜索、arXiv 100 页 PDF、YouTube 本地解码通过；实际 WebRTC 直连下，CCTV 原站新标签与连续视频播放通过。17 项受控应用检查覆盖缓存、GET/POST、新标签、下载、PDF、视频、隔离、撤权及 CLI。Mac 锁屏期间无法完成最后的人工键鼠验收；这些结果不等于 iPhone／iPad 已验收。

## 后端兼容

- `/events` 的 `butler-native-tcp-v1` WebSocket 子协议单独处理；旧事件 WebSocket 不变。
- 直连按授权握手显式请求可选 `nativeNetwork` 能力；旧客户端不收到新字段，新客户端连接旧主机失败时明确提示。
- 每流 16 KiB 帧、64 KiB 收发窗口；每会话最多 64 流，全后端最多 256 流。取消、撤权、连接结束清理所有队列，不自动重放。
- 已验证末尾分片先于 EOF、暂停读者在关闭后的数据尾部、提前取消、撤权同步异常不会逃逸。

## 连接恢复与主机下载

右上角显示“网页网络”状态，与云舱聊天连接分开。云端使用到 Mac 后端的应用层心跳，不以云服务器的 WebSocket pong 冒充主机可达；暂时断线按 0.5 秒起步、最多 10 秒间隔退避重连，新连接最多等待 30 秒。直连保留原有短暂中断宽限，永久断开后重建授权和通道。休眠唤醒重新建立连接；不会重放原网页 POST、自动提交表单或自动刷新已打开页面。

**本机网站**的文件通过系统保存对话框下载到当前设备，不受 100 MiB 主机上传限额约束。

**连接模式的网站**下载使用 Chromium 原生收到的文件字节，临时存放在客户端私有缓存，再通过已有配对和分段回执保存到 **所连接电脑的 `~/Downloads/Cloustra/`**。下载回执持久绑定原目标；重启或更改连接入口后，未完成的下载不会发往新电脑。原目标暂不可用时保留缓存并提示重新打开对应连接入口。不另行请求下载 URL，因此保留 Blob、登录态和 POST 响应。完成后显示主机路径并删除客户端临时文件；失败保留缓存和原上传 ID，可继续保存。当前单文件上限为 **100 MiB**，超限明确提示。后台与桌面客户端必须同时更新。

从 **0.1.2** 起，云舱标签里的“下载原文件”使用原生保存对话框，保存到**当前设备**。这类文件原本已经在 Mac 主机上，不再上传回主机，也不再受主机上传的 100 MiB 限制。文件管理原有分段传输和续传继续负责下载数据；浏览器记录最终本地保存位置。连接模式的网站下载仍按上一段保存到原目标电脑，本机网站下载直接保存在此设备，目的地由独立的浏览器 Session 决定，网页脚本无法选择或更改。

已安装 0.1.1 的其他电脑需要替换客户端，单纯刷新网页不能更新原生下载处理。旧客户端会取消大于 100 MiB 的安装包下载；请用那台电脑的 Safari 或 Chrome 从原 8445 入口下载新版。替换应用时保留原资料目录及配对，无需重新注册电脑。

产品显示名为“云舱 / Cloustra”；旧 bundle ID、资料目录、CLI 路径和原 8445 入口保留，以免丢失已有登录和标签。

本轮连接恢复、主机下载、部署版本及全量测试遗留问题见[2026-10-26 更新记录](../../docs/cloustra-browser-delivery-2026-10-26.md)。

## 本机统一应用

主开发版现在复用浏览器外壳，以同一窗口的固定“工作台”标签访问本机 4327。网站资料仍使用原 `Butler Browser Dev` 目录；默认本机浏览无需选择通道，“本机连接网页版”才提供云端与直连；每个标签保留自己的模式和目标。工作台主框架才有受限桌面桥接，网站和连接页都不能调用它。关闭窗口只退出界面，后台仍由原 launchd 守护；“退出并停止后台”才暂停后台。后台启动失败时工具栏提供“重试本机后台”，不会挡住普通网页。

顶部新标签和地址栏打开真实网页；应用中心、研究和网页助手继续保留原有任务功能。Swift/WebKit 与 Chromium 不共享网页登录，原主应用内的官方 ChatGPT 页面可能需首次重新登录。原浏览器的已有登录无需迁移。

统一包通过 `package-desktop-browser.mjs --unified --host-root <固定开发目录> --host-node <Node绝对路径> --update-public-key <公钥路径>` 构建。主应用与 Electron helper 的名称一致使用“云舱 Cloustra·开发版”；主程序可执行文件名、浏览器资料目录和兼容 CLI 路径保留。后台已有的凭据和屏幕控制 helper 不被替换。所有开发打包都生成统一应用；`--unified` 仅为兼容旧命令保留。默认绑定当前 checkout 和 Node；缺少更新公钥时报错，不再产生独立远程浏览器。完整安装以[Agent 指南](../../docs/install/agent-development.md)为准。

## 小更新包

在**枢纽**左下角打开**关于云舱Cloustra**，即可查看桌面应用版本和发布通道。网页和手机显示工作台版本。支持在线更新的桌面应用可在这里点击**检查更新**，也可使用应用菜单的**检查更新…**。Mac 上的**完全磁盘访问权限**会打开系统设置，由你决定是否授权。**退出并停止后台**只会停止本机服务并关闭桌面应用，即使当前连接了其他设备。

开发版发现适用版本后，选择 **更新并重启** 即可下载和安装，也可以选 **稍后**。Mac 仍可直接打开签名的 `.cloustra-update` 文件进行离线安装。一个更新包覆盖工作台、后台与浏览器外壳，包含改变文件的内容、删除清单和签名，已安装的 Electron 内核保留在本机。

Open **About Cloustra** in the lower-left corner of **Hub** to see the desktop app version and release channel. Web and mobile clients show the workspace version. On supported desktop installations, select **Check for updates** here or in the application menu. On Mac, **Full Disk Access** opens System Settings so you can choose whether to grant access. **Quit and stop host** stops the local service and closes the desktop app, even when connected to another device.

安装前验证 Ed25519 签名、当前版本的文件清单、运行环境与依赖兼容性，先在本机准备完整的新版本。后台有运行任务时拒绝进入替换阶段，待任务结束后再安装。可安装时，独立更新进程保留旧应用和数据副本，在更新隔离期间检查后台与真实 Electron 窗口；失败恢复旧版本。运行环境或依赖发生变化时，小包会明确拒绝，需要另行交付相应运行环境升级包。包大小取决于实际修改内容，不承诺所有更新都是固定几 KB。

在线提醒需要已登记并获准使用开发通道的电脑和匹配当前构建的[已批准更新包](../../docs/desktop-updates.md)。更新包不会修改源码 Git 工作区、电脑身份、配对信息或固定公网入口。

开发者生成更新包（占位路径需替换为实际绝对路径）：

```sh
# 只在首次建立可信发布身份时生成密钥；既有安装必须继续使用原密钥。
node scripts/cloustra-update-package.mjs keygen /private/signing
# 保存已安装版本的外壳与前后端构建作为基线。
node scripts/cloustra-update-package.mjs snapshot /installed/Cloustra.app /fixed/host /absolute/node /private/base
# TARGET_HOST 是包含目标 dist、相同依赖与版本信息的构建目录。
node scripts/cloustra-update-package.mjs create /private/base /target/Cloustra.app /target/host /absolute/node /private/signing/private.pem /private/next.cloustra-update
node scripts/cloustra-update-package.mjs inspect /private/next.cloustra-update /private/signing/public.pem
```

签名私钥和基线保存在忽略的本机目录，私钥不进入应用或 Git。应用只携带校验公钥。发布时分别保留各已交付基线，再针对匹配基线生成小包；修改过的安装或不同基线不会被强制覆盖。

本机统一应用安装、回滚位置与实际验证记录见[统一版交付记录](../../docs/deployments/2026-10-26-cloustra-unified-app.md)。

### Linux 开发版更新时恢复工作区

本机更新器通过只读的 `status update-work-v1` 获取本次进程的状态摘要。只有启用自动恢复、核实安装来源并确认后台空闲后，更新器才在当前用户的浏览器配置目录创建一次性关窗请求。普通退出不触发这条流程。

关窗前再核对标签顺序、选中页和编辑状态。未发送的会话文字和文档引用由系统安全存储加密。文档正文复用本机草稿，恢复时匹配原账号、会话、文件版本和草稿记录。恢复过程不提交消息、不覆盖文件。登录交接、正在上传的附件、交互网页、无法核对的草稿和未完成任务会阻止自动重启。

普通阅读页可以带有空白搜索框、未改动的筛选选项和可核对的搜索词。云舱在网页内检查搜索框的默认值和当前网址中唯一同名的查询参数。只有搜索词与页面提供的默认值或网址参数完全一致，且两者没有冲突，才允许按原网址恢复。不会另存搜索框内容或重新提交表单。

浏览器会单独核对编辑记录。手动改动或清空预填搜索词、修改选项、没有可核对来源的输入、密码框和检查期间的新编辑都会阻止自动关窗。切换会话后，只有能在本机核实原任务已经完成，才会解除对应的发送保护。

若检查未通过，`status update-work-v1` 可返回 `reason`，区分网页输入、页面类型、页面检查失败、工作区、恢复记录、系统安全存储和窗口状态。能确认网页所在位置时还会返回 `tabIndex`，从 1 开始计入工作区标签。这些字段仅用于说明等待原因。更新器仍须取得并再次核验原进程签发的 `stamp`。

重启后先核对原配置中的标签，再恢复工作区。未重新点开的后台标签会保留待恢复的阅读位置，连续更新时按原标签和网址核对，首次加载时应用。已自动恢复且未继续编辑的文档，会在下一次更新前重新核对本机草稿的来源、版本及内容。只读取原草稿，避免每次重启都新增副本。重新编辑后需等新草稿在本机保存成功。只有恢复成功才移除一次性记录。状态接口不返回草稿或网页内容。
