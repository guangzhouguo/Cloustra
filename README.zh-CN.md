<p align="center"><img src="native/branding/cloustra-octopus.png" alt="云舱 Cloustra" width="94"></p>

# 云舱 Cloustra —— 离云电脑更近。

**在电脑上开始，在手机上接手。** 把算力和存储留在主机，让手机、平板和笔记本都能用上主机的算力。

[English](README.md) · [下载 1.3.0](https://github.com/guangzhouguo/Cloustra/releases/tag/v1.3.0) · [注册或登录](https://124.222.223.85/account/) · [从源码构建](BUILDING.md)

离开实验室前，你在电脑上让 AI Agent 分析一组数据。回家路上，你拿出手机，打开同一个会话，回答 Agent 的问题，再圈出图表中需要重算的部分。等你回到电脑前，结果已经保存在原来的项目里。

这就是云舱里的个人云电脑。代码、数据集和运行环境都可以留在你自己的主机上。出门时，手机、平板或笔记本都能接着用，不用再搬一份项目、配一套环境。

## 开始使用

| 主机系统 | 安装包 |
| --- | --- |
| macOS 13 或更高版本 · Apple 芯片 | [下载 DMG](https://github.com/guangzhouguo/Cloustra/releases/download/v1.3.0/Cloustra-1.3.0-macOS-arm64.dmg) |
| Windows 10 或 11 · x64 | [下载 EXE](https://github.com/guangzhouguo/Cloustra/releases/download/v1.3.0/Cloustra-1.3.0-Windows-x64-Setup.exe) |
| Debian / Ubuntu · amd64 | [下载 DEB](https://github.com/guangzhouguo/Cloustra/releases/download/v1.3.0/Cloustra-1.3.0-linux-amd64.deb) |

1. 在运行 Agent 的电脑上[安装云舱](docs/install/portable.md)，保持电脑唤醒并联网。
2. 打开桌面应用，用邮箱注册，保存恢复码，再输入邮件中的六位验证码。已有账号可直接登录。云舱会自动将本机接入稳定网关，无需手填服务器地址。
3. 在主机上连接你使用的 Agent。用手机或其他设备的浏览器打开[账号页](https://124.222.223.85/account/)，登录同一账号，选择这台主机。

官方安装包使用云舱托管服务，账号、设备连接与远程会话依赖该服务。使用 Agent 和第三方服务时，相关内容可能发送给对应的服务商。部分 Agent 需要独立安装、登录或订阅。请留意你授予 Agent 的主机权限。

## 在不同设备上继续工作

- **Agent 会话** — 随时看进度、补充要求、检查结果。可用操作取决于接入的 Agent。
- **云舱浏览器（Cloustra Browser）** — 和 Agent 一起处理网页任务。遇到登录、确认等关键步骤，随时接管。
- **M 空间（M Space）** — 直接在文档或图片上批注，圈出需要修改的段落、表格或图像区域。
- **我的城镇（My Town）** — 把项目和会话放进建筑与房间，换一块屏幕也能找到原来的工作。

## 未来方向

我们希望让不同角色的 Agent 分工协作、相互校验，共同完成更复杂的任务。我们也在探索远程实验设备接入、具身智能联动，以及从实验采集到数据分析的完整流程。

## 开源愿景

我们希望每个人都能看懂、掌控和扩展自己的个人云电脑。云舱 1.3.0 基于稳定版 1.2.244，仓库提供桌面客户端、本机后台、网页端和构建工具。托管网关独立运行。欢迎查看[构建说明](BUILDING.md)、[贡献指南](CONTRIBUTING.md)和[第三方声明](THIRD_PARTY.md)。

## 开源许可

云舱原创代码采用 [MIT 许可证](LICENSE)。随包提供的第三方组件保留[各自的许可](THIRD_PARTY.md)，其中 PyMuPDF 采用 AGPL-3.0。托管账号、第三方订阅及商标不属于 MIT 授权范围。
