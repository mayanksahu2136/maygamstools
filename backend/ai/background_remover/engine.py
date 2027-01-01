import io
import os
import sys
import time
from typing import Any, Dict, Tuple

import cv2
import numpy as np
from PIL import Image, ImageOps, UnidentifiedImageError

_THIS_DIR = os.path.dirname(os.path.abspath(__file__))
_PARENT_DIR = os.path.dirname(_THIS_DIR)
for _p in (_PARENT_DIR, _THIS_DIR):
    if _p not in sys.path:
        sys.path.insert(0, _p)

try:
    from ai.session_manager import SESSION_MANAGER
except ImportError:
    from session_manager import SESSION_MANAGER

MODEL_SPECS: Dict[str, Dict[str, Any]] = {
    "u2netp": {
        "filename": "u2netp.onnx",
        "size": (320, 320),
        "mean": (0.485, 0.456, 0.406),
        "std": (0.229, 0.224, 0.225),
        "download_url": "https://github.com/danielgatis/rembg/releases/download/v0.0.0/u2netp.onnx",
        "approx_mb": 4.7,
    },
    "isnet-general-use": {
        "filename": "isnet-general-use.onnx",
        "size": (1024, 1024),
        "mean": (0.5, 0.5, 0.5),
        "std": (1.0, 1.0, 1.0),
        "download_url": "https://github.com/danielgatis/rembg/releases/download/v0.0.0/isnet-general-use.onnx",
        "approx_mb": 176.0,
    },
}

MAX_BG_INPUT_PIXELS = int(os.environ.get("MAX_BG_INPUT_PIXELS", "12000000"))


def _hex_to_rgb(hex_color: str) -> Tuple[int, int, int]:
    cleaned = (hex_color or "#ffffff").strip().lstrip("#")
    if len(cleaned) == 3:
        cleaned = "".join(ch * 2 for ch in cleaned)
    if len(cleaned) != 6:
        raise ValueError("Invalid background hex color")
    return (int(cleaned[0:2], 16), int(cleaned[2:4], 16), int(cleaned[4:6], 16))


def _refine_alpha_mask(mask_u8: np.ndarray, orig_w: int, orig_h: int) -> np.ndarray:
    """Upsamples matte to full resolution with morphological cleanup and soft edge feathering."""
    mask_full = cv2.resize(mask_u8, (orig_w, orig_h), interpolation=cv2.INTER_CUBIC)
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))
    mask_clean = cv2.morphologyEx(mask_full, cv2.MORPH_OPEN, kernel)
    mask_soft = cv2.GaussianBlur(mask_clean, (3, 3), 0.7)
    mask_float = mask_soft.astype(np.float32)
    mask_float = np.clip((mask_float - 8.0) * (255.0 / 239.0), 0.0, 255.0)
    return mask_float.astype(np.uint8)


def _decontaminate_foreground(rgb_u8: np.ndarray, alpha_u8: np.ndarray) -> np.ndarray:
    """Suppresses background color bleeding on semi-transparent hair/border pixels."""
    edge = (alpha_u8 > 5) & (alpha_u8 < 220)
    if not np.any(edge):
        return rgb_u8
    out = rgb_u8.copy()
    alpha_f = (alpha_u8.astype(np.float32) / 255.0)[:, :, np.newaxis]
    blurred = cv2.GaussianBlur(rgb_u8, (5, 5), 0).astype(np.float32)
    src_f = rgb_u8.astype(np.float32)
    adjusted = np.clip(src_f + (src_f - blurred) * 0.25 * (1.0 - alpha_f), 0.0, 255.0)
    out[edge] = adjusted[edge].astype(np.uint8)
    return out


