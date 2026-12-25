# 管家原生 iPhone / iPad 客户端（开发中）

这份工程是 iPhone 和 iPad 共用的原生客户端源码，**目前不是可交付的手机版浏览器**。iPhone 和 iPad 的布局均沿用已交付的电脑版本：顶部横向标签、地址栏、后退／前进／刷新；窄窗口只收紧控件和滚动标签，不切换成底部手机版布局。网页使用内核桌面内容偏好；iOS 配置开启原生双指缩放，标签栏和地址栏保持固定。实际触屏缩放仍待 iPhone/iPad 验收。

## 2026-11-21 手机数据备份扩展（源码，尚未 iOS 编译）

「备份与同步」新增手机数据入口，用户分别点击来源后才请求系统权限；大脑主机仍是文件库，未引入其他云盘。已有照片、视频、Live Photo 资源与多个授权文件夹继续使用原传输链。

| 来源 | 导出与更新 | 范围 |
| --- | --- | --- |
| 通讯录 | `通讯录/contacts.vcf`，内容变化更新同一备份文件 | 姓名、电话、邮箱、地址、组织、职位、网址、生日；支持 iOS 18 部分联系人授权；不读取需额外 entitlement 的联系人备注，也不导出头像 |
| 日历 | `日历/calendar.ics`，内容变化更新同一备份文件 | 滚动过去 1 年、未来 2 年的日程实例；包含名称、起止、地点、描述、网址、日历名称；重复日程展开为范围内实例，不含完整重复规则、提醒事项、附件或邀请回复状态 |
| 文件夹 | 原有授权文件夹备份／双向同步 | 可逐个添加不同目录；录音、下载、聊天附件等需先由原应用导出到「文件」中可授权的文件夹 |

通讯录与日历只做单向文件快照，不写回系统联系人或日历，不读取微信私有数据库、密码、系统设置，不等于整机备份。iOS 17+ 的 EventKit 读取要求「完整访问」权限；实现仅调用读取 API，未调用任何新增、修改或删除日程 API。首次大量传输建议保持前台；后台运行继续交给 BGProcessingTask，系统不会保证固定间隔或即时执行。

本地任务的 `source=contacts/calendar` 在线上均映射为现有协议 v1 的 `app-backup`，模式固定 `backup`，因此不要求旧大脑认识新 source。任务名称区分来源，原照片／文件夹任务无需迁移。vCard/ICS 按稳定标识排序，内容哈希作为变化标记；不写入每轮生成时间或每日变化的窗口日期，避免无变化的内容反复产生历史版本。使用 CRLF、TEXT 转义与 75 字节 UTF-8 折行，限制每类最多 20000 条、导出不超过 32 MiB。

权限撤销、无法完整读取、空集合或超限均报状态并保留主机原备份，不当作成功的空快照。恢复暂存上传前会重新生成通讯录／日历快照并比较内容标记，丢弃不匹配的旧暂存；照片恢复前再次确认资源仍在当前 PhotoKit 授权集合。备份模式不会重放旧双向任务遗留的删除请求。授权范围缩小时，新的非空快照也会缩小，先前快照按主机的文件历史策略保留；不要将有限版本保留当作永久档案。

本次检查：`Info.plist` 权限说明、后台标识解析及差异空白检查通过。`node scripts/check-mobile-build.mjs` 返回 2，当前 Linux 没有 Swift、Xcode、iOS SDK，因此**新 Swift 代码未完成编译，新增 `BackupTextChecks` 未执行，未生成或安装 IPA**。共享检查现增加导出换行注入防护、URI 字段、Unicode 折行与确定性用例；后续在具备 Swift 6 / Xcode 16+ 的 Mac 上执行，并重点验收有限授权、拒绝／撤销、断网续传、相册隐藏资源、相同快照不重传和真实通讯录／日历导出后的回读。下方历史 macOS 检查结果不覆盖本次新增代码。

