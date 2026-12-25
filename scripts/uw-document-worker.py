#!/usr/bin/env python3
"""Bounded, one-shot local PDF/image editor. Inputs and outputs are managed by TS."""
import html
import json
import os
import sys
sys.dont_write_bytecode = True  # Keep the verified embedded runtime immutable.

try:
    import pymupdf as fitz
except (ImportError, OSError):
    sys.exit(78)  # Document runtime unavailable, independent of file contents.


class DocumentError(Exception):
    def __init__(self, message, status=422):
        super().__init__(message)
        self.status = status


def open_document(path):
    source = fitz.open(path)
    if source.needs_pass:
        raise DocumentError("此 PDF 需要密码，请先解除密码保护。")
    kind = "pdf" if source.is_pdf else "image"
    if not 1 <= source.page_count <= 200:
        raise DocumentError("仅支持 1 至 200 页的文件。")
    if not source.is_pdf:
        data = source.convert_to_pdf()
        source.close()
        source = fitz.open("pdf", data)
        images = source[0].get_images(full=True)
        if len(images) != 1:
            raise DocumentError("此图片格式暂不能编辑，请先转换为 PNG。")
        width, height = images[0][2:4]
        if max(width, height) > 14400 or width * height > 100_000_000:
            raise DocumentError("图片像素尺寸过大。")
        normalized = fitz.open()
        page = normalized.new_page(width=width, height=height)
        page.show_pdf_page(page.rect, source, 0)
        source.close()
        source = normalized
    for page in source:
        if page.rotation:
            raise DocumentError("此文件含旋转页面，暂不支持编辑；请先将页面旋转保存为正向。")
        if page.rect.width <= 0 or page.rect.height <= 0 or max(page.rect.width, page.rect.height) > 14400 or page.rect.width * page.rect.height > 100_000_000:
            raise DocumentError("页面尺寸过大，无法安全编辑。")
    return source, kind


def page_blocks(page):
    result = []
    for block in page.get_text("dict", flags=fitz.TEXTFLAGS_TEXT)["blocks"]:
        if block.get("type") != 0:
            continue
        lines = block.get("lines", [])
        # Vertical/rotated text cannot be represented by the rectangular editor.
        if any(abs(line.get("dir", (1, 0))[0] - 1) > .001 or abs(line.get("dir", (1, 0))[1]) > .001 for line in lines):
            continue
        spans = [span for line in lines for span in line.get("spans", [])]
        text = "\n".join("".join(span["text"] for span in line.get("spans", [])) for line in lines)
        if not text.strip() or len(text) > 12000 or not spans:
            continue
        box = fitz.Rect(block["bbox"]) & page.rect
        if box.is_empty:
            continue
        result.append({"id": "block-" + str(block["number"]), "rect": {
            "x": box.x0 / page.rect.width, "y": box.y0 / page.rect.height,
            "width": box.width / page.rect.width, "height": box.height / page.rect.height},
            "text": text, "fontSize": spans[0]["size"]})
    if len(result) > 2000:
        raise DocumentError("此页文字块过多，暂不能编辑。")
    return result


def rectangle(page, value):
    return fitz.Rect(value["x"] * page.rect.width, value["y"] * page.rect.height,
                     (value["x"] + value["width"]) * page.rect.width,
                     (value["y"] + value["height"]) * page.rect.height)


def color(value):
    value = value or "#c02020"
    return tuple(int(value[i:i+2], 16) / 255 for i in (1, 3, 5))


def render(page, path, original=False, kind="pdf", thumbnail=False):
    longest = max(page.rect.width, page.rect.height)
    if thumbnail:
        scale = min(1, 400 / longest)
    elif kind == "image":
        # A disposable preview must not upscale the source and cost more to
        # transfer/decode before the client loads the original resolution.
        scale = 1 if original else min(1, 1200 / longest)
    else:
        scale = min(4 if original else 2, (4000 if original else 2000) / longest)
    page.get_pixmap(matrix=fitz.Matrix(scale, scale), alpha=False).save(path)


