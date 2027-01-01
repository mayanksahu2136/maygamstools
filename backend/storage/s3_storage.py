import json
import os
import re
import uuid
from datetime import datetime, timezone
from typing import Any, Dict, Optional

import boto3
from botocore.exceptions import ClientError

ALLOWED_EXTENSIONS = {
    "image": {".jpg", ".jpeg", ".png", ".webp"},
    "pdf": {".pdf"},
    "pptx": {".pptx"},
}

CONTENT_TYPE_MAP = {
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".webp": "image/webp",
    ".pdf": "application/pdf",
    ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
}

MAX_FILE_BYTES = {
    "image": 20 * 1024 * 1024,
    "pdf": 50 * 1024 * 1024,
    "pptx": 95 * 1024 * 1024,
}

_SAFE_KEY_RE = re.compile(r"^(uploads|outputs|jobs|users)/[A-Za-z0-9._/\-]+$")
_SAFE_NAME_RE = re.compile(r"[^A-Za-z0-9._-]+")
_SAFE_OWNER_RE = re.compile(r"^[A-Za-z0-9_\-]{3,64}$")


def get_s3_client():
    region = os.environ.get("AWS_REGION_NAME") or os.environ.get("AWS_REGION") or "ap-south-1"
    return boto3.client("s3", region_name=region)


def get_bucket() -> str:
    bucket = os.environ.get("TEMP_BUCKET", "").strip()
    if not bucket:
        raise RuntimeError("TEMP_BUCKET environment variable is not configured")
    return bucket


def get_expiry() -> int:
    try:
        return min(3600, max(60, int(os.environ.get("PRESIGNED_EXPIRY_SECONDS", "900"))))
    except ValueError:
        return 900


def sanitize_filename(filename: str, fallback: str = "file") -> str:
    base = os.path.basename((filename or fallback).replace("\\", "/"))
    cleaned = _SAFE_NAME_RE.sub("_", base).strip("._")
    return cleaned[:120] or fallback


def normalize_owner(owner_id: Optional[str]) -> str:
    if not owner_id:
        return "anon"
    cleaned = owner_id.strip()
    return cleaned if _SAFE_OWNER_RE.match(cleaned) else "anon"


def validate_s3_key(key: str, expected_prefix: Optional[str] = None) -> str:
    if not key or ".." in key or not _SAFE_KEY_RE.match(key):
        raise ValueError("Invalid S3 object key")
    if expected_prefix and not key.startswith(expected_prefix):
        raise ValueError(f"S3 key must start with {expected_prefix}")
    return key


def assert_key_owner(key: str, owner_id: Optional[str]) -> None:
    """Enforces user-isolated S3 keys:
    - Anonymous keys have 3 segments: uploads/<uuid>/<file> or outputs/<job_id>/<file>.
    - User-owned keys have 4 segments: uploads/<owner_id>/<uuid>/<file> or outputs/<owner_id>/<job_id>/<file>.
    """
    parts = key.split("/")
    is_user_scoped = len(parts) >= 4
    if owner_id:
        if not is_user_scoped or parts[1] != owner_id:
            raise PermissionError("You do not have access to this file")
    elif is_user_scoped:
        raise PermissionError("Authentication required to access this file")


def make_upload_key(filename: str, owner_id: Optional[str] = None) -> str:
    safe_name = sanitize_filename(filename, "upload.bin")
    owner = normalize_owner(owner_id)
    if owner == "anon":
        return f"uploads/{uuid.uuid4().hex}/{safe_name}"
    return f"uploads/{owner}/{uuid.uuid4().hex}/{safe_name}"


def make_output_key(job_id: str, filename: str, owner_id: Optional[str] = None) -> str:
    safe_name = sanitize_filename(filename, "output.bin")
    owner = normalize_owner(owner_id)
    if owner == "anon":
        return f"outputs/{job_id}/{safe_name}"
    return f"outputs/{owner}/{job_id}/{safe_name}"


def make_job_key(job_id: str) -> str:
    if not re.match(r"^[a-f0-9]{16,64}$", job_id):
        raise ValueError("Invalid job_id format")
    return f"jobs/{job_id}.json"


