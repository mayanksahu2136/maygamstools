import base64
import hashlib
import hmac
import json
import secrets
import time
from typing import Any, Dict, Optional

from core.exceptions import UnauthorizedError

_PBKDF2_ITERATIONS = 210_000


def _b64url_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _b64url_decode(text: str) -> bytes:
    padding = "=" * (-len(text) % 4)
    return base64.urlsafe_b64decode((text + padding).encode("ascii"))


def hash_password(password: str) -> str:
    if not password or len(password) < 8:
        raise ValueError("Password must be at least 8 characters long")
    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, _PBKDF2_ITERATIONS)
    return f"pbkdf2_sha256${_PBKDF2_ITERATIONS}${_b64url_encode(salt)}${_b64url_encode(digest)}"


def verify_password(password: str, stored_hash: str) -> bool:
    try:
        algo, iters_str, salt_b64, digest_b64 = stored_hash.split("$", 3)
        if algo != "pbkdf2_sha256":
            return False
        iters = int(iters_str)
        salt = _b64url_decode(salt_b64)
        expected = _b64url_decode(digest_b64)
        actual = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, iters)
        return hmac.compare_digest(actual, expected)
    except Exception:
        return False


def create_jwt(
    payload: Dict[str, Any],
    secret: str,
    ttl_seconds: int,
    token_type: str = "access",
) -> str:
    if not secret:
        raise RuntimeError("JWT secret is not configured")
    now = int(time.time())
    header = {"alg": "HS256", "typ": "JWT"}
    claims = {
        **payload,
        "type": token_type,
        "iat": now,
        "exp": now + ttl_seconds,
        "jti": secrets.token_hex(12),
    }
    signing_input = (
        f"{_b64url_encode(json.dumps(header, separators=(',', ':')).encode('utf-8'))}."
        f"{_b64url_encode(json.dumps(claims, separators=(',', ':')).encode('utf-8'))}"
    )
    signature = hmac.new(secret.encode("utf-8"), signing_input.encode("ascii"), hashlib.sha256).digest()
    return f"{signing_input}.{_b64url_encode(signature)}"


def decode_jwt(token: str, secret: str, expected_type: str = "access") -> Dict[str, Any]:
    if not secret:
        raise UnauthorizedError("Authentication is not configured")
    try:
        parts = token.split(".")
        if len(parts) != 3:
            raise UnauthorizedError("Malformed token")
        signing_input = f"{parts[0]}.{parts[1]}"
        expected_sig = hmac.new(
            secret.encode("utf-8"), signing_input.encode("ascii"), hashlib.sha256
        ).digest()
        actual_sig = _b64url_decode(parts[2])
        if not hmac.compare_digest(actual_sig, expected_sig):
            raise UnauthorizedError("Invalid token signature")
        header = json.loads(_b64url_decode(parts[0]).decode("utf-8"))
        if header.get("alg") != "HS256":
            raise UnauthorizedError("Unsupported token algorithm")
        claims = json.loads(_b64url_decode(parts[1]).decode("utf-8"))
        if claims.get("type") != expected_type:
            raise UnauthorizedError(f"Expected {expected_type} token")
        if int(claims.get("exp", 0)) <= int(time.time()):
            raise UnauthorizedError("Token has expired")
        return claims
    except UnauthorizedError:
        raise
    except Exception:
        raise UnauthorizedError("Invalid authentication token")


def extract_bearer_token(headers: Dict[str, str]) -> Optional[str]:
    auth = headers.get("authorization") or headers.get("Authorization") or ""
    if auth.lower().startswith("bearer "):
        return auth[7:].strip() or None
    return None
