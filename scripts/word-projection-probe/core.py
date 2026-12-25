"""Disposable experiment: Mac-owned OOXML, small browser projection and text splices.

This is not a complete Word engine or a production source-file coordinator.
It only opens the explicitly selected DOCX; the bundled server selects a test file.
"""
import copy
import hashlib
import io
import json
import os
from pathlib import Path
import re
import sqlite3
import zlib
import tempfile
import threading
import zipfile
import xml.etree.ElementTree as ET
from xml.sax.saxutils import quoteattr

W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
W14 = 'http://schemas.microsoft.com/office/word/2010/wordml'
NS = {'w': W}
ET.register_namespace('w', W)
ET.register_namespace('w14', W14)


def tag(name):
    return '{'+W+'}'+name


def digest(value):
    return hashlib.sha256(value.encode() if isinstance(value, str) else value).hexdigest()


class ProjectionError(Exception):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def leaves(paragraph):
    for node in paragraph.iter():
        if node.tag == tag('t'):
            yield node, node.text or ''
        elif node.tag in (tag('br'), tag('cr')):
            yield node, '\n'
        elif node.tag == tag('tab'):
            yield node, '\t'


def paragraph_text(paragraph):
    return ''.join(text for _, text in leaves(paragraph))


def editable(paragraph):
    blocked = {tag(name) for name in ('drawing', 'object', 'pict', 'fldChar', 'instrText', 'sdt', 'ins', 'del', 'fldSimple')}
    return not any(node.tag in blocked for node in paragraph.iter())


def splice(paragraph, start, count, inserted):
    """Change only overlapping text leaves, preserving unrelated runs and run styles."""
    parts = list(leaves(paragraph))
    if not parts:
        run = ET.SubElement(paragraph, tag('r'))
        leaf = ET.SubElement(run, tag('t'))
        parts = [(leaf, '')]
    parents = {child: parent for parent in paragraph.iter() for child in parent}
    cursor = 0
    did_insert = False
    end = start + count
    for node, text in parts:
        a, b = cursor, cursor + len(text)
        cursor = b
        if b < start or a > end:
            continue
        prefix = text[:max(0, min(len(text), start-a))]
        suffix = text[max(0, min(len(text), end-a)):]
        middle = inserted if not did_insert and a <= start <= b else ''
        if not did_insert and a <= start <= b:
            did_insert = True
        replacement = prefix + middle + suffix
        parent = parents[node]
        index = list(parent).index(node)
        parent.remove(node)
        for offset, piece in enumerate(re.split(r'(\n|\t)', replacement)):
            if piece in ('\n', '\t'):
                item = ET.Element(tag('br' if piece == '\n' else 'tab'))
            else:
                item = ET.Element(tag('t'), dict(node.attrib) if node.tag == tag('t') else {})
                item.set('{http://www.w3.org/XML/1998/namespace}space', 'preserve')
                item.text = piece
            parent.insert(index+offset, item)