官方权限依据：[Contacts 授权与有限访问](https://developer.apple.com/documentation/contacts/accessing-the-contact-store)、[EventKit 访问级别](https://developer.apple.com/documentation/eventkit/accessing-calendar-using-eventkit-and-eventkitui)、[联系人备注 entitlement](https://developer.apple.com/documentation/BundleResources/Entitlements/com.apple.developer.contacts.notes)。

## 已有基础验证（历史结果）

- 共用 Swift 模块在 macOS 14+ SDK 上编译通过；原网址、搜索参数、输入编辑、iPad 分屏布局策略检查通过。
- `MobileBrowserUI` 在 macOS 编译通过。真实 WKWebView 切换和关闭标签保留页面实例；没有注入网站交互脚本、自动翻译、重建 DOM 或画面同步。
- `MobileCore.CloudStream` 使用现有 `butler-native-tcp-v1`。受控 TLS WebSocket 夹具检查 320 KiB 双向原始字节、关闭尾包、无效帧、取消及禁止重定向。测试证书只在测试进程内信任，不修改系统钥匙串。
- `LoopbackProxy` 已接通原生网页内核：仅监听 `127.0.0.1`，每次启动随机认证，最多 64 条连接；处理分片 CONNECT、TLS 前缀、双向背压、半关闭和取消。实际回环 socket → WSS 传输检查 528 KiB 字节一致，断开时取消已连接和正在建立的通道；无自动重连或请求重放。
- 真实 macOS WebKit → Swift CONNECT → WSS → 现有 `NativeNetworkGateway` → 受控 HTTP/HTTPS 源站已经跑通原站表单、搜索参数、后退／前进与资源缓存。持久化数据存储下两次读取只请求一次源站；配对凭据和本机代理密码均未进入网站请求。现有 `BrowserNetworkPolicy` 也拒绝了非授权回环目标。它使用受控凭据和源站映射，**不是实际公网部署、真实配对服务、iOS 路由或公网性能的验收**。
- `TrustedHome` 使用独立的原生 Cookie 存储；仅允许可信管家来源和指定路径的主页面。HttpOnly 配对 Cookie 通过原生 API 读取，网页 JS 无法取得；注销或 Cookie 变化会关闭旧代理。可信管家页已接到应用启动代码，可使用原有连接密码登录；这不代表任意网站通道已开放。
- 数据块上限 16 KiB，应用一次只接收／发送一个消息，不收齐整页；Foundation 自身的预读和总体内存仍需真机测量，不能据此声称底层队列严格受限。
- Xcode 通用目标与 UI 验收测试已经准备，覆盖 iPhone、iPad 的顶部标签、横竖屏与未就绪状态。工程/plist 解析通过；**未运行 iOS 编译或模拟器测试**。

```sh
node scripts/mobile-cloud-probe.mjs
node scripts/check-mobile-build.mjs
```

缺少完整 Xcode 时第二条应退出 2 并明确报告原因。第一条需要适用的 Swift/macOS 环境，运行通过也不等于 iOS 验收。

## 为什么开发 App 还不开网站

原先 Mac 上的 WebKit 资格测试发现网页代理外的 UDP 和回环 HTTP 流量。因此仅把 CONNECT 接到 WKWebView 不能证明所有流量经过 Mac。

`App/ButlerMobileApp.swift` 已接入原来的 `https://124.222.223.85:8445/` 可信管家页面，但没有建立任意网站的 `BrowserSession`。管家控制页面直接访问已配置入口，网站不会在缺少通道时偷偷走设备网络。后续连接管理器只能在真实网络通道通过资格测试后提供会话。源码里的 `BrowserWorkspace(session:)` 是会话注入接口，不是完整网络验收的证明。

尚未实现／交付：

1. iOS 系统网络扩展及 packet flow → Mac TCP/UDP/DNS 转发，正确处理休眠、撤销、重连、系统例外和流量范围。
2. 复用原有 WebRTC 直连的原生载体；需要防止载体自身被 VPN 捕获而循环。没有新建局域网模式。
3. 将已验证的 CONNECT、可信配对与完整系统通道结合；在 iOS 上实测背景切换、断网、撤销、恢复及原来的云端／WebRTC 直连切换。
4. 连接就绪后的应用中心桥接、完整原生下载／分享／权限弹窗与当前页 Agent 读取入口。
5. iOS 编译、系统签名、模拟器及真实 iPhone/iPad 的 Google、arXiv PDF、CCTV、YouTube、缓存与 20 次回退验收。

这些步骤完成前不替换原 8445 应用中心入口，也不生成声称可用的 IPA。

## Xcode 与账号

打开 `native/mobile/ButlerMobile.xcodeproj`，scheme 为 `ButlerMobile`，最低 iOS/iPadOS 17，设备族同时包括 1 和 2。无签名模拟器构建命令：

```sh
xcodebuild -project native/mobile/ButlerMobile.xcodeproj \
  -scheme ButlerMobile -sdk iphonesimulator -configuration Debug \
  -derivedDataPath native/mobile/DerivedData build CODE_SIGNING_ALLOWED=NO
```

安装完整 Xcode 后先列出实际可用模拟器，再分别运行同一 scheme 的 UI tests，不能把 macOS 编译视为 iOS 编译。仓库没有写入 Apple Team ID、证书、手机标识或登录凭据。

普通 Apple 账号可通过 Personal Team 为个人设备进行有限开发测试，签名需定期重做；所选择的 Network Extension 需要具备该能力的开发者团队，普通 Personal Team 不足以交付此能力。无需把密码或验证码提供给 Agent。

官方依据：[账号与个人测试](https://developer.apple.com/help/account/basics/about-your-developer-account)、[iOS 能力支持](https://developer.apple.com/help/account/reference/supported-capabilities-ios)、[配置网络扩展](https://developer.apple.com/documentation/xcode/configuring-network-extensions)。

## 与已有电脑版本的关系

可用的电脑客户端在 `native/desktop`，采用 Chromium/Electron；本工程采用系统 WebKit。这是共用 Mac 网络协议、分别使用平台网页内核的两个客户端，不是把电脑 Chromium 放进 iPhone。两端保留原始网页执行，但手机完整兼容性仍须逐项实测，不能承诺所有网站永不验证。

本轮没有改动已有 Node/TypeScript 运行代码，没有重启、替换或发布现有服务。此前完整仓库测试仍有旧 document save 和 daily Chrome cleanup 两项未解决失败；共享模块的通过不能将旧全量结果变为全绿。

2026-10-26 网络接线续作：新增的真实原生页面和配对测试通过，共用 BrowserCore 与应用启动代码在 macOS 编译／类型检查通过。原网页加载失败会显示具体错误；正常取消导航不报连接错误。完整 iOS 编译与手机播放仍未运行。独立 reviewer 再次因工具线程上限启动失败，本轮为作者自查，不能标为已完成独立审查。

原站 HTTP 网页需要系统声明 `NSAllowsArbitraryLoadsInWebContent`，仅用于网页内容；没有设置全局 `NSAllowsArbitraryLoads`，也没有关闭网站证书验证。原生 URLSession 配对数据通道仍要求 HTTPS/WSS。参见 [Apple 的 WebView ATS 说明](https://developer.apple.com/documentation/bundleresources/information-property-list/nsapptransportsecurity/nsallowsarbitraryloadsinwebcontent)。此配置的实际 iOS 行为仍待设备验收。

本轮追加运行 `npm run typecheck` 通过，client/server 在独立输出目录编译通过（保留正在运行的 dist）。整仓 `npm test -- --maxWorkers=2` 未通过：运行超过 12 分钟时已有 `direct-business-native`、`chrome-render-integration`、`desktop-update-native`、`magic-native-result`、`document-preview-cache`、`direct-business-browser`、`browser-verification-engine` 共 7 个文件的失败。存在其他并发全量回归，本轮停止了自己的重复运行，未取得完整结果；失败原因没有在此 Swift 任务中排查。详细日志在 `.local/mobile-network-repository-tests.log`。这不影响“新模块定向检查通过”的证据，但不能作为合并共同分支或发布完成的依据。

2026-10-26 审查状态：新 reviewer 和已有 reviewer 的调用均被工具线程上限拒绝；已进行作者独立自查，但没有完成新的独立审查。自查发现标准配对 Cookie 名和含端口网址／搜索操作符处理有误，已加入失败回归并修复。

## 2026-10-31 文件备份与同步

新增原生「备份与同步」入口、PhotoKit 原始照片/视频资源采集、系统授权文件夹、BGProcessingTask 调度、Keychain 连接凭据与 SQLite 比较基线。相册单向备份；普通文件夹可选择备份或双向同步。共用大脑 `/api/files/sync` 协议，按块校验、恢复上传、保留冲突和本地恢复副本。权限缩小不会删除主机照片。具体边界见[同步说明](../../docs/file-sync.md)。

这些新增 iOS 源码在本轮 Linux 环境中**没有完成 Apple SDK 编译、模拟器或真机验收**；`check-mobile-build.mjs` 实际报告缺少 Xcode。此前 macOS 模块的编译结果不覆盖本轮新增代码，不生成声称可用的 IPA。需要在 Xcode 中先编译，再验证 PhotoKit 部分授权、持久目录授权、后台到期、断网恢复、两端冲突和重新登录。原生同步工作线程目前使用 HTTPS，尚未接入原生 WebRTC 载体。
