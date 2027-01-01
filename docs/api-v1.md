# MayGamsTools Shared REST API (`/api/v1`)

All clients (`apps/web` and `apps/mobile`) call the exact same endpoints defined in [`shared/api-contracts/openapi-v1.json`](../shared/api-contracts/openapi-v1.json).

## Discovery & Health

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/api/v1/health` (also `/health`) | Returns version, `auth_enabled`, `ai_container_enabled`, presets, limits, and tool catalog |
| `GET` | `/api/v1/tools` | Same metadata catalog for client discovery |

## Authentication (Optional, `AUTH_ENABLED=true`)

Passwords use stdlib PBKDF2-HMAC-SHA256 (`210,000` iterations). Tokens are HS256 JWTs (`access` 15 min, `refresh` 7 days). Mobile stores tokens in hardware-backed `expo-secure-store`.

| Method | Path | Body | Response |
|--------|------|------|----------|
| `POST` | `/api/v1/auth/register` | `{ email, password }` | `201` `{ access_token, refresh_token, token_type, expires_in, user }` |
| `POST` | `/api/v1/auth/login` | `{ email, password }` | `200` `{ access_token, refresh_token, token_type, expires_in, user }` |
| `POST` | `/api/v1/auth/refresh` | `{ refresh_token }` | `200` rotated tokens |
| `GET` | `/api/v1/auth/me` | Bearer token | `200` `{ user }` |

## File Transfer (Private S3 Presigned POST/GET)

Files never pass through API Gateway payloads (avoiding the 10 MB API Gateway limit).

| Method | Path | Body / Query | Notes |
|--------|------|--------------|-------|
| `POST` | `/api/v1/files/upload-url` | `{ filename, category, file_size, content_type? }` | Issues presigned `POST` with `["content-length-range", 1, max_bytes]`. Scoped to `uploads/<owner_id>/<uuid>/<file>` (or `uploads/<uuid>/<file>` for anon). |
| `GET` | `/api/v1/files/download?key=outputs/...&filename=...` | Bearer token if user-owned | Enforces `assert_key_owner`; returns 15-min presigned `GET` URL. |

## Core Synchronous Tools

| Method | Path | Request Body |
|--------|------|--------------|
| `POST` | `/api/v1/images/resize` | `{ key, filename, resize_method, width?, height?, percentage?, preset?, maintain_aspect_ratio?, target_size?, unit?, output_format?, quality?, compress? }` |
| `POST` | `/api/v1/images/compress` | `{ key, filename, output_format, quality, target_size?, unit? }` |
| `POST` | `/api/v1/images/convert` | `{ key, filename, output_format, quality }` |
| `POST` | `/api/v1/documents/images-to-pdf` | `{ keys[], filename?, page_size?, orientation? }` |
| `POST` | `/api/v1/documents/pdf-to-images` | `{ key, filename?, format?, dpi? }` |
| `POST` | `/api/v1/documents/resize-pptx` | `{ key, filename?, width, height }` |

## Async AI Tools & Job Polling

When `EnableAiContainer=false`, both AI routes immediately return `501 AI_CONTAINER_DISABLED` without touching S3 or returning fake images.

| Method | Path | Request Body | Response |
|--------|------|--------------|----------|
| `POST` | `/api/v1/ai/remove-background` | `{ key, filename?, model: "u2netp" \| "isnet-general-use", bg_mode: "transparent" \| "white" \| "custom", bg_color?, refine_edges? }` | `202` `{ job_id, status: "queued", transport, poll_url }` |
| `POST` | `/api/v1/ai/enhance-photo` | `{ key, filename?, upscale_factor: 2 \| 4, face_restore?, denoise?, sharpness? }` | `202` `{ job_id, status: "queued", transport, poll_url }` |
| `GET` | `/api/v1/jobs/{job_id}` | — | `{ job_id, status, progress, message, filename?, download_url?, inference_ms?, ... }` |

## Security & Limits

- API Gateway HTTP API throttling: `10 req/s` steady, `20` burst + per-IP sliding-window limiter (`60 req/min`).
- Strict `s3_storage.assert_key_owner`: authenticated users only access their own `owner_id` prefix; anonymous callers cannot access 4-segment user-scoped keys.
- Temporary inputs are deleted in `finally` blocks and expired after 1 day via S3 lifecycle policies.
- Legacy unprefixed aliases (`/upload-url`, `/image-resizer`, `/img-to-pdf`, `/pdf-to-img`, `/ppt-resizer`, `/remove-background`, `/photo-enhancer`) map internally to `/api/v1/*` for backwards compatibility.
