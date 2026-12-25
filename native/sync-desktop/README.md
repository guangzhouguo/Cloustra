# 云舱同步助手（开发版）

同步助手在 Windows、macOS 和 Linux 上使用大脑文件中心的同步协议。安装包内含 Electron 运行时，使用时无需源码、Codex 或本机大脑后台。开发版尚无正式发行签名、Apple 公证、安装向导和自动升级。

打开助手，填写自己的 HTTPS 电脑入口，点击「打开主机并登录」，在可信主机窗口完成原有帐号登录或配对，再回到助手确认连接。选择单向备份或双向同步，选目标目录，再用系统选择器选择此电脑的来源。任务在托盘中继续工作；可暂停、立即核对、重新授权或退出。历史与冲突在目标主机「文件 → 同步」管理。

只授权具体来源文件夹，不自动合并设备文件库。两台电脑明确选择同一主机文件夹并启用双向同步，才共享该套文件。默认单向备份、独立目标目录。来源删除不会删除大脑备份；双向删除和替换保留本地恢复副本。

## 构建与启动

构建前在仓库根目录和 `native/desktop` 安装各自的锁定依赖。按目标系统和架构选用构建命令。

```sh
node scripts/package-sync-desktop.mjs --platform linux --arch x64
node scripts/package-sync-desktop.mjs --platform win32 --arch x64
node scripts/package-sync-desktop.mjs --platform darwin --arch arm64
```

输出位于 `.local/sync-desktop-build/`。发布前需在目标系统实测，生成的应用和运行时不提交到源码仓库。各平台均可通过 `--user-data-dir=绝对路径` 隔离测试配置。

- Linux 在图形会话中运行 `CloustraSync.sh`。启动器会检查 Chromium 沙箱助手的所有者和权限，保留系统沙箱。
- Windows 在完整应用目录中运行 `CloustraSync.exe`。
- macOS 运行 `Cloustra Sync Development.app`。首次启动时请核对系统的安全提示。

凭据留在 Electron 私有登录会话和受权限保护的任务状态中，不返回管理网页。用户退出主机登录时相关任务锁定，重新登录原主机后可重新授权。当前没有开机自启、来源删除/改选或同步所有系统目录的开关。