def sync_comments(document, marks, comments):
    """Transparent native annotation rectangles retain comment text in PDF readers.

    Replace our own snapshots only; unrelated annotations in the original PDF remain.
    Every rectangle carries the group comment, including marks across separate pages.
    """
    for page in document:
        for annotation in list(page.annots() or []):
            if annotation.info.get("id", "").startswith("magic-space-comment:"):
                page.delete_annot(annotation)
    by_id = {mark["id"]: mark for mark in marks}
    for index, comment in enumerate(comments):
        for mark_id in comment["markIds"]:
            mark = by_id[mark_id]
            if not 1 <= mark["page"] <= document.page_count:
                raise DocumentError("批注页码不存在。", 400)
            page = document[mark["page"] - 1]
            annotation = page.add_rect_annot(rectangle(page, mark["rect"]))
            annotation.set_info(title="Magic Space", subject="批注 " + str(index + 1), content=comment["text"])
            annotation.set_border(width=0)
            annotation.set_opacity(0)
            annotation.update()
            popup_width, popup_height = min(260, page.rect.width), min(160, page.rect.height)
            left = min(rectangle(page, mark["rect"]).x1, page.rect.width - popup_width)
            top = min(rectangle(page, mark["rect"]).y0, page.rect.height - popup_height)
            annotation.set_popup(fitz.Rect(left, top, left + popup_width, top + popup_height))
            document.xref_set_key(annotation.xref, "NM", fitz.get_pdf_str("magic-space-comment:" + comment["id"] + ":" + mark_id))