def remove_background_onnx(
    image_bytes: bytes,
    model_name: str,
    model_path: str,
    bg_mode: str = "transparent",
    bg_color: str = "#ffffff",
    refine_edges: bool = True,
) -> Dict[str, Any]:
    if model_name not in MODEL_SPECS:
        raise ValueError(f"Unsupported background removal model: {model_name}")
    if not image_bytes:
        raise ValueError("Input image is empty")

    spec = MODEL_SPECS[model_name]
    t0 = time.perf_counter()
    try:
        img = ImageOps.exif_transpose(Image.open(io.BytesIO(image_bytes))).convert("RGB")
    except (UnidentifiedImageError, OSError) as exc:
        raise ValueError(f"Invalid or corrupted image file: {exc}") from exc

    orig_w, orig_h = img.size
    if orig_w * orig_h > MAX_BG_INPUT_PIXELS:
        raise ValueError(
            f"Image resolution ({orig_w}x{orig_h}) exceeds maximum {MAX_BG_INPUT_PIXELS:,} pixels"
        )

    in_w, in_h = spec["size"]
    resized = img.resize((in_w, in_h), Image.Resampling.BILINEAR)
    arr = np.asarray(resized, dtype=np.float32) / 255.0
    mean = np.array(spec["mean"], dtype=np.float32)
    std = np.array(spec["std"], dtype=np.float32)
    arr = (arr - mean) / std
    inp = np.transpose(arr, (2, 0, 1))[np.newaxis, :, :, :]

    with SESSION_MANAGER.acquire(f"bg:{model_name}", model_path) as session:
        input_name = session.get_inputs()[0].name
        outputs = session.run(None, {input_name: inp})

    pred = np.squeeze(outputs[0])
    if pred.ndim != 2:
        pred = pred[0] if pred.ndim == 3 else np.squeeze(pred)

    # Sigmoid guard if model outputs raw logits outside [0, 1]
    p_min, p_max = float(pred.min()), float(pred.max())
    if p_min < -0.5 or p_max > 1.5:
        pred = 1.0 / (1.0 + np.exp(-np.clip(pred, -30.0, 30.0)))
        p_min, p_max = float(pred.min()), float(pred.max())

    if p_max - p_min < 1e-5:
        raise RuntimeError("Segmentation model produced a flat mask")
    mask = (pred - p_min) / (p_max - p_min)
    mask_u8 = (mask * 255.0).clip(0, 255).astype(np.uint8)

    if refine_edges:
        alpha_full = _refine_alpha_mask(mask_u8, orig_w, orig_h)
        rgb_clean = _decontaminate_foreground(np.asarray(img, dtype=np.uint8), alpha_full)
        rgba = Image.fromarray(rgb_clean, mode="RGB").convert("RGBA")
    else:
        alpha_full = cv2.resize(mask_u8, (orig_w, orig_h), interpolation=cv2.INTER_CUBIC)
        rgba = img.convert("RGBA")

    rgba.putalpha(Image.fromarray(alpha_full, mode="L"))

    transparent_ratio = float((alpha_full < 25).mean())
    opaque_ratio = float((alpha_full > 230).mean())

    mode = (bg_mode or "transparent").lower()
    if mode == "white":
        bg = Image.new("RGB", (orig_w, orig_h), (255, 255, 255))
        bg.paste(rgba, mask=rgba.split()[-1])
        out_img = bg
    elif mode == "custom":
        rgb = _hex_to_rgb(bg_color)
        bg = Image.new("RGB", (orig_w, orig_h), rgb)
        bg.paste(rgba, mask=rgba.split()[-1])
        out_img = bg
    else:
        out_img = rgba

    buf = io.BytesIO()
    out_img.save(buf, format="PNG", optimize=True)
    inference_ms = int((time.perf_counter() - t0) * 1000)

    return {
        "bytes": buf.getvalue(),
        "content_type": "image/png",
        "extension": ".png",
        "model": model_name,
        "width": orig_w,
        "height": orig_h,
        "output_mode": out_img.mode,
        "transparent_ratio": round(transparent_ratio, 4),
        "opaque_ratio": round(opaque_ratio, 4),
        "inference_ms": inference_ms,
        "session_stats": SESSION_MANAGER.stats(),
    }
