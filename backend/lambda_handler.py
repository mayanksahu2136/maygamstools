import base64
import json
import os
import traceback
import uuid
from typing import Any, Dict, Optional

from auth.rate_limit import SlidingWindowRateLimiter
from auth.security import extract_bearer_token
from auth.service import AuthService
from config.settings import get_settings
from core.exceptions import AppError, ForbiddenError, NotFoundError, RateLimitError, ValidationError
from core.image_ops import SOCIAL_PRESETS, compress_image_bytes, convert_image_bytes, resize_image_bytes
from core.pdf_ops import MAX_IMG_TO_PDF, images_to_pdf, pdf_to_images
from core.ppt_ops import resize_pptx_bytes
from jobs.service import JobService
from storage.s3_storage import (
    MAX_FILE_BYTES,
    S3StorageAdapter,
    assert_key_owner,
    create_presigned_download,
    create_presigned_upload,
    download_bytes,
    make_output_key,
    safe_delete,
    sanitize_filename,
    upload_bytes,
    validate_s3_key,
)

TOOLS_CATALOG = [
    {"id": "image-resizer", "name": "Image Resizer", "api_path": "/api/v1/images/resize", "async": False},
    {"id": "image-compressor", "name": "Image Compressor", "api_path": "/api/v1/images/compress", "async": False},
    {"id": "image-converter", "name": "Image Converter", "api_path": "/api/v1/images/convert", "async": False},
    {"id": "image-to-pdf", "name": "Image to PDF", "api_path": "/api/v1/documents/images-to-pdf", "async": False},
    {"id": "pdf-to-images", "name": "PDF to Images", "api_path": "/api/v1/documents/pdf-to-images", "async": False},
    {"id": "ppt-resizer", "name": "PPT Resizer", "api_path": "/api/v1/documents/resize-pptx", "async": False},
    {"id": "background-remover", "name": "Background Remover", "api_path": "/api/v1/ai/remove-background", "async": True},
    {"id": "photo-enhancer", "name": "AI Photo Enhancer", "api_path": "/api/v1/ai/enhance-photo", "async": True},
]

_RATE_LIMITER = SlidingWindowRateLimiter(max_requests=60, window_seconds=60)


def _parse_int(value: Any, default: Optional[int], name: str) -> Optional[int]:
    if value is None or value == "":
        return default
    try:
        return int(value)
    except (TypeError, ValueError):
        raise ValidationError(f"{name} must be a valid integer")


def _parse_float(value: Any, default: Optional[float], name: str) -> Optional[float]:
    if value is None or value == "":
        return default
    try:
        return float(value)
    except (TypeError, ValueError):
        raise ValidationError(f"{name} must be a valid number")


def _cors_headers(event: Dict[str, Any], allowed_origins: tuple[str, ...]) -> Dict[str, str]:
    headers = event.get("headers") or {}
    req_origin = (headers.get("origin") or headers.get("Origin") or "").rstrip("/")
    allow_origin = req_origin if req_origin in allowed_origins else allowed_origins[0]
    return {
        "Access-Control-Allow-Origin": allow_origin,
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type, Accept, Authorization",
        "Access-Control-Expose-Headers": "Content-Disposition",
        "Vary": "Origin",
    }


