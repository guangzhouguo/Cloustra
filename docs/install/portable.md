# Install Cloustra · 安装云舱

Get the installer and SHA256SUMS.txt from [Releases](https://github.com/guangzhouguo/Cloustra/releases). Check the file hash before opening the installer. Save your work before upgrading.

请从[发布页](https://github.com/guangzhouguo/Cloustra/releases)下载对应安装包及 SHA256SUMS.txt，打开前核对摘要。升级前请保存工作。

- **macOS arm64** — Check with `shasum -a 256 *.dmg`. Open the DMG, copy Cloustra to Applications and launch it there. This build uses an ad hoc signature and has no Apple notarization. macOS may block it on first open.
- **Windows x64** — See [Windows installation](windows-stable.md). The installer is for new installations. Windows may display an unknown publisher warning.
- **Debian / Ubuntu amd64** — Check with `sha256sum *.deb`. In the download directory, run `sudo apt install ./Cloustra-1.3.0-linux-amd64.deb`. Open Cloustra from the desktop menu in a session with an unlocked keyring.

## 首次安装

- **macOS** — 用 `shasum -a 256 *.dmg` 核对摘要。打开磁盘映像，把 Cloustra 拖到“应用程序”后从那里启动。此版本使用临时签名，未经 Apple 公证，系统可能拦截首次启动。
- **Windows** — 参阅 [Windows 安装说明](windows-stable.md)。首次安装时系统可能显示未知发布者提示。
- **Debian / Ubuntu** — 用 `sha256sum *.deb` 核对摘要。在下载目录运行 `sudo apt install ./Cloustra-1.3.0-linux-amd64.deb`。在密钥环已解锁的桌面会话中启动云舱。

## Account · 账号

Sign in on the desktop host first. New users should register with an email and a 12–128 character password, save the recovery code privately, and verify the email. On a phone or tablet, open the [account page](https://124.222.223.85/account/) and choose the same computer. The host must be awake and online.

请先在主机的桌面应用中登录。新用户用邮箱和 12 至 128 个字符的密码注册，妥善保管恢复码，并完成邮箱验证。手机或平板打开[账号页](https://124.222.223.85/account/)，选择同一台电脑。主机需要保持唤醒并联网。
