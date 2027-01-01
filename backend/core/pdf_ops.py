import io
from typing import Any, Dict, List, Tuple

import fitz  # PyMuPDF — zero Poppler binary dependency!
from PIL import Image, ImageOps

MAX_PDF_PAGES = 100
MAX_IMG_TO_PDF = 50

PAGE_SIZES_PT: Dict[str, Tuple[float, float]] = {
    "a4": (595.28, 841.89),
    "letter": (612.0, 792.0),
}


def pdf_to_images(
    pdf_bytes: bytes,
    output_format: str = "png",
    dpi: int = 150,
) -> Dict[str, Any]:
    fmt = (output_format or "png").lower()
    if fmt not in ("png", "jpg", "jpeg"):
        raise ValueError("Supported formats: png, jpg, jpeg")
    dpi = max(72, min(300, int(dpi)))

    doc = fitz.open(stream=pdf_bytes, filetype="pdf")
    try:
        total_pages = len(doc)
        if total_pages == 0:
            raise ValueError("PDF contains no pages")
        if total_pages > MAX_PDF_PAGES:
            raise ValueError(f"PDF exceeds {MAX_PDF_PAGES} pages limit")
        if dpi >= 300 and total_pages > 30:
            raise ValueError("300 DPI rendering is limited to 30 pages to prevent Lambda timeout; select 150 DPI for larger PDFs")

        zoom = dpi / 72.0
        matrix = fitz.Matrix(zoom, zoom)
        pages: List[Dict[str, Any]] = []

        for idx in range(total_pages):
            page = doc[idx]
            pix = page.get_pixmap(matrix=matrix, alpha=False)
            if fmt == "png":
                img_bytes = pix.tobytes("png")
                mime_type = "image/png"
            else:
                img_bytes = pix.tobytes("jpeg", jpg_quality=92)
                mime_type = "image/jpeg"

            pages.append(
                {
                    "page": idx + 1,
                    "bytes": img_bytes,
                    "content_type": mime_type,
                    "extension": f".{fmt}",
                    "width": pix.width,
                    "height": pix.height,
                }
            )
            del pix

        return {
            "total_pages": total_pages,
            "format": fmt,
            "dpi": dpi,
            "pages": pages,
        }
    finally:
        doc.close()


def images_to_pdf(
    image_items: List[bytes],
    page_size: str = "fit",
    orientation: str = "auto",
) -> bytes:
    if not image_items:
        raise ValueError("At least one image is required")
    if len(image_items) > MAX_IMG_TO_PDF:
        raise ValueError(f"Maximum {MAX_IMG_TO_PDF} images allowed")

    page_size_key = (page_size or "fit").lower()
    orientation_key = (orientation or "auto").lower()
    if page_size_key not in ("fit", "a4", "letter"):
        raise ValueError("page_size must be fit, a4, or letter")
    if orientation_key not in ("auto", "portrait", "landscape"):
        raise ValueError("orientation must be auto, portrait, or landscape")

    rendered_pages: List[Image.Image] = []
    for raw in image_items:
        img = Image.open(io.BytesIO(raw))
        img = ImageOps.exif_transpose(img)

        if img.mode in ("RGBA", "LA", "P"):
            canvas = Image.new("RGB", img.size, (255, 255, 255))
            rgba = img.convert("RGBA")
            canvas.paste(rgba, mask=rgba.split()[-1])
            img = canvas
        elif img.mode != "RGB":
            img = img.convert("RGB")

        if page_size_key == "fit":
            rendered_pages.append(img)
        else:
            pw_pt, ph_pt = PAGE_SIZES_PT[page_size_key]
            if orientation_key == "landscape" or (
                orientation_key == "auto" and img.width > img.height
            ):
                pw_pt, ph_pt = ph_pt, pw_pt
            # Render onto 150 DPI page canvas preserving aspect ratio with margin
            scale_dpi = 150.0 / 72.0
            canvas_w = int(round(pw_pt * scale_dpi))
            canvas_h = int(round(ph_pt * scale_dpi))
            margin = int(round(min(canvas_w, canvas_h) * 0.03))
            max_w = max(1, canvas_w - 2 * margin)
            max_h = max(1, canvas_h - 2 * margin)

            ratio = min(max_w / img.width, max_h / img.height)
            fit_w = max(1, int(round(img.width * ratio)))
            fit_h = max(1, int(round(img.height * ratio)))
            resized = img.resize((fit_w, fit_h), Image.Resampling.LANCZOS)

            page_img = Image.new("RGB", (canvas_w, canvas_h), (255, 255, 255))
            offset_x = (canvas_w - fit_w) // 2
            offset_y = (canvas_h - fit_h) // 2
            page_img.paste(resized, (offset_x, offset_y))
            rendered_pages.append(page_img)

    out_buf = io.BytesIO()
    resolution = 100.0 if page_size_key == "fit" else 150.0
    rendered_pages[0].save(
        out_buf,
        format="PDF",
        resolution=resolution,
        save_all=True,
        append_images=rendered_pages[1:],
    )
    return out_buf.getvalue()
