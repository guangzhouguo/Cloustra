"""Decode bounded saved PSD composites, retaining layered downloads separately."""
import sys
sys.dont_write_bytecode = True  # Keep the verified embedded runtime immutable.
try:
    from PIL import Image
except (ImportError, OSError):
    sys.exit(78)  # Document runtime unavailable, independent of file contents.
import io
import struct

def original_pixels(path, width, height):
    # A PhotoCraft PSD composite is RGB(A), 8 bit, with transparent colours
    # pre-blended against white. Pillow alone would introduce white fringes.
    if not 0 < width * height <= 25_000_000:
        raise ValueError("Invalid original dimensions")
    with open(path, 'rb') as f:
        data = f.read(50 * 1024 * 1024 + 1)
    if not 40 <= len(data) <= 50 * 1024 * 1024:
        raise ValueError("Invalid canvas size")
    sig, ver, reserved, channels, h, w, depth, mode = struct.unpack_from('>4sH6sHIIHH', data)
    if (sig, ver, reserved, h, w, depth, mode) != (b'8BPS', 1, bytes(6), height, width, 8, 3) or channels not in (3, 4):
        raise ValueError("Invalid canvas header")
    pos = 26
    for section in range(3):
        n, = struct.unpack_from('>I', data, pos)
        pos += 4
        if n > len(data) - pos:
            raise ValueError("Truncated PSD section")
        if section == 2 and channels == 4:
            if n < 6 or not 2 <= int.from_bytes(data[pos:pos+4], 'big') <= n - 4 or int.from_bytes(data[pos+4:pos+6], 'big', signed=True) >= 0:
                raise ValueError("Fourth channel is not merged transparency")
        pos += n
    codec, = struct.unpack_from('>H', data, pos)
    start = pos + 2
    if codec == 0:
        if len(data) - start != width * height * channels:
            raise ValueError("Incomplete raw composite")
    elif codec == 1:
        count = height * channels
        total = sum(row[0] for row in struct.iter_unpack('>H', memoryview(data)[start:start+2*count]))
        if len(data) != start + 2*count + total:
            raise ValueError("Incomplete PackBits composite")
    else:
        raise ValueError("Unsupported composite compression")
    # Skip potentially complex PSD resources and all user-editable layers.
    # Build a bounded PSD with only the exact same composite for PIL's native decoder.
    with Image.open(io.BytesIO(data[:26] + bytes(12) + data[pos:])) as im:
        rgba = im.convert('RGBA')
    if channels == 3:
        sys.stdout.buffer.write(rgba.tobytes())
        return
    from PIL import ImageMath
    stripe = max(1, min(256, 1000000 // width))
    for top in range(0, height, stripe):
        r, g, b, a = rgba.crop((0,top,width,min(height,top+stripe))).split()
        # Integer arithmetic, round-to-nearest; alpha=0 has no recoverable RGB.
        def unmatte(c):
            return ImageMath.lambda_eval(lambda z: ((z['c'] + z['a'] - 255) * 255 + z['a']/2) / z['max'](z['a'], 1),
                                         c=c.convert('I'), a=a.convert('I')).convert('L')
        strip = Image.merge('RGBA', (unmatte(r), unmatte(g), unmatte(b), a))
        sys.stdout.buffer.write(strip.tobytes())

if len(sys.argv) == 5 and sys.argv[2] == '--original':
    original_pixels(sys.argv[1], int(sys.argv[3]), int(sys.argv[4]))
    sys.exit(0)
canvas = len(sys.argv) == 3 and sys.argv[2] == '--canvas'
limit = 25_000_000 if canvas else 2048 * 2048
Image.MAX_IMAGE_PIXELS = limit
with Image.open(sys.argv[1]) as im:
    if im.width < 1 or im.height < 1 or im.width * im.height > limit:
        raise ValueError('Canvas is too large')
    if not canvas and im.size != (int(sys.argv[2]), int(sys.argv[3])):
        raise ValueError('Patch dimensions changed')
    im.convert('RGBA').save(sys.stdout.buffer, 'PNG')
