#!/bin/sh
set -eu
PROJECT_DIR="$(cd -- "$(dirname -- "$0")/.." && pwd)"
for NODE_BIN in /opt/homebrew/bin/node /usr/local/bin/node "$(command -v node || true)"; do
  if [ -x "$NODE_BIN" ]; then
    exec /usr/bin/env -u NODE_OPTIONS -u NODE_PATH "$NODE_BIN" "$PROJECT_DIR/scripts/service-start.mjs"
  fi
done
printf '%s\n' '未找到 Node.js。请安装 Node.js 24.9 或更新版本后重试。' >&2
exit 1
