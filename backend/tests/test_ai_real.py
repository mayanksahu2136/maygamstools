"""Real ONNX AI inference verification, memory-eviction, concurrency & benchmark suite.

Tests:
1. Background Remover (U2NetP, ISNet) on portrait, object, and complex car scenes.
2. GFPGAN v1.4 ONNX face detection, eye-landmark alignment, and tensor inference on
   a genuine close-up frontal portrait (TencentARC/GFPGAN Blake_Lively.jpg).
3. Super-Resolution performance comparison on identical 192x128 input:
   - Compact fast Real-ESRGAN general-x4v3 (dynamic NCHW, 4.6 MB)
   - Heavy Real-ESRGAN x4plus (fixed 128x128 Qualcomm export, minimal non-redundant tiles)
4. Single-active-session LRU eviction + GC + concurrent thread-safety + Peak/Current RSS.
"""
import concurrent.futures
import io
import json
import os
import resource
import sys
import traceback
import urllib.request
from typing import Dict

import cv2
import numpy as np
from PIL import Image

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from ai.background_remover import engine as bg_engine
from ai.background_remover.engine import remove_background_onnx
from ai.photo_enhancer import engine as sr_engine
from ai.photo_enhancer.engine import _tile_origins, enhance_photo_onnx
from ai.session_manager import SESSION_MANAGER

SAMPLE_URLS = {
    "frontal_portrait": "https://raw.githubusercontent.com/TencentARC/GFPGAN/master/inputs/whole_imgs/Blake_Lively.jpg",
    "portrait": "https://raw.githubusercontent.com/danielgatis/rembg/main/examples/girl-1.jpg",
    "object": "https://raw.githubusercontent.com/danielgatis/rembg/main/examples/animal-1.jpg",
    "multi": "https://raw.githubusercontent.com/danielgatis/rembg/main/examples/car-1.jpg",
}


def _fetch_bytes(url: str) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": "maygamstools-ai-test"})
    with urllib.request.urlopen(req, timeout=60) as resp:
        return resp.read()


def _downscale_max(raw: bytes, max_side: int) -> bytes:
    img = Image.open(io.BytesIO(raw)).convert("RGB")
    if max(img.size) > max_side:
        img.thumbnail((max_side, max_side), Image.Resampling.LANCZOS)
    buf = io.BytesIO()
    img.save(buf, format="JPEG", quality=92)
    return buf.getvalue()


def _rss_mb() -> Dict[str, float]:
    peak_kb = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    current_mb = 0.0
    try:
        with open("/proc/self/status", "r", encoding="utf-8") as f:
            for line in f:
                if line.startswith("VmRSS:"):
                    current_mb = int(line.split()[1]) / 1024.0
                    break
    except OSError:
        pass
    return {"peak_mb": round(peak_kb / 1024.0, 1), "current_mb": round(current_mb, 1)}


