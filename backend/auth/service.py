import hashlib
import re
import uuid
from datetime import datetime, timezone
from typing import Any, Dict, Optional

from auth.security import create_jwt, decode_jwt, hash_password, verify_password
from config.settings import Settings
from core.exceptions import ConflictError, UnauthorizedError, ValidationError

_EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


def _normalize_email(email: str) -> str:
    clean = (email or "").strip().lower()
    if not _EMAIL_RE.match(clean):
        raise ValidationError("Valid email address is required")
    return clean


def _user_storage_key(email: str) -> str:
    digest = hashlib.sha256(email.encode("utf-8")).hexdigest()
    return f"users/{digest}.json"


class AuthService:
    """Web & mobile-compatible JWT auth service backed by the pluggable storage store."""

    def __init__(self, settings: Settings, storage):
        self.settings = settings
        self.storage = storage

    def _issue_tokens(self, user: Dict[str, Any]) -> Dict[str, Any]:
        subject = {"sub": user["user_id"], "email": user["email"]}
        access = create_jwt(subject, self.settings.jwt_secret, self.settings.access_token_ttl, "access")
        refresh = create_jwt(subject, self.settings.jwt_secret, self.settings.refresh_token_ttl, "refresh")
        return {
            "access_token": access,
            "refresh_token": refresh,
            "token_type": "bearer",
            "expires_in": self.settings.access_token_ttl,
            "user": {"user_id": user["user_id"], "email": user["email"]},
        }

    def register(self, email: str, password: str) -> Dict[str, Any]:
        if not self.settings.auth_enabled:
            raise ValidationError("Authentication is disabled on this deployment")
        norm_email = _normalize_email(email)
        key = _user_storage_key(norm_email)
        if self.storage.read_json(key) is not None:
            raise ConflictError("An account with this email already exists")
        user = {
            "user_id": uuid.uuid4().hex,
            "email": norm_email,
            "password_hash": hash_password(password),
            "created_at": datetime.now(timezone.utc).isoformat(),
        }
        self.storage.write_json(key, user)
        return self._issue_tokens(user)

    def login(self, email: str, password: str) -> Dict[str, Any]:
        if not self.settings.auth_enabled:
            raise ValidationError("Authentication is disabled on this deployment")
        norm_email = _normalize_email(email)
        user = self.storage.read_json(_user_storage_key(norm_email))
        if not user or not verify_password(password or "", user.get("password_hash", "")):
            raise UnauthorizedError("Invalid email or password")
        return self._issue_tokens(user)

    def refresh(self, refresh_token: str) -> Dict[str, Any]:
        if not self.settings.auth_enabled:
            raise ValidationError("Authentication is disabled on this deployment")
        claims = decode_jwt(refresh_token or "", self.settings.jwt_secret, expected_type="refresh")
        user = self.storage.read_json(_user_storage_key(claims["email"]))
        if not user or user.get("user_id") != claims.get("sub"):
            raise UnauthorizedError("Account no longer exists")
        return self._issue_tokens(user)

    def authenticate_optional(self, token: Optional[str]) -> Optional[Dict[str, Any]]:
        if not token:
            if self.settings.auth_required and self.settings.auth_enabled:
                raise UnauthorizedError("Authentication token is required")
            return None
        if not self.settings.auth_enabled:
            return None
        claims = decode_jwt(token, self.settings.jwt_secret, expected_type="access")
        return {"user_id": claims["sub"], "email": claims["email"]}
