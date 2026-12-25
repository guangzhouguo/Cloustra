"""Bounded single-page ink reader; adapted from inkterop (see INKTEROP-LICENSE).
Reject unsupported events instead of presenting an incomplete note as complete.
"""
import math
import struct

class Table:
    def __init__(self, buf, pos):
        self.buf, self.pos = buf, pos
        vpos = pos - self.unpack('<i', pos)[0]
        size, object_size = self.unpack('<HH', vpos)
        if size < 4 or size > 132 or size % 2 or object_size < 4:
            raise ValueError('Invalid FlatBuffers table')
        self.read(pos, object_size)
        self.slots = self.unpack('<' + 'H' * ((size - 4) // 2), vpos + 4)
        if any(slot and (slot < 4 or slot >= object_size) for slot in self.slots):
            raise ValueError('Invalid FlatBuffers field')
    def read(self, p, size):
        if p < 0 or size < 0 or p + size > len(self.buf):
            raise ValueError('Truncated FlatBuffers data')
        return self.buf[p:p + size]
    def unpack(self, fmt, p):
        return struct.unpack(fmt, self.read(p, struct.calcsize(fmt)))
    def field(self, i):
        return self.pos + self.slots[i] if i < len(self.slots) and self.slots[i] else None
    def scalar(self, i, fmt, default=None):
        p = self.field(i)
        return default if p is None else self.unpack(fmt, p)[0]
    def floats(self, i, n, default=None):
        p = self.field(i)
        return default if p is None else self.unpack('<' + 'f' * n, p)
    def raw(self, i, n, default=None):
        p = self.field(i)
        return default if p is None else self.read(p, n)
    def indirect(self, i):
        p = self.field(i)
        return None if p is None else p + self.unpack('<I', p)[0]
    def table(self, i):
        p = self.indirect(i)
        return None if p is None else Table(self.buf, p)
    def vector(self, i, tables=False):
        p = self.indirect(i)
        if p is None:
            return None
        size = self.unpack('<I', p)[0]
        if size > (50000 if tables else 8 * 1024 * 1024):
            raise ValueError('FlatBuffers vector too large')
        self.read(p + 4, size * (4 if tables else 1))
        return [p + 4 + k * 4 + self.unpack('<I', p + 4 + k * 4)[0] for k in range(size)] if tables else self.read(p + 4, size)


def finite(values, maximum=1000000):
    if not all(math.isfinite(v) and abs(v) <= maximum for v in values):
        raise ValueError('Invalid note coordinates')


def cubic(blob):
    if len(blob) < 14:
        raise ValueError('Truncated ink')
    fmt, count, command = struct.unpack_from('<BHB', blob)
    if fmt not in (0, 1) or command != 3 or count < 2:
        raise ValueError('Unsupported ink encoding')
    pos, pair_size, pair_format = (12, 8, '<2f') if fmt else (8, 4, '<2e')
    stride = 7 + pair_size * 3
    if len(blob) != pos + (count - 1) * stride + 6 or count > 10000:
        raise ValueError('Unsupported ink framing')
    result = []
    for _ in range(count - 1):
        width, other, alpha, command = struct.unpack_from('<eeBH', blob, pos)
        # Eraser breaks have move commands. Never reconnect erased fragments.
        if command != 0 or other != 1:
            raise ValueError('Erased or unsupported ink path')
        points = [struct.unpack_from(pair_format, blob, pos + 7 + pair_size * k) for k in range(3)]
        finite([width, *[v for xy in points for v in xy]])
        if width <= 0 or width > 100:
            raise ValueError('Invalid ink width')
        result.append((points, width, alpha / 255))
        pos += stride
    return result


def render(buf, output):
    import pymupdf as fitz
    if len(buf) < 8 or len(buf) > 16 * 1024 * 1024:
        raise ValueError('Invalid noteBundle size')
    root = Table(buf, struct.unpack_from('<I', buf)[0])
    ops = root.vector(6, tables=True)
    if not ops:
        raise ValueError('No supported note operations')
    size, strokes, page_ref = (612.0, 792.0), [], None
    total_segments = 0
    for position in ops:
        op = Table(buf, position)
        kind, payload = op.scalar(4, '<B'), op.table(5)
        if kind not in (1, 3, 15) or payload is None:
            raise ValueError('此 NTB 含有尚未支持的文字、图形或编辑记录，请从 Notability 导出 PDF 后打开。')
        if kind == 1:
            settings = payload.table(1)
            attributes = settings.table(0) if settings else None
            if attributes:
                size = attributes.floats(3, 2, size)
            continue
        if kind == 3:
            if payload.scalar(2, '<I') != 2 or payload.field(0) is not None or payload.field(1) is not None:
                raise ValueError('Unsupported page operation')
            continue
        ref = payload.raw(0, 12)
        if ref is None or page_ref is not None and ref != page_ref:
            raise ValueError('此 NTB 的多页结构尚未支持，请从 Notability 导出 PDF 后打开。')
        page_ref = ref
        # Only the proven simple, untransformed ink subset is enabled.
        if any(payload.field(i) is not None for i in (2, 3, 6, 10, 11, 12, 13)):
            raise ValueError('此 NTB 含有变换或其他笔迹样式，请从 Notability 导出 PDF 后打开。')
        origin, color = payload.floats(1, 2), payload.raw(7, 4)
        width, tool = payload.scalar(8, '<f'), payload.scalar(4, '<B', 0)
        if origin is None or color is None or width is None or tool not in (0, 1, 2):
            raise ValueError('Unsupported ink attributes')
        finite([*origin, width]);finite(size, 10000)
        if width <= 0 or width > 200 or min(size) < 1:
            raise ValueError('Invalid ink geometry')
        segments = cubic(payload.vector(9) or b'')
        total_segments += len(segments)
        if total_segments > 100000:
            raise ValueError('Too many ink segments')
        if any(not (-20 <= xy[0] + origin[0] <= size[0] + 20 and -20 <= xy[1] + origin[1] <= size[1] + 20) for points, _, _ in segments for xy in points):
            raise ValueError('此 NTB 的笔迹超出已识别页面，请从 Notability 导出 PDF 后打开。')
        strokes.append((origin, color, width, segments))
    if not strokes:
        raise ValueError('NTB 中没有已支持的笔迹，请使用 Notability 的 PDF 导出。')
    finite(size, 10000)
    with fitz.open() as pdf:
        page = pdf.new_page(width=size[0], height=size[1])
        for origin, rgba, base_width, segments in strokes:
            start = fitz.Point(*origin)
            # Keep constant-width translucent strokes in one path: separate
            # segment caps would create darker dots at every highlighter join.
            shape, style = None, None
            def finish(shape, style):
                if shape is not None:
                    shape.finish(color=tuple(c / 255 for c in rgba[:3]), width=base_width * style[0],
                                 stroke_opacity=rgba[3] / 255 * style[1], lineCap=1, lineJoin=1)
                    shape.commit()
            for points, width, alpha in segments:
                if style != (width, alpha):
                    finish(shape, style);shape = page.new_shape();style = (width, alpha)
                coords = [fitz.Point(x + origin[0], y + origin[1]) for x, y in points]
                shape.draw_bezier(start, *coords)
                start = coords[-1]
            finish(shape, style)
        pdf.save(output, garbage=4, deflate=True)
    return ['NTB 实验预览：仅支持已验证的单页普通笔迹；笔压、铅笔透明度可能与 Notability 有差异。']
