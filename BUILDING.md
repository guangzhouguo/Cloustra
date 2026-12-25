# Build Cloustra · 构建云舱

Use a clean Git checkout of the release tag. The stable build verifies the package version, tag, commit and its ancestry on origin/main. A ZIP without Git metadata is suitable for reading the source, but cannot satisfy these checks.

请从 Git 克隆完整仓库。稳定构建核对版本号、标签、提交和 origin/main 的提交历史。GitHub 的源码压缩包没有 Git 历史，可供阅读，稳定构建请使用克隆的仓库。

Use Node.js 24.19.0 with npm. Install a C compiler on Linux and the Xcode command line tools on macOS. For Windows use a short checkout path and Git with long paths enabled. The Windows and Linux [build workflow](.github/workflows/stable-installers.yml) contains the full build and smoke checks.

使用 Node.js 24.19.0 和 npm。Linux 需要 C 编译器，macOS 需要 Xcode 命令行工具。Windows 建议使用较短的路径并启用 Git 长路径支持。Windows 和 Linux 的完整打包与验证步骤见[构建工作流](.github/workflows/stable-installers.yml)。

```sh
git clone --branch v1.3.0 https://github.com/guangzhouguo/Cloustra.git
cd Cloustra
npm ci
npm ci --prefix native/desktop
npm run typecheck
node scripts/stable-installers.mjs public-key
npm run build:stable -- --tag v1.3.0
```

## macOS · Apple silicon

```sh
node scripts/build-portable.mjs --skip-build --platform darwin --arch arm64 --out output/portable
```

The packager fetches pinned runtimes and creates a DMG with an ad hoc signature. Distribution signing and notarization are separate steps. 打包脚本会下载指定版本的运行环境并生成临时签名的 DMG。正式开发者签名和公证需另行办理。

## Linux · amd64

```sh
node scripts/package-linux.mjs --update-public-key .local/stable-public.pem --account-origin https://124.222.223.85 --out "$PWD/output/linux"
```

## Windows · x64

Use Windows PowerShell with Inno Setup 7.1.1 x64 and the .NET Framework C# compiler available. Set CLOUSTRA_ISCC to the installed ISCC.exe. 在 PowerShell 中指定 Inno Setup 编译器路径。具体版本和校验值见构建工作流。

```powershell
$env:CLOUSTRA_WINDOWS_STABLE_PUBLIC_KEY = (Resolve-Path .local/stable-public.pem).Path
npm run package:windows:stable -- --external-signing --account-origin=https://124.222.223.85
npm run package:windows:installer:stable -- --external-signing
```

## Local development · 本地开发

Use a separate checkout with the same dependencies for development builds. Run `npm run build` and `npm start`. To test the desktop connection logic, run `node --test native/desktop/test/account-host-connection.test.mjs native/desktop/test/accounts.test.mjs`. The managed gateway service, operator tools and signing credentials are outside this repository. Building an installer does not grant gateway administration or update signing privileges.

开发构建请使用独立工作目录并安装同样的依赖。运行 `npm run build` 和 `npm start`。桌面接入测试命令见上。此仓库不包含托管网关服务、运维工具及签名凭据。自行构建安装包不会授予管理网关或签发官方更新的权限。
