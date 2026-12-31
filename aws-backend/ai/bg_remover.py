import io
import os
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
    },
    "isnet-general-use": {
        "filename": "isnet-general-use.onnx",
        "size": (1024, 1024),
        "mean": (0.5, 0.5, 0.5),
        "std": (1.0, 1.0, 1.0),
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


def remove_background_onnx(
    image_bytes: bytes,
    model_name: str,
    model_path: str,
    bg_mode: str = "transparent",
    bg_color: str = "#ffffff",
) -> Dict[str, Any]:
    if model_name not in MODEL_SPECS:
        raise ValueError(f"Unsupported background removal model: {model_name}")
    spec = MODEL_SPECS[model_name]

    img = ImageOps.exif_transpose(Image.open(io.BytesIO(image_bytes))).convert("RGB")
    orig_w, orig_h = img.size

    # Resize to model input tensor dimensions & normalize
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

    # Normalize matte to [0, 1]
    p_min, p_max = float(pred.min()), float(pred.max())
    if p_max - p_min < 1e-6:
        raise RuntimeError("Segmentation model produced an empty mask")
    mask = (pred - p_min) / (p_max - p_min)

    # Upsample alpha mask to original image resolution with gentle edge smoothing
    mask_u8 = (mask * 255.0).clip(0, 255).astype(np.uint8)
    mask_full = cv2.resize(mask_u8, (orig_w, orig_h), interpolation=cv2.INTER_CUBIC)
    mask_full = cv2.GaussianBlur(mask_full, (3, 3), 0)

    rgba = img.convert("RGBA")
    rgba.putalpha(Image.fromarray(mask_full, mode="L"))

    mode = (bg_mode or "transparent").lower()
    if mode == "white":
        bg = Image.new("RGB", (orig_w, orig_h), (255, 255, 255))
        bg.paste(rgba, mask=rgba.split()[-1])
        out_img = bg
        ext, content_type = ".png", "image/png"
    elif mode == "custom":
        rgb = _hex_to_rgb(bg_color)
        bg = Image.new("RGB", (orig_w, orig_h), rgb)
        bg.paste(rgba, mask=rgba.split()[-1])
        out_img = bg
        ext, content_type = ".png", "image/png"
    else:
        out_img = rgba
        ext, content_type = ".png", "image/png"

    buf = io.BytesIO()
    out_img.save(buf, format="PNG", optimize=True)
    return {
        "bytes": buf.getvalue(),
        "content_type": content_type,
        "extension": ext,
        "model": model_name,
        "width": orig_w,
        "height": orig_h,
    }
