import io
from typing import Any, Dict, Optional, Tuple

from PIL import Image, ImageOps

MAX_DIMENSION = 16384
MAX_OUTPUT_PIXELS = 64_000_000

SOCIAL_PRESETS: Dict[str, Tuple[int, int]] = {
    "instagram_post": (1080, 1080),
    "instagram_portrait": (1080, 1350),
    "instagram_story": (1080, 1920),
    "youtube_thumbnail": (1280, 720),
    "facebook_post": (1200, 630),
    "linkedin_post": (1200, 627),
    "linkedin_banner": (1584, 396),
}

FORMAT_META: Dict[str, Tuple[str, str, str]] = {
    "jpeg": ("JPEG", "image/jpeg", ".jpg"),
    "jpg": ("JPEG", "image/jpeg", ".jpg"),
    "png": ("PNG", "image/png", ".png"),
    "webp": ("WEBP", "image/webp", ".webp"),
}


def _prepare_output_mode(out_img: Image.Image, pil_format: str) -> Image.Image:
    if pil_format == "JPEG" and out_img.mode in ("RGBA", "LA", "P"):
        bg = Image.new("RGB", out_img.size, (255, 255, 255))
        rgba = out_img.convert("RGBA")
        bg.paste(rgba, mask=rgba.split()[-1])
        return bg
    if pil_format == "JPEG" and out_img.mode != "RGB":
        return out_img.convert("RGB")
    if pil_format == "WEBP" and out_img.mode not in ("RGB", "RGBA"):
        return out_img.convert("RGBA")
    return out_img


