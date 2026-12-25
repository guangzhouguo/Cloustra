#!/bin/sh
set -eu
unset ELECTRON_RUN_AS_NODE NODE_OPTIONS NODE_PATH
sync_launch_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)
sync_sandbox_valid() {
  [ -f "$1" ] && [ -x "$1" ] && [ "$(stat -Lc %u "$1")" = 0 ] || return 1
  sync_sandbox_mode=$(stat -Lc %a "$1")
  [ "$((0$sync_sandbox_mode & 04022))" -eq 2048 ]
}
if [ -n "${CHROME_DEVEL_SANDBOX:-}" ]; then
  sync_sandbox_valid "$CHROME_DEVEL_SANDBOX" || { echo 'CHROME_DEVEL_SANDBOX 必须是 root 拥有、不可被其他用户写入的 setuid 沙箱助手。' >&2; exit 1; }
else
  for sync_sandbox_path in /opt/google/chrome/chrome-sandbox /usr/lib/chromium/chrome-sandbox /usr/lib/chromium-browser/chrome-sandbox; do
    if sync_sandbox_valid "$sync_sandbox_path"; then CHROME_DEVEL_SANDBOX=$sync_sandbox_path; export CHROME_DEVEL_SANDBOX; break; fi
  done
fi
exec "$sync_launch_dir/CloustraSync" "$@"
