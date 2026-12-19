import io
import threading
from dataclasses import dataclass

from PIL import Image

MAX_REFERENCE_SIDE = 3072
MAX_PHOTO_SIDE = 4096
MAX_PHOTO_BYTES = 5 * 1024 * 1024
PREVIEW_SIDE = 1600
FORMATS = {"JPEG": "jpg", "PNG": "png", "WEBP": "webp"}

# Bounds memory: a reference can need its source decoded at full size.
_decode_lock = threading.Lock()


@dataclass
class Rendered:
    width: int
    height: int
    extension: str
    mime_type: str
    preview: bytes


def _load_scaled(image, side):
    ratio = min(1, side / max(image.size))
    target = tuple(max(1, round(n * ratio)) for n in image.size)
    image.draft(None, target)
    image.thumbnail((side, side), reducing_gap=None)


def make_reference(file):
    """Returns a JPEG copy small enough to send along with a prompt."""
    with _decode_lock:
        image = Image.open(file, formats=list(FORMATS))
        _load_scaled(image, MAX_REFERENCE_SIDE)
        out = io.BytesIO()
        image.convert("RGB").save(out, "JPEG", quality=92)
        return out.getvalue()


def read_photo(file):
    """Returns a clean JPEG copy of an uploaded photo, or None if it is anything but a JPEG photo."""
    if file.size > MAX_PHOTO_BYTES:
        return None
    try:
        if max(Image.open(file, formats=["JPEG"]).size) > MAX_PHOTO_SIDE:
            return None
        file.seek(0)
        return make_reference(file)
    except (OSError, SyntaxError, ValueError, Image.DecompressionBombError):
        return None


def render_output(data):
    """Reads a model image's facts and builds its preview without decoding a JPEG at full size."""
    image = Image.open(io.BytesIO(data), formats=list(FORMATS))
    width, height = image.size
    format = image.format
    _load_scaled(image, PREVIEW_SIDE)
    out = io.BytesIO()
    image.convert("RGB").save(out, "JPEG", quality=85)
    return Rendered(width, height, FORMATS[format], Image.MIME[format], out.getvalue())
