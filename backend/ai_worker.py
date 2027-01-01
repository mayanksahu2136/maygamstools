import json
import os
import re
import sys
import traceback
from datetime import datetime, timezone
from typing import Any, Dict

import boto3

# Support both flat Lambda container layout and monorepo imports
_HERE = os.path.dirname(os.path.abspath(__file__))
for _p in (
    _HERE,
    os.path.join(_HERE, "ai"),
    os.path.join(_HERE, "ai", "background_remover"),
    os.path.join(_HERE, "ai", "photo_enhancer"),
):
    if _p not in sys.path:
        sys.path.insert(0, _p)


def _load_bg_engine():
    for mod_path in ("ai.background_remover.engine", "bg_remover", "backend.ai.background_remover.engine"):
        try:
            mod = __import__(mod_path, fromlist=["MODEL_SPECS", "remove_background_onnx"])
            return mod.MODEL_SPECS, mod.remove_background_onnx
        except ImportError:
            continue
    raise ImportError("Could not import background remover engine from any known path")


def _load_enhancer_engine():
    for mod_path in ("ai.photo_enhancer.engine", "photo_enhancer", "backend.ai.photo_enhancer.engine"):
        try:
            mod = __import__(mod_path, fromlist=["SR_MODEL_SPECS", "enhance_photo_onnx"])
            return mod.SR_MODEL_SPECS, mod.enhance_photo_onnx
        except ImportError:
            continue
    raise ImportError("Could not import photo enhancer engine from any known path")


s3 = boto3.client("s3", region_name=os.environ.get("AWS_REGION_NAME") or os.environ.get("AWS_REGION") or "ap-south-1")
BUCKET = os.environ["TEMP_BUCKET"]
MODEL_PREFIX = os.environ.get("MODEL_PREFIX", "models/")
EXPIRY = int(os.environ.get("PRESIGNED_EXPIRY_SECONDS", "900"))
_SAFE_NAME_RE = re.compile(r"[^A-Za-z0-9._-]+")


def _sanitize(name: str, fallback: str = "output.png") -> str:
    cleaned = _SAFE_NAME_RE.sub("_", os.path.basename(name or fallback)).strip("._")
    return cleaned[:120] or fallback


def _write_status(job_id: str, payload: Dict[str, Any]) -> None:
    record = {
        "job_id": job_id,
        "updated_at": datetime.now(timezone.utc).isoformat(),
        **payload,
    }
    s3.put_object(
        Bucket=BUCKET,
        Key=f"jobs/{job_id}.json",
        Body=json.dumps(record).encode("utf-8"),
        ContentType="application/json",
    )


def _ensure_model(filename: str) -> str:
    """Downloads ONNX weights from S3 models/ into /tmp, evicting older cached weights
    so total /tmp usage stays under AWS Lambda's free 512 MB ephemeral storage.
    """
    local_path = os.path.join("/tmp", filename)
    if os.path.exists(local_path):
        os.utime(local_path, None)
        return local_path

    cached = []
    total_bytes = 0
    for entry in os.listdir("/tmp"):
        if entry.endswith(".onnx"):
            full = os.path.join("/tmp", entry)
            try:
                st = os.stat(full)
                cached.append((st.st_mtime, st.st_size, full))
                total_bytes += st.st_size
            except OSError:
                pass
    cached.sort()
    while total_bytes > 120 * 1024 * 1024 and cached:
        _, sz, old_path = cached.pop(0)
        try:
            os.remove(old_path)
            total_bytes -= sz
        except OSError:
            pass

    s3.download_file(BUCKET, f"{MODEL_PREFIX}{filename}", local_path)
    return local_path


def _presign(key: str, download_filename: str) -> str:
    safe_name = _sanitize(download_filename, "output.png")
    return s3.generate_presigned_url(
        "get_object",
        Params={
            "Bucket": BUCKET,
            "Key": key,
            "ResponseContentDisposition": f'attachment; filename="{safe_name}"',
        },
        ExpiresIn=EXPIRY,
    )


def _error_code_for(exc: Exception) -> str:
    if isinstance(exc, TimeoutError):
        return "WORKER_TIMEOUT"
    if isinstance(exc, MemoryError):
        return "OUT_OF_MEMORY"
    if isinstance(exc, FileNotFoundError):
        return "MODEL_NOT_FOUND"
    if isinstance(exc, ValueError):
        return "VALIDATION_ERROR"
    return "AI_PROCESSING_FAILED"


