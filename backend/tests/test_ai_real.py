"""Real ONNX AI inference verification & benchmark script for MayGamsTools.
Runs genuine inference with U2NetP, ISNet, Real-ESRGAN x4plus, and GFPGAN v1.4 ONNX models
on real sample photographs and outputs a JSON benchmark report.

Requires: onnxruntime, numpy, opencv-python-headless, Pillow
Env: MODELS_DIR (directory containing the downloaded .onnx weights)
"""
import io
import json
import os
import resource
import sys
import urllib.request

import cv2
import numpy as np
from PIL import Image

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from ai.background_remover.engine import remove_background_onnx
from ai.photo_enhancer.engine import enhance_photo_onnx

SAMPLE_URLS = {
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


def main():
    models_dir = os.environ.get("MODELS_DIR", "./onnx-models")
    out_report = os.environ.get("REPORT_PATH", "./ai-benchmark-report.json")
    report = {"background_remover": [], "photo_enhancer": [], "peak_rss_mb": 0.0}

    portrait_raw = _downscale_max(_fetch_bytes(SAMPLE_URLS["portrait"]), 512)
    object_raw = _downscale_max(_fetch_bytes(SAMPLE_URLS["object"]), 512)
    multi_raw = _downscale_max(_fetch_bytes(SAMPLE_URLS["multi"]), 512)
    small_portrait = _downscale_max(portrait_raw, 192)

    # 1. Background Remover real ONNX tests
    for model_name, filename in (("u2netp", "u2netp.onnx"), ("isnet-general-use", "isnet-general-use.onnx")):
        mpath = os.path.join(models_dir, filename)
        if not os.path.isfile(mpath):
            report["background_remover"].append({"model": model_name, "status": "SKIPPED_MISSING_WEIGHTS"})
            continue

        for label, img_bytes in (("portrait", portrait_raw), ("object", object_raw), ("complex_car", multi_raw)):
            res_t = remove_background_onnx(img_bytes, model_name, mpath, bg_mode="transparent", refine_edges=True)
            out_img = Image.open(io.BytesIO(res_t["bytes"]))
            assert out_img.mode == "RGBA", f"Expected RGBA, got {out_img.mode}"
            assert out_img.size == (res_t["width"], res_t["height"])
            # Prove real background segmentation occurred (not unchanged image or blank mask)
            assert res_t["transparent_ratio"] > 0.05, f"Insufficient transparent area: {res_t['transparent_ratio']}"
            assert res_t["opaque_ratio"] > 0.05, f"Insufficient opaque subject area: {res_t['opaque_ratio']}"

            res_w = remove_background_onnx(img_bytes, model_name, mpath, bg_mode="white")
            res_c = remove_background_onnx(img_bytes, model_name, mpath, bg_mode="custom", bg_color="#00c896")
            assert Image.open(io.BytesIO(res_w["bytes"])).mode == "RGB"
            assert Image.open(io.BytesIO(res_c["bytes"])).mode == "RGB"

            report["background_remover"].append(
                {
                    "model": model_name,
                    "scene": label,
                    "status": "PASS",
                    "width": res_t["width"],
                    "height": res_t["height"],
                    "transparent_ratio": res_t["transparent_ratio"],
                    "opaque_ratio": res_t["opaque_ratio"],
                    "inference_ms": res_t["inference_ms"],
                    "output_bytes": len(res_t["bytes"]),
                }
            )
            print(f"[PASS] BG {model_name} ({label}): {res_t['inference_ms']} ms, transp={res_t['transparent_ratio']}, opaque={res_t['opaque_ratio']}")

    # 2. Photo Enhancer real ONNX tests (Real-ESRGAN x4plus + GFPGAN v1.4)
    esrgan_path = os.path.join(models_dir, "Real-ESRGAN-x4plus.onnx")
    gfpgan_path = os.path.join(models_dir, "GFPGANv1.4.onnx")
    if os.path.isfile(esrgan_path):
        for scale in (2, 4):
            res_sr = enhance_photo_onnx(
                small_portrait,
                esrgan_model_path=esrgan_path,
                upscale_factor=scale,
                face_restore=(scale == 2 and os.path.isfile(gfpgan_path)),
                gfpgan_model_path=gfpgan_path if os.path.isfile(gfpgan_path) else None,
                denoise=0.2,
                sharpness=0.2,
            )
            orig = Image.open(io.BytesIO(small_portrait)).convert("RGB")
            out_img = Image.open(io.BytesIO(res_sr["bytes"])).convert("RGB")
            assert out_img.size == (orig.width * scale, orig.height * scale)

            # Verify neural output genuinely differs from simple bicubic resize
            bicubic = np.asarray(orig.resize(out_img.size, Image.Resampling.BICUBIC), dtype=np.float32)
            neural = np.asarray(out_img, dtype=np.float32)
            mae_vs_bicubic = float(np.abs(neural - bicubic).mean())
            lap_var_out = float(cv2.Laplacian(cv2.cvtColor(np.asarray(out_img), cv2.COLOR_RGB2GRAY), cv2.CV_64F).var())
            assert mae_vs_bicubic > 0.5, f"Output too close to bicubic ({mae_vs_bicubic})"

            report["photo_enhancer"].append(
                {
                    "model": res_sr["model"],
                    "scale": scale,
                    "status": "PASS",
                    "original_size": f"{res_sr['original_width']}x{res_sr['original_height']}",
                    "output_size": f"{res_sr['output_width']}x{res_sr['output_height']}",
                    "faces_restored": res_sr["faces_restored"],
                    "mae_vs_bicubic": round(mae_vs_bicubic, 3),
                    "laplacian_sharpness": round(lap_var_out, 2),
                    "inference_ms": res_sr["inference_ms"],
                    "output_bytes": len(res_sr["bytes"]),
                }
            )
            print(
                f"[PASS] SR {scale}x ({res_sr['model']}): {res_sr['inference_ms']} ms, "
                f"MAE_vs_bicubic={mae_vs_bicubic:.2f}, faces={res_sr['faces_restored']}"
            )
    else:
        report["photo_enhancer"].append({"model": "Real-ESRGAN-x4plus", "status": "SKIPPED_MISSING_WEIGHTS"})

    peak_kb = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    report["peak_rss_mb"] = round(peak_kb / 1024.0, 1)

    with open(out_report, "w", encoding="utf-8") as f:
        json.dump(report, f, indent=2)
    print(f"Peak RSS: {report['peak_rss_mb']} MB. Report written to {out_report}")
    if os.environ.get("GITHUB_ACTIONS") == "true":
        compact = json.dumps(report, separators=(",", ":"))
        print(f"::notice title=AI Benchmark Report::{compact[:3500]}")


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        import traceback
        tb = traceback.format_exc()
        print(tb, file=sys.stderr)
        if os.environ.get("GITHUB_ACTIONS") == "true":
            one_line = f"{type(exc).__name__}: {exc} | {tb[-1200:]}".replace("%", "%25").replace("\r", "").replace("\n", " | ")
            print(f"::error title=ONNX AI Test Failure::{one_line}")
        sys.exit(1)
