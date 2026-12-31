import base64
import json
import os
import traceback
import uuid
from typing import Any, Dict, Optional

import boto3

from image_ops import SOCIAL_PRESETS, resize_image_bytes
from pdf_ops import MAX_IMG_TO_PDF, images_to_pdf, pdf_to_images
from ppt_ops import resize_pptx_bytes
from storage import (
    MAX_FILE_BYTES,
    create_presigned_download,
    create_presigned_upload,
    download_bytes,
    make_output_key,
    read_job_status,
    safe_delete,
    sanitize_filename,
    upload_bytes,
    validate_s3_key,
    write_job_status,
)

AI_ENABLED = os.environ.get("AI_ENABLED", "false").lower() == "true"
AI_FUNCTION_NAME = os.environ.get("AI_FUNCTION_NAME", "").strip()


def _parse_int(value: Any, default: Optional[int], name: str) -> Optional[int]:
    if value is None or value == "":
        return default
    try:
        return int(value)
    except (TypeError, ValueError):
        raise ValueError(f"{name} must be a valid integer")


def _parse_float(value: Any, default: Optional[float], name: str) -> Optional[float]:
    if value is None or value == "":
        return default
    try:
        return float(value)
    except (TypeError, ValueError):
        raise ValueError(f"{name} must be a valid number")


def _cors_headers(event: Dict[str, Any]) -> Dict[str, str]:
    raw_allowed = os.environ.get("ALLOWED_ORIGIN", "http://localhost:5173")
    allowed_set = {
        item.strip().rstrip("/")
        for item in raw_allowed.split(",")
        if item.strip()
    }
    allowed_set.add("http://localhost:5173")
    primary_origin = next(iter(sorted(allowed_set)), "http://localhost:5173")

    headers = event.get("headers") or {}
    req_origin = (headers.get("origin") or headers.get("Origin") or "").rstrip("/")
    allow_origin = req_origin if req_origin in allowed_set else primary_origin

    return {
        "Access-Control-Allow-Origin": allow_origin,
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type, Accept",
        "Access-Control-Expose-Headers": "Content-Disposition",
        "Vary": "Origin",
    }


def _json(event: Dict[str, Any], status: int, body: Dict[str, Any]) -> Dict[str, Any]:
    return {
        "statusCode": status,
        "headers": {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
            **_cors_headers(event),
        },
        "body": json.dumps(body),
    }


def _parse_json_body(event: Dict[str, Any]) -> Dict[str, Any]:
    raw = event.get("body") or "{}"
    if event.get("isBase64Encoded"):
        raw = base64.b64decode(raw).decode("utf-8")
    try:
        parsed = json.loads(raw)
    except json.JSONDecodeError:
        raise ValueError("Request body must be valid JSON")
    if not isinstance(parsed, dict):
        raise ValueError("Request body must be a JSON object")
    return parsed


def _ai_unavailable_response(event: Dict[str, Any], task: str) -> Dict[str, Any]:
    return _json(
        event,
        501,
        {
            "detail": (
                f"AI {task} is not enabled on this deployment because the optional ONNX Runtime "
                "Lambda container is disabled (EnableAiContainer=false) to protect AWS Free Plan "
                "and ECR free-tier limits. No image was modified or faked."
            ),
            "code": "AI_CONTAINER_DISABLED",
        },
    )


def _dispatch_ai_job(event: Dict[str, Any], task: str, payload: Dict[str, Any]) -> Dict[str, Any]:
    job_id = uuid.uuid4().hex
    write_job_status(
        job_id,
        {
            "status": "queued",
            "task": task,
            "progress": 10,
            "message": "Queued for AI processing...",
        },
    )

    region = os.environ.get("AWS_REGION_NAME") or os.environ.get("AWS_REGION") or "ap-south-1"
    lambda_client = boto3.client("lambda", region_name=region)
    lambda_client.invoke(
        FunctionName=AI_FUNCTION_NAME,
        InvocationType="Event",
        Payload=json.dumps({"job_id": job_id, "task": task, **payload}).encode("utf-8"),
    )

    return _json(
        event,
        202,
        {
            "job_id": job_id,
            "status": "queued",
            "task": task,
            "poll_url": f"/jobs/{job_id}",
        },
    )