def process_single_job(event: Dict[str, Any]) -> Dict[str, Any]:
    job_id = event["job_id"]
    task = event["task"]
    key = event["key"]
    owner_id = event.get("owner_id", "anon")
    filename = _sanitize(event.get("filename", "output.png"), "output.png")
    base_name = os.path.splitext(filename)[0] or "output"
    out_prefix = f"outputs/{job_id}" if owner_id == "anon" else f"outputs/{owner_id}/{job_id}"

    try:
        _write_status(job_id, {"status": "processing", "task": task, "owner_id": owner_id, "progress": 25, "message": "Downloading input image..."})
        raw_bytes = s3.get_object(Bucket=BUCKET, Key=key)["Body"].read()

        if task == "remove-background":
            MODEL_SPECS, remove_background_onnx = _load_bg_engine()
            model_name = event.get("model") or os.environ.get("BG_MODEL_DEFAULT", "u2netp")
            if model_name not in MODEL_SPECS:
                model_name = "u2netp"
            _write_status(job_id, {"status": "processing", "task": task, "owner_id": owner_id, "progress": 45, "message": f"Running {model_name} ONNX segmentation..."})
            model_path = _ensure_model(MODEL_SPECS[model_name]["filename"])
            res = remove_background_onnx(
                image_bytes=raw_bytes,
                model_name=model_name,
                model_path=model_path,
                bg_mode=event.get("bg_mode", "transparent"),
                bg_color=event.get("bg_color", "#ffffff"),
                refine_edges=bool(event.get("refine_edges", True)),
            )
            out_name = _sanitize(f"{base_name}_bg_removed.png", "bg_removed.png")
            out_key = f"{out_prefix}/{out_name}"
            s3.put_object(Bucket=BUCKET, Key=out_key, Body=res["bytes"], ContentType=res["content_type"])
            _write_status(
                job_id,
                {
                    "status": "completed",
                    "task": task,
                    "owner_id": owner_id,
                    "progress": 100,
                    "filename": out_name,
                    "download_url": _presign(out_key, out_name),
                    "width": res["width"],
                    "height": res["height"],
                    "size_bytes": len(res["bytes"]),
                    "model": res["model"],
                    "transparent_ratio": res["transparent_ratio"],
                    "opaque_ratio": res["opaque_ratio"],
                    "inference_ms": res["inference_ms"],
                },
            )
        elif task == "photo-enhancer":
            SR_MODEL_SPECS, enhance_photo_onnx = _load_enhancer_engine()
            upscale = int(event.get("upscale_factor", 2))
            face_restore = bool(event.get("face_restore", False))
            sr_model = event.get("sr_model") or os.environ.get("SR_MODEL_DEFAULT", "realesr-general-x4v3")
            if sr_model not in SR_MODEL_SPECS:
                raise ValueError(f"Unsupported super-resolution model: {sr_model}")

            _write_status(
                job_id,
                {
                    "status": "processing",
                    "task": task,
                    "owner_id": owner_id,
                    "progress": 40,
                    "message": f"Running {SR_MODEL_SPECS[sr_model]['label']}...",
                },
            )
            esrgan_path = _ensure_model(SR_MODEL_SPECS[sr_model]["filename"])
            gfpgan_path = _ensure_model("GFPGANv1.4.onnx") if face_restore else None

            res = enhance_photo_onnx(
                image_bytes=raw_bytes,
                esrgan_model_path=esrgan_path,
                upscale_factor=upscale,
                face_restore=face_restore,
                gfpgan_model_path=gfpgan_path,
                denoise=float(event.get("denoise", 0.0)),
                sharpness=float(event.get("sharpness", 0.0)),
                sr_model=sr_model,
            )
            out_name = _sanitize(f"{base_name}_enhanced_{upscale}x.png", "enhanced.png")
            out_key = f"{out_prefix}/{out_name}"
            s3.put_object(Bucket=BUCKET, Key=out_key, Body=res["bytes"], ContentType=res["content_type"])
            _write_status(
                job_id,
                {
                    "status": "completed",
                    "task": task,
                    "owner_id": owner_id,
                    "progress": 100,
                    "filename": out_name,
                    "download_url": _presign(out_key, out_name),
                    "original_width": res["original_width"],
                    "original_height": res["original_height"],
                    "output_width": res["output_width"],
                    "output_height": res["output_height"],
                    "faces_detected": res["faces_detected"],
                    "faces_restored": res["faces_restored"],
                    "faces_aligned": res["faces_aligned"],
                    "face_mae_delta": res["face_mae_delta"],
                    "tiles_run": res["tiles_run"],
                    "sr_model": res["sr_model"],
                    "sr_ms": res["sr_ms"],
                    "gfpgan_ms": res["gfpgan_ms"],
                    "size_bytes": len(res["bytes"]),
                    "model": res["model"],
                    "inference_ms": res["inference_ms"],
                },
            )
        else:
            raise ValueError(f"Unknown AI task: {task}")

        return {"ok": True, "job_id": job_id}

    except Exception as exc:
        err_code = _error_code_for(exc)
        print(json.dumps({"level": "error", "job_id": job_id, "task": task, "error_code": err_code, "error": str(exc), "trace": traceback.format_exc()}))
        _write_status(
            job_id,
            {
                "status": "failed",
                "task": task,
                "owner_id": owner_id,
                "progress": 0,
                "error_code": err_code,
                "detail": str(exc),
            },
        )
        return {"ok": False, "job_id": job_id, "error_code": err_code, "error": str(exc)}

    finally:
        try:
            s3.delete_object(Bucket=BUCKET, Key=key)
        except Exception:
            pass


def lambda_handler(event: Dict[str, Any], context: Any) -> Dict[str, Any]:
    """Handles BOTH SQS batch events (Records) and direct async Lambda invoke payloads."""
    if "Records" in event:
        results = []
        for record in event["Records"]:
            body = json.loads(record["body"])
            results.append(process_single_job(body))
        return {"batch_results": results}
    return process_single_job(event)
