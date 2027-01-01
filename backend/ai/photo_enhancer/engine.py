import io
import os
import time
from typing import Any, Dict, Optional, Tuple

import cv2
import numpy as np
import onnxruntime as ort
from PIL import Image, ImageOps

_SESSION_CACHE: Dict[str, ort.InferenceSession] = {}


def _get_session(key: str, model_path: str) -> ort.InferenceSession:
    if key not in _SESSION_CACHE:
        opts = ort.SessionOptions()
        opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
        threads = max(1, int(os.environ.get("ORT_INTRA_THREADS", "2")))
        opts.intra_op_num_threads = threads
        opts.inter_op_num_threads = 1
        _SESSION_CACHE[key] = ort.InferenceSession(
            model_path,
            sess_options=opts,
            providers=["CPUExecutionProvider"],
        )
    return _SESSION_CACHE[key]


def _detect_tile_config(session: ort.InferenceSession, default_tile: int = 192) -> Tuple[int, int, bool]:
    """Detects whether an ONNX Real-ESRGAN export expects fixed HxW tensors (e.g. 128x128) or dynamic axes."""
    shape = session.get_inputs()[0].shape
    if len(shape) == 4 and isinstance(shape[2], int) and isinstance(shape[3], int):
        return int(shape[2]), int(shape[3]), True
    return default_tile, default_tile, False


