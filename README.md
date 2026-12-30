# MayGamsTools

**MayGamsTools** is a free web toolkit for PDF, image, and PowerPoint processing, deployed exclusively on the **Cloudflare Free Plan** ($0/month) using **Cloudflare Workers + Static Assets** with same-origin `/api/*` routing.

- **Live URL:** https://maygamstools.maygam.workers.dev/
- **API Health:** https://maygamstools.maygam.workers.dev/api/health
- **Hosting:** Cloudflare Free Plan only (Workers + Static Assets, zero paid subscriptions, zero billing-based services, zero R2 enabled)
- **Source Repository:** https://github.com/mayanksahu2136/maygamstools

---

## Tool Status on Cloudflare Free Plan

| Tool | Route | API Endpoint | Status | How It Runs |
| --- | --- | --- | --- | --- |
| **PDF to Image** | `/tools/pdf-to-image` | `POST /api/pdf-to-img` | **WORKING** | Browser engine using locally bundled Mozilla PDF.js (`pdfjs-dist`) at 150 DPI. Server endpoint returns HTTP `501` because Poppler/`pdftoppm` cannot run in Workers Free (10 ms CPU limit). |
| **Image to PDF** | `/tools/image-to-pdf` | `POST /api/img-to-pdf` | **WORKING** | Worker endpoint embeds raw JPEG bytes directly into valid PDF 1.4 (`/Filter /DCTDecode`, zero re-encoding). PNG/WEBP and large batches (>25 MB total) run in the browser via `pdf-lib`. |
| **Image Resizer** | `/tools/image-resizer` | `POST /api/image-resizer` | **WORKING** | Browser engine using HTML5 Canvas (exact dimensions or iterative target JPEG KB/MB). Server endpoint returns HTTP `501` (pixel resampling exceeds 10 ms Worker CPU). |
| **PPT Resizer** | `/ppt-resizer` | `POST /api/ppt-resizer` | **WORKING** | Original `backend/routers/ppt_resizer.py` was empty. Worker surgically updates `ppt/presentation.xml` `<p:sldSz>` (EMU) with zero media recompression for files ≤ 10 MB; browser `JSZip` handles 10–95 MB. |
| **AI Photo Enhancer** | `/tools/photo-enhancer` | `POST /api/photo-enhancer` | **PARTIALLY WORKING** | Real-ESRGAN & GFPGAN are **NOT supported** on Cloudflare Free Plan (no GPU, 10 ms Worker CPU, no free Workers AI upscaling model; legacy `photo_enhancer.py` was also a Pillow `LANCZOS` placeholder). Standard non-AI 2x/4x Canvas upscaling works and is clearly labeled. |
| **Background Remover** | `/tools/background-remover` | `POST /api/remove-background` | **NOT SUPPORTED ON FREE PLAN** | `rembg`, `onnxruntime`, and `u2net.onnx` (~176 MB) cannot run in Workers Free (10 ms CPU, 128 MB RAM, 64 MiB bundle limit), and no background-removal model exists in the account's free Workers AI catalog. Endpoint validates uploads and returns honest HTTP `501`. |

---

## Architecture

```text
Browser (React 19 + Vite + Tailwind CSS)
   │
   ├── Static Assets (/) — Cloudflare Workers Static Assets (SPA fallback, free & unlimited)
   │      ├── pdfjs-dist (bundled PDF.js worker — no external CDN)
   │      ├── pdf-lib (PNG/WEBP & large Image→PDF)
   │      ├── HTML5 Canvas (Image Resizer & non-AI standard upscale)
   │      └── JSZip (large PPTX resize)
   │
   └── Same-Origin API (/api/*) — Cloudflare Worker (Free Plan: 10 ms CPU / 128 MB RAM / 100k req/day)
          ├── GET  /api/health
          ├── GET  /api/tools
          ├── POST /api/img-to-pdf          (Direct raw JPEG → PDF 1.4)
          ├── POST /api/ppt-resizer         (Surgical ppt/presentation.xml resize, ≤ 10 MB)
          ├── POST /api/pdf-to-img          (Validates + honest HTTP 501)
          ├── POST /api/image-resizer       (Validates + honest HTTP 501)
          ├── POST /api/remove-background   (Validates + honest HTTP 501)
          ├── POST /api/photo-enhancer      (Validates + honest HTTP 501)
          └── GET  /api/download/:filename  (Path-safe check + honest HTTP 404, stateless)
```

- **No R2 bucket** is configured or enabled (enabling R2 requires billing setup in Cloudflare Dashboard).
- **No Cloudflare Containers** are configured (Containers require the paid Workers plan).
- **No Workers AI model calls** are made (verified via live catalog inspection: 0 background-removal or super-resolution models exist in the free `@cf/*` catalog).
- The original Python FastAPI source code under `backend/` is preserved in Git as reference; legacy hosting configs were removed.

---

## Project Structure

```text
maygamstools/
├── wrangler.jsonc              # Cloudflare Worker + Static Assets config
├── package.json                # Root Wrangler/TypeScript scripts & fflate
├── tsconfig.json               # TypeScript config for Worker
├── worker/
│   ├── index.ts                # Same-origin /api/* Worker router & validation
│   ├── jpegToPdf.ts            # Minimal-CPU raw JPEG → PDF 1.4 builder
│   └── pptxResize.ts           # Surgical ZIP ppt/presentation.xml EMU patcher
├── frontend/
│   ├── index.html              # SEO metadata (Cloudflare URL)
│   ├── vite.config.js          # Vite + /api dev proxy to Wrangler (8787)
│   ├── package.json            # React, Vite, pdfjs-dist, pdf-lib, jszip
│   └── src/
│       ├── config.js           # API_URL = "/api"
│       ├── App.jsx             # Router + react-hot-toast <Toaster />
│       ├── utils/
│       │   ├── apiClient.js    # Shared /api/* fetch wrapper
│       │   └── fileProcessors.js
│       └── pages/              # All 6 tools + Home
└── backend/                    # Legacy Python FastAPI source reference
```

---

## Local Development

```bash
# Install root and frontend dependencies
npm install
npm --prefix frontend install

# Generate Cloudflare Worker types & type-check
npm run types
npm run typecheck

# Build frontend
npm run build

# Run full Worker + Static Assets locally on http://127.0.0.1:8787
npm run dev
```

For Vite HMR alongside the local Worker API, run `npm run dev` in one terminal and `npm run dev:frontend` in another (Vite proxies `/api` to `http://127.0.0.1:8787`).

## Deployment (Cloudflare Free Plan)

```bash
npx wrangler login
npm run deploy
```

> **Note:** Free Workers allow 100,000 requests/day, 10 ms CPU time per invocation, 128 MB RAM, and 100 MB max HTTP request body. Static asset requests are free and unlimited.

## Limitations & Why Some Features Require Paid Infrastructure

- **Real-ESRGAN / GFPGAN:** Require PyTorch, BasicSR, FaceXLib, OpenCV, and ideally GPU compute. Cannot execute inside Workers Free (10 ms CPU / 128 MB RAM / no GPU).
- **rembg / ONNX Runtime:** Requires Python native runtime plus a ~176 MB `u2net.onnx` model, exceeding Workers Free CPU, RAM, and bundle limits.
- **Poppler (`pdftoppm`):** Native Linux binary unavailable in Workers runtime; cleanly solved in the browser via bundled Mozilla PDF.js (`pdfjs-dist`).
- **Server-side file persistence:** R2 is not enabled to avoid billing setup; tools process and download files statelessly.