def resize_image_bytes(
    data: bytes,
    resize_method: str = "dimensions",
    width: Optional[int] = None,
    height: Optional[int] = None,
    percentage: Optional[float] = None,
    preset: Optional[str] = None,
    maintain_aspect_ratio: bool = True,
    target_size: Optional[float] = None,
    unit: str = "KB",
    output_format: str = "jpeg",
    quality: int = 92,
    compress: bool = False,
) -> Dict[str, Any]:
    fmt_key = (output_format or "jpeg").lower()
    if fmt_key not in FORMAT_META:
        raise ValueError("Output format must be jpg, jpeg, png, or webp")
    pil_format, mime_type, out_ext = FORMAT_META[fmt_key]

    quality = max(5, min(100, int(quality)))
    if compress and quality > 80:
        quality = 75

    img = ImageOps.exif_transpose(Image.open(io.BytesIO(data)))
    orig_w, orig_h = img.size

    target_w, target_h = orig_w, orig_h
    method = (resize_method or "dimensions").lower()

    if method == "preset":
        preset_key = (preset or "").lower()
        if preset_key not in SOCIAL_PRESETS:
            raise ValueError(f"Unknown preset '{preset}'. Available: {', '.join(SOCIAL_PRESETS)}")
        target_w, target_h = SOCIAL_PRESETS[preset_key]
    elif method == "percentage":
        if percentage is None or percentage < 1 or percentage > 500:
            raise ValueError("Percentage must be between 1 and 500")
        target_w = max(1, int(round(orig_w * (percentage / 100.0))))
        target_h = max(1, int(round(orig_h * (percentage / 100.0))))
    elif method == "dimensions":
        if width is None and height is None:
            raise ValueError("Provide width and/or height")
        if maintain_aspect_ratio:
            if width and not height:
                target_w = int(width)
                target_h = max(1, int(round(orig_h * (target_w / orig_w))))
            elif height and not width:
                target_h = int(height)
                target_w = max(1, int(round(orig_w * (target_h / orig_h))))
            else:
                target_w = int(width)  # type: ignore[arg-type]
                target_h = int(height)  # type: ignore[arg-type]
                scale = min(target_w / orig_w, target_h / orig_h)
                target_w = max(1, int(round(orig_w * scale)))
                target_h = max(1, int(round(orig_h * scale)))
        else:
            if not width or not height:
                raise ValueError("Both width and height are required when aspect ratio lock is off")
            target_w = int(width)
            target_h = int(height)
    elif method == "size":
        if target_size is None or target_size <= 0:
            raise ValueError("Target size must be positive")
        if width and height:
            target_w = int(width)
            target_h = int(height)
    else:
        raise ValueError("Invalid resize_method. Use dimensions, percentage, preset, or size")

    if target_w <= 0 or target_h <= 0 or target_w > MAX_DIMENSION or target_h > MAX_DIMENSION:
        raise ValueError(f"Output dimensions must be between 1 and {MAX_DIMENSION} px")
    if target_w * target_h > MAX_OUTPUT_PIXELS:
        raise ValueError("Output image exceeds 64 megapixels safety limit")

    if method == "preset":
        out_img = ImageOps.fit(img, (target_w, target_h), method=Image.Resampling.LANCZOS)
    elif (target_w, target_h) != (orig_w, orig_h):
        out_img = img.resize((target_w, target_h), Image.Resampling.LANCZOS)
    else:
        out_img = img.copy()

    if method == "size" and pil_format == "PNG":
        pil_format, mime_type, out_ext = "JPEG", "image/jpeg", ".jpg"
    out_img = _prepare_output_mode(out_img, pil_format)

    quality_used = quality
    out_bytes = b""

    if method == "size":
        target_bytes = (
            float(target_size) * 1024 * 1024  # type: ignore[arg-type]
            if unit.upper() == "MB"
            else float(target_size) * 1024  # type: ignore[arg-type]
        )
        q = min(95, quality)
        while q >= 5:
            buf = io.BytesIO()
            save_kwargs: Dict[str, Any] = {"format": pil_format, "quality": q, "optimize": True}
            if pil_format == "WEBP":
                save_kwargs["method"] = 4
            out_img.save(buf, **save_kwargs)
            out_bytes = buf.getvalue()
            quality_used = q
            if len(out_bytes) <= target_bytes:
                break
            q -= 5
    else:
        buf = io.BytesIO()
        save_kwargs = {"format": pil_format, "optimize": True}
        if pil_format in ("JPEG", "WEBP"):
            save_kwargs["quality"] = quality
            if pil_format == "WEBP":
                save_kwargs["method"] = 4
        out_img.save(buf, **save_kwargs)
        out_bytes = buf.getvalue()

    return {
        "bytes": out_bytes,
        "content_type": mime_type,
        "extension": out_ext,
        "original_width": orig_w,
        "original_height": orig_h,
        "output_width": out_img.size[0],
        "output_height": out_img.size[1],
        "original_bytes": len(data),
        "output_bytes": len(out_bytes),
        "quality_used": quality_used if pil_format in ("JPEG", "WEBP") else None,
        "format": pil_format.lower(),
    }


def compress_image_bytes(
    data: bytes,
    output_format: str = "jpeg",
    quality: int = 70,
    target_size: Optional[float] = None,
    unit: str = "KB",
) -> Dict[str, Any]:
    """Dedicated image compressor supporting quality-based or target KB/MB compression."""
    fmt = (output_format or "jpeg").lower()
    if fmt == "png":
        fmt = "webp"  # WebP supports both transparency and strong lossy/size compression
    if target_size is not None:
        return resize_image_bytes(
            data=data,
            resize_method="size",
            target_size=target_size,
            unit=unit,
            output_format=fmt,
            quality=quality,
            compress=True,
        )
    return resize_image_bytes(
        data=data,
        resize_method="percentage",
        percentage=100,
        output_format=fmt,
        quality=quality,
        compress=True,
    )


def convert_image_bytes(
    data: bytes,
    output_format: str = "png",
    quality: int = 92,
) -> Dict[str, Any]:
    """Dedicated format converter between JPG, PNG, and WebP (preserves alpha for PNG/WebP)."""
    return resize_image_bytes(
        data=data,
        resize_method="percentage",
        percentage=100,
        output_format=output_format,
        quality=quality,
        compress=False,
    )
