import json
import os
import re
import traceback
from datetime import datetime, timezone
from typing import Any, Dict

import boto3

from bg_remover import MODEL_SPECS, remove_background_onnx
from photo_enhancer import enhance_photo_onnx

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
    local_path = os.path.join("/tmp", filename)
    if not os.path.exists(local_path):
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


def lambda_handler(event: Dict[str, Any], context: Any) -> Dict[str, Any]:
    job_id = event["job_id"]
    task = event["task"]
    key = event["key"]
    filename = _sanitize(event.get("filename", "output.png"), "output.png")
    base_name = os.path.splitext(filename)[0] or "output"

    try:
        _write_status(job_id, {"status": "processing", "task": task, "progress": 25, "message": "Downloading input image..."})
        raw_bytes = s3.get_object(Bucket=BUCKET, Key=key)["Body"].read()

        if task == "remove-background":
            model_name = event.get("model") or os.environ.get("BG_MODEL_DEFAULT", "u2netp")
            if model_name not in MODEL_SPECS:
                model_name = "u2netp"
            _write_status(job_id, {"status": "processing", "task": task, "progress": 45, "message": f"Loading {model_name} ONNX model..."})
            model_path = _ensure_model(MODEL_SPECS[model_name]["filename"])
            res = remove_background_onnx(
                image_bytes=raw_bytes,
                model_name=model_name,
                model_path=model_path,
                bg_mode=event.get("bg_mode", "transparent"),
                bg_color=event.get("bg_color", "#ffffff"),
            )
            out_name = _sanitize(f"{base_name}_bg_removed.png", "bg_removed.png")
            out_key = f"outputs/{job_id}/{out_name}"
            s3.put_object(Bucket=BUCKET, Key=out_key, Body=res["bytes"], ContentType=res["content_type"])
            _write_status(
                job_id,
                {
                    "status": "completed",
                    "task": task,
                    "progress": 100,
                    "filename": out_name,
                    "download_url": _presign(out_key, out_name),
                    "width": res["width"],
                    "height": res["height"],
                    "size_bytes": len(res["bytes"]),
                    "model": res["model"],
                },
            )
        elif task == "photo-enhancer":
            upscale = int(event.get("upscale_factor", 2))
            face_restore = bool(event.get("face_restore", False))
            _write_status(job_id, {"status": "processing", "task": task, "progress": 40, "message": "Loading Real-ESRGAN ONNX model..."})
            esrgan_path = _ensure_model("realesrgan-x4plus.onnx")
            gfpgan_path = _ensure_model("GFPGANv1.4.onnx") if face_restore else None

            res = enhance_photo_onnx(
                image_bytes=raw_bytes,
                esrgan_model_path=esrgan_path,
                upscale_factor=upscale,
                face_restore=face_restore,
                gfpgan_model_path=gfpgan_path,
                denoise=float(event.get("denoise", 0.0)),
                sharpness=float(event.get("sharpness", 0.0)),
            )
            out_name = _sanitize(f"{base_name}_enhanced_{upscale}x.png", "enhanced.png")
            out_key = f"outputs/{job_id}/{out_name}"
            s3.put_object(Bucket=BUCKET, Key=out_key, Body=res["bytes"], ContentType=res["content_type"])
            _write_status(
                job_id,
                {
                    "status": "completed",
                    "task": task,
                    "progress": 100,
                    "filename": out_name,
                    "download_url": _presign(out_key, out_name),
                    "original_width": res["original_width"],
                    "original_height": res["original_height"],
                    "output_width": res["output_width"],
                    "output_height": res["output_height"],
                    "faces_restored": res["faces_restored"],
                    "size_bytes": len(res["bytes"]),
                    "model": res["model"],
                },
            )
        else:
            raise ValueError(f"Unknown AI task: {task}")

        return {"ok": True, "job_id": job_id}

    except Exception as exc:
        print(json.dumps({"level": "error", "job_id": job_id, "task": task, "error": str(exc), "trace": traceback.format_exc()}))
        _write_status(
            job_id,
            {
                "status": "failed",
                "task": task,
                "progress": 0,
                "detail": str(exc),
            },
        )
        return {"ok": False, "job_id": job_id, "error": str(exc)}

    finally:
        # Always clean up the uploaded input object even on failure
        try:
            s3.delete_object(Bucket=BUCKET, Key=key)
        except Exception:
            pass
