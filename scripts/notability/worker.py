"""Isolated import worker. Never modifies the source or executes archive contents."""
import json
import math
import os
from pathlib import Path, PurePosixPath
import plistlib
import resource
import stat
import subprocess
import sys
import tempfile
import zipfile

MAX_EXPANDED = 100 * 1024 * 1024


def members(archive):
    entries, total, names = archive.infolist(), 0, set()
    if len(entries) > 4096:
        raise ValueError('Notability 文件中的资源过多。')
    for entry in entries:
        name = entry.filename
        path = PurePosixPath(name)
        if not name or name.startswith('/') or '\\' in name or '\x00' in name or ':' in name or any(part in ('.', '..', '') for part in name.rstrip('/').split('/')) or name.casefold() in names:
            raise ValueError('Notability 压缩包路径无效。')
        names.add(name.casefold())
        mode = entry.external_attr >> 16
        if stat.S_IFMT(mode) not in (0, stat.S_IFREG, stat.S_IFDIR) or entry.flag_bits & 1 or entry.compress_type not in (0, 8):
            raise ValueError('Notability 压缩包包含不支持的资源类型。')
        total += entry.file_size
        if entry.file_size > 32 * 1024 * 1024 or total > MAX_EXPANDED:
            raise ValueError('Notability 文件展开后过大，请拆分笔记后重试。')
    return entries


def read(archive, name, limit=32 * 1024 * 1024):
    info = archive.getinfo(name)
    if info.file_size > limit:
        raise ValueError('Notability 内容过大。')
    with archive.open(name) as stream:
        result = stream.read(limit + 1)
    if len(result) != info.file_size or len(result) > limit:
        raise ValueError('Notability 资源长度无效。')
    return result


def check_archive_graph(data):
    if not data.startswith((b'bplist00', b'<?xml')):
        raise ValueError('Notability Session.plist 格式无效。')
    tree = plistlib.loads(data)
    objects = tree.get('$objects') if isinstance(tree, dict) else None
    if not isinstance(objects, list) or not objects or len(objects) > 50000 or not isinstance(tree.get('$top'), dict):
        raise ValueError('Notability 对象结构无效。')
    visiting, complete, budget = set(), set(), [0]
    def walk(value, depth=0):
        budget[0] += 1
        if depth > 64 or budget[0] > 500000:
            raise ValueError('Notability 对象结构过于复杂。')
        if isinstance(value, plistlib.UID) or isinstance(value, dict) and 'CF$UID' in value:
            index = value.data if isinstance(value, plistlib.UID) else value['CF$UID']
            if not isinstance(index, int) or index < 0 or index >= len(objects) or index in visiting:
                raise ValueError('Notability 对象引用无效或循环。')
            if index in complete:
                return
            visiting.add(index);walk(objects[index], depth + 1);visiting.remove(index);complete.add(index)
        elif isinstance(value, dict):
            for key, child in value.items():
                if key == 'numcurves' and (not isinstance(child, int) or child < 0 or child > 50000):
                    raise ValueError('Notability 笔迹数量无效。')
                walk(child, depth + 1)
        elif isinstance(value, list):
            for child in value:
                walk(child, depth + 1)
        elif isinstance(value, float) and not math.isfinite(value):
            raise ValueError('Notability 数值无效。')
    walk(tree['$top'])


def run(request):
    source, output = Path(request['input']), Path(request['output'])
    if not source.is_file() or not 0 < source.stat().st_size <= 50 * 1024 * 1024:
        raise ValueError('请选择不超过 50 MB 的 Notability 导出文件。')
    if not zipfile.is_zipfile(source):
        raise ValueError('不是 Notability ZIP 导出文件；其他应用的 .note 文件不受支持。')
    with zipfile.ZipFile(source) as archive:
        entries = members(archive)
        sessions = [e.filename for e in entries if PurePosixPath(e.filename).name == 'Session.plist']
        bundles = [e.filename for e in entries if PurePosixPath(e.filename).name == 'noteBundle']
        if len(sessions) + len(bundles) != 1:
            raise ValueError('无法确定 Notability 笔记内容，请重新导出单份笔记。')
        if bundles:
            root = str(PurePosixPath(bundles[0]).parent)
            prefix = '' if root == '.' else root + '/'
            if any(e.filename.startswith(prefix + 'assets/') and not e.is_dir() for e in entries):
                raise ValueError('此 NTB 含有 PDF、图片或音频资源，请从 Notability 导出 PDF 后打开。')
            from ntb import render
            warnings = render(read(archive, bundles[0], 16 * 1024 * 1024), str(output))
            kind = 'ntb'
        else:
            converter = request['converter']
            if not os.path.isfile(converter) or not os.access(converter, os.X_OK):
                raise ValueError('Notability 预览组件尚未安装，请在 Mac 运行 sh scripts/bootstrap-notability.sh。')
            check_archive_graph(read(archive, sessions[0], 8 * 1024 * 1024))
            with tempfile.TemporaryDirectory(prefix='notability-', dir=output.parent) as folder:
                for entry in entries:
                    destination = Path(folder, entry.filename)
                    if entry.is_dir():
                        destination.mkdir(parents=True, exist_ok=True)
                    else:
                        destination.parent.mkdir(parents=True, exist_ok=True)
                        destination.write_bytes(read(archive, entry.filename))
                        destination.chmod(0o600)
                bundle = Path(folder, sessions[0]).parent
                result = subprocess.run([converter, str(bundle), str(output)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=35)
                if result.returncode:
                    raise ValueError('此 Notability 笔记无法完整转换，请从 Notability 导出 PDF 后打开；原文件未修改。')
            kind = 'note'
            warnings = ['实验转换：文字排版、笔压及部分图形可能与 Notability 不同；录音保留在原文件中，不在预览中播放。']
    import pymupdf
    with pymupdf.open(output) as pdf:
        if not 1 <= pdf.page_count <= 200 or output.stat().st_size > 50 * 1024 * 1024:
            raise ValueError('Notability 预览过大，请拆分为不超过 200 页的笔记。')
    return {'kind': kind, 'warnings': warnings}


if __name__ == '__main__':
    resource.setrlimit(resource.RLIMIT_CPU, (40, 40))
    resource.setrlimit(resource.RLIMIT_FSIZE, (60 * 1024 * 1024, 60 * 1024 * 1024))
    try:
        print(json.dumps({'ok': True, 'result': run(json.load(sys.stdin))}, ensure_ascii=False))
    except Exception as error:
        message = str(error) if isinstance(error, ValueError) and any('\u4e00' <= ch <= '\u9fff' for ch in str(error)) else 'Notability 文件损坏、包含不支持的结构或转换超时，请使用 PDF 导出。'
        print(json.dumps({'ok': False, 'error': message}, ensure_ascii=False))
