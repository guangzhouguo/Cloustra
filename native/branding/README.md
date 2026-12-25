# 云舱 Cloustra 图标

`cloustra-octopus.png` 是 2026-10-27 选定的透明底青蓝紫线条章鱼原图。所有图标均从这份原图导出，保留内部留白和触脚的渐变色。

| 使用位置 | 图标 |
| --- | --- |
| 工作台、桌面浅色和深色顶栏、通知、网页标签 | 透明底章鱼 |
| macOS 应用、启动器和 Lite 安装器 | 白底渐变章鱼 ICNS，macOS 负责圆角，避免透明图标在访达和程序坞中出现灰底 |
| Windows、Linux | 透明 ICO、透明 PNG |
| iOS AppIcon、Apple 主屏幕、Android 自适应图标 | 白底章鱼，系统负责裁切圆角 |
| 网页清单 | 普通图标透明，maskable 图标白底并保留安全边距 |

安装仓库根目录和 `native/desktop` 中的依赖后，运行 `node scripts/build-app-icon.mjs` 重建图标，并提交原图和派生文件。macOS 上使用 iconutil 同步生成 10 个规格的 `native/MacButler.icns`，其他系统保留已提交的 ICNS。Windows ICO 和网页兼容 ICO 使用桌面打包已有的 resedit 生成。

Android 两个应用共用 `native/android/sync/src/main/res` 下的启动资源。白色背景与透明前景分层，Android 13 及以上沿用同一轮廓作为主题图标的遮罩。旧网页图标地址继续保留。更新图案时同步修改 index.html、中英文清单和 public/notification-worker.js 的缓存版本。
