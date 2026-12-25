"""Build and smoke-test a relocatable, reproducible document runtime from pinned inputs."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import zipfile

os.umask(0o077)
workers = Path(sys.argv[1])
target = sys.argv[2]
source = Path(sys.prefix)
dest = workers if target == 'install' else source.parent / 'document-engine'
(dest / 'bin').mkdir(parents=True)
stdlib = dest / 'lib/python3.12'
shutil.copytree(source / 'lib/python3.12', stdlib, ignore=shutil.ignore_patterns(
    'site-packages', 'ensurepip', 'venv', 'idlelib', 'tkinter', 'turtledemo', '__pycache__', '*.pyc', 'config-*'))
shutil.copyfile(source / 'bin/python3.12', dest / 'bin/python3.12')
for lib in (source / 'lib').glob('libpython3.12.*'):
    if not lib.is_symlink() and not lib.name.endswith('.a'):
        shutil.copyfile(lib, dest / 'lib' / lib.name)
# Keep licenses and the wheels' original dist-info. Never copy the builder's site packages.
for license_file in source.rglob('LICENSE*'):
    if license_file.is_file() and 'site-packages' not in license_file.parts:
        output = dest / license_file.relative_to(source)
        output.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(license_file, output)
for wheel in sys.argv[3:]:
    with zipfile.ZipFile(wheel) as archive:
        archive.extractall(stdlib / 'site-packages')

# Keep script-local imports while ignoring the user's Python configuration and caches.
(dest / 'bin/python').write_text('#!/bin/sh\nexec "${0%/*}/python3.12" -E -s -B -X utf8 "$@"\n')
for name in ('bin/python', 'bin/python3.12'):
    (dest / name).chmod(0o700)
# The Mac installer checks native loading only after verifying the final tree.
if target == 'install':
    sys.exit(0)

subprocess.run([dest / 'bin/python', '-I', '-c', """
from pathlib import Path
import sys, pymupdf, PIL
from PIL import Image
for module in (pymupdf, PIL):
    assert Path(module.__file__).resolve().is_relative_to(Path(sys.prefix).resolve())
doc = pymupdf.open()
doc.new_page()
assert doc.tobytes().startswith(b'%PDF')
assert Image.new('RGBA', (1, 1)).size == (1, 1)
"""], check=True)

payload = workers / 'engine.tar.xz'
files = {}
with tarfile.open(payload, 'w:xz', preset=6) as bundle:
    for path in sorted(dest.rglob('*')):
        if path.is_dir():
            continue
        name = path.relative_to(dest).as_posix()
        if path.is_symlink() or not path.is_file():
            raise ValueError(name)
        info = tarfile.TarInfo(name)
        info.mode = 0o700 if name.startswith('bin/') else 0o600
        info.size = path.stat().st_size
        with path.open('rb') as stream:
            files[name] = hashlib.file_digest(stream, 'sha256').hexdigest()
            stream.seek(0)
            bundle.addfile(info, stream)
manifest = dict(target=target, sha256=hashlib.sha256(payload.read_bytes()).hexdigest(), files=files)
(workers / 'engine.json').write_text(json.dumps(manifest, separators=(',', ':')) + '\n')
print('Document engine:', target, len(files), 'files,', payload.stat().st_size, 'bytes')