def _json(event: Dict[str, Any], status: int, body: Dict[str, Any], allowed_origins: tuple[str, ...]) -> Dict[str, Any]:
    return {
        "statusCode": status,
        "headers": {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
            **_cors_headers(event, allowed_origins),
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
        raise ValidationError("Request body must be valid JSON")
    if not isinstance(parsed, dict):
        raise ValidationError("Request body must be a JSON object")
    return parsed


def _normalize_route(raw_path: str) -> str:
    """Normalizes /api/v1/* and legacy unprefixed routes to one canonical handler path."""
    path = (raw_path or "/").rstrip("/") or "/"
    if path.startswith("/api/v1"):
        path = path[len("/api/v1"):] or "/"
    aliases = {
        "/upload-url": "/files/upload-url",
        "/image-resizer": "/images/resize",
        "/img-to-pdf": "/documents/images-to-pdf",
        "/pdf-to-img": "/documents/pdf-to-images",
        "/ppt-resizer": "/documents/resize-pptx",
        "/remove-background": "/ai/remove-background",
        "/photo-enhancer": "/ai/enhance-photo",
    }
    return aliases.get(path, path)


def _ai_unavailable(event: Dict[str, Any], task: str, origins: tuple[str, ...]) -> Dict[str, Any]:
    msg = (
        f"AI {task} is not enabled on this deployment because the optional ONNX Runtime "
        "AI worker is disabled (EnableAiContainer=false) to protect AWS Free Plan limits. "
        "No image was modified or faked."
    )
    return _json(event, 501, {"success": False, "detail": msg, "code": "AI_CONTAINER_DISABLED"}, origins)


def lambda_handler(event: Dict[str, Any], context: Any) -> Dict[str, Any]:
    settings = get_settings()
    origins = settings.allowed_origins
    http = event.get("requestContext", {}).get("http", {})
    method = (http.get("method") or event.get("httpMethod") or "GET").upper()
    raw_path = http.get("path") or event.get("rawPath") or "/"
    route = _normalize_route(raw_path)

    if method == "OPTIONS":
        return {"statusCode": 204, "headers": _cors_headers(event, origins), "body": ""}

    # Basic per-IP rate limiting inside container
    client_ip = http.get("sourceIp") or "unknown"
    if not _RATE_LIMITER.allow(client_ip):
        return _json(
            event,
            429,
            {"success": False, "detail": "Rate limit exceeded. Please wait a moment.", "code": "RATE_LIMIT_EXCEEDED"},
            origins,
        )

    headers = event.get("headers") or {}
    auth_service = AuthService(settings, S3StorageAdapter())
    job_service = JobService(settings)

    try:
        # Public discovery endpoints
        if method == "GET" and route in ("/", "/health", "/tools"):
            return _json(
                event,
                200,
                {
                    "status": "ok",
                    "version": "1.0.0",
                    "api_version": "v1",
                    "service": "maygamstools-shared-api",
                    "region": settings.region,
                    "auth_enabled": settings.auth_enabled,
                    "ai_container_enabled": settings.ai_enabled and bool(settings.ai_function_name or settings.sqs_queue_url),
                    "presets": {k: {"width": v[0], "height": v[1]} for k, v in SOCIAL_PRESETS.items()},
                    "limits": {
                        "image_max_mb": 20,
                        "pdf_max_mb": 50,
                        "pptx_max_mb": 95,
                        "pdf_max_pages": 100,
                        "img_to_pdf_max_files": MAX_IMG_TO_PDF,
                    },
                    "tools": TOOLS_CATALOG,
                },
                origins,
            )

        # Auth endpoints
        if method == "POST" and route == "/auth/register":
            body = _parse_json_body(event)
            return _json(event, 201, auth_service.register(body.get("email", ""), body.get("password", "")), origins)

        if method == "POST" and route == "/auth/login":
            body = _parse_json_body(event)
            return _json(event, 200, auth_service.login(body.get("email", ""), body.get("password", "")), origins)

        if method == "POST" and route == "/auth/refresh":
            body = _parse_json_body(event)
            return _json(event, 200, auth_service.refresh(body.get("refresh_token", "")), origins)

        token = extract_bearer_token(headers)
        user = auth_service.authenticate_optional(token)
        owner_id = user["user_id"] if user else None

        if method == "GET" and route == "/auth/me":
            if not user:
                return _json(event, 401, {"success": False, "detail": "Authentication required"}, origins)
            return _json(event, 200, {"user": user}, origins)

        # File upload & download endpoints
        if method == "POST" and route == "/files/upload-url":
            body = _parse_json_body(event)
            res = create_presigned_upload(
                filename=body.get("filename", ""),
                category=body.get("category", "image"),
                content_type=body.get("content_type"),
                file_size=_parse_int(body.get("file_size"), None, "file_size"),
                owner_id=owner_id,
            )
            return _json(event, 200, res, origins)

        if method == "GET" and route == "/files/download":
            qs = event.get("queryStringParameters") or {}
            key = validate_s3_key(qs.get("key", ""), expected_prefix="outputs/")
            assert_key_owner(key, owner_id)
            fname = qs.get("filename") or os.path.basename(key)
            return _json(
                event,
                200,
                {"download_url": create_presigned_download(key, fname), "expires_in": settings.presigned_expiry_seconds},
                origins,
            )

        # Async job polling
        if method == "GET" and route.startswith("/jobs/"):
            job_id = route.split("/jobs/", 1)[1].strip("/")
            return _json(event, 200, job_service.get_status(job_id, owner_id=owner_id), origins)

        # Image Resizer / Compressor / Converter
        if method == "POST" and route in ("/images/resize", "/images/compress", "/images/convert"):
            body = _parse_json_body(event)
            key = validate_s3_key(body.get("key", ""), expected_prefix="uploads/")
            assert_key_owner(key, owner_id)
            try:
                raw = download_bytes(key, expected_prefix="uploads/", max_bytes=MAX_FILE_BYTES["image"])
                if route == "/images/compress":
                    res = compress_image_bytes(
                        data=raw,
                        output_format=body.get("output_format", "jpeg"),
                        quality=_parse_int(body.get("quality"), 70, "quality") or 70,
                        target_size=_parse_float(body.get("target_size"), None, "target_size"),
                        unit=body.get("unit", "KB"),
                    )
                    suffix = "_compressed"
                elif route == "/images/convert":
                    res = convert_image_bytes(
                        data=raw,
                        output_format=body.get("output_format", "png"),
                        quality=_parse_int(body.get("quality"), 92, "quality") or 92,
                    )
                    suffix = "_converted"
                else:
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
                    suffix = "_resized"

                base_name = os.path.splitext(sanitize_filename(body.get("filename") or key, "image"))[0]
                out_name = f"{base_name}{suffix}{res['extension']}"
                out_key = make_output_key(uuid.uuid4().hex, out_name, owner_id=owner_id)
                upload_bytes(out_key, res["bytes"], res["content_type"])
            finally:
                safe_delete(key)

            return _json(
                event,
                200,
                {
                    "success": True,
                    "filename": out_name,
                    "output_key": out_key,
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
                origins,
            )

        # PDF to Images
        if method == "POST" and route == "/documents/pdf-to-images":
            body = _parse_json_body(event)
            key = validate_s3_key(body.get("key", ""), expected_prefix="uploads/")
            assert_key_owner(key, owner_id)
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
                    out_key = make_output_key(job_id, fname, owner_id=owner_id)
                    upload_bytes(out_key, page["bytes"], page["content_type"])
                    images_out.append(
                        {
                            "page": page["page"],
                            "filename": fname,
                            "output_key": out_key,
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
                origins,
            )

        # Images to PDF
        if method == "POST" and route == "/documents/images-to-pdf":
            body = _parse_json_body(event)
            keys = body.get("keys") or []
            if not isinstance(keys, list) or not keys:
                raise ValidationError("Provide a non-empty list of uploaded S3 image keys")
            if len(keys) > MAX_IMG_TO_PDF:
                raise ValidationError(f"Maximum {MAX_IMG_TO_PDF} images allowed")
            validated_keys = [validate_s3_key(k, "uploads/") for k in keys]
            for k in validated_keys:
                assert_key_owner(k, owner_id)
            try:
                raw_items = [download_bytes(k, "uploads/", MAX_FILE_BYTES["image"]) for k in validated_keys]
                pdf_bytes = images_to_pdf(
                    image_items=raw_items,
                    page_size=body.get("page_size", "fit"),
                    orientation=body.get("orientation", "auto"),
                )
                base_name = os.path.splitext(sanitize_filename(body.get("filename") or "images", "images"))[0]
                out_name = f"{base_name}.pdf"
                out_key = make_output_key(uuid.uuid4().hex, out_name, owner_id=owner_id)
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
                    "output_key": out_key,
                    "page_count": len(validated_keys),
                    "size_bytes": len(pdf_bytes),
                    "download_url": create_presigned_download(out_key, out_name),
                },
                origins,
            )

        # PPT Resizer
        if method == "POST" and route == "/documents/resize-pptx":
            body = _parse_json_body(event)
            key = validate_s3_key(body.get("key", ""), expected_prefix="uploads/")
            assert_key_owner(key, owner_id)
            try:
                raw = download_bytes(key, expected_prefix="uploads/", max_bytes=MAX_FILE_BYTES["pptx"])
                res = resize_pptx_bytes(
                    pptx_bytes=raw,
                    width_inches=_parse_float(body.get("width"), 13.333, "width") or 13.333,
                    height_inches=_parse_float(body.get("height"), 7.5, "height") or 7.5,
                )
                base_name = os.path.splitext(sanitize_filename(body.get("filename") or key, "presentation"))[0]
                out_name = f"{base_name}_resized.pptx"
                out_key = make_output_key(uuid.uuid4().hex, out_name, owner_id=owner_id)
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
                    "output_key": out_key,
                    "download_url": create_presigned_download(out_key, out_name),
                    "original_width_in": res["original_width_in"],
                    "original_height_in": res["original_height_in"],
                    "output_width_in": res["output_width_in"],
                    "output_height_in": res["output_height_in"],
                    "slide_count": res["slide_count"],
                    "size_bytes": res["output_bytes"],
                },
                origins,
            )

        # AI Background Remover
        if method == "POST" and route == "/ai/remove-background":
            if not settings.ai_enabled or not (settings.ai_function_name or settings.sqs_queue_url):
                return _ai_unavailable(event, "remove-background", origins)
            body = _parse_json_body(event)
            key = validate_s3_key(body.get("key", ""), expected_prefix="uploads/")
            assert_key_owner(key, owner_id)
            queued = job_service.enqueue(
                "remove-background",
                {
                    "key": key,
                    "filename": sanitize_filename(body.get("filename") or "image.png", "image.png"),
                    "bg_mode": body.get("bg_mode", "transparent"),
                    "bg_color": body.get("bg_color", "#ffffff"),
                    "model": body.get("model", "u2netp"),
                    "refine_edges": bool(body.get("refine_edges", True)),
                },
                owner_id=owner_id,
            )
            return _json(event, 202, queued, origins)

        # AI Photo Enhancer
        if method == "POST" and route == "/ai/enhance-photo":
            if not settings.ai_enabled or not (settings.ai_function_name or settings.sqs_queue_url):
                return _ai_unavailable(event, "photo-enhancer", origins)
            body = _parse_json_body(event)
            key = validate_s3_key(body.get("key", ""), expected_prefix="uploads/")
            assert_key_owner(key, owner_id)
            upscale = _parse_int(body.get("upscale_factor"), 2, "upscale_factor")
            if upscale not in (2, 4):
                raise ValidationError("upscale_factor must be 2 or 4")
            sr_model = body.get("sr_model", "realesr-general-x4v3")
            if sr_model not in ("realesr-general-x4v3", "realesrgan-x4plus"):
                raise ValidationError("sr_model must be 'realesr-general-x4v3' or 'realesrgan-x4plus'")
            queued = job_service.enqueue(
                "photo-enhancer",
                {
                    "key": key,
                    "filename": sanitize_filename(body.get("filename") or "photo.png", "photo.png"),
                    "upscale_factor": upscale,
                    "sr_model": sr_model,
                    "face_restore": bool(body.get("face_restore", False)),
                    "denoise": _parse_float(body.get("denoise"), 0.0, "denoise") or 0.0,
                    "sharpness": _parse_float(body.get("sharpness"), 0.0, "sharpness") or 0.0,
                },
                owner_id=owner_id,
            )
            return _json(event, 202, queued, origins)

        return _json(event, 404, {"success": False, "detail": f"Route not found: {method} {route}"}, origins)

    except AppError as exc:
        return _json(event, exc.status_code, {"success": False, "detail": exc.message, "code": exc.code}, origins)
    except PermissionError as exc:
        return _json(event, 403, {"success": False, "detail": str(exc), "code": "FORBIDDEN"}, origins)
    except ValueError as exc:
        return _json(event, 400, {"success": False, "detail": str(exc), "code": "VALIDATION_ERROR"}, origins)
    except Exception as exc:
        print(json.dumps({"level": "error", "route": route, "error": str(exc), "trace": traceback.format_exc()}))
        return _json(event, 500, {"success": False, "detail": f"Processing failed: {str(exc)}"}, origins)
