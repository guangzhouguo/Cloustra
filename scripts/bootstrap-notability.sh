#!/bin/sh
set -eu
project_dir=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
if [ "$(uname -s)" != Darwin ]; then
  echo '旧版 Notability .note 预览组件需要 macOS。' >&2
  exit 1
fi
swift build -c release --package-path "$project_dir/vendor/notability-to-pdf" --scratch-path "$project_dir/.local/notability-build"
mkdir -p "$project_dir/.local/notability/bin"
cp "$project_dir/.local/notability-build/release/notability-convert" "$project_dir/.local/notability/bin/notability-convert"
chmod 755 "$project_dir/.local/notability/bin/notability-convert"
echo 'Notability .note 预览组件已安装。'
