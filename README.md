# MayGamsTools (v2 Monorepo)

**ONE website (`apps/web`) + ONE mobile app (`apps/mobile`) → ONE centralized backend (`/api/v1/*`).**

- **Live Production Website (untouched until AWS is approved):** https://maygamstools.maygam.workers.dev (Cloudflare Free Plan)
- **Source Repository:** https://github.com/mayanksahu2136/maygamstools
- **Target AWS Region:** `ap-south-1` (Mumbai), strictly designed for the **AWS Free Account Plan** (no EC2, NAT Gateway, ALB, RDS, WAF, or account upgrade).

---

## Repository Structure

```text
maygamstools/
├── apps/
│   ├── web/            # React 19 + Vite + Tailwind (Cloudflare Workers Static Assets / AWS Amplify)
│   └── mobile/         # React Native + Expo TypeScript foundation (Android & iOS)
├── backend/            # Unified /api/v1/* backend (AWS Lambda handler + FastAPI wrapper + ONNX AI engines)
├── shared/             # OpenAPI 3.1 contract, JSON Schema, TypeScript types, limits/presets/tools
├── infrastructure/aws/ # Separate Core (ZIP Lambda) & optional AI (SQS + ONNX container) SAM stacks + IAM policies
├── worker/             # Preserved Cloudflare Free Plan edge worker (aliases /api/v1/* -> /api/*)
├── docs/               # Architecture, API v1, Mobile guide, Migration plan, AWS cost analysis
└── tests/              # Cross-platform contract parity verifier
```

## Shared Tools (`/api/v1/*`)

| Tool | Endpoint | Core Engine | Cloudflare Fallback |
|------|----------|-------------|---------------------|
| Image Resizer | `/api/v1/images/resize` | Lambda (Pillow) | HTML5 Canvas |
| Image Compressor | `/api/v1/images/compress` | Lambda (Pillow) | HTML5 Canvas |
| Image Converter | `/api/v1/images/convert` | Lambda (Pillow) | HTML5 Canvas |
| Image to PDF | `/api/v1/documents/images-to-pdf` | Lambda (Pillow) | `pdf-lib` / Worker JPEG |
| PDF to Images | `/api/v1/documents/pdf-to-images` | Lambda (PyMuPDF) | Bundled Mozilla PDF.js |
| PPT Resizer | `/api/v1/documents/resize-pptx` | Lambda (`python-pptx` + ZIP CRC) | Worker XML patch / JSZip |
| Background Remover | `/api/v1/ai/remove-background` | Optional SQS + ONNX (`u2netp`, `isnet-general-use`) | Honest `501` notice |
| AI Photo Enhancer | `/api/v1/ai/enhance-photo` | Optional SQS + ONNX (`Real-ESRGAN-x4plus` + `GFPGANv1.4`) | Honest `501` + Canvas note |

## Quick Commands

```bash
# Web app
npm run dev:web
npm run lint:web
npm run build:web

# Mobile app (Expo)
cd apps/mobile && npm install && npm run typecheck && npm start

# Existing Cloudflare Worker
npm run types:worker && npm run typecheck:worker && npm run deploy:worker:dry-run

# Shared API contract parity check
npm run test:contracts

# Local FastAPI wrapper (shares exact Lambda handler)
pip install -r backend/requirements-api.txt
uvicorn main:app --app-dir backend --port 8000

# Backend tests
python -m pytest -v backend/tests/test_core.py
```

## Documentation

- [Architecture Overview](docs/architecture.md)
- [Shared REST API v1](docs/api-v1.md)
- [Mobile App Guide](docs/mobile-guide.md)
- [Migration Plan & Milestones](docs/migration-plan.md)
- [AWS Cost Analysis & Free-Plan Safety](docs/aws-cost-analysis.md)