def _run_tiled_sr(
    session: ort.InferenceSession,
    rgb_u8: np.ndarray,
    model_scale: int = 4,
    tile_pad: int = 12,
) -> np.ndarray:
    """Runs Real-ESRGAN ONNX super-resolution in overlapping tiles with seam-free feather blending."""
    h, w, _ = rgb_u8.shape
    tile_h, tile_w, is_fixed = _detect_tile_config(session)
    if is_fixed:
        # Fixed-shape ONNX exports (e.g. Qualcomm 128x128) use stride smaller than tile size for overlap
        pad = min(tile_pad, max(4, min(tile_h, tile_w) // 8))
        step_h = max(16, tile_h - 2 * pad)
        step_w = max(16, tile_w - 2 * pad)
    else:
        pad = tile_pad
        step_h = tile_h
        step_w = tile_w

    out_acc = np.zeros((h * model_scale, w * model_scale, 3), dtype=np.float32)
    out_wgt = np.zeros((h * model_scale, w * model_scale, 1), dtype=np.float32)
    input_name = session.get_inputs()[0].name

    for y in range(0, h, step_h):
        for x in range(0, w, step_w):
            if is_fixed:
                y0 = max(0, y - pad)
                x0 = max(0, x - pad)
                y1 = min(h, y0 + tile_h)
                x1 = min(w, x0 + tile_w)
                crop = rgb_u8[y0:y1, x0:x1]
                ch, cw, _ = crop.shape
                if ch < tile_h or cw < tile_w:
                    padded = cv2.copyMakeBorder(
                        crop, 0, tile_h - ch, 0, tile_w - cw, cv2.BORDER_REFLECT_101
                    )
                else:
                    padded = crop
                inp = (padded.astype(np.float32) / 255.0)
                inp = np.transpose(inp, (2, 0, 1))[np.newaxis, :, :, :]
                sr = session.run(None, {input_name: inp})[0]
                sr_hwc = np.transpose(np.clip(np.squeeze(sr, axis=0), 0.0, 1.0), (1, 2, 0))
                # Unpad to actual crop bounds
                sr_crop = sr_hwc[: ch * model_scale, : cw * model_scale]
                cy0 = (y - y0) * model_scale
                cx0 = (x - x0) * model_scale
                cy1 = min(ch * model_scale, cy0 + min(step_h, h - y) * model_scale)
                cx1 = min(cw * model_scale, cx0 + min(step_w, w - x) * model_scale)
                patch = sr_crop[cy0:cy1, cx0:cx1]
                ty0, tx0 = y * model_scale, x * model_scale
                ty1, tx1 = ty0 + patch.shape[0], tx0 + patch.shape[1]
            else:
                y0 = max(0, y - pad)
                x0 = max(0, x - pad)
                y1 = min(h, y + step_h + pad)
                x1 = min(w, x + step_w + pad)
                tile = rgb_u8[y0:y1, x0:x1].astype(np.float32) / 255.0
                inp = np.transpose(tile, (2, 0, 1))[np.newaxis, :, :, :]
                sr = session.run(None, {input_name: inp})[0]
                sr_hwc = np.transpose(np.clip(np.squeeze(sr, axis=0), 0.0, 1.0), (1, 2, 0))
                cy0 = (y - y0) * model_scale
                cx0 = (x - x0) * model_scale
                cy1 = cy0 + (min(h, y + step_h) - y) * model_scale
                cx1 = cx0 + (min(w, x + step_w) - x) * model_scale
                patch = sr_hwc[cy0:cy1, cx0:cx1]
                ty0, tx0 = y * model_scale, x * model_scale
                ty1, tx1 = ty0 + patch.shape[0], tx0 + patch.shape[1]

            out_acc[ty0:ty1, tx0:tx1] += patch
            out_wgt[ty0:ty1, tx0:tx1] += 1.0

    out = out_acc / np.maximum(out_wgt, 1e-6)
    return (out * 255.0).clip(0, 255).astype(np.uint8)


def _apply_face_restore_gfpgan(
    rgb_u8: np.ndarray,
    gfpgan_session: ort.InferenceSession,
) -> Tuple[np.ndarray, int]:
    cascade = cv2.CascadeClassifier(cv2.data.haarcascades + "haarcascade_frontalface_default.xml")
    gray = cv2.cvtColor(rgb_u8, cv2.COLOR_RGB2GRAY)
    faces = cascade.detectMultiScale(gray, scaleFactor=1.15, minNeighbors=5, minSize=(48, 48))

    if len(faces) == 0:
        return rgb_u8, 0

    out = rgb_u8.copy()
    h_img, w_img, _ = out.shape
    input_name = gfpgan_session.get_inputs()[0].name
    restored_count = 0

    for (fx, fy, fw, fh) in faces:
        pad_x = int(fw * 0.25)
        pad_y = int(fh * 0.25)
        x0 = max(0, fx - pad_x)
        y0 = max(0, fy - pad_y)
        x1 = min(w_img, fx + fw + pad_x)
        y1 = min(h_img, fy + fh + pad_y)

        crop = out[y0:y1, x0:x1]
        if crop.size == 0:
            continue
        crop_resized = cv2.resize(crop, (512, 512), interpolation=cv2.INTER_CUBIC)
        inp = (crop_resized.astype(np.float32) / 255.0 - 0.5) / 0.5
        inp = np.transpose(inp, (2, 0, 1))[np.newaxis, :, :, :]

        pred = gfpgan_session.run(None, {input_name: inp})[0]
        pred = np.squeeze(pred, axis=0)
        pred = ((pred * 0.5) + 0.5).clip(0.0, 1.0)
        restored_512 = (np.transpose(pred, (1, 2, 0)) * 255.0).astype(np.uint8)
        restored_crop = cv2.resize(restored_512, (x1 - x0, y1 - y0), interpolation=cv2.INTER_AREA)

        mask = np.zeros((y1 - y0, x1 - x0), dtype=np.float32)
        border = max(4, min(y1 - y0, x1 - x0) // 10)
        mask[border:-border, border:-border] = 1.0
        ksize = border * 2 + 1
        mask = cv2.GaussianBlur(mask, (ksize, ksize), 0)[:, :, np.newaxis]

        out[y0:y1, x0:x1] = (restored_crop * mask + crop * (1.0 - mask)).astype(np.uint8)
        restored_count += 1

    return out, restored_count


def enhance_photo_onnx(
    image_bytes: bytes,
    esrgan_model_path: str,
    upscale_factor: int = 2,
    face_restore: bool = False,
    gfpgan_model_path: Optional[str] = None,
    denoise: float = 0.0,
    sharpness: float = 0.0,
    model_scale: int = 4,
) -> Dict[str, Any]:
    if upscale_factor not in (2, 4):
        raise ValueError("upscale_factor must be 2 or 4")

    t0 = time.perf_counter()
    img = ImageOps.exif_transpose(Image.open(io.BytesIO(image_bytes))).convert("RGB")
    orig_w, orig_h = img.size
    if orig_w * orig_h > 4_000_000:
        raise ValueError("Input image exceeds 4 MP limit for CPU ONNX enhancement")

    rgb = np.asarray(img, dtype=np.uint8)

    if denoise > 0:
        sigma = min(100.0, max(10.0, denoise * 60.0))
        rgb = cv2.bilateralFilter(rgb, d=5, sigmaColor=sigma, sigmaSpace=sigma)

    sr_session = _get_session("realesrgan", esrgan_model_path)
    sr_rgb = _run_tiled_sr(sr_session, rgb, model_scale=model_scale)

    target_w = orig_w * upscale_factor
    target_h = orig_h * upscale_factor
    if sr_rgb.shape[1] != target_w or sr_rgb.shape[0] != target_h:
        sr_rgb = cv2.resize(sr_rgb, (target_w, target_h), interpolation=cv2.INTER_AREA)

    faces_restored = 0
    if face_restore and gfpgan_model_path:
        gfpgan_session = _get_session("gfpgan", gfpgan_model_path)
        sr_rgb, faces_restored = _apply_face_restore_gfpgan(sr_rgb, gfpgan_session)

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
        "faces_restored": faces_restored,
        "inference_ms": inference_ms,
        "model": "Real-ESRGAN x4plus ONNX" + (" + GFPGAN v1.4 ONNX" if faces_restored > 0 else ""),
    }