class ProjectionStore:
    def __init__(self, path):
        self.path = Path(path).resolve()
        self.file_id = digest(str(self.path))[:24]
        self.lock = threading.RLock()
        self.receipts = sqlite3.connect(str(self.path)+'.receipts.sqlite3')
        self.receipts.execute('PRAGMA synchronous=FULL')
        self.receipts.execute('CREATE TABLE IF NOT EXISTS receipts (id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, result BLOB)')
        self.receipts.commit()

    def _read(self):
        data = self.path.read_bytes()
        if len(data) > 10*1024*1024:
            raise ProjectionError('原型仅测试 10 MB 以内 DOCX。', 413)
        archive = zipfile.ZipFile(io.BytesIO(data))
        info = archive.infolist()
        if len(info) > 2000 or len({i.filename for i in info}) != len(info) or sum(i.file_size for i in info) > 50*1024*1024:
            archive.close()
            raise ProjectionError('DOCX 包体不适用于本次实验。', 413)
        xml = archive.read('word/document.xml')
        if b'<!DOCTYPE' in xml.upper() or b'<!ENTITY' in xml.upper():
            archive.close()
            raise ProjectionError('不支持带实体声明的文档。')
        namespaces = dict(item for _, item in ET.iterparse(io.BytesIO(xml), events=['start-ns']))
        root = ET.fromstring(xml)
        paragraphs = root.findall('.//w:p', NS)
        if len(paragraphs) > 1000:
            archive.close()
            raise ProjectionError('原型最多投影 1000 个段落。', 413)
        targets = {}
        for index, paragraph in enumerate(paragraphs):
            ident = 'p:'+paragraph.get('{'+W14+'}paraId', 'position-'+str(index))
            if ident in targets:
                archive.close()
                raise ProjectionError('段落标识重复，不能安全映射。', 422)
            targets[ident] = paragraph
        return data, archive, root, targets, namespaces

    def _projection(self, data, root, targets):
        ids = {id(node): ident for ident, node in targets.items()}
        blocks = []
        for ident, paragraph in targets.items():
            align = paragraph.find('w:pPr/w:jc', NS)
            style = paragraph.find('w:pPr/w:pStyle', NS)
            spans = []
            for run in paragraph.findall('.//w:r', NS):
                props = run.find('w:rPr', NS)
                span = {'text': paragraph_text(run)}
                if props is not None:
                    span['bold'] = props.find('w:b', NS) is not None
                    span['italic'] = props.find('w:i', NS) is not None
                    color = props.find('w:color', NS)
                    if color is not None and re.fullmatch(r'[a-fA-F0-9]{6}', color.get(tag('val'), '')):
                        span['color'] = '#'+color.get(tag('val'))
                spans.append(span)
            blocks.append({'id': ident, 'text': paragraph_text(paragraph), 'editable': editable(paragraph),
                           'align': align.get(tag('val'), 'left') if align is not None else 'left',
                           'heading': bool(style is not None and re.search(r'heading|标题', style.get(tag('val'), ''), re.I)), 'spans': spans})
        layout = []
        body = root.find('w:body', NS)
        for node in body:
            if node.tag == tag('p'):
                layout.append({'type': 'paragraph', 'id': ids[id(node)]})
            elif node.tag == tag('tbl'):
                rows = []
                for row in node.findall('w:tr', NS):
                    rows.append([[ids[id(p)] for p in cell.findall('.//w:p', NS)] for cell in row.findall('w:tc', NS)])
                layout.append({'type': 'table', 'rows': rows})
        projected = {item['id'] for item in layout if item['type'] == 'paragraph'}
        for item in layout:
            if item['type'] == 'table':
                projected.update(ident for row in item['rows'] for cell in row for ident in cell)
        layout.extend({'type': 'paragraph', 'id': ident} for ident in targets if ident not in projected)
        return {'fileId': self.file_id, 'name': self.path.name, 'revision': digest(data), 'blocks': blocks, 'layout': layout}

    def snapshot(self):
        with self.lock:
            data, archive, root, targets, _ = self._read()
            try:
                return self._projection(data, root, targets)
            finally:
                archive.close()

    def apply(self, request):
        if not isinstance(request, dict) or set(request) != {'requestId', 'operations'}:
            raise ProjectionError('修改请求格式无效。')
        request_id, operations = request['requestId'], request['operations']
        if not isinstance(request_id, str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,128}', request_id):
            raise ProjectionError('修改编号无效。')
        if not isinstance(operations, list) or not 1 <= len(operations) <= 100:
            raise ProjectionError('每批修改应为 1 至 100 项。')
        fingerprint = digest(json.dumps(request, ensure_ascii=False, sort_keys=True))
        with self.lock:
            previous = self.receipts.execute('SELECT fingerprint,result FROM receipts WHERE id=?',(request_id,)).fetchone()
            if previous:
                if previous[0] != fingerprint:
                    raise ProjectionError('同一编号不能用于不同修改。', 409)
                if previous[1] is None:
                    raise ProjectionError('上次写回状态不确定，请核对 Mac 测试文件；本编号不会再次执行。', 422)
                return json.loads(zlib.decompress(previous[1]))
            data, archive, root, targets, namespaces = self._read()
            temporary = None
            try:
                seen = set()
                for op in operations:
                    if not isinstance(op, dict) or set(op) != {'targetId', 'beforeHash', 'start', 'deleteCount', 'insertText'}:
                        raise ProjectionError('编辑操作格式无效。')
                    ident = op['targetId']
                    if not isinstance(ident, str) or ident in seen or ident not in targets:
                        raise ProjectionError('编辑位置已变化，请核对文档。', 409)
                    seen.add(ident)
                    paragraph = targets[ident]
                    original = paragraph_text(paragraph)
                    if digest(original) != op['beforeHash']:
                        raise ProjectionError('Mac 与本地修改了同一段，修改已保留待核对。', 409)
                    start, count, inserted = op['start'], op['deleteCount'], op['insertText']
                    if type(start) is not int or type(count) is not int or start < 0 or count < 0 or start+count > len(original):
                        raise ProjectionError('编辑范围无效。')
                    if not isinstance(inserted, str) or len(inserted) > 20000 or re.search(r'[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]', inserted):
                        raise ProjectionError('输入文本无效或过长。')
                    if not editable(paragraph):
                        raise ProjectionError('此实验暂不修改含动态域、修订或图片的段落。', 422)
                    splice(paragraph, start, count, inserted)
                for prefix, uri in namespaces.items():
                    if prefix != 'xml' and not re.fullmatch(r'ns\d+', prefix):
                        ET.register_namespace(prefix, uri)
                xml = ET.tostring(root, encoding='unicode')
                cut = xml.index('>')
                opening = xml[:cut]
                for prefix, uri in namespaces.items():
                    attribute = 'xmlns'+(':'+prefix if prefix else '')
                    if prefix != 'xml' and not re.search(r'\s'+re.escape(attribute)+r'=', opening):
                        opening += ' '+attribute+'='+quoteattr(uri)
                encoded = ('<?xml version="1.0" encoding="UTF-8"?>'+opening+xml[cut:]).encode()
                output = io.BytesIO()
                with zipfile.ZipFile(output, 'w') as saved:
                    for info in archive.infolist():
                        saved.writestr(info, encoded if info.filename == 'word/document.xml' else archive.read(info.filename))
                # Validate the generated XML before replacing the source file.
                ET.fromstring(encoded)
                updated = output.getvalue()
                backups = self.path.parent / 'backups'
                backups.mkdir(exist_ok=True)
                backup = backups / (digest(data)+'.docx')
                if not backup.exists():
                    backup.write_bytes(data)
                handle, temporary = tempfile.mkstemp(prefix='.projection-', dir=self.path.parent)
                with os.fdopen(handle, 'wb') as stream:
                    stream.write(updated)
                    stream.flush()
                    os.fsync(stream.fileno())
                # Guards normal external edits; production needs native file coordination.
                if digest(self.path.read_bytes()) != digest(data):
                    raise ProjectionError('Mac 源文件刚刚更新，本批未覆盖。', 409)
                # Reserve the ID durably before touching the DOCX. A crash leaves an
                # uncertain receipt that is refused rather than applying twice.
                self.receipts.execute('INSERT INTO receipts(id,fingerprint) VALUES (?,?)',(request_id,fingerprint))
                self.receipts.commit()
                os.replace(temporary, self.path)
                temporary = None
                result = self._projection(updated, root, targets)
                packed = zlib.compress(json.dumps(result,ensure_ascii=False,separators=(',',':')).encode())
                self.receipts.execute('UPDATE receipts SET result=? WHERE id=?',(packed,request_id))
                self.receipts.commit()
                return copy.deepcopy(result)
            finally:
                archive.close()
                if temporary is not None:
                    Path(temporary).unlink(missing_ok=True)
