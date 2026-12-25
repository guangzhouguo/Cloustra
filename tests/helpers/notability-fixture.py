"""Generated, non-personal .note fixture for conversion and hostile-input checks."""
import io
import json
import plistlib
import struct
import sys
import zipfile
from pathlib import Path
import pymupdf
from PIL import Image

output, mode = Path(sys.argv[1]), sys.argv[2] if len(sys.argv) > 2 else 'valid'
with pymupdf.open() as pdf:
    for number in (1, 2):
        page = pdf.new_page(width=612, height=792)
        page.insert_text((60, 80), f'Background page {number}', fontsize=20)
    pdf_bytes = pdf.tobytes()
image = io.BytesIO();Image.new('RGB', (64, 64), '#229933').save(image, format='PNG')
filename = '../../outside.pdf' if mode == 'reference' else 'base.pdf'
rich = {
    'reflowState': {'pageWidthInDocumentCoordsKey': 612.0},
    'attributedString': {'NS.object.0': 'Typed note text\n中文笔记测试'},
    'pageLayoutArray': {'NS.objects': [
        {'kPageLayoutDocumentPageNumberKey': i, 'kPageLayoutPDFPageNumberKey': i,
         'kPageLayoutPDFFileNameKey': filename} for i in (1, 2)]},
    'Handwriting Overlay': {'SpatialHash': {
        'numcurves': 2, 'numpoints': 8,
        'curvespoints': struct.pack('<16f', 60, 220, 100, 160, 180, 260, 230, 210, 60, 850, 130, 800, 200, 900, 270, 850),
        'curvesnumpoints': struct.pack('<2i', 4, 4),
        'curveswidth': struct.pack('<2f', 4, 5),
        'curvescolors': bytes([230, 30, 40, 255, 20, 60, 220, 255]),
        'curvesstyles': bytes([3, 3])}},
    'mediaObjects': {'NS.objects': [{'contentSnapshot': {'relativePath': 'Images/photo.png'},
        'documentOrigin': '{350, 250}', 'unscaledContentSize': '{100, 100}', 'charIdx': 1, 'zIndex': 1}]}
}
archive = {'$archiver': 'GLKeyedArchiver', '$version': 100000, '$top': {'$0': plistlib.UID(1)}, '$objects': ['$null', {'richText': rich}]}
if mode == 'cycle': archive['$objects'][1]['cycle'] = plistlib.UID(1)
if mode == 'cycle-extra': archive['$objects'][1]['cycle'] = {'CF$UID': 1, 'extra': True}
if mode == 'nested-uid': archive['$objects'][1]['cycle'] = {'CF$UID': {'CF$UID': 1}}
if mode == 'oversize-count': rich['Handwriting Overlay']['SpatialHash']['numcurves'] = 10**12
if mode == 'bad-pdf': pdf_bytes = b'not a PDF'
with zipfile.ZipFile(output, 'w', zipfile.ZIP_DEFLATED) as z:
    z.writestr('DifferentName/Session.plist', plistlib.dumps(archive, fmt=plistlib.FMT_BINARY))
    z.writestr('DifferentName/PDFs/base.pdf', pdf_bytes)
    z.writestr('DifferentName/Images/photo.png', image.getvalue())
    if mode == 'traversal': z.writestr('../outside.txt', 'must not be extracted')
    if mode == 'symlink':
        info = zipfile.ZipInfo('DifferentName/Images/link');info.create_system = 3;info.external_attr = 0o120777 << 16;z.writestr(info, '/etc/passwd')
    if mode == 'duplicate': z.writestr('differentname/images/PHOTO.png', image.getvalue())
    if mode == 'ambiguous': z.writestr('Other/Session.plist', plistlib.dumps(archive, fmt=plistlib.FMT_BINARY))
