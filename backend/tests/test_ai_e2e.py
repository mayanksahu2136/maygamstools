"""End-to-end API + AI worker test suite using real ONNX inference and mocked S3/SQS.

Covers:
1. Background removal: upload -> /api/v1/ai/remove-background (202) -> SQS worker (real u2netp)
   -> /api/v1/jobs/{id} (completed + download URL) -> download PNG integrity -> temp cleanup.
2. Photo enhancement: upload -> /api/v1/ai/enhance-photo (202, face_restore=true)
   -> SQS worker (real realesr-general-x4v3 + GFPGANv1.4) -> /api/v1/jobs/{id} -> PNG integrity.
3. Invalid/corrupted image bytes -> failed job with VALIDATION_ERROR + temp cleanup.
4. Oversized image exceeding CPU limit -> failed job with VALIDATION_ERROR + temp cleanup.
5. Missing ONNX model -> failed job with MODEL_NOT_FOUND + temp cleanup.
6. Simulated TimeoutError & MemoryError -> failed jobs with WORKER_TIMEOUT / OUT_OF_MEMORY.
7. Job 404 (not found) & 403 (cross-user isolation).
"""
import io
import json
import os
import sys
import traceback
import urllib.request
from typing import Any, Dict

from PIL import Image

os.environ.setdefault("TEMP_BUCKET", "test-maygamstools-bucket")
os.environ.setdefault("ALLOWED_ORIGIN", "http://localhost:5173")
os.environ.setdefault("AI_ENABLED", "true")
os.environ.setdefault("SQS_QUEUE_URL", "https://sqs.ap-south-1.amazonaws.com/000000000000/mock-ai-queue")
os.environ.setdefault("AUTH_ENABLED", "false")

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

import ai_worker
import lambda_handler as api
from storage import s3_storage


class _FakeBody:
    def __init__(self, data: bytes):
        self._data = data

    def read(self) -> bytes:
        return self._data


class _FakeS3:
    def __init__(self, models_dir: str):
        self.objects: Dict[str, bytes] = {}
        self.models_dir = models_dir

    def put_object(self, Bucket: str, Key: str, Body: bytes, ContentType: str = "application/octet-stream"):
        self.objects[Key] = bytes(Body)

    def get_object(self, Bucket: str, Key: str):
        if Key not in self.objects:
            from botocore.exceptions import ClientError
            raise ClientError({"Error": {"Code": "NoSuchKey", "Message": "Not found"}}, "GetObject")
        return {"Body": _FakeBody(self.objects[Key]), "ContentLength": len(self.objects[Key])}

    def head_object(self, Bucket: str, Key: str):
        if Key not in self.objects:
            from botocore.exceptions import ClientError
            raise ClientError({"Error": {"Code": "404", "Message": "Not found"}}, "HeadObject")
        return {"ContentLength": len(self.objects[Key])}

    def delete_object(self, Bucket: str, Key: str):
        self.objects.pop(Key, None)

    def download_file(self, Bucket: str, Key: str, Filename: str):
        fname = os.path.basename(Key)
        src = os.path.join(self.models_dir, fname)
        if not os.path.isfile(src):
            raise FileNotFoundError(f"Model missing in mock S3: {Key}")
        with open(src, "rb") as s, open(Filename, "wb") as d:
            d.write(s.read())

    def generate_presigned_url(self, ClientMethod: str, Params: Dict[str, Any], ExpiresIn: int = 900):
        return f"https://mock-s3.local/{Params['Bucket']}/{Params['Key']}?expires={ExpiresIn}"


class _FakeSQS:
    def __init__(self):
        self.messages = []

    def send_message(self, QueueUrl: str, MessageBody: str):
        self.messages.append({"body": MessageBody})
        return {"MessageId": f"msg-{len(self.messages)}"}


def _http(method: str, path: str, body=None):
    return {
        "requestContext": {"http": {"method": method, "path": path, "sourceIp": "10.0.0.1"}},
        "headers": {"origin": "http://localhost:5173"},
        "body": json.dumps(body) if body is not None else None,
    }


def _fetch_portrait() -> bytes:
    url = "https://raw.githubusercontent.com/TencentARC/GFPGAN/master/inputs/whole_imgs/Blake_Lively.jpg"
    req = urllib.request.Request(url, headers={"User-Agent": "maygamstools-e2e"})
    with urllib.request.urlopen(req, timeout=60) as resp:
        img = Image.open(io.BytesIO(resp.read())).convert("RGB")
    img.thumbnail((256, 256), Image.Resampling.LANCZOS)
    buf = io.BytesIO()
    img.save(buf, format="JPEG", quality=92)
    return buf.getvalue()


