<p align="center"><img src="native/branding/cloustra-octopus.png" alt="Cloustra" width="94"></p>

# Cloustra — Closer to your cloud computer.

**Start on your computer. Pick up on your phone.** Turn your own host machine into a personal cloud computer for AI agents.

[简体中文](README.zh-CN.md) · [Download 1.3.0](https://github.com/guangzhouguo/Cloustra/releases/tag/v1.3.0) · [Sign up or sign in](https://124.222.223.85/account/) · [Build from source](BUILDING.md)

Start a data analysis on your desktop before leaving the lab. On the train, open the same session on your phone, answer the agent’s question, and circle the part of a chart that needs another pass. When you get back, the results are already in your project.

Your host runs the work alongside your files, development tools and local environments. A phone, tablet or laptop gives you a way to follow along and take over without moving the whole project to another machine.

## Get started

| Host | Installer |
| --- | --- |
| macOS 13 or later · Apple silicon | [Download DMG](https://github.com/guangzhouguo/Cloustra/releases/download/v1.3.0/Cloustra-1.3.0-macOS-arm64.dmg) |
| Windows 10 or 11 · x64 | [Download Setup EXE](https://github.com/guangzhouguo/Cloustra/releases/download/v1.3.0/Cloustra-1.3.0-Windows-x64-Setup.exe) |
| Debian / Ubuntu · amd64 | [Download DEB](https://github.com/guangzhouguo/Cloustra/releases/download/v1.3.0/Cloustra-1.3.0-linux-amd64.deb) |

1. [Install Cloustra](docs/install/portable.md) on the computer that will run your agents. Keep it awake and connected.
2. Register in the desktop app with your email, save your recovery code, and enter the six-digit email verification code. If you already have an account, sign in. The app connects the host to the stable Cloustra gateway automatically.
3. Connect an agent on that computer. On another device, open the [account page](https://124.222.223.85/account/) in a browser, sign in with the same account, and select your host.

The official installers use the hosted Cloustra service. Your account, device connections and remote sessions rely on that service. Agents and connected services can send data to their providers when you use them. You may need a separate provider account, subscription or local installation. Review the permissions you grant on your host.

## One workspace across devices

- **Agent sessions** — Follow progress, steer work, and review results in the same session across devices. Available actions depend on the connected agent.
- **Cloustra Browser** — Work through web tasks with an agent. Take over for sign-in, confirmation or any step you want to handle yourself.
- **M Space** — Mark up documents and images. Show the agent exactly which line, table or region you want to change.
- **My Town** — Organize projects and sessions into buildings and rooms that you can return to on any screen.

## Roadmap

We want agents with different roles to divide up a project and check one another’s work. We’re also exploring remote lab instruments, embodied AI and data analysis that connects an experiment to its results. These are future directions.

## Open development

This repository contains the desktop clients, host software, web interface and build tools for Cloustra 1.3.0, based on the 1.2.244 stable release. The managed gateway runs separately. See [building](BUILDING.md), [contributing](CONTRIBUTING.md) and [third-party notices](THIRD_PARTY.md).

## License

Cloustra’s original code is available under the [MIT License](LICENSE). Bundled components keep their own [licenses](THIRD_PARTY.md), including PyMuPDF under AGPL-3.0. The license does not grant access to hosted accounts, provider subscriptions or trademarks.
