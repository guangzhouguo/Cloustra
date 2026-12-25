#!/bin/sh
set -eu
umask 077
butler_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
butler_node="$butler_root/runtime/bin/node"
if [ ! -x "$butler_node" ]; then echo 'Bundled Node runtime is missing. Extract the complete package again.' >&2; exit 1; fi
unset NODE_OPTIONS NODE_PATH
if [ -e "$butler_root/installation.json" ] || [ -L "$butler_root/installation.json" ]; then
  butler_config=$("$butler_node" "$butler_root/scripts/portable-environment.mjs")
  {
    IFS= read -r MAC_BUTLER_DATA_DIR
    IFS= read -r MAC_BUTLER_PORT
    IFS= read -r MAC_BUTLER_RELEASE_CHANNEL
  } <<EOF
$butler_config
EOF
  export MAC_BUTLER_PORT MAC_BUTLER_RELEASE_CHANNEL
else
  echo 'Installation manifest is missing. Extract the complete package again.' >&2
  exit 1
fi
if [ -z "${MAC_BUTLER_DATA_DIR:-}" ]; then
  case "$(uname -s)" in
    Darwin) MAC_BUTLER_DATA_DIR="$HOME/Library/Application Support/Mac Butler" ;;
    Linux) MAC_BUTLER_DATA_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/mac-butler" ;;
    *) echo 'This package supports macOS and Linux.' >&2; exit 1 ;;
  esac
