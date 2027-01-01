import io
import math
import os
import sys
import time
from typing import Any, Dict, List, Optional, Tuple

import cv2
import numpy as np
import onnxruntime as ort
from PIL import Image, ImageOps, UnidentifiedImageError

_THIS_DIR = os.path.dirname(os.path.abspath(__file__))
_PARENT_DIR = os.path.dirname(_THIS_DIR)
for _p in (_PARENT_DIR, _THIS_DIR):
    if _p not in sys.path:
        sys.path.insert(0, _p)

try:
    from session_manager import SESSION_MANAGER
except ImportError:
    from ai.session_manager import SESSION_MANAGER

SR_MODEL_SPECS: Dict[str, Dict[str, Any]] = {
    "realesr-general-x4v3": {
        "filename": "realesr-general-x4v3.onnx",
        "label": "Real-ESRGAN general-x4v3 ONNX",
        "scale": 4,
        "default_tile": 256,
        "overlap": 16,
        "max_input_pixels": 1_000_000,
    },
    "realesrgan-x4plus": {
        "filename": "Real-ESRGAN-x4plus.onnx",
        "label": "Real-ESRGAN x4plus ONNX",
        "scale": 4,
        "default_tile": 128,
        "overlap": 16,
        "max_input_pixels": 262_144,  # 512x512 safe cap for heavy 23-RRDB CPU inference
    },
}


def _detect_tile_config(session: ort.InferenceSession, default_tile: int = 256) -> Tuple[int, int, bool]:
    """Detects whether an ONNX SR export requires fixed HxW inputs (e.g., 128x128) or dynamic axes."""
    shape = session.get_inputs()[0].shape
    if len(shape) == 4 and isinstance(shape[2], int) and isinstance(shape[3], int):
        return int(shape[2]), int(shape[3]), True
    return default_tile, default_tile, False


def _tile_origins(size: int, tile: int, overlap: int) -> List[int]:
    """Minimal non-redundant grid origins covering [0, size) without wasted trailing tiles."""
    if size <= tile:
        return [0]
    stride = max(1, tile - overlap)
    origins = list(range(0, size - tile, stride))
    last = size - tile
    if not origins or origins[-1] != last:
        origins.append(last)
    return origins


