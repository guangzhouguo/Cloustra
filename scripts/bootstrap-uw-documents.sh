#!/bin/sh
set -eu
# The document engine is isolated from the user's Python installation.
project_dir=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
environment="$project_dir/.local/pdf-editor-venv"
usable_python() { "$1" -c 'import sys, venv; assert sys.version_info >= (3,10)' >/dev/null 2>&1; }
python_bin=
for candidate in "${UW_PDF_PYTHON:-}" "$environment/bin/python" "$project_dir/.local/python-runtime/bin/python3" "$project_dir/.local/python-bin/python3.12" python3 python3.12 python3.13 python3.14; do
  if [ -n "$candidate" ] && usable_python "$candidate"; then
    python_bin=$candidate
    break
  fi
done
if [ -z "$python_bin" ]; then
  echo '需要 Python 3.10 或更高版本。请安装后设置 UW_PDF_PYTHON，再运行此脚本。' >&2
  exit 1
fi
# A migrated venv can contain dangling symlinks; -x alone misses that case.
# Preserve it for diagnosis instead of clearing it or following old machine paths.
if ! usable_python "$environment/bin/python"; then
  if [ -e "$environment" ] || [ -L "$environment" ]; then
    backup="$environment.unavailable-$(date +%Y%m%d-%H%M%S)-$$"
    mv "$environment" "$backup"
    echo "已保留旧环境：$backup"
  fi
  "$python_bin" -m venv "$environment"
fi
"$environment/bin/python" -m pip install --index-url https://pypi.org/simple --disable-pip-version-check 'PyMuPDF==1.28.2' 'Pillow==12.3.0'
"$environment/bin/python" -c 'import pymupdf; from PIL import Image; d=pymupdf.open(); d.new_page(); assert d.tobytes().startswith(b"%PDF"); assert Image.new("RGBA",(1,1)).size == (1,1); print("文档与图层处理环境验证通过")'