fi
case "$MAC_BUTLER_DATA_DIR" in /*) ;; *) echo 'MAC_BUTLER_DATA_DIR must be an absolute path.' >&2; exit 1 ;; esac
mkdir -p "$MAC_BUTLER_DATA_DIR"
MAC_BUTLER_ROOT="$butler_root"
PATH="$butler_root/runtime/bin:$HOME/.local/bin:$HOME/.npm-global/bin:/opt/homebrew/bin:/usr/local/bin:${PATH:-/usr/bin:/bin}"
export MAC_BUTLER_ROOT MAC_BUTLER_DATA_DIR PATH
# Legacy portable builds have neither the loader nor its sealed assets.
# A partial current package must fail its check instead of falling back to pip.
has_managed_document_engine() {
  [ -f "$butler_root/runtime/mac-document-engine.json" ] && return 0
  [ "$(uname -s)" = Linux ] || return 1
  [ -f "$butler_root/dist/server/server/desktop-document-setup.js" ] ||
    [ -f "$butler_root/dist/server/server/document-engine.js" ] ||
    [ -f "$butler_root/dist/server/document-workers/engine.json" ] ||
    [ -f "$butler_root/dist/server/document-workers/engine.tar.xz" ]
}
check_document_engine() {
  "$butler_node" --input-type=module - <<'JS'
import {execFileSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
try {
  const root=process.env.MAC_BUTLER_ROOT,data=process.env.MAC_BUTLER_DATA_DIR;
  const server=join(root,'dist/server/server'),assets=join(root,'dist/server/document-workers');
  const setup=join(server,'desktop-document-setup.js');
  if(existsSync(setup)){
    const {checkDesktopDocuments}=await import(pathToFileURL(setup));
    const {documents,layeredImages}=await checkDesktopDocuments(root,data,assets);
    if(!documents||!layeredImages)throw Error('Document checks failed');
  }else{
    if(existsSync(join(root,'runtime/mac-document-engine.json')))throw Error('Missing Mac document setup');
    // Older payloads include the bundled engine but predate the shared check.
    const {installDocumentEngine}=await import(pathToFileURL(join(server,'document-engine.js')));
    const python=await installDocumentEngine(data,assets);
    execFileSync(python,['-I','-B','-c','import pymupdf; from PIL import Image; d=pymupdf.open(); d.new_page(); assert d.tobytes().startswith(b"%PDF"); assert Image.new("RGBA",(1,1)).size==(1,1)'],{timeout:20000});
  }
  console.log('内置 PDF 和图片组件已就绪。Bundled PDF and image engines ready.');
} catch {
  console.error('无法启动内置文档组件，请检查数据目录权限并重新解压完整安装包。Check data directory permissions and extract the complete package again.');
  process.exitCode=1;
}
JS
}
butler_action=${1:-open}
case "$butler_action" in
  start|open|restart)
    if [ "$butler_action" = restart ]; then "$butler_node" "$butler_root/scripts/lifecycle.mjs" stop; fi
    "$butler_node" "$butler_root/scripts/lifecycle.mjs" start
    if [ -f "$butler_root/scripts/cloud-inbox-login.mjs" ]; then "$butler_node" "$butler_root/scripts/cloud-inbox-login.mjs"; fi
    if [ "$butler_action" = open ]; then
      butler_url="http://127.0.0.1:${MAC_BUTLER_PORT:-4317}"
      case "$(uname -s)" in
        Darwin) /usr/bin/open "$butler_url" ;;
        Linux) if command -v xdg-open >/dev/null 2>&1 && [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]; then xdg-open "$butler_url" >/dev/null 2>&1 || true; fi ;;
      esac
      echo "Open: $butler_url"
    fi ;;
  stop) exec "$butler_node" "$butler_root/scripts/lifecycle.mjs" stop ;;
  codex-prepare|codex-start|codex-stop|codex-status)
    if [ "$(uname -s)" != Darwin ]; then
      echo 'On Linux, use the shared app-server instructions in INSTALL.md and the connection panel.' >&2; exit 1
    fi
    butler_codex_action=${butler_action#codex-}
    if [ "$butler_codex_action" = status ]; then
      exec "$butler_node" "$butler_root/scripts/codex-shared-session.mjs" status
    elif [ "$butler_codex_action" = stop ]; then
      exec "$butler_node" "$butler_root/scripts/codex-connection-install.mjs" uninstall
    else
      echo '云舱仅直连 Codex 共享守护进程。请从云舱打开 Codex，在功能状态中检查连接。'
    fi ;;
  chrome-connect) exec "$butler_node" "$butler_root/scripts/install-chrome-bridge.mjs" ;;
  diagnose)
    "$butler_node" --version
    echo "Application: $butler_root"
    echo "Data and log: $MAC_BUTLER_DATA_DIR"
    butler_codex=${MAC_BUTLER_CODEX_BIN:-}
    if [ -n "$butler_codex" ]; then
      case "$butler_codex" in /*) if [ -x "$butler_codex" ]; then "$butler_codex" --version; else echo 'MAC_BUTLER_CODEX_BIN is not executable.'; fi ;; *) echo 'MAC_BUTLER_CODEX_BIN must be an absolute path.' ;; esac
    elif command -v codex >/dev/null 2>&1; then codex --version
    elif [ "$(uname -s)" = Darwin ] && [ -x /Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex ]; then /Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex --version
    else echo 'Codex CLI not found. Install Codex and sign in on this computer; see INSTALL.md.'; fi
    if [ -f "$butler_root/runtime/documents.json" ]; then
      if has_managed_document_engine; then
        check_document_engine
      else
        "$butler_root/runtime/python/bin/python3" -I -B -c 'import pymupdf; from PIL import Image; print("Bundled PDF and image engines ready")'
      fi
      if [ -x "$butler_root/runtime/office/LibreOffice.app/Contents/MacOS/soffice" ]; then "$butler_root/runtime/office/LibreOffice.app/Contents/MacOS/soffice" --version; else echo "Optional Office conversion: install LibreOfficeKit via Application Center on macOS."; fi
    else
      if has_managed_document_engine; then
        check_document_engine
      elif [ -x "$MAC_BUTLER_DATA_DIR/pdf-editor-venv/bin/python" ]; then
        "$MAC_BUTLER_DATA_DIR/pdf-editor-venv/bin/python" -c 'import pymupdf; print("PDF engine ready")'
      else
        echo 'PDF editing: run setup-documents (requires Python 3.10+).'
      fi
      if command -v soffice >/dev/null 2>&1 || [ -x /Applications/LibreOffice.app/Contents/MacOS/soffice ]; then echo 'Office preview converter found.'; else echo 'Office PDF preview: install LibreOffice; see INSTALL.md.'; fi
    fi ;;
  setup-documents)
    if has_managed_document_engine; then
      check_document_engine
      exit 0
    elif [ -f "$butler_root/runtime/documents.json" ]; then
      "$butler_root/runtime/python/bin/python3" -I -B -c 'import pymupdf; from PIL import Image; print("Document components are included; no installation is needed.")'
      exit 0
    fi
    butler_python=${UW_PDF_PYTHON:-python3}
    "$butler_python" -c 'import sys; assert sys.version_info >= (3,10), "Python 3.10+ required"'
    "$butler_python" -m venv "$MAC_BUTLER_DATA_DIR/pdf-editor-venv"
    "$MAC_BUTLER_DATA_DIR/pdf-editor-venv/bin/python" -m pip install --index-url https://pypi.org/simple --disable-pip-version-check 'PyMuPDF==1.28.2' 'Pillow==12.3.0'
    echo 'Document engine installed. Restart Mac Butler to use it.' ;;
  *) echo 'Usage: mac-butler [open|start|stop|restart|diagnose|setup-documents|chrome-connect|codex-prepare|codex-start|codex-stop|codex-status]' >&2; exit 1 ;;
esac
