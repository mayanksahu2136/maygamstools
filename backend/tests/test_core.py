"""Comprehensive unit & API integration tests for MayGamsTools shared backend (no AWS creds needed)."""
import io
import json
import os
import sys
import zipfile

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from PIL import Image
import fitz
from pptx import Presentation

import lambda_handler as api
from auth.rate_limit import SlidingWindowRateLimiter
from auth.security import create_jwt, decode_jwt, hash_password, verify_password
from auth.service import AuthService
from config.settings import get_settings, validate_allowed_origin
from core.exceptions import UnauthorizedError
from core.image_ops import compress_image_bytes, convert_image_bytes, resize_image_bytes
from core.pdf_ops import images_to_pdf, pdf_to_images
from core.ppt_ops import resize_pptx_bytes
import storage.s3_storage as s3_mod
from storage.s3_storage import (
    MAX_FILE_BYTES,
    assert_key_owner,
    create_presigned_upload,
    download_bytes,
    make_output_key,
    make_upload_key,
    sanitize_filename,
    validate_s3_key,
)


def _make_img_bytes(fmt="PNG", size=(200, 120), mode="RGBA"):
    img = Image.new(mode, size, (90, 140, 220, 180) if mode == "RGBA" else (90, 140, 220))
    buf = io.BytesIO()
    img.save(buf, format=fmt)
    return buf.getvalue()


def _make_pdf_bytes(pages=2):
    doc = fitz.open()
    for i in range(pages):
        p = doc.new_page(width=400, height=600)
        p.insert_text((72, 100), f"Test Page {i + 1}")
    data = doc.tobytes()
    doc.close()
    return data


def _make_pptx_bytes():
    prs = Presentation()
    prs.slides.add_slide(prs.slide_layouts[6])
    buf = io.BytesIO()
    prs.save(buf)
    return buf.getvalue()


def _http_event(method, path, body=None, origin="http://localhost:5173", headers=None):
    hdrs = {"origin": origin}
    if headers:
        hdrs.update(headers)
    return {
        "requestContext": {"http": {"method": method, "path": path, "sourceIp": f"127.0.0.{hash(path) % 200 + 1}"}},
        "headers": hdrs,
        "body": json.dumps(body) if body is not None else None,
    }


class _MemoryStore:
    def __init__(self):
        self.data = {}

    def read_json(self, key):
        return self.data.get(key)

    def write_json(self, key, payload):
        self.data[key] = payload


def test_sanitize_validate_and_owner_isolation():
    assert sanitize_filename("../../evil/test file.png") == "test_file.png"
    key = make_upload_key("photo.png", owner_id="user_abc123")
    assert key.startswith("uploads/user_abc123/")
    assert_key_owner(key, "user_abc123")
    try:
        assert_key_owner(key, "other_user_999")
        raise AssertionError("Expected PermissionError for cross-user access")
    except PermissionError:
        pass
    try:
        assert_key_owner(key, None)
        raise AssertionError("Expected PermissionError for anonymous access to user-owned key")
    except PermissionError:
        pass
    anon_key = make_upload_key("public.png", owner_id=None)
    assert_key_owner(anon_key, None)
    out_key = make_output_key("job123", "res.png", owner_id="user_abc123")
    assert out_key.startswith("outputs/user_abc123/job123/")
    for bad in ("uploads/../secret.txt", "models/u2netp.onnx", ""):
        try:
            validate_s3_key(bad, "uploads/")
            raise AssertionError(f"Expected ValueError for {bad}")
        except ValueError:
            pass


def test_presigned_upload_rejects_missing_size_or_bad_ext():
    for kwargs in (
        {"filename": "photo.png", "category": "image", "file_size": None},
        {"filename": "malware.exe", "category": "image", "file_size": 100},
    ):
        try:
            create_presigned_upload(**kwargs)
            raise AssertionError(f"Expected ValueError for {kwargs}")
        except ValueError:
            pass


