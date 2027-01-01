import os
import re
from dataclasses import dataclass

_SINGLE_ORIGIN_RE = re.compile(r"^https?://[A-Za-z0-9.-]+(?::[0-9]{1,5})?$")


def validate_allowed_origin(raw_origin: str, env: str) -> str:
    """Validates that ALLOWED_ORIGIN contains exactly one clean HTTP(S) origin.
    Never falls back to localhost implicitly in production.
    """
    value = (raw_origin or "").strip()
    if not value:
        if env in ("development", "dev", "local", "test"):
            return "http://localhost:5173"
        raise RuntimeError(
            "ALLOWED_ORIGIN must be explicitly set to exactly one HTTP(S) origin in production"
        )
    if "," in value or "*" in value or not _SINGLE_ORIGIN_RE.match(value):
        raise ValueError(
            f"Invalid ALLOWED_ORIGIN '{value}': must be exactly one HTTP(S) origin "
            "(no trailing slash, wildcard, path, or comma-separated list)"
        )
    return value


@dataclass(frozen=True)
class Settings:
    env: str
    region: str
    temp_bucket: str
    allowed_origin: str
    allowed_origins: tuple[str, ...]
    presigned_expiry_seconds: int
    ai_enabled: bool
    ai_function_name: str
    sqs_queue_url: str
    auth_enabled: bool
    auth_required: bool
    jwt_secret: str
    access_token_ttl: int
    refresh_token_ttl: int
    storage_backend: str  # "s3" or "local"
    local_storage_dir: str


def get_settings() -> Settings:
    env = os.environ.get("APP_ENV", "production").strip().lower()
    origin = validate_allowed_origin(os.environ.get("ALLOWED_ORIGIN", ""), env)
    auth_enabled = os.environ.get("AUTH_ENABLED", "false").lower() == "true"
    jwt_secret = os.environ.get("JWT_SECRET", "")
    if auth_enabled and len(jwt_secret) < 16:
        raise RuntimeError("JWT_SECRET (min 16 chars) must be set when AUTH_ENABLED=true")

    return Settings(
        env=env,
        region=os.environ.get("AWS_REGION_NAME") or os.environ.get("AWS_REGION") or "ap-south-1",
        temp_bucket=os.environ.get("TEMP_BUCKET", "").strip(),
        allowed_origin=origin,
        allowed_origins=(origin,),
        presigned_expiry_seconds=min(3600, max(60, int(os.environ.get("PRESIGNED_EXPIRY_SECONDS", "900")))),
        ai_enabled=os.environ.get("AI_ENABLED", "false").lower() == "true",
        ai_function_name=os.environ.get("AI_FUNCTION_NAME", "").strip(),
        sqs_queue_url=os.environ.get("SQS_QUEUE_URL", "").strip(),
        auth_enabled=auth_enabled,
        auth_required=os.environ.get("AUTH_REQUIRED", "false").lower() == "true",
        jwt_secret=jwt_secret,
        access_token_ttl=int(os.environ.get("ACCESS_TOKEN_TTL_SECONDS", "900")),
        refresh_token_ttl=int(os.environ.get("REFRESH_TOKEN_TTL_SECONDS", "604800")),
        storage_backend=os.environ.get("STORAGE_BACKEND", "s3").lower(),
        local_storage_dir=os.environ.get("LOCAL_STORAGE_DIR", "backend/local_storage"),
    )
