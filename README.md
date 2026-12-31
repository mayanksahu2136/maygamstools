# MayGamsTools

**MayGamsTools** is a full-stack web toolkit for PDF, image, and PowerPoint processing.

- **Current Live Deployment (untouched until AWS passes all tests):** https://maygamstools.maygam.workers.dev/ (Cloudflare Free Plan)
- **Target AWS Architecture (prepared under `aws-backend/` + `amplify.yml`):** Region `ap-south-1` (Mumbai), strictly designed for the **AWS Free Account Plan** (no EC2, NAT Gateway, ALB/NLB, RDS, paid WAF, or account upgrade).
- **Source Repository:** https://github.com/mayanksahu2136/maygamstools

---

## Tool Capabilities

| Tool | Route | AWS Backend Engine | Cloudflare Fallback |
| --- | --- | --- | --- |
| **Image Resizer** | `/tools/image-resizer` | Lambda (Pillow Lanczos): JPG/PNG/WebP, aspect ratio lock, percentage, custom px, 7 social presets, target KB/MB compression, quality slider, before/after preview & size delta | HTML5 Canvas (all upgraded options supported client-side) |
| **PDF to Image** | `/tools/pdf-to-image` | Lambda (PyMuPDF — zero Poppler binary): PNG/JPG/JPEG, 100–300 DPI, individual S3 presigned downloads | Bundled Mozilla PDF.js (`pdfjs-dist`, no external CDN) |
| **Image to PDF** | `/tools/image-to-pdf` | Lambda (Pillow, EXIF-aware): multi-image reordering, Fit/A4/Letter, Auto/Portrait/Landscape | `pdf-lib` (+ Worker direct JPEG→PDF) |
| **PPT Resizer** | `/ppt-resizer` | Lambda (`python-pptx` + ZIP CRC integrity validation): 16:9, 4:3, A4, custom 0.1–56 in | Worker surgical XML patch (≤10 MB) / JSZip (10–95 MB) |
| **Background Remover** | `/tools/background-remover` | Optional async Lambda Container (ONNX Runtime CPU: `u2netp` / `isnet-general-use`, transparent PNG, white, or custom color) — gated by `EnableAiContainer` | Honest `501` Free Plan notice (never fakes removal) |
| **AI Photo Enhancer** | `/tools/photo-enhancer` | Optional async Lambda Container (Real-ESRGAN x4plus ONNX tiled 2x/4x + optional GFPGAN v1.4 ONNX face restoration + bilateral denoise + unsharp mask) — gated by `EnableAiContainer` | Honest notice + clearly labeled non-AI 2x/4x Canvas upscale |

---

## AWS Architecture (`ap-south-1`, Free-Plan-Safe)

```text
Frontend: AWS Amplify ($0 Basic Plan, amplify.yml -> appRoot: frontend, SPA rewrite /<*> -> /index.html)
    │
    ├── Direct HTTPS PUT/GET via short-lived presigned URLs
    │     └── Amazon S3 (private, BlockPublicAccess ALL, SSE-S3, 1-day lifecycle auto-delete on uploads/, outputs/, jobs/)
    │
    └── HTTP API Gateway (Always Free: 1M calls/mo, 10 MB payload, 30 s timeout)
          └── Core Lambda (Python 3.11 ARM64 ZIP — zero ECR storage cost!)
                ├── GET  /health, /tools
                ├── POST /upload-url         (presigned S3 PUT)
                ├── GET  /jobs/{job_id}      (async AI status from S3)
                ├── POST /image-resizer      (Pillow)
                ├── POST /pdf-to-img         (PyMuPDF)
                ├── POST /img-to-pdf         (Pillow)
                ├── POST /ppt-resizer        (python-pptx + zipfile CRC check)
                ├── POST /remove-background  (async trigger -> AI Lambda)
                └── POST /photo-enhancer     (async trigger -> AI Lambda)
                      │
                      └── [Optional, EnableAiContainer=true] AI Lambda Container (ONNX Runtime CPU, 3008 MB, 512 MB free /tmp, ECR lifecycle=1 image)
```

### Key Cost & Eligibility Notes (2026)

- **No Bedrock image editing used:** `amazon.nova-canvas-v1:0` reached EOL on September 30, 2026. Stability AI Remove Background / Upscale are not natively hosted in `ap-south-1` and cost \$0.03–\$0.60/image.
- **Private ECR trap mitigated:** Private ECR Free Tier is 500 MB/mo (12 months), then \$0.10/GB-mo. Core tools use a ZIP Lambda (\$0 ECR cost). The optional AI container downloads `.onnx` weights from S3 `models/` into the free 512 MB `/tmp` and uses an ECR lifecycle policy keeping only the latest 1 image.
- **CloudWatch Logs:** 7-day retention configured on every log group to stay within Always Free 5 GB/mo.
- **Frontend switching:** `VITE_API_URL` unset → uses Cloudflare same-origin `/api`. Set `VITE_API_URL=https://<api-id>.execute-api.ap-south-1.amazonaws.com` and `VITE_BACKEND_MODE=aws` in Amplify Console.

---

## Deploying to AWS (Free Account Plan)

1. Install **AWS CLI v2**, **AWS SAM CLI**, and (for local container builds) **Docker Desktop**.
2. Authenticate locally (never commit keys): `aws configure` (region `ap-south-1`) or `aws sso login`.
3. Deploy Core backend (zero ECR cost):
   ```bash
   cd aws-backend
   sam build --use-container
   sam deploy --guided
   ```
4. Connect GitHub `main` to **AWS Amplify ($0 Basic plan)** in `ap-south-1`:
   - Monorepo root: `amplify.yml` automatically uses `appRoot: frontend`.
   - Set environment variables: `VITE_API_URL` (from SAM `ApiUrl` output) and `VITE_BACKEND_MODE=aws`.
   - Configure SPA rewrite rule: `/<*>` → `/index.html` (`200 (Rewrite)`).
5. Re-deploy SAM with `AllowedOrigin=https://<your-app>.amplifyapp.com` to lock down CORS.
6. *(Optional — AI Container)* Build & push `aws-backend/ai/Dockerfile` to ECR, upload verified `.onnx` weights with `aws-backend/scripts/fetch_models.py`, and re-deploy SAM with `EnableAiContainer=true AiImageUri=<uri>`.

---

## Local Checks

```bash
# Frontend lint & production build
npm --prefix frontend run lint
npm --prefix frontend run build

# Existing Cloudflare Worker checks
npm run typecheck
npx wrangler deploy --dry-run

# AWS backend unit tests (requires Python 3.11 + Pillow + PyMuPDF + python-pptx)
python -m pytest aws-backend/tests/test_core.py
```