def test_image_resize_compress_and_convert():
    raw_png = _make_img_bytes("PNG", (400, 200), "RGBA")
    resized = resize_image_bytes(
        raw_png, resize_method="dimensions", width=200, height=200, maintain_aspect_ratio=True, output_format="webp", quality=80
    )
    assert (resized["output_width"], resized["output_height"]) == (200, 100)
    assert resized["format"] == "webp"

    preset = resize_image_bytes(raw_png, resize_method="preset", preset="instagram_post", output_format="jpeg")
    assert (preset["output_width"], preset["output_height"]) == (1080, 1080)

    raw_jpg = _make_img_bytes("JPEG", (800, 600), "RGB")
    compressed = compress_image_bytes(raw_jpg, output_format="jpeg", quality=60, target_size=40, unit="KB")
    assert compressed["output_bytes"] <= 40 * 1024

    converted = convert_image_bytes(raw_png, output_format="webp", quality=90)
    assert converted["format"] == "webp"
    assert (converted["output_width"], converted["output_height"]) == (400, 200)


def test_pdf_to_img_and_img_to_pdf():
    pdf_bytes = _make_pdf_bytes(2)
    out = pdf_to_images(pdf_bytes, output_format="png", dpi=100)
    assert out["total_pages"] == 2
    assert out["pages"][0]["bytes"].startswith(b"\x89PNG")

    img1 = _make_img_bytes("JPEG", (300, 200), "RGB")
    img2 = _make_img_bytes("PNG", (200, 300), "RGBA")
    merged = images_to_pdf([img1, img2], page_size="a4", orientation="auto")
    check_doc = fitz.open(stream=merged, filetype="pdf")
    assert len(check_doc) == 2
    check_doc.close()


def test_pptx_resizer_integrity():
    raw = _make_pptx_bytes()
    res = resize_pptx_bytes(raw, 13.333, 7.5)
    assert res["slide_count"] == 1
    with zipfile.ZipFile(io.BytesIO(res["bytes"]), "r") as zf:
        assert zf.testzip() is None
    check = Presentation(io.BytesIO(res["bytes"]))
    assert round(check.slide_width.inches, 3) == 13.333
    assert round(check.slide_height.inches, 3) == 7.5


def test_auth_hashing_jwt_and_rate_limiter():
    pw_hash = hash_password("StrongPass123!")
    assert verify_password("StrongPass123!", pw_hash) is True
    assert verify_password("WrongPass!", pw_hash) is False

    secret = "unit-test-secret-key-at-least-32-chars!"
    os.environ["APP_ENV"] = "production"
    os.environ["ALLOWED_ORIGIN"] = "https://main.example.amplifyapp.com"
    os.environ["AUTH_ENABLED"] = "true"
    os.environ["JWT_SECRET"] = secret
    try:
        svc = AuthService(get_settings(), _MemoryStore())
        reg = svc.register("user@example.com", "StrongPass123!")
        assert reg["token_type"] == "bearer"
        user = svc.authenticate_optional(reg["access_token"])
        assert user["email"] == "user@example.com"
        refreshed = svc.refresh(reg["refresh_token"])
        assert refreshed["access_token"] != ""

        try:
            decode_jwt(reg["access_token"] + "tamper", secret, "access")
            raise AssertionError("Tampered JWT should fail")
        except UnauthorizedError:
            pass
    finally:
        os.environ["AUTH_ENABLED"] = "false"
        os.environ.pop("JWT_SECRET", None)

    # AuthEnabled=true without JWT_SECRET must fail closed
    os.environ["AUTH_ENABLED"] = "true"
    try:
        try:
            get_settings()
            raise AssertionError("Expected RuntimeError when JWT_SECRET missing")
        except RuntimeError:
            pass
    finally:
        os.environ["AUTH_ENABLED"] = "false"

    limiter = SlidingWindowRateLimiter(max_requests=2, window_seconds=60)
    assert limiter.allow("ip1") is True
    assert limiter.allow("ip1") is True
    assert limiter.allow("ip1") is False


def test_cors_single_origin_validation():
    for bad in ("", "https://a.com,https://b.com", "*", "https://a.com/", "ftp://a.com", "https://a.com/path"):
        try:
            validate_allowed_origin(bad, "production")
            raise AssertionError(f"Expected error for invalid prod origin: {bad!r}")
        except (ValueError, RuntimeError):
            pass

    assert validate_allowed_origin("", "development") == "http://localhost:5173"
    assert validate_allowed_origin("http://localhost:5173", "development") == "http://localhost:5173"
    assert validate_allowed_origin("https://main.example.amplifyapp.com", "production") == "https://main.example.amplifyapp.com"


