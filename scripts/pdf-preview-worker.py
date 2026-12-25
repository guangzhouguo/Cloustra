"""Bounded PDF previews using the Python runtime shipped inside the application."""
import json
import os
from pathlib import Path
import sys
sys.dont_write_bytecode = True  # Keep the verified embedded runtime immutable.

try:
    import pymupdf
except (ImportError, OSError):
    sys.exit(78)  # Document runtime unavailable, independent of file contents.


def main():
    os.umask(0o077)
    source, output = Path(sys.argv[1]), Path(sys.argv[2])
    with pymupdf.open(source) as document:
        if document.needs_pass or document.page_count < 1:
            raise ValueError("Document cannot be previewed")
        if sys.argv[2] == '--text':
            size = 0
            for page in document:
                chunk = (page.get_text() + '\n').encode('utf-8')
                size += len(chunk)
                if size > 512 * 1024:
                    raise ValueError('Document text exceeds task file limit')
                sys.stdout.buffer.write(chunk)
            return
        for index in range(min(3, document.page_count)):
            page = document[index]
            dimension = max(page.rect.width, page.rect.height)
            if dimension <= 0:
                raise ValueError("Invalid page size")
            # A small rounding margin keeps even rotated/fractional pages <= 1400px.
            pixmap = page.get_pixmap(matrix=pymupdf.Matrix(1399 / dimension, 1399 / dimension), alpha=False)
            pixmap.save(output / f"page-{index + 1}.png")
        print(json.dumps({"pageCount": document.page_count}))


if __name__ == "__main__":
    try:
        main()
    except Exception:
        # User paths and document contents never belong in service diagnostics.
        print("PDF preview failed", file=sys.stderr)
        sys.exit(1)
