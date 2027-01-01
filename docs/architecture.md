# MayGamsTools Architecture (v2 Monorepo)

ONE website + ONE Android app + ONE iOS app connected to **ONE centralized backend** (`/api/v1/*`).

## Folder Structure

```text
maygamstools/
├── apps/
│   ├── web/            # React 19 + Vite + Tailwind (Cloudflare Static Assets OR AWS Amplify)
│   └── mobile/         # React Native + Expo TypeScript app (Android & iOS)
├── backend/
│   ├── api/            # Reserved API docs/OpenAPI package
│   ├── auth/           # PBKDF2-SHA256 password hashing, HS256 JWT access/refresh, rate limiter
│   ├── config/         # Typed environment settings loader
│   ├── core/           # Image (Pillow), PDF (PyMuPDF), PPTX (python-pptx) engines + exceptions
│   ├── jobs/           # Async AI job dispatch (SQS preferred / Lambda async fallback) & status
│   ├── routers/        # Reserved package (canonical routing lives in lambda_handler.py)
│   ├── services/       # Reserved package (canonical services live in core/, auth/, jobs/, storage/)
│   ├── storage/        # Private S3 presigned POST/GET adapter + owner isolation
│   ├── ai/
│   │   ├── Dockerfile                   # Unified ARM64 ONNX Runtime worker image
│   │   ├── background_remover/          # U2NetP & ISNet ONNX engine + standalone Dockerfile
│   │   └── photo_enhancer/              # Real-ESRGAN x4plus tiled + GFPGAN v1.4 ONNX engine + Dockerfile
│   ├── tests/
│   │   ├── test_core.py                 # Unit + API integration tests (no AWS creds required)
│   │   └── test_ai_real.py              # Real ONNX inference verification & benchmark suite
│   ├── lambda_handler.py                # Shared AWS Lambda HTTP API handler (/api/v1/* + legacy aliases)
│   ├── ai_worker.py                     # Async SQS / Lambda worker (lazy engine imports)
│   ├── main.py                          # FastAPI wrapper forwarding directly to lambda_handler
│   └── requirements*.txt                # Split core/api/AI dependency pins
├── shared/
│   ├── api-contracts/openapi-v1.json    # OpenAPI 3.1 contract
│   ├── constants/{limits,presets,tools}.json
│   ├── schemas/api.schema.json
│   └── types/index.ts
├── infrastructure/aws/
│   ├── sam/
│   │   ├── template.yaml                # Core Free-Plan-safe stack (ZIP Lambda, ZERO ECR)
│   │   ├── ai-template.yaml             # SEPARATE optional AI stack (SQS + DLQ + ECR + ONNX Lambda)
│   │   └── samconfig.toml
│   ├── policies/{core-lambda-policy,s3-bucket-policy}.json
│   └── scripts/fetch_models.py          # Downloads verified open-source ONNX weights to local/S3
├── worker/                              # Existing Cloudflare Free Plan edge worker (preserved untouched in prod)
├── docs/                                # Architecture, API, mobile, migration, and AWS cost docs
└── tests/verify-contracts.mjs           # Cross-repo contract parity validator (OpenAPI/Lambda/Web/Mobile)
```

## Request Flow

```mermaid
flowchart LR
  Web["apps/web (React/Vite)"] -->|"HTTPS /api/v1/*"| APIGW["API Gateway HTTP API"]
  Mobile["apps/mobile (Expo iOS/Android)"] -->|"HTTPS /api/v1/*"| APIGW
  APIGW --> CoreLambda["CoreProcessorFunction (ARM64 ZIP, Py 3.11)"]
  CoreLambda -->|"Presigned POST (size-enforced)"| S3["Private S3 Temp Bucket (1-day expiry)"]
  Web -->|"Direct Upload / Download"| S3
  Mobile -->|"Direct Upload / Download"| S3
  CoreLambda -->|"Optional AI Job (when approved)"| SQS["SQS Queue + DLQ (separate stack)"]
  SQS --> AIWorker["AiWorkerFunction (ARM64 ONNX Container)"]
  AIWorker -->|"Load models/ & write outputs/"| S3
```

## Platform Coexistence

- **Cloudflare Free Plan (current live production):** `https://maygamstools.maygam.workers.dev` serves `apps/web/dist` via Workers Static Assets and aliases `/api/v1/*` to existing Worker handlers in `worker/index.ts`. Do not alter DNS or production until AWS is explicitly approved and verified.
- **AWS Core Stack (`infrastructure/aws/sam/template.yaml`):** Serves all 6 synchronous tools (`resize`, `compress`, `convert`, `images-to-pdf`, `pdf-to-images`, `resize-pptx`), `/auth/*`, `/files/*`, and `/jobs/{id}` from a single Python 3.11 ARM64 ZIP Lambda (`EnableAiContainer=false` by default). AI endpoints return honest `501 AI_CONTAINER_DISABLED` until the separate AI stack is approved and deployed.
- **AWS AI Stack (`infrastructure/aws/sam/ai-template.yaml`):** Strictly separated stack with SQS + DLQ + private ECR (1-image lifecycle policy) + ARM64 ONNX Runtime container Lambda (`u2netp`, `isnet-general-use`, `Real-ESRGAN-x4plus`, `GFPGANv1.4`). Model weights live in private S3 `models/` rather than inside the container image to keep ECR small.
