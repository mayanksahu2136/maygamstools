import io
import os
import time
from typing import Any, Dict, Tuple

import cv2
import numpy as np
import onnxruntime as ort
from PIL import Image, ImageOps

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

_SESSION_CACHE: Dict[str, ort.InferenceSession] = {}


def _get_session(model_name: str, model_path: str) -> ort.InferenceSession:
    if model_name not in _SESSION_CACHE:
        opts = ort.SessionOptions()
        opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
        threads = max(1, int(os.environ.get("ORT_INTRA_THREADS", "2")))
        opts.intra_op_num_threads = threads
        opts.inter_op_num_threads = 1
        _SESSION_CACHE[model_name] = ort.InferenceSession(
            model_path,
            sess_options=opts,
            providers=["CPUExecutionProvider"],
        )
    return _SESSION_CACHE[model_name]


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
    # Remove isolated tiny noise specks while keeping fine strands intact
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))
    mask_clean = cv2.morphologyEx(mask_full, cv2.MORPH_OPEN, kernel)
    # Gentle edge feathering for cleaner hair/portrait compositing
    mask_soft = cv2.GaussianBlur(mask_clean, (3, 3), 0.7)
    # Slight contrast stretch on soft edges so background reaches true 0 and core reaches true 255
    mask_float = mask_soft.astype(np.float32)
    mask_float = np.clip((mask_float - 8.0) * (255.0 / 239.0), 0.0, 255.0)
    return mask_float.astype(np.uint8)


def _decontaminate_foreground(rgb_u8: np.ndarray, alpha_u8: np.ndarray) -> np.ndarray:
    """Suppresses slight background color bleeding on semi-transparent hair/border pixels."""
    edge = (alpha_u8 > 5) & (alpha_u8 < 220)
    if not np.any(edge):
        return rgb_u8
    out = rgb_u8.copy()
    alpha_f = (alpha_u8.astype(np.float32) / 255.0)[:, :, np.newaxis]
    # Mild edge sharpening toward foreground colors where opacity >= 0.25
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
    spec = MODEL_SPECS[model_name]

    t0 = time.perf_counter()
    img = ImageOps.exif_transpose(Image.open(io.BytesIO(image_bytes))).convert("RGB")
    orig_w, orig_h = img.size

    in_w, in_h = spec["size"]
    resized = img.resize((in_w, in_h), Image.Resampling.BILINEAR)
    arr = np.asarray(resized, dtype=np.float32) / 255.0
    mean = np.array(spec["mean"], dtype=np.float32)
    std = np.array(spec["std"], dtype=np.float32)
    arr = (arr - mean) / std
    inp = np.transpose(arr, (2, 0, 1))[np.newaxis, :, :, :]

    session = _get_session(model_name, model_path)
    input_name = session.get_inputs()[0].name
    outputs = session.run(None, {input_name: inp})
    pred = np.squeeze(outputs[0])
    if pred.ndim != 2:
        # Handle models returning multi-scale stacks or channel dim first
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
    }