def _make_feather_weights(tile_h: int, tile_w: int, border: int) -> np.ndarray:
    """Linear ramp weight window so overlapping tile seams blend smoothly."""
    wy = np.ones(tile_h, dtype=np.float32)
    wx = np.ones(tile_w, dtype=np.float32)
    b = max(1, min(border, tile_h // 4, tile_w // 4))
    if b > 0:
        ramp = np.linspace(0.1, 1.0, b, dtype=np.float32)
        wy[:b] = ramp
        wy[-b:] = ramp[::-1]
        wx[:b] = ramp
        wx[-b:] = ramp[::-1]
    return (wy[:, np.newaxis] * wx[np.newaxis, :])[:, :, np.newaxis]


def _run_tiled_sr(
    session: ort.InferenceSession,
    rgb_u8: np.ndarray,
    model_scale: int = 4,
    default_tile: int = 256,
    overlap: int = 16,
) -> Tuple[np.ndarray, int]:
    """Runs ONNX super-resolution using minimal overlapping tiles with feathered blending."""
    h, w, _ = rgb_u8.shape
    tile_h, tile_w, is_fixed = _detect_tile_config(session, default_tile=default_tile)
    ys = _tile_origins(h, tile_h, overlap)
    xs = _tile_origins(w, tile_w, overlap)
    input_name = session.get_inputs()[0].name

    # Fast single-pass path when image fits inside one tile
    if len(ys) == 1 and len(xs) == 1:
        ch, cw = h, w
        if is_fixed and (ch < tile_h or cw < tile_w):
            crop = cv2.copyMakeBorder(
                rgb_u8, 0, tile_h - ch, 0, tile_w - cw, cv2.BORDER_REFLECT_101
            )
        else:
            crop = rgb_u8
        inp = np.transpose(crop.astype(np.float32) / 255.0, (2, 0, 1))[np.newaxis, :, :, :]
        sr = session.run(None, {input_name: inp})[0]
        sr_hwc = np.transpose(np.clip(np.squeeze(sr, axis=0), 0.0, 1.0), (1, 2, 0))
        sr_hwc = sr_hwc[: h * model_scale, : w * model_scale]
        return (sr_hwc * 255.0).clip(0, 255).astype(np.uint8), 1

    out_acc = np.zeros((h * model_scale, w * model_scale, 3), dtype=np.float32)
    out_wgt = np.zeros((h * model_scale, w * model_scale, 1), dtype=np.float32)
    tiles_run = 0
    feather_cache: Dict[Tuple[int, int], np.ndarray] = {}

    for y0 in ys:
        y1 = min(h, y0 + tile_h)
        for x0 in xs:
            x1 = min(w, x0 + tile_w)
            crop = rgb_u8[y0:y1, x0:x1]
            ch, cw, _ = crop.shape
            if is_fixed and (ch < tile_h or cw < tile_w):
                padded = cv2.copyMakeBorder(
                    crop, 0, tile_h - ch, 0, tile_w - cw, cv2.BORDER_REFLECT_101
                )
            else:
                padded = crop

            inp = np.transpose(padded.astype(np.float32) / 255.0, (2, 0, 1))[np.newaxis, :, :, :]
            sr = session.run(None, {input_name: inp})[0]
            sr_hwc = np.transpose(np.clip(np.squeeze(sr, axis=0), 0.0, 1.0), (1, 2, 0))
            patch = sr_hwc[: ch * model_scale, : cw * model_scale]

            ph, pw, _ = patch.shape
            key = (ph, pw)
            if key not in feather_cache:
                feather_cache[key] = _make_feather_weights(ph, pw, overlap * model_scale)
            wgt = feather_cache[key]

            ty0, tx0 = y0 * model_scale, x0 * model_scale
            out_acc[ty0 : ty0 + ph, tx0 : tx0 + pw] += patch * wgt
            out_wgt[ty0 : ty0 + ph, tx0 : tx0 + pw] += wgt
            tiles_run += 1

    out = out_acc / np.maximum(out_wgt, 1e-6)
    return (out * 255.0).clip(0, 255).astype(np.uint8), tiles_run


def _detect_faces(gray: np.ndarray) -> List[Tuple[int, int, int, int]]:
    """Multi-cascade frontal face detection (default + alt2 fallback)."""
    h_img, w_img = gray.shape
    scale = 1.0
    if max(h_img, w_img) > 1600:
        scale = 1600.0 / max(h_img, w_img)
        small = cv2.resize(gray, (int(w_img * scale), int(h_img * scale)), interpolation=cv2.INTER_AREA)
    else:
        small = gray

    for cascade_name in ("haarcascade_frontalface_default.xml", "haarcascade_frontalface_alt2.xml"):
        cascade = cv2.CascadeClassifier(cv2.data.haarcascades + cascade_name)
        if cascade.empty():
            continue
        faces = cascade.detectMultiScale(small, scaleFactor=1.1, minNeighbors=5, minSize=(48, 48))
        if len(faces) > 0:
            inv = 1.0 / scale
            return [(int(x * inv), int(y * inv), int(w * inv), int(h * inv)) for (x, y, w, h) in faces]
    return []


def _estimate_eye_roll_angle(face_gray: np.ndarray) -> Optional[float]:
    """Estimates face tilt angle (degrees) from upper-face eye pair for alignment."""
    eye_cascade = cv2.CascadeClassifier(cv2.data.haarcascades + "haarcascade_eye.xml")
    if eye_cascade.empty():
        return None
    fh, fw = face_gray.shape
    upper = face_gray[: max(1, int(fh * 0.62)), :]
    eyes = eye_cascade.detectMultiScale(upper, scaleFactor=1.1, minNeighbors=5, minSize=(max(12, fw // 12), max(12, fh // 12)))
    if len(eyes) < 2:
        return None

    # Sort by width*height descending and pick top two distinct eye boxes
    eyes_sorted = sorted(eyes, key=lambda e: e[2] * e[3], reverse=True)
    e1 = eyes_sorted[0]
    c1 = (e1[0] + e1[2] / 2.0, e1[1] + e1[3] / 2.0)
    c2 = None
    for cand in eyes_sorted[1:]:
        cx, cy = cand[0] + cand[2] / 2.0, cand[1] + cand[3] / 2.0
        if abs(cx - c1[0]) >= fw * 0.2:
            c2 = (cx, cy)
            break
    if c2 is None:
        return None

    left, right = (c1, c2) if c1[0] < c2[0] else (c2, c1)
    angle = math.degrees(math.atan2(right[1] - left[1], right[0] - left[0]))
    return angle if abs(angle) <= 35.0 else None


def _elliptical_feather_mask(h: int, w: int) -> np.ndarray:
    mask = np.zeros((h, w), dtype=np.float32)
    center = (w // 2, h // 2)
    axes = (max(1, int(w * 0.40)), max(1, int(h * 0.42)))
    cv2.ellipse(mask, center, axes, 0, 0, 360, 1.0, -1)
    ksize = max(7, (min(h, w) // 8) | 1)
    mask = cv2.GaussianBlur(mask, (ksize, ksize), 0)
    return mask[:, :, np.newaxis]


def _apply_face_restore_gfpgan(
    rgb_u8: np.ndarray,
    gfpgan_session: ort.InferenceSession,
) -> Dict[str, Any]:
    gray = cv2.cvtColor(rgb_u8, cv2.COLOR_RGB2GRAY)
    faces = _detect_faces(gray)
    if not faces:
        return {
            "rgb": rgb_u8,
            "faces_detected": 0,
            "faces_restored": 0,
            "faces_aligned": 0,
            "face_mae_delta": 0.0,
        }

    out = rgb_u8.copy()
    h_img, w_img, _ = out.shape
    input_name = gfpgan_session.get_inputs()[0].name
    restored_count = 0
    aligned_count = 0
    mae_deltas: List[float] = []

    for (fx, fy, fw, fh) in faces:
        pad_x = int(fw * 0.30)
        pad_y = int(fh * 0.30)
        x0 = max(0, fx - pad_x)
        y0 = max(0, fy - pad_y)
        x1 = min(w_img, fx + fw + pad_x)
        y1 = min(h_img, fy + fh + pad_y)

        crop = out[y0:y1, x0:x1]
        ch, cw = crop.shape[:2]
        if ch < 32 or cw < 32:
            continue

        # Eye-landmark roll alignment before 512x512 GFPGAN inference
        angle = _estimate_eye_roll_angle(gray[y0:y1, x0:x1])
        rot_mat = None
        work_crop = crop
        if angle is not None and abs(angle) >= 1.5:
            rot_mat = cv2.getRotationMatrix2D((cw / 2.0, ch / 2.0), angle, 1.0)
            work_crop = cv2.warpAffine(
                crop, rot_mat, (cw, ch), flags=cv2.INTER_CUBIC, borderMode=cv2.BORDER_REFLECT_101
            )
            aligned_count += 1

        crop_512 = cv2.resize(work_crop, (512, 512), interpolation=cv2.INTER_CUBIC)
        inp = (crop_512.astype(np.float32) / 255.0 - 0.5) / 0.5
        inp = np.transpose(inp, (2, 0, 1))[np.newaxis, :, :, :]

        pred = gfpgan_session.run(None, {input_name: inp})[0]
        pred = np.squeeze(pred, axis=0)
        pred = ((pred * 0.5) + 0.5).clip(0.0, 1.0)
        restored_512 = (np.transpose(pred, (1, 2, 0)) * 255.0).astype(np.uint8)
        restored_crop = cv2.resize(restored_512, (cw, ch), interpolation=cv2.INTER_AREA)

        if rot_mat is not None:
            inv_mat = cv2.invertAffineTransform(rot_mat)
            restored_crop = cv2.warpAffine(
                restored_crop,
                inv_mat,
                (cw, ch),
                flags=cv2.INTER_LINEAR,
                borderMode=cv2.BORDER_REFLECT_101,
            )

        mask = _elliptical_feather_mask(ch, cw)
        blended = (restored_crop.astype(np.float32) * mask + crop.astype(np.float32) * (1.0 - mask))
        mae_deltas.append(float(np.abs(blended - crop.astype(np.float32)).mean()))
        out[y0:y1, x0:x1] = blended.clip(0, 255).astype(np.uint8)
        restored_count += 1

    return {
        "rgb": out,
        "faces_detected": len(faces),
        "faces_restored": restored_count,
        "faces_aligned": aligned_count,
        "face_mae_delta": round(float(np.mean(mae_deltas)), 3) if mae_deltas else 0.0,
    }


def enhance_photo_onnx(
    image_bytes: bytes,
    esrgan_model_path: str,
    upscale_factor: int = 2,
    face_restore: bool = False,
    gfpgan_model_path: Optional[str] = None,
    denoise: float = 0.0,
    sharpness: float = 0.0,
    sr_model: str = "realesr-general-x4v3",
    max_input_pixels: Optional[int] = None,
) -> Dict[str, Any]:
    if upscale_factor not in (2, 4):
        raise ValueError("upscale_factor must be 2 or 4")
    if sr_model not in SR_MODEL_SPECS:
        raise ValueError(f"Unsupported super-resolution model: {sr_model}")
    if not image_bytes:
        raise ValueError("Input image is empty")

    spec = SR_MODEL_SPECS[sr_model]
    pixel_limit = max_input_pixels or int(
        os.environ.get("MAX_AI_INPUT_PIXELS", str(spec["max_input_pixels"]))
    )

    t0 = time.perf_counter()
    try:
        img = ImageOps.exif_transpose(Image.open(io.BytesIO(image_bytes))).convert("RGB")
    except (UnidentifiedImageError, OSError) as exc:
        raise ValueError(f"Invalid or corrupted image file: {exc}") from exc

    orig_w, orig_h = img.size
    if orig_w * orig_h > pixel_limit:
        raise ValueError(
            f"Input image ({orig_w}x{orig_h} = {orig_w * orig_h:,} px) exceeds "
            f"{pixel_limit:,} px CPU limit for {spec['label']}"
        )

    rgb = np.asarray(img, dtype=np.uint8)
    if denoise > 0:
        sigma = min(100.0, max(10.0, denoise * 60.0))
        rgb = cv2.bilateralFilter(rgb, d=5, sigmaColor=sigma, sigmaSpace=sigma)

    # Acquire & release SR session BEFORE acquiring GFPGAN so both models never co-reside in RAM
    t_sr = time.perf_counter()
    with SESSION_MANAGER.acquire(f"sr:{sr_model}", esrgan_model_path) as sr_session:
        sr_rgb, tiles_run = _run_tiled_sr(
            sr_session,
            rgb,
            model_scale=spec["scale"],
            default_tile=spec["default_tile"],
            overlap=spec["overlap"],
        )
    sr_ms = int((time.perf_counter() - t_sr) * 1000)

    target_w = orig_w * upscale_factor
    target_h = orig_h * upscale_factor
    if sr_rgb.shape[1] != target_w or sr_rgb.shape[0] != target_h:
        sr_rgb = cv2.resize(sr_rgb, (target_w, target_h), interpolation=cv2.INTER_AREA)

    face_info = {
        "faces_detected": 0,
        "faces_restored": 0,
        "faces_aligned": 0,
        "face_mae_delta": 0.0,
    }
    gfpgan_ms = 0
    if face_restore:
        if not gfpgan_model_path:
            raise FileNotFoundError("GFPGAN model path is required when face_restore=True")
        t_gf = time.perf_counter()
        with SESSION_MANAGER.acquire("gfpgan:v1.4", gfpgan_model_path) as gfpgan_session:
            gf_res = _apply_face_restore_gfpgan(sr_rgb, gfpgan_session)
        gfpgan_ms = int((time.perf_counter() - t_gf) * 1000)
        sr_rgb = gf_res.pop("rgb")
        face_info = gf_res

    if sharpness > 0:
        amount = min(1.5, max(0.0, sharpness))
        blurred = cv2.GaussianBlur(sr_rgb, (0, 0), sigmaX=1.2)
        sr_rgb = cv2.addWeighted(sr_rgb, 1.0 + amount, blurred, -amount, 0)

    out_img = Image.fromarray(sr_rgb, mode="RGB")
    buf = io.BytesIO()
    out_img.save(buf, format="PNG", optimize=True)
    inference_ms = int((time.perf_counter() - t0) * 1000)

    return {
        "bytes": buf.getvalue(),
        "content_type": "image/png",
        "extension": ".png",
        "original_width": orig_w,
        "original_height": orig_h,
        "output_width": target_w,
        "output_height": target_h,
        "sr_model": sr_model,
        "tiles_run": tiles_run,
        "sr_ms": sr_ms,
        "gfpgan_ms": gfpgan_ms,
        **face_info,
        "inference_ms": inference_ms,
        "model": spec["label"] + (" + GFPGAN v1.4 ONNX" if face_info["faces_restored"] > 0 else ""),
        "session_stats": SESSION_MANAGER.stats(),
    }