def test_presigned_post_and_pptx_boundary_limits():
    captured = {}

    class _MockS3:
        def generate_presigned_post(self, Bucket, Key, Fields, Conditions, ExpiresIn):
            captured.update({"Bucket": Bucket, "Key": Key, "Fields": Fields, "Conditions": Conditions, "ExpiresIn": ExpiresIn})
            return {"url": f"https://{Bucket}.s3.amazonaws.com", "fields": {"key": Key, **Fields}}

        def head_object(self, Bucket, Key):
            return {"ContentLength": captured.get("mock_size", 0)}

        def get_object(self, Bucket, Key):
            class _B:
                def read(self):
                    return b"ok"
            return {"Body": _B()}

    orig_client = s3_mod.get_s3_client
    orig_bucket = os.environ.get("TEMP_BUCKET")
    s3_mod.get_s3_client = lambda: _MockS3()
    os.environ["TEMP_BUCKET"] = "test-bucket"
    try:
        fifty_mb = 50 * 1024 * 1024
        assert MAX_FILE_BYTES["pptx"] == fifty_mb

        # Exact 50 MB boundary must pass
        ok = create_presigned_upload("deck.pptx", "pptx", file_size=fifty_mb)
        assert ok["method"] == "POST"
        assert ok["max_bytes"] == fifty_mb
        assert ["content-length-range", 1, fifty_mb] in captured["Conditions"]
        assert {"Content-Type": ok["content_type"]} in captured["Conditions"]

        # 50 MB + 1 byte must be rejected clearly
        try:
            create_presigned_upload("deck.pptx", "pptx", file_size=fifty_mb + 1)
            raise AssertionError("Expected ValueError for 50 MB + 1 byte PPTX")
        except ValueError as exc:
            assert "50 MB" in str(exc)

        # download_bytes boundary enforcement
        captured["mock_size"] = fifty_mb
        assert download_bytes("uploads/x/deck.pptx", "uploads/", max_bytes=fifty_mb) == b"ok"
        captured["mock_size"] = fifty_mb + 1
        try:
            download_bytes("uploads/x/deck.pptx", "uploads/", max_bytes=fifty_mb)
            raise AssertionError("Expected ValueError for oversized S3 object")
        except ValueError:
            pass
    finally:
        s3_mod.get_s3_client = orig_client
        if orig_bucket is None:
            os.environ.pop("TEMP_BUCKET", None)
        else:
            os.environ["TEMP_BUCKET"] = orig_bucket


def test_api_v1_and_legacy_aliases_and_ai_disabled():
    os.environ["APP_ENV"] = "production"
    os.environ["ALLOWED_ORIGIN"] = "https://main.example.amplifyapp.com"
    os.environ["AI_ENABLED"] = "false"
    os.environ["AI_FUNCTION_NAME"] = ""
    os.environ["SQS_QUEUE_URL"] = ""
    os.environ["AUTH_ENABLED"] = "false"

    for path in ("/api/v1/health", "/health", "/api/v1/tools"):
        resp = api.lambda_handler(_http_event("GET", path, origin="https://main.example.amplifyapp.com"), None)
        assert resp["statusCode"] == 200
        assert resp["headers"]["Access-Control-Allow-Origin"] == "https://main.example.amplifyapp.com"
        body = json.loads(resp["body"])
        assert body["api_version"] == "v1"
        assert body["limits"]["pptx_max_mb"] == 50
        assert len(body["tools"]) == 8
        assert body["ai_container_enabled"] is False

    # Unauthorized origin must NOT be echoed back
    evil = api.lambda_handler(_http_event("GET", "/api/v1/health", origin="https://evil.example.com"), None)
    assert "Access-Control-Allow-Origin" not in evil["headers"]

    for ai_path in (
        "/api/v1/ai/remove-background",
        "/api/v1/ai/enhance-photo",
        "/remove-background",
        "/photo-enhancer",
    ):
        r = api.lambda_handler(_http_event("POST", ai_path, {"key": "uploads/a/b.png"}), None)
        assert r["statusCode"] == 501
        assert json.loads(r["body"])["code"] == "AI_CONTAINER_DISABLED"

    bad_upload = api.lambda_handler(
        _http_event("POST", "/api/v1/files/upload-url", {"filename": "a.png", "category": "image", "file_size": "abc"}),
        None,
    )
    assert bad_upload["statusCode"] == 400

    too_many = api.lambda_handler(
        _http_event("POST", "/api/v1/documents/images-to-pdf", {"keys": [f"uploads/x/{i}.jpg" for i in range(51)]}),
        None,
    )
    assert too_many["statusCode"] == 400
