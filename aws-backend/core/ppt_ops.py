import io
import zipfile
from typing import Any, Dict

from pptx import Presentation
from pptx.util import Inches

MAX_DIMENSION_INCHES = 56.0
MIN_DIMENSION_INCHES = 0.1


def resize_pptx_bytes(
    pptx_bytes: bytes,
    width_inches: float,
    height_inches: float,
) -> Dict[str, Any]:
    w = float(width_inches)
    h = float(height_inches)
    if w < MIN_DIMENSION_INCHES or h < MIN_DIMENSION_INCHES or w > MAX_DIMENSION_INCHES or h > MAX_DIMENSION_INCHES:
        raise ValueError(f"Width and height must be between {MIN_DIMENSION_INCHES} and {MAX_DIMENSION_INCHES} inches")

    if not zipfile.is_zipfile(io.BytesIO(pptx_bytes)):
        raise ValueError("Invalid PPTX file: not a valid ZIP archive")

    prs = Presentation(io.BytesIO(pptx_bytes))
    orig_w = round(prs.slide_width.inches, 3) if prs.slide_width else None
    orig_h = round(prs.slide_height.inches, 3) if prs.slide_height else None
    slide_count = len(prs.slides)

    prs.slide_width = Inches(w)
    prs.slide_height = Inches(h)

    out_buf = io.BytesIO()
    prs.save(out_buf)
    result_bytes = out_buf.getvalue()

    # Validate output ZIP CRC integrity before returning
    with zipfile.ZipFile(io.BytesIO(result_bytes), "r") as zf:
        bad_file = zf.testzip()
        if bad_file is not None:
            raise RuntimeError(f"Generated PPTX failed ZIP integrity check at {bad_file}")

    return {
        "bytes": result_bytes,
        "original_width_in": orig_w,
        "original_height_in": orig_h,
        "output_width_in": round(w, 3),
        "output_height_in": round(h, 3),
        "slide_count": slide_count,
        "output_bytes": len(result_bytes),
    }