def lambda_handler(event: Dict[str, Any], context: Any) -> Dict[str, Any]:
    http = event.get("requestContext", {}).get("http", {})
    method = (http.get("method") or event.get("httpMethod") or "GET").upper()
    path = (http.get("path") or event.get("rawPath") or "/").rstrip("/") or "/"

    if method == "OPTIONS":
        return {"statusCode": 204, "headers": _cors_headers(event), "body": ""}

    try:
        # 1. Health & capabilities
        if method == "GET" and path in ("/", "/health", "/tools"):
            return _json(
                event,
                200,
                {
                    "status": "ok",
                    "service": "maygamstools-aws-api",
                    "region": os.environ.get("AWS_REGION_NAME", "ap-south-1"),
                    "ai_container_enabled": AI_ENABLED and bool(AI_FUNCTION_NAME),
                    "presets": {k: {"width": v[0], "height": v[1]} for k, v in SOCIAL_PRESETS.items()},
                    "limits": {
                        "image_max_mb": 20,
                        "pdf_max_mb": 50,
                        "pptx_max_mb": 95,
                        "pdf_max_pages": 100,
                        "img_to_pdf_max_files": MAX_IMG_TO_PDF,
                    },
                },
            )

        # 2. Presigned S3 Upload POST Policy
        if method == "POST" and path == "/upload-url":
            body = _parse_json_body(event)
            file_size = _parse_int(body.get("file_size"), None, "file_size")
            result = create_presigned_upload(
                filename=body.get("filename", ""),
                category=body.get("category", "image"),
                content_type=body.get("content_type"),
                file_size=file_size,
            )
            return _json(event, 200, result)

        # 3. Poll Async AI Job Status
        if method == "GET" and path.startswith("/jobs/"):
            job_id = path.split("/jobs/", 1)[1].strip("/")
            status_doc = read_job_status(job_id)
            if not status_doc:
                return _json(event, 404, {"detail": "Job not found or expired"})
            return _json(event, 200, status_doc)

        # 4. Image Resizer (S3-backed Pillow Lanczos/WebP/JPEG/PNG)
        if method == "POST" and path == "/image-resizer":
            body = _parse_json_body(event)
            key = validate_s3_key(body.get("key", ""), expected_prefix="uploads/")
            try:
                raw = download_bytes(key, expected_prefix="uploads/", max_bytes=MAX_FILE_BYTES["image"])
                res = resize_image_bytes(
                    data=raw,
                    resize_method=body.get("resize_method", "dimensions"),
                    width=_parse_int(body.get("width"), None, "width"),
                    height=_parse_int(body.get("height"), None, "height"),
                    percentage=_parse_float(body.get("percentage"), None, "percentage"),
                    preset=body.get("preset"),
                    maintain_aspect_ratio=bool(body.get("maintain_aspect_ratio", True)),
                    target_size=_parse_float(body.get("target_size"), None, "target_size"),
                    unit=body.get("unit", "KB"),
                    output_format=body.get("output_format", "jpeg"),
                    quality=_parse_int(body.get("quality"), 92, "quality") or 92,
                    compress=bool(body.get("compress", False)),
                )
                base_name = os.path.splitext(sanitize_filename(body.get("filename") or key, "image"))[0]
                out_name = f"{base_name}_resized{res['extension']}"
                out_key = make_output_key(uuid.uuid4().hex, out_name)
                upload_bytes(out_key, res["bytes"], res["content_type"])
            finally:
                safe_delete(key)

            return _json(
                event,
                200,
                {
                    "success": True,
                    "filename": out_name,
                    "download_url": create_presigned_download(out_key, out_name),
                    "original_width": res["original_width"],
                    "original_height": res["original_height"],
                    "output_width": res["output_width"],
                    "output_height": res["output_height"],
                    "original_bytes": res["original_bytes"],
                    "output_bytes": res["output_bytes"],
                    "quality_used": res["quality_used"],
                    "format": res["format"],
                },
            )

        # 5. PDF to Image (PyMuPDF — zero Poppler dependency!)
        if method == "POST" and path == "/pdf-to-img":
            body = _parse_json_body(event)
            key = validate_s3_key(body.get("key", ""), expected_prefix="uploads/")
            try:
                raw = download_bytes(key, expected_prefix="uploads/", max_bytes=MAX_FILE_BYTES["pdf"])
                res = pdf_to_images(
                    pdf_bytes=raw,
                    output_format=body.get("format", "png"),
                    dpi=_parse_int(body.get("dpi"), 150, "dpi") or 150,
                )
                job_id = uuid.uuid4().hex
                base_name = os.path.splitext(sanitize_filename(body.get("filename") or key, "document"))[0]
                images_out = []
                for page in res["pages"]:
                    fname = f"{base_name}_page_{page['page']}{page['extension']}"
                    out_key = make_output_key(job_id, fname)
                    upload_bytes(out_key, page["bytes"], page["content_type"])
                    images_out.append(
                        {
                            "page": page["page"],
                            "filename": fname,
                            "width": page["width"],
                            "height": page["height"],
                            "size_bytes": len(page["bytes"]),
                            "download_url": create_presigned_download(out_key, fname),
                        }
                    )
            finally:
                safe_delete(key)

            return _json(
                event,
                200,
                {
                    "success": True,
                    "total_pages": res["total_pages"],
                    "format": res["format"],
                    "dpi": res["dpi"],
                    "images": images_out,
                },
            )

        # 6. Image to PDF (Pillow — ordered, EXIF-aware, Fit/A4/Letter, Portrait/Landscape)
        if method == "POST" and path == "/img-to-pdf":
            body = _parse_json_body(event)
            keys = body.get("keys") or []
            if not isinstance(keys, list) or not keys:
                raise ValueError("Provide a non-empty list of uploaded S3 image keys")
            if len(keys) > MAX_IMG_TO_PDF:
                raise ValueError(f"Maximum {MAX_IMG_TO_PDF} images allowed")
            validated_keys = [validate_s3_key(k, "uploads/") for k in keys]
            try:
                raw_items = [
                    download_bytes(k, "uploads/", MAX_FILE_BYTES["image"])
                    for k in validated_keys
                ]
                pdf_bytes = images_to_pdf(
                    image_items=raw_items,
                    page_size=body.get("page_size", "fit"),
                    orientation=body.get("orientation", "auto"),
                )
                base_name = os.path.splitext(sanitize_filename(body.get("filename") or "images", "images"))[0]
                out_name = f"{base_name}.pdf"
                out_key = make_output_key(uuid.uuid4().hex, out_name)
                upload_bytes(out_key, pdf_bytes, "application/pdf")
            finally:
                for k in validated_keys:
                    safe_delete(k)

            return _json(
                event,
                200,
                {
                    "success": True,
                    "filename": out_name,
                    "page_count": len(validated_keys),
                    "size_bytes": len(pdf_bytes),
                    "download_url": create_presigned_download(out_key, out_name),
                },
            )

        # 7. PPT Resizer (python-pptx + ZIP CRC verification)
        if method == "POST" and path == "/ppt-resizer":
            body = _parse_json_body(event)
            key = validate_s3_key(body.get("key", ""), expected_prefix="uploads/")
            try:
                raw = download_bytes(key, expected_prefix="uploads/", max_bytes=MAX_FILE_BYTES["pptx"])
                res = resize_pptx_bytes(
                    pptx_bytes=raw,
                    width_inches=_parse_float(body.get("width"), 13.333, "width") or 13.333,
                    height_inches=_parse_float(body.get("height"), 7.5, "height") or 7.5,
                )
                base_name = os.path.splitext(sanitize_filename(body.get("filename") or key, "presentation"))[0]
                out_name = f"{base_name}_resized.pptx"
                out_key = make_output_key(uuid.uuid4().hex, out_name)
                upload_bytes(
                    out_key,
                    res["bytes"],
                    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
                )
            finally:
                safe_delete(key)

            return _json(
                event,
                200,
                {
                    "success": True,
                    "filename": out_name,
                    "download_url": create_presigned_download(out_key, out_name),
                    "original_width_in": res["original_width_in"],
                    "original_height_in": res["original_height_in"],
                    "output_width_in": res["output_width_in"],
                    "output_height_in": res["output_height_in"],
                    "slide_count": res["slide_count"],
                    "size_bytes": res["output_bytes"],
                },
            )

        # 8. Background Remover (check AI availability BEFORE touching S3)
        if method == "POST" and path == "/remove-background":
            if not AI_ENABLED or not AI_FUNCTION_NAME:
                return _ai_unavailable_response(event, "remove-background")
            body = _parse_json_body(event)
            key = validate_s3_key(body.get("key", ""), expected_prefix="uploads/")
            return _dispatch_ai_job(
                event,
                "remove-background",
                {
                    "key": key,
                    "filename": sanitize_filename(body.get("filename") or "image.png", "image.png"),
                    "bg_mode": body.get("bg_mode", "transparent"),
                    "bg_color": body.get("bg_color", "#ffffff"),
                    "model": body.get("model", "u2netp"),
                },
            )

        # 9. AI Photo Enhancer (check AI availability BEFORE touching S3)
        if method == "POST" and path == "/photo-enhancer":
            if not AI_ENABLED or not AI_FUNCTION_NAME:
                return _ai_unavailable_response(event, "photo-enhancer")
            body = _parse_json_body(event)
            key = validate_s3_key(body.get("key", ""), expected_prefix="uploads/")
            upscale = _parse_int(body.get("upscale_factor"), 2, "upscale_factor")
            if upscale not in (2, 4):
                raise ValueError("upscale_factor must be 2 or 4")
            return _dispatch_ai_job(
                event,
                "photo-enhancer",
                {
                    "key": key,
                    "filename": sanitize_filename(body.get("filename") or "photo.png", "photo.png"),
                    "upscale_factor": upscale,
                    "face_restore": bool(body.get("face_restore", False)),
                    "denoise": _parse_float(body.get("denoise"), 0.0, "denoise") or 0.0,
                    "sharpness": _parse_float(body.get("sharpness"), 0.0, "sharpness") or 0.0,
                },
            )

        return _json(event, 404, {"detail": f"Route not found: {method} {path}"})

    except ValueError as exc:
        return _json(event, 400, {"detail": str(exc)})
    except Exception as exc:
        print(json.dumps({"level": "error", "path": path, "error": str(exc), "trace": traceback.format_exc()}))
        return _json(event, 500, {"detail": f"Processing failed: {str(exc)}"})