def main():
    models_dir = os.environ.get("MODELS_DIR", "./onnx-models")
    out_report = os.environ.get("REPORT_PATH", "./ai-benchmark-report.json")

    # Sanity-check non-redundant tile scheduler math before loading models
    assert _tile_origins(128, 128, 16) == [0], "128px image must use exactly 1 tile"
    assert _tile_origins(192, 128, 16) == [0, 64], f"Unexpected origins: {_tile_origins(192, 128, 16)}"
    assert _tile_origins(256, 256, 16) == [0], "256px dynamic image must use 1 tile"

    report = {
        "bg": [],
        "sr": [],
        "gfpgan": {},
        "memory": {},
        "concurrency": "",
    }

    frontal_full = _fetch_bytes(SAMPLE_URLS["frontal_portrait"])
    frontal_256 = _downscale_max(frontal_full, 256)
    portrait_raw = _downscale_max(_fetch_bytes(SAMPLE_URLS["portrait"]), 512)
    object_raw = _downscale_max(_fetch_bytes(SAMPLE_URLS["object"]), 512)
    multi_raw = _downscale_max(_fetch_bytes(SAMPLE_URLS["multi"]), 512)
    small_192 = _downscale_max(portrait_raw, 192)

    u2netp_path = os.path.join(models_dir, "u2netp.onnx")
    isnet_path = os.path.join(models_dir, "isnet-general-use.onnx")
    fast_sr_path = os.path.join(models_dir, "realesr-general-x4v3.onnx")
    x4plus_path = os.path.join(models_dir, "Real-ESRGAN-x4plus.onnx")
    gfpgan_path = os.path.join(models_dir, "GFPGANv1.4.onnx")

    # Ensure both engines share the exact same singleton SESSION_MANAGER instance
    assert bg_engine.SESSION_MANAGER is sr_engine.SESSION_MANAGER is SESSION_MANAGER, (
        "SESSION_MANAGER singleton split across duplicate module imports!"
    )
    SESSION_MANAGER.evict_all()
    assert SESSION_MANAGER.max_cached == 1, f"Expected max_cached=1, got {SESSION_MANAGER.max_cached}"

    # 1. Background Remover sequential runs (U2NetP -> ISNet triggers eviction)
    for model_name, mpath in (("u2netp", u2netp_path), ("isnet-general-use", isnet_path)):
        for label, img_bytes in (("portrait", portrait_raw), ("object", object_raw), ("car", multi_raw)):
            res_t = remove_background_onnx(img_bytes, model_name, mpath, bg_mode="transparent", refine_edges=True)
            out_img = Image.open(io.BytesIO(res_t["bytes"]))
            assert out_img.mode == "RGBA"
            assert out_img.size == (res_t["width"], res_t["height"])
            assert res_t["transparent_ratio"] > 0.05 and res_t["opaque_ratio"] > 0.05
            assert len(SESSION_MANAGER.stats()["cached_keys"]) <= 1
            if label == "portrait":
                res_w = remove_background_onnx(img_bytes, model_name, mpath, bg_mode="white")
                res_c = remove_background_onnx(img_bytes, model_name, mpath, bg_mode="custom", bg_color="#00c896")
                assert Image.open(io.BytesIO(res_w["bytes"])).mode == "RGB"
                assert Image.open(io.BytesIO(res_c["bytes"])).mode == "RGB"
            report["bg"].append({
                "m": model_name,
                "s": label,
                "ms": res_t["inference_ms"],
                "tr": res_t["transparent_ratio"],
                "op": res_t["opaque_ratio"],
            })
            print(f"[PASS] BG {model_name} ({label}): {res_t['inference_ms']} ms")

    report["memory"]["after_bg_rss"] = _rss_mb()

    # 2. Fast SR model (realesr-general-x4v3) 2x and 4x on 192x128 + 384x256
    for scale in (2, 4):
        res_fast = enhance_photo_onnx(
            small_192,
            esrgan_model_path=fast_sr_path,
            upscale_factor=scale,
            face_restore=False,
            sr_model="realesr-general-x4v3",
        )
        orig = Image.open(io.BytesIO(small_192)).convert("RGB")
        out_img = Image.open(io.BytesIO(res_fast["bytes"])).convert("RGB")
        assert out_img.size == (orig.width * scale, orig.height * scale)
        bicubic = np.asarray(orig.resize(out_img.size, Image.Resampling.BICUBIC), dtype=np.float32)
        mae = float(np.abs(np.asarray(out_img, dtype=np.float32) - bicubic).mean())
        assert mae > 0.5, f"Fast SR output too close to bicubic: {mae}"
        report["sr"].append({
            "m": "general-x4v3",
            "in": f"{orig.width}x{orig.height}",
            "scale": scale,
            "tiles": res_fast["tiles_run"],
            "sr_ms": res_fast["sr_ms"],
            "ms": res_fast["inference_ms"],
            "mae": round(mae, 2),
        })
        print(f"[PASS] Fast SR {scale}x: {res_fast['sr_ms']} ms (tiles={res_fast['tiles_run']}, MAE={mae:.2f})")

    # 3. Heavy Real-ESRGAN x4plus with optimized non-redundant tile scheduler on identical 192x128
    for scale in (2, 4):
        res_x4 = enhance_photo_onnx(
            small_192,
            esrgan_model_path=x4plus_path,
            upscale_factor=scale,
            face_restore=False,
            sr_model="realesrgan-x4plus",
        )
        orig = Image.open(io.BytesIO(small_192)).convert("RGB")
        out_img = Image.open(io.BytesIO(res_x4["bytes"])).convert("RGB")
        assert out_img.size == (orig.width * scale, orig.height * scale)
        bicubic = np.asarray(orig.resize(out_img.size, Image.Resampling.BICUBIC), dtype=np.float32)
        mae = float(np.abs(np.asarray(out_img, dtype=np.float32) - bicubic).mean())
        assert mae > 0.5, f"x4plus output too close to bicubic: {mae}"
        assert res_x4["tiles_run"] <= 2, f"Expected <=2 tiles on 192x128, got {res_x4['tiles_run']}"
        report["sr"].append({
            "m": "x4plus",
            "in": f"{orig.width}x{orig.height}",
            "scale": scale,
            "tiles": res_x4["tiles_run"],
            "sr_ms": res_x4["sr_ms"],
            "ms": res_x4["inference_ms"],
            "mae": round(mae, 2),
        })
        print(f"[PASS] x4plus {scale}x: {res_x4['sr_ms']} ms (tiles={res_x4['tiles_run']}, MAE={mae:.2f})")

    report["memory"]["after_sr_rss"] = _rss_mb()

    # 4. TASK 1 — Genuine GFPGAN v1.4 Face Restoration on close-up frontal portrait (Blake_Lively.jpg)
    gf_res = enhance_photo_onnx(
        frontal_256,
        esrgan_model_path=fast_sr_path,
        upscale_factor=2,
        face_restore=True,
        gfpgan_model_path=gfpgan_path,
        sr_model="realesr-general-x4v3",
        denoise=0.1,
        sharpness=0.1,
    )
    orig_f = Image.open(io.BytesIO(frontal_256)).convert("RGB")
    out_f = Image.open(io.BytesIO(gf_res["bytes"])).convert("RGB")
    assert out_f.size == (orig_f.width * 2, orig_f.height * 2), "GFPGAN output dims mismatch"
    assert gf_res["faces_detected"] > 0, "Expected >=1 frontal face detected on Blake_Lively.jpg"
    assert gf_res["faces_restored"] > 0, "Expected faces_restored > 0 on Blake_Lively.jpg"
    assert gf_res["face_mae_delta"] > 0.5, f"GFPGAN face delta too small: {gf_res['face_mae_delta']}"
    lap_out = float(cv2.Laplacian(cv2.cvtColor(np.asarray(out_f), cv2.COLOR_RGB2GRAY), cv2.CV_64F).var())
    report["gfpgan"] = {
        "status": "PASS",
        "in": f"{orig_f.width}x{orig_f.height}",
        "out": f"{out_f.width}x{out_f.height}",
        "det": gf_res["faces_detected"],
        "restored": gf_res["faces_restored"],
        "aligned": gf_res["faces_aligned"],
        "face_mae": gf_res["face_mae_delta"],
        "sr_ms": gf_res["sr_ms"],
        "gfpgan_ms": gf_res["gfpgan_ms"],
        "ms": gf_res["inference_ms"],
        "lap": round(lap_out, 1),
    }
    print(
        f"[PASS] GFPGANv1.4: detected={gf_res['faces_detected']} restored={gf_res['faces_restored']} "
        f"aligned={gf_res['faces_aligned']} face_mae={gf_res['face_mae_delta']} "
        f"sr_ms={gf_res['sr_ms']} gfpgan_ms={gf_res['gfpgan_ms']}"
    )

    # 5. Concurrent access safety check (u2netp + general-x4v3 simultaneously across 2 threads)
    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
        f_bg = pool.submit(remove_background_onnx, portrait_raw, "u2netp", u2netp_path, "transparent", "#ffffff", True)
        f_sr = pool.submit(enhance_photo_onnx, small_192, fast_sr_path, 2, False, None, 0.0, 0.0, "realesr-general-x4v3")
        r_bg = f_bg.result()
        r_sr = f_sr.result()
        assert Image.open(io.BytesIO(r_bg["bytes"])).mode == "RGBA"
        assert r_sr["output_width"] == Image.open(io.BytesIO(small_192)).width * 2
    report["concurrency"] = "PASS"

    stats_before_evict = SESSION_MANAGER.stats()
    assert stats_before_evict["evictions"] >= 4, f"Expected >=4 evictions, got {stats_before_evict}"
    evicted_final = SESSION_MANAGER.evict_all()
    report["memory"]["evictions_total"] = stats_before_evict["evictions"] + evicted_final
    report["memory"]["loads_total"] = stats_before_evict["loads"]
    report["memory"]["after_evict_rss"] = _rss_mb()
    report["memory"]["cached_after_evict"] = len(SESSION_MANAGER.stats()["cached_keys"])
    assert report["memory"]["cached_after_evict"] == 0

    with open(out_report, "w", encoding="utf-8") as f:
        json.dump(report, f, indent=2)
    print(f"Memory summary: {report['memory']}")
    if os.environ.get("GITHUB_ACTIONS") == "true":
        compact = json.dumps(report, separators=(",", ":"))
        print(f"::notice title=AI Benchmark Report::{compact[:3800]}")


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        tb = traceback.format_exc()
        print(tb, file=sys.stderr)
        if os.environ.get("GITHUB_ACTIONS") == "true":
            one_line = f"{type(exc).__name__}: {exc} | {tb[-1200:]}".replace("%", "%25").replace("\r", "").replace("\n", " | ")
            print(f"::error title=ONNX AI Test Failure::{one_line}")
        sys.exit(1)
