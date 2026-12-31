"""Unit tests for aws-backend/core modules (runs without AWS credentials).
Usage: python -m pytest -v aws-backend/tests/test_core.py
"""
import io
import json
import os
import sys
import zipfile

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "core")))

from PIL import Image
import fitz
from pptx import Presentation

import app as core_app
from image_ops import resize_image_bytes
from pdf_ops import images_to_pdf, pdf_to_images
from ppt_ops import resize_pptx_bytes
from storage import create_presigned_upload, sanitize_filename, validate_s3_key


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


def _http_event(method, path, body=None, origin="http://localhost:5173"):
    return {
        "requestContext": {"http": {"method": method, "path": path}},
        "headers": {"origin": origin},
        "body": json.dumps(body) if body is not None else None,
    }


def test_sanitize_and_validate_s3_key():
    assert sanitize_filename("../../evil/test file.png") == "test_file.png"
    assert validate_s3_key("uploads/abc123/photo.jpg", "uploads/") == "uploads/abc123/photo.jpg"
    for bad in ("uploads/../secret.txt", "models/u2netp.onnx", ""):
        try:
            validate_s3_key(bad, "uploads/")
            raise AssertionError(f"Expected ValueError for {bad}")
        except ValueError:
            pass


def test_presigned_upload_rejects_missing_size_or_bad_ext():
    try:
        create_presigned_upload("photo.png", "image", file_size=None)
        raise AssertionError("Expected ValueError when file_size missing")
    except ValueError as exc:
        assert "file_size" in str(exc)

    try:
        create_presigned_upload("malware.exe", "image", file_size=100)
        raise AssertionError("Expected ValueError for unsupported extension")
    except ValueError:
        pass


def test_image_resizer_dimensions_and_aspect():
    raw = _make_img_bytes("PNG", (400, 200), "RGBA")
    res = resize_image_bytes(
        raw,
        resize_method="dimensions",
        width=200,
        height=200,
        maintain_aspect_ratio=True,
        output_format="webp",
        quality=80,
    )
    assert res["output_width"] == 200
    assert res["output_height"] == 100
    assert res["format"] == "webp"

    res_preset = resize_image_bytes(
        raw, resize_method="preset", preset="instagram_post", output_format="jpeg"
    )
    assert (res_preset["output_width"], res_preset["output_height"]) == (1080, 1080)
    assert res_preset["format"] == "jpeg"

    res_pct = resize_image_bytes(
        raw, resize_method="percentage", percentage=50, output_format="png"
    )
    assert (res_pct["output_width"], res_pct["output_height"]) == (200, 100)


def test_image_resizer_target_size():
    raw = _make_img_bytes("JPEG", (800, 600), "RGB")
    res = resize_image_bytes(
        raw, resize_method="size", target_size=50, unit="KB", output_format="jpeg"
    )
    assert res["output_bytes"] <= 50 * 1024


def test_pdf_to_img_and_img_to_pdf():
    pdf_bytes = _make_pdf_bytes(2)
    out = pdf_to_images(pdf_bytes, output_format="png", dpi=100)
    assert out["total_pages"] == 2
    assert len(out["pages"]) == 2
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
    assert res["output_width_in"] == 13.333
    assert res["output_height_in"] == 7.5
    with zipfile.ZipFile(io.BytesIO(res["bytes"]), "r") as zf:
        assert zf.testzip() is None
    check = Presentation(io.BytesIO(res["bytes"]))
    assert round(check.slide_width.inches, 3) == 13.333
    assert round(check.slide_height.inches, 3) == 7.5


def test_handler_health_cors_and_ai_disabled():
    core_app.AI_ENABLED = False
    core_app.AI_FUNCTION_NAME = ""
    os.environ["ALLOWED_ORIGIN"] = "https://main.example.amplifyapp.com/"

    resp = core_app.lambda_handler(
        _http_event("GET", "/health", origin="https://main.example.amplifyapp.com"), None
    )
    assert resp["statusCode"] == 200
    assert resp["headers"]["Access-Control-Allow-Origin"] == "https://main.example.amplifyapp.com"
    body = json.loads(resp["body"])
    assert body["ai_container_enabled"] is False

    # AI disabled returns 501 BEFORE touching S3
    for ai_path in ("/remove-background", "/photo-enhancer"):
        r = core_app.lambda_handler(_http_event("POST", ai_path, {"key": "uploads/a/b.png"}), None)
        assert r["statusCode"] == 501
        assert json.loads(r["body"])["code"] == "AI_CONTAINER_DISABLED"

    # Malformed numeric inputs return 400 instead of 500
    bad_upload = core_app.lambda_handler(
        _http_event("POST", "/upload-url", {"filename": "a.png", "category": "image", "file_size": "abc"}),
        None,
    )
    assert bad_upload["statusCode"] == 400

    # > 50 images rejected before touching S3
    too_many = core_app.lambda_handler(
        _http_event("POST", "/img-to-pdf", {"keys": [f"uploads/x/{i}.jpg" for i in range(51)]}),
        None,
    )
    assert too_many["statusCode"] == 400

    # Unknown route returns 404
    nf = core_app.lambda_handler(_http_event("GET", "/nonexistent"), None)
    assert nf["statusCode"] == 404