def create_presigned_upload(
    filename: str,
    category: str,
    content_type: Optional[str] = None,
    file_size: Optional[int] = None,
    owner_id: Optional[str] = None,
) -> Dict[str, Any]:
    if category not in ALLOWED_EXTENSIONS:
        raise ValueError("Invalid upload category")

    safe_name = sanitize_filename(filename, "file")
    ext = os.path.splitext(safe_name)[1].lower()
    if ext not in ALLOWED_EXTENSIONS[category]:
        allowed = ", ".join(sorted(ALLOWED_EXTENSIONS[category]))
        raise ValueError(f"Unsupported file extension '{ext}'. Allowed: {allowed}")

    max_bytes = MAX_FILE_BYTES[category]
    if file_size is None:
        raise ValueError("file_size is required to enforce upload size limits")
    if not isinstance(file_size, (int, float)) or file_size <= 0:
        raise ValueError("File size must be a positive number")
    if file_size > max_bytes:
        raise ValueError(f"File exceeds {max_bytes // (1024 * 1024)} MB limit")

    resolved_type = CONTENT_TYPE_MAP.get(ext, content_type or "application/octet-stream")
    key = make_upload_key(safe_name, owner_id=owner_id)
    s3 = get_s3_client()
    expiry = get_expiry()

    post_data = s3.generate_presigned_post(
        Bucket=get_bucket(),
        Key=key,
        Fields={"Content-Type": resolved_type},
        Conditions=[
            {"Content-Type": resolved_type},
            ["content-length-range", 1, max_bytes],
        ],
        ExpiresIn=expiry,
    )
    return {
        "key": key,
        "method": "POST",
        "upload_url": post_data["url"],
        "fields": post_data["fields"],
        "content_type": resolved_type,
        "expires_in": expiry,
        "max_bytes": max_bytes,
    }


def create_presigned_download(key: str, download_filename: Optional[str] = None) -> str:
    validate_s3_key(key, expected_prefix="outputs/")
    params: Dict[str, Any] = {
        "Bucket": get_bucket(),
        "Key": key,
    }
    if download_filename:
        safe = sanitize_filename(download_filename, "download")
        params["ResponseContentDisposition"] = f'attachment; filename="{safe}"'
    return get_s3_client().generate_presigned_url(
        "get_object",
        Params=params,
        ExpiresIn=get_expiry(),
    )


def download_bytes(key: str, expected_prefix: str = "uploads/", max_bytes: Optional[int] = None) -> bytes:
    validate_s3_key(key, expected_prefix=expected_prefix)
    s3 = get_s3_client()
    bucket = get_bucket()
    head = s3.head_object(Bucket=bucket, Key=key)
    size = int(head.get("ContentLength", 0))
    if max_bytes is not None and size > max_bytes:
        raise ValueError(f"Uploaded file ({size} bytes) exceeds limit ({max_bytes} bytes)")
    obj = s3.get_object(Bucket=bucket, Key=key)
    return obj["Body"].read()


def upload_bytes(key: str, data: bytes, content_type: str) -> None:
    validate_s3_key(key)
    get_s3_client().put_object(
        Bucket=get_bucket(),
        Key=key,
        Body=data,
        ContentType=content_type,
    )


def safe_delete(key: str) -> None:
    try:
        validate_s3_key(key)
        get_s3_client().delete_object(Bucket=get_bucket(), Key=key)
    except Exception:
        pass


def write_json(key: str, payload: Dict[str, Any]) -> None:
    validate_s3_key(key)
    get_s3_client().put_object(
        Bucket=get_bucket(),
        Key=key,
        Body=json.dumps(payload).encode("utf-8"),
        ContentType="application/json",
    )


def read_json(key: str) -> Optional[Dict[str, Any]]:
    validate_s3_key(key)
    try:
        obj = get_s3_client().get_object(Bucket=get_bucket(), Key=key)
        return json.loads(obj["Body"].read().decode("utf-8"))
    except ClientError as exc:
        code = exc.response.get("Error", {}).get("Code", "")
        if code in ("NoSuchKey", "404"):
            return None
        raise


def write_job_status(job_id: str, payload: Dict[str, Any]) -> None:
    record = {
        "job_id": job_id,
        "updated_at": datetime.now(timezone.utc).isoformat(),
        **payload,
    }
    write_json(make_job_key(job_id), record)


def read_job_status(job_id: str) -> Optional[Dict[str, Any]]:
    return read_json(make_job_key(job_id))


class S3StorageAdapter:
    """Thin object wrapper used by AuthService and JobService."""

    def read_json(self, key: str) -> Optional[Dict[str, Any]]:
        return read_json(key)

    def write_json(self, key: str, payload: Dict[str, Any]) -> None:
        write_json(key, payload)
