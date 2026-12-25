#!/bin/zsh
set -eu
PROJECT_DIR="$(cd -- "$(dirname -- "$0")/.." && pwd)"
for NODE_BIN in /opt/homebrew/bin/node /usr/local/bin/node; do
  if [[ -x "$NODE_BIN" ]]; then
    exec /usr/bin/env -u NODE_OPTIONS -u NODE_PATH "$NODE_BIN" "$PROJECT_DIR/scripts/lifecycle.mjs" stop
  fi
done
print -u2 '未找到 Node.js，未发送任何停止信号。'
exit 1