def run(request):
    if request["action"] == "export-source" and request["format"] != "pdf":
        from PIL import Image
        with Image.open(request["input"]) as image:
            if max(image.size) > 14400 or image.width * image.height > 100_000_000:
                raise DocumentError("图片像素尺寸过大。")
            image.load()
            fmt = request["format"].upper()
            if fmt not in ("PNG", "JPEG", "WEBP", "BMP"):
                raise DocumentError("不支持此原文件格式。", 415)
            if fmt in ("JPEG", "BMP") and image.mode not in ("RGB", "L"):
                rgba = image.convert("RGBA")
                image = Image.new("RGB", rgba.size, "white")
                image.paste(rgba, mask=rgba.getchannel("A"))
            image.save(request["output"], format=fmt, **({"quality": 95} if fmt == "JPEG" else {"lossless": True} if fmt == "WEBP" else {}))
        return {}
    document, kind = open_document(request["input"])
    try:
        action = request["action"]
        if action == "export-source":
            if kind != "pdf":
                raise DocumentError("原文件格式不匹配。", 415)
            document.save(request["output"], garbage=4, deflate=True)
            return {}
        if action == "inspect":
            return {"kind": kind, "pageCount": document.page_count}
        if action == "page-sizes":
            # Layout metadata only: never extract text or create page pixmaps.
            return {"pages": [{"page": index + 1, "width": page.rect.width,
                               "height": page.rect.height}
                              for index, page in enumerate(document)]}
        if action in ("page", "render"):
            number = request["page"]
            if not 1 <= number <= document.page_count:
                raise DocumentError("页码不存在。", 404)
            page = document[number - 1]
            if action == "render":
                render(page, request["output"], request.get("quality") == "original", kind, request.get("quality") == "thumbnail")
                return {}
            return {"page": number, "width": page.rect.width, "height": page.rect.height,
                    "blocks": page_blocks(page) if kind == "pdf" else []}
        if action not in ("save", "validate"):
            raise DocumentError("不支持此文档操作。", 400)
        grouped = {}
        for edit in request["edits"]:
            if not 1 <= edit["page"] <= document.page_count:
                raise DocumentError("编辑页码不存在。", 400)
            grouped.setdefault(edit["page"], []).append(edit)
        for number, edits in grouped.items():
            page = document[number - 1]
            blocks = {block["id"]: block for block in page_blocks(page)}
            replacements = set()
            redactions = []
            if any(edit["type"] == "replaceText" for edit in edits) and any(annot.type[0] == fitz.PDF_ANNOT_REDACT for annot in page.annots() or []):
                raise DocumentError("此页已有待应用的遮盖标注，请先在原软件处理后再编辑文字。")
            # Resolve all block IDs against the same immutable input revision.
            for edit in edits:
                if edit["type"] == "replaceText":
                    block = blocks.get(edit.get("blockId"))
                    if kind != "pdf" or block is None or edit["blockId"] in replacements:
                        raise DocumentError("原文字块已改变或重复，请重新打开此页。", 409)
                    replacements.add(edit["blockId"])
                    edit.setdefault("rect", block["rect"])
                    edit.setdefault("fontSize", block["fontSize"])
                    redactions.append(rectangle(page, block["rect"]))
            if replacements:
                # MuPDF redaction removes every character touching the rectangle,
                # not only the selected block. A previously moved block can overlap
                # another line: never silently erase that unselected text.
                for raw in page.get_text("rawdict", flags=fitz.TEXTFLAGS_TEXT)["blocks"]:
                    if raw.get("type") != 0 or "block-" + str(raw["number"]) in replacements:
                        continue
                    for line in raw.get("lines", []):
                        for span in line.get("spans", []):
                            for char in span.get("chars", []):
                                if any(fitz.Rect(char["bbox"]).intersects(box) for box in redactions):
                                    raise DocumentError("此文字块与其他未选中的文字重叠，无法安全替换或删除。请取消这项修改，避免误删邻近文字。")
                # Actually remove selected original text; retain drawings/images.
                for box in redactions:
                    page.add_redact_annot(box, fill=False, cross_out=False)
                page.apply_redactions(images=0, graphics=0, text=0)
            for edit in edits:
                typ = edit["type"]
                if typ in ("text", "replaceText"):
                    text = edit.get("text", "")
                    if not text:
                        continue
                    size = edit.get("fontSize", 16)
                    box = rectangle(page, edit["rect"])
                    # MuPDF Story embeds Unicode fallback fonts, including CJK.
                    content = "<div>" + html.escape(text).replace("\n", "<br>") + "</div>"
                    css = "*{margin:0;padding:0;}div{font-family:sans-serif;line-height:1;font-size:%spt;color:%s;}" % (size, edit.get("color", "#202020"))
                    spare, _ = page.insert_htmlbox(box, content, css=css, scale_low=1)
                    if spare < 0:
                        raise DocumentError("文字无法放入选定区域，请扩大文本框或减小字号。")
                elif typ == "rect":
                    page.draw_rect(rectangle(page, edit["rect"]), color=color(edit.get("color")), width=2, overlay=True)
                elif typ == "highlight":
                    # Append translucent paint only: keep all original PDF text
                    # searchable and do not redact or rasterize existing content.
                    page.draw_rect(rectangle(page, edit["rect"]), color=None,
                                   fill=color(edit.get("color") or "#ffe066"),
                                   fill_opacity=.32, width=0, overlay=True)
                elif typ == "ink":
                    points = [fitz.Point(point["x"] * page.rect.width, point["y"] * page.rect.height) for point in edit["points"]]
                    if "strokeWidth" not in edit and not any("width" in p for p in edit["points"]):
                        page.draw_polyline(points, color=color(edit.get("color")), width=2, overlay=True)
                    else:
                        # Same filled disks/quads as the live SVG, without rasterizing the PDF.
                        radii = [p.get("width", edit.get("strokeWidth", 2)) / 2 for p in edit["points"]]
                        shape = page.new_shape()
                        for i, p in enumerate(points):
                            shape.draw_circle(p, radii[i])
                            if i + 1 == len(points):
                                continue
                            q = points[i + 1]
                            length = abs(q - p)
                            if not length:
                                continue
                            n = fitz.Point(-(q.y - p.y) / length, (q.x - p.x) / length)
                            corners = [p + n * radii[i], q + n * radii[i+1], q - n * radii[i+1], p - n * radii[i]]
                            shape.draw_polyline(corners + [corners[0]])
                        shape.finish(color=None, fill=color(edit.get("color")), even_odd=False)
                        shape.commit(overlay=True)
        if action == "validate":
            return {"kind": kind, "pageCount": document.page_count}
        if kind == "pdf":
            if "comments" in request:
                sync_comments(document, request.get("marks", []), request["comments"])
            document.subset_fonts()
            document.save(request["output"], garbage=4, deflate=True)
        else:
            # Preserve the source image's actual dimensions, rather than PDF DPI.
            document[0].get_pixmap(matrix=fitz.Matrix(1, 1), alpha=True).save(request["output"])
        return {"kind": kind, "pageCount": document.page_count}
    finally:
        document.close()


try:
    os.umask(0o077)
    payload = sys.stdin.buffer.read(2_000_001)
    if len(payload) > 2_000_000:
        raise DocumentError("编辑内容过多。", 413)
    print(json.dumps({"ok": True, "result": run(json.loads(payload))}, ensure_ascii=False))
except DocumentError as error:
    print(json.dumps({"ok": False, "status": error.status, "error": str(error)}, ensure_ascii=False))
except Exception:
    print(json.dumps({"ok": False, "status": 422, "error": "文件无法解析或编辑，请检查格式。"}, ensure_ascii=False))
