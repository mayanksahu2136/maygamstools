# MayGamsTools Migration Plan & History

## Milestones Completed

1. **Cloudflare Free Plan Deployment (Preserved Live):**
   - Migrated legacy Hugging Face Spaces / Vercel config into Cloudflare Workers Static Assets + Free edge Worker (`worker/index.ts`).
   - Live production site `https://maygamstools.maygam.workers.dev` remains untouched and functional during the AWS migration.
   - Backup branches preserved: `backup-before-aws` (`a75f03e`), `backup-current` (`e108f18`).

2. **Phase 1 — Audit & AWS Account Verification:**
   - Verified AWS Free Account Plan (`787218877923`, `ap-south-1`): `FREE`/`ACTIVE`, `$100.00 USD` credits expiring `2027-06-30`, zero running stacks, buckets, EC2, NAT, RDS, or ECR repos.
   - Confirmed Lambda concurrency quota `L-B99A9384 = 10`, function storage quota `L-2ACBD22F = 300 GB`.

3. **Phase 2 — Monorepo Restructure:**
   - `frontend/` → `apps/web/`
   - `aws-backend/template.yaml` & `samconfig.toml` → `infrastructure/aws/sam/`
   - `aws-backend/scripts/fetch_models.py` → `infrastructure/aws/scripts/fetch_models.py`
   - `aws-backend/{core,ai,tests}` → `backend/{core,storage,ai,tests,lambda_handler.py,ai_worker.py}`
   - Removed legacy empty `routers/*.py` and `services/*.py` stubs; added `apps/mobile/`, `shared/`, `docs/`, `tests/`.

4. **Phase 3 — Centralized `/api/v1/*` Backend & Shared Contracts:**
   - Unified all 8 tools + `/auth/*` + `/files/*` + `/jobs/{id}` behind one handler (`backend/lambda_handler.py`) and one FastAPI wrapper (`backend/main.py`).
   - Created OpenAPI 3.1 contract, JSON Schema, TypeScript types, shared limits/presets/tools constants, and cross-platform contract verifier (`tests/verify-contracts.mjs`).

5. **Phases 4 & 5 — Genuine ONNX AI Engines:**
   - Background Remover (`backend/ai/background_remover/engine.py`): `u2netp` (~4.7 MB) and `isnet-general-use` (~176 MB) ONNX Runtime with sigmoid logit guard, morphological noise removal, edge feathering, and foreground decontamination.
   - Photo Enhancer (`backend/ai/photo_enhancer/engine.py`): `Real-ESRGAN-x4plus` ONNX overlapping tiled inference (auto-detects fixed vs dynamic input shapes) + optional `GFPGANv1.4` ONNX face restoration + bilateral denoise & unsharp mask.
   - Real inference verification suite (`backend/tests/test_ai_real.py`) runs in GitHub Actions on native `ubuntu-24.04-arm`.

6. **Phase 6 — Auth, Storage Isolation & Async Jobs:**
   - Stdlib PBKDF2-SHA256 + HS256 JWT access/refresh tokens + rate limiter (`backend/auth/`).
   - User-scoped private S3 prefixes + strict anonymous cross-tenant guard (`backend/storage/s3_storage.py`).
   - SQS-first async job service with DLQ (`backend/jobs/service.py`).

7. **Phase 7 — Web App Connected to `/api/v1/*`:**
   - Added `ImageCompressor.jsx` and `ImageConverter.jsx`, updated routes, sitemap, FAQ, `config.js`, and `apiClient.js`.
   - Updated `worker/index.ts` to alias `/api/v1/*` routes so Cloudflare production remains compatible.

8. **Phase 8 — Mobile App Foundation (`apps/mobile/`):**
   - Independently buildable React Native + Expo TypeScript app with image picker, camera, document picker, presigned S3 POST upload progress, polling, native share, and `expo-secure-store` JWT auth.

9. **Phase 9 — Automated Verification (CI & Local):**
   - Local lint, build, typecheck, contract check, `py_compile`, `sam validate --lint`, `aws accessanalyzer validate-policy`, and secret scan.
   - Native `ubuntu-24.04-arm` GitHub Actions builds the Core ZIP Lambda, runs `pytest`, tests Lambda container imports, and benchmarks real ONNX models (`u2netp`, `isnet-general-use`, `Real-ESRGAN-x4plus`, `GFPGANv1.4`).

10. **Phase 10–11 — Cost Analysis & Gated Deployment:**
    - Review [`docs/aws-cost-analysis.md`](./aws-cost-analysis.md).
    - Deploy Core stack **only after explicit user approval**.
    - Deploy AI stack **only after separate explicit approval** of ECR/compute costs.