def main():
    models_dir = os.environ.get("MODELS_DIR", "./onnx-models")
    fake_s3 = _FakeS3(models_dir)
    fake_sqs = _FakeSQS()

    # Patch S3 + SQS across API handler, storage layer, and AI worker
    s3_storage.get_s3_client = lambda: fake_s3
    ai_worker.s3 = fake_s3
    import jobs.service as jobs_mod
    orig_boto_client = jobs_mod.boto3.client
    jobs_mod.boto3.client = lambda service, **kw: fake_sqs if service == "sqs" else orig_boto_client(service, **kw)

    portrait_bytes = _fetch_portrait()
    results = {}

    # 1. Background removal E2E
    bg_key = "uploads/e2e_bg/portrait.jpg"
    fake_s3.put_object(Bucket=ai_worker.BUCKET, Key=bg_key, Body=portrait_bytes, ContentType="image/jpeg")
    q_resp = api.lambda_handler(_http("POST", "/api/v1/ai/remove-background", {"key": bg_key, "filename": "portrait.jpg", "model": "u2netp"}), None)
    assert q_resp["statusCode"] == 202, q_resp
    bg_job = json.loads(q_resp["body"])["job_id"]
    w_resp = ai_worker.lambda_handler({"Records": [fake_sqs.messages.pop(0)]}, None)
    assert w_resp["batch_results"][0]["ok"] is True, w_resp
    st = json.loads(api.lambda_handler(_http("GET", f"/api/v1/jobs/{bg_job}"), None)["body"])
    assert st["status"] == "completed" and st["transparent_ratio"] > 0.05
    assert bg_key not in fake_s3.objects, "Temp input should be deleted"
    out_key = st["download_url"].split("test-maygamstools-bucket/", 1)[1].split("?", 1)[0]
    assert Image.open(io.BytesIO(fake_s3.objects[out_key])).mode == "RGBA"
    results["bg_e2e"] = "PASS"

    # 2. Photo enhancement + GFPGAN E2E
    sr_key = "uploads/e2e_sr/portrait.jpg"
    fake_s3.put_object(Bucket=ai_worker.BUCKET, Key=sr_key, Body=portrait_bytes, ContentType="image/jpeg")
    q_resp = api.lambda_handler(
        _http("POST", "/api/v1/ai/enhance-photo", {"key": sr_key, "filename": "portrait.jpg", "upscale_factor": 2, "sr_model": "realesr-general-x4v3", "face_restore": True}),
        None,
    )
    assert q_resp["statusCode"] == 202, q_resp
    sr_job = json.loads(q_resp["body"])["job_id"]
    w_resp = ai_worker.lambda_handler({"Records": [fake_sqs.messages.pop(0)]}, None)
    assert w_resp["batch_results"][0]["ok"] is True, w_resp
    st = json.loads(api.lambda_handler(_http("GET", f"/api/v1/jobs/{sr_job}"), None)["body"])
    assert st["status"] == "completed" and st["faces_restored"] > 0
    assert sr_key not in fake_s3.objects
    sr_out_key = st["download_url"].split("test-maygamstools-bucket/", 1)[1].split("?", 1)[0]
    sr_img = Image.open(io.BytesIO(fake_s3.objects[sr_out_key]))
    orig_img = Image.open(io.BytesIO(portrait_bytes))
    assert sr_img.size == (orig_img.width * 2, orig_img.height * 2)
    results["sr_gfpgan_e2e"] = f"PASS(faces={st['faces_restored']})"

    # 3. Invalid image bytes
    bad_key = "uploads/e2e_bad/corrupt.jpg"
    fake_s3.put_object(Bucket=ai_worker.BUCKET, Key=bad_key, Body=b"not-an-image", ContentType="image/jpeg")
    res = ai_worker.process_single_job({"job_id": "a" * 32, "task": "remove-background", "key": bad_key, "filename": "corrupt.jpg"})
    assert res["ok"] is False and res["error_code"] == "VALIDATION_ERROR"
    assert bad_key not in fake_s3.objects
    results["invalid_image"] = "PASS"

    # 4. Oversized image for x4plus CPU cap (> 262,144 px)
    big_buf = io.BytesIO()
    Image.new("RGB", (600, 600), (120, 120, 120)).save(big_buf, format="JPEG")
    big_key = "uploads/e2e_big/big.jpg"
    fake_s3.put_object(Bucket=ai_worker.BUCKET, Key=big_key, Body=big_buf.getvalue(), ContentType="image/jpeg")
    res = ai_worker.process_single_job({"job_id": "b" * 32, "task": "photo-enhancer", "key": big_key, "filename": "big.jpg", "sr_model": "realesrgan-x4plus", "upscale_factor": 2})
    assert res["ok"] is False and res["error_code"] == "VALIDATION_ERROR"
    assert big_key not in fake_s3.objects
    results["oversized_image"] = "PASS"

    # 5. Missing ONNX model failure
    miss_key = "uploads/e2e_miss/p.jpg"
    fake_s3.put_object(Bucket=ai_worker.BUCKET, Key=miss_key, Body=portrait_bytes, ContentType="image/jpeg")
    orig_dir = fake_s3.models_dir
    fake_s3.models_dir = "/nonexistent-dir-xyz"
    tmp_u2 = "/tmp/u2netp.onnx"
    if os.path.exists(tmp_u2):
        os.remove(tmp_u2)
    res = ai_worker.process_single_job({"job_id": "c" * 32, "task": "remove-background", "key": miss_key, "filename": "p.jpg", "model": "u2netp"})
    fake_s3.models_dir = orig_dir
    assert res["ok"] is False and res["error_code"] == "MODEL_NOT_FOUND"
    assert miss_key not in fake_s3.objects
    results["missing_model"] = "PASS"

    # 6. Simulated TimeoutError & MemoryError reporting via API polling
    orig_loader = ai_worker._load_bg_engine
    for err_cls, expected_code, jid in ((TimeoutError, "WORKER_TIMEOUT", "d" * 32), (MemoryError, "OUT_OF_MEMORY", "e" * 32)):
        k = f"uploads/e2e_err/{jid}.jpg"
        fake_s3.put_object(Bucket=ai_worker.BUCKET, Key=k, Body=portrait_bytes, ContentType="image/jpeg")

        def _boom(*args, _cls=err_cls, **kwargs):
            raise _cls("Simulated failure")

        ai_worker._load_bg_engine = lambda _fn=_boom: ({"u2netp": {"filename": "u2netp.onnx"}}, _fn)
        r = ai_worker.process_single_job({"job_id": jid, "task": "remove-background", "key": k, "filename": "p.jpg"})
        assert r["ok"] is False and r["error_code"] == expected_code
        polled = json.loads(api.lambda_handler(_http("GET", f"/api/v1/jobs/{jid}"), None)["body"])
        assert polled["status"] == "failed" and polled["error_code"] == expected_code
        assert k not in fake_s3.objects
    ai_worker._load_bg_engine = orig_loader
    results["timeout_and_oom"] = "PASS"

    # 7. Job 404, invalid sr_model 400, and cross-user 403 job isolation
    assert api.lambda_handler(_http("GET", f"/api/v1/jobs/{'f' * 32}"), None)["statusCode"] == 404
    assert api.lambda_handler(_http("POST", "/api/v1/ai/enhance-photo", {"key": "uploads/a/b.jpg", "sr_model": "fake-lanczos"}), None)["statusCode"] == 400
    from config.settings import get_settings
    from core.exceptions import ForbiddenError
    from jobs.service import JobService
    owned_jid = "1" * 32
    s3_storage.write_job_status(owned_jid, {"status": "completed", "task": "remove-background", "owner_id": "user_alice"})
    try:
        JobService(get_settings()).get_status(owned_jid, owner_id="user_bob")
        raise AssertionError("Expected ForbiddenError for cross-user job access")
    except ForbiddenError:
        pass
    assert JobService(get_settings()).get_status(owned_jid, owner_id="user_alice")["owner_id"] == "user_alice"
    results["auth_403_404_and_validation"] = "PASS"

    print("E2E AI API RESULTS:", json.dumps(results))
    if os.environ.get("GITHUB_ACTIONS") == "true":
        print(f"::notice title=E2E AI API Report::{json.dumps(results, separators=(',', ':'))}")


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        tb = traceback.format_exc()
        print(tb, file=sys.stderr)
        if os.environ.get("GITHUB_ACTIONS") == "true":
            one_line = f"{type(exc).__name__}: {exc} | {tb[-1200:]}".replace("%", "%25").replace("\r", "").replace("\n", " | ")
            print(f"::error title=E2E AI API Failure::{one_line}")
        sys.exit(1)
