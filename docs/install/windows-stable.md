# Windows x64 · 云舱 Cloustra

On Windows 10 or 11 x64, download the Setup EXE from [Releases](https://github.com/guangzhouguo/Cloustra/releases). Check its SHA-256 with PowerShell before running it.

在 Windows 10 或 11 x64 上，从[发布页](https://github.com/guangzhouguo/Cloustra/releases)下载 Setup EXE。用 PowerShell 核对摘要。

```powershell
Get-FileHash .\Cloustra-1.3.0-Windows-x64-Setup.exe -Algorithm SHA256
```

Install for the current user and open Cloustra from Start. Register or sign in with your email. The installer protects existing installations. Use the installed app’s update checker when a signed update is offered.

选择为当前用户安装，然后从开始菜单打开云舱，用邮箱注册或登录。安装程序会保护已有安装。已有用户可在应用内检查是否有已签名的更新。
