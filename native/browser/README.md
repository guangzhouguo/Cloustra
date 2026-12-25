# 原生浏览器网络验收原型

这不是已经可安装交付的管家客户端。当前实现用于验证系统 WebKit 在原始 URL 下运行网页、通过认证 CONNECT 代理联网，并提供读取现有文档的数据接口。

**网络关卡未通过：WebRTC UDP 和回环 HTTP 会绕过 `WKWebsiteDataStore.proxyConfigurations`。不能将本原型发布为“所有流量均经 Mac”的浏览器。** 未接入管家云端／原有 WebRTC 直连，也没有 iPhone／iPad 真机验收。现有应用中心入口暂不替换。

## 运行验收

需要 macOS 14+、Swift 工具链、仓库 Node 依赖和 ffmpeg。生成的证书、测试代理密码、日志和构建产物只在被忽略的 `.local/` 下。

```sh
swift build --package-path native/browser --scratch-path .local/native-browser-build
FFMPEG_PATH=/absolute/path/to/ffmpeg node --import tsx scripts/native-browser-probe.mjs
```

ffmpeg 未指定时复用仓库已有的 `.local/browser-lab-test-tools/imageio_ffmpeg/binaries/ffmpeg-macos-aarch64-v7.1`。脚本生成短视频 HLS 清单，不从视频网站下载测试内容。

Mac 锁屏时，可显式设置 `NATIVE_PROBE_LOCKED=1` 跳过可见动画；报告将这一项列为本次未验收。即使普通网页测试全通过，**当前网络关卡不完整时也以状态码 2 退出**，不能把它当作全绿。

## 边界

- `BrowserCore` 采用系统 WebKit，未实现新网页内核。不重写网站 URL、HTML 或脚本，没有远程画面流。
- CONNECT 只转发原站 TLS 字节。产品核心不跳过网站证书验证。
- `BrowserProbe` 是开发测试驱动器，使用 stdin/stdout；没有网站可调用的原生消息桥或联网控制端口。仅它允许对固定 `.test` 主机绑定本次生成的测试叶证书，不安装系统信任。测试结束删除私钥和代理配置。
- 测试代理的回环地址只属于验收工具，不构成产品的局域网模式。测试源站允许回环地址的白名单也不会进入生产配置。
- `BrowserEngine.read()` 在独立脚本世界执行固定读取代码，返回 URL、标题、可见正文、链接和截断标记；不另开页面、不发起下载、不开放任意脚本执行或 Cookie／存储读取。正文仍是未经信任的网站数据，不能作为 Agent 的系统指令。
- 这只是未来 CLI 的读取接口，尚无配对、授权、本地 IPC、标签管理或完整 CLI 命令。`BrowserProbe` 的任意脚本执行接口只用于受控验收，不应转成产品 CLI API。

## 2026-10-26 验收记录

原始 URL、表单参数（含中文和重复字段）、二进制 POST、Cookie、跨源 iframe、历史、PDF 文档、MP4/HLS 解码、WSS、Service Worker 网络请求和无效 TLS 拒绝均已在本机受控源站验证。一次解锁测试确认动画不增加网络请求；之后锁屏运行明确跳过动画。读取当前页没有增加请求。

WebRTC 受控 STUN 接收端实际收到 5 个直接 UDP 包，证明不能靠关闭 HTTP 代理 failover 就宣称出口统一。补充的可直达回环 HTTP 测试还发现，代理关闭后 WebKit 仍能直达回环源站。仅用无法在客户端解析的 `.test` 域名验证断线失败，不足以证明不存在代理旁路，因此这两项都记录为失败。之后的解锁测试已通过本机 MP4/HLS 播放和 seek。实际网站、iPhone/iPad、云端与直连载体没有在本 WebKit 原型中验收。桌面交付改用 [Chromium/Electron 客户端](../desktop/README.md)，保留本原型作为网络隔离失败的证据，不将它发布为最终桌面版。

桌面 Chromium 可评估公开的 [`setWebRTCIPHandlingPolicy('disable_non_proxied_udp')`](https://www.electronjs.org/docs/latest/api/web-contents#contentssetwebrtciphandlingpolicypolicy)。手机若采用系统网络隧道会改变联网权限与影响范围，必须由用户明确选择；Apple 的 [App proxy provider](https://developer.apple.com/documentation/networkextension/app-proxy-provider) 不是普通网页代理的同义词。未使用私有 API 或注入脚本来冒充可靠网络隔离。
