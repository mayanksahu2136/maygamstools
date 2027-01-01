import { buildPdfFromJpegs, parseJpegHeader } from "./jpegToPdf";
import { resizePptxSurgical } from "./pptxResize";

const MAX_IMAGE_SIZE = 20 * 1024 * 1024; // 20 MB
const MAX_PDF_SIZE = 50 * 1024 * 1024; // 50 MB
const MAX_PPTX_CLIENT_SIZE = 95 * 1024 * 1024; // 95 MB (safe below 100 MB CF Free upload limit)
const MAX_PPTX_EDGE_SIZE = 10 * 1024 * 1024; // 10 MB edge surgical rewrite safety cap
const MAX_IMG_TO_PDF_FILES = 50;
const MAX_PPTX_DIMENSION_INCHES = 56;
const ALLOWED_IMAGE_EXTS = [".jpg", ".jpeg", ".png", ".webp"];

interface ToolCapability {
  id: string;
  name: string;
  route: string;
  api_path: string;
  status: "WORKING" | "PARTIALLY WORKING" | "NOT SUPPORTED ON FREE PLAN";
  execution: "edge_and_browser" | "browser" | "unavailable_on_free_plan";
  notes: string;
}

const TOOL_CAPABILITIES: ToolCapability[] = [
  {
    id: "pdf-to-image",
    name: "PDF to Image",
    route: "/tools/pdf-to-image",
    api_path: "/api/pdf-to-img",
    status: "WORKING",
    execution: "browser",
    notes:
      "Runs genuinely in the browser via bundled Mozilla PDF.js (pdfjs-dist). Server endpoint returns 501 because Poppler/pdftoppm cannot run in Workers Free (10 ms CPU limit).",
  },
  {
    id: "image-to-pdf",
    name: "Image to PDF",
    route: "/tools/image-to-pdf",
    api_path: "/api/img-to-pdf",
    status: "WORKING",
    execution: "edge_and_browser",
    notes:
      "Browser converts JPG/PNG/WEBP via pdf-lib. Worker endpoint embeds raw JPEG bytes directly into valid PDF 1.4 within 10 ms CPU.",
  },
  {
    id: "image-resizer",
    name: "Image Resizer",
    route: "/tools/image-resizer",
    api_path: "/api/image-resizer",
    status: "WORKING",
    execution: "browser",
    notes:
      "Runs genuinely in the browser via HTML5 Canvas (exact dimensions or target KB/MB JPEG compression). Server endpoint returns 501 because image decoding/re-encoding exceeds 10 ms Worker CPU.",
  },
  {
    id: "background-remover",
    name: "Background Remover",
    route: "/tools/background-remover",
    api_path: "/api/remove-background",
    status: "NOT SUPPORTED ON FREE PLAN",
    execution: "unavailable_on_free_plan",
    notes:
      "rembg/ONNX Runtime/PyTorch cannot run on Workers Free (10 ms CPU, 128 MB RAM, 64 MiB bundle). No background-removal model exists in the account's free Workers AI catalog.",
  },
  {
    id: "photo-enhancer",
    name: "AI Photo Enhancer",
    route: "/tools/photo-enhancer",
    api_path: "/api/photo-enhancer",
    status: "PARTIALLY WORKING",
    execution: "browser",
    notes:
      "Real-ESRGAN & GFPGAN require GPU/PyTorch and are NOT supported on Cloudflare Free Plan (and the original Python backend was a Pillow LANCZOS placeholder). Non-AI high-quality browser 2x/4x upscaling is available and clearly labeled.",
  },
  {
    id: "ppt-resizer",
    name: "PPT Resizer",
    route: "/ppt-resizer",
    api_path: "/api/ppt-resizer",
    status: "WORKING",
    execution: "edge_and_browser",
    notes:
      "Original backend/routers/ppt_resizer.py was empty. Implemented surgical ppt/presentation.xml EMU resize in the Worker (up to 10 MB, zero media recompression) and JSZip in the browser (up to 95 MB).",
  },
];

function getCorsHeaders(request: Request): Record<string, string> {
  const origin = request.headers.get("Origin");
  const requestOrigin = new URL(request.url).origin;
  const allowOrigin = origin && origin === requestOrigin ? origin : requestOrigin;

  return {
    "Access-Control-Allow-Origin": allowOrigin,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Accept",
    "Access-Control-Expose-Headers": "Content-Disposition",
    Vary: "Origin",
  };
}

function jsonResponse(
  request: Request,
  body: Record<string, unknown>,
  status = 200
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...getCorsHeaders(request),
    },
  });
}

function binaryResponse(
  request: Request,
  data: Uint8Array<ArrayBuffer>,
  contentType: string,
  filename: string
): Response {
  const safeFilename = filename.replace(/[^\w.\- ]+/g, "_");
  return new Response(data, {
    status: 200,
    headers: {
      "Content-Type": contentType,
      "Content-Disposition": `attachment; filename="${safeFilename}"`,
      "Content-Length": String(data.byteLength),
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...getCorsHeaders(request),
    },
  });
}

function getExtension(filename: string): string {
  const idx = filename.lastIndexOf(".");
  return idx >= 0 ? filename.slice(idx).toLowerCase() : "";
}

function getBaseName(filename: string, fallback: string): string {
  const cleaned = filename.split(/[/\\]/).pop() || fallback;
  const idx = cleaned.lastIndexOf(".");
  const base = idx > 0 ? cleaned.slice(0, idx) : cleaned;
  return base || fallback;
}

function logEvent(level: "info" | "warn" | "error", event: string, meta: Record<string, unknown>) {
  const entry = {
    level,
    event,
    timestamp: new Date().toISOString(),
    ...meta,
  };
  if (level === "error") {
    console.error(JSON.stringify(entry));
  } else {
    console.log(JSON.stringify(entry));
  }
}

async function handleImgToPdf(request: Request): Promise<Response> {
  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return jsonResponse(request, { detail: "Invalid multipart/form-data payload" }, 400);
  }

  const entries = formData.getAll("files");
  const files = entries.filter((item): item is File => item instanceof File);

  if (files.length === 0) {
    return jsonResponse(request, { detail: "No images uploaded" }, 400);
  }

  if (files.length > MAX_IMG_TO_PDF_FILES) {
    return jsonResponse(
      request,
      { detail: `Maximum ${MAX_IMG_TO_PDF_FILES} images allowed` },
      400
    );
  }

  const jpegs = [];
  for (const file of files) {
    if (file.size > MAX_IMAGE_SIZE) {
      return jsonResponse(
        request,
        { detail: `${file.name || "Image"} exceeds 20MB limit` },
        400
      );
    }

    const ext = getExtension(file.name || "");
    if (!ALLOWED_IMAGE_EXTS.includes(ext)) {
      return jsonResponse(
        request,
        { detail: `Unsupported file type: ${file.name || "unknown"}` },
        400
      );
    }

    if (ext === ".png" || ext === ".webp") {
      return jsonResponse(
        request,
        {
          detail:
            "Workers Free (10 ms CPU limit) embeds raw JPEG files directly on the server. Use the browser Image to PDF tool for PNG/WEBP images.",
          code: "EDGE_FORMAT_UNSUPPORTED",
          supported_on_edge: [".jpg", ".jpeg"],
          supported_in_browser: ALLOWED_IMAGE_EXTS,
        },
        415
      );
    }

    const bytes = new Uint8Array(await file.arrayBuffer());
    try {
      jpegs.push(parseJpegHeader(bytes));
    } catch (err) {
      return jsonResponse(
        request,
        { detail: err instanceof Error ? err.message : "Invalid JPEG image" },
        400
      );
    }
  }

  try {
    const pdfBytes = buildPdfFromJpegs(jpegs);
    const baseName = getBaseName(files[0].name || "images.jpg", "images");
    return binaryResponse(request, pdfBytes, "application/pdf", `${baseName}.pdf`);
  } catch (err) {
    logEvent("error", "img_to_pdf_failed", {
      message: err instanceof Error ? err.message : String(err),
      count: files.length,
    });
    return jsonResponse(
      request,
      { detail: `Conversion failed: ${err instanceof Error ? err.message : "Unknown error"}` },
      500
    );
  }
}

async function handlePdfToImg(request: Request): Promise<Response> {
  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return jsonResponse(request, { detail: "Invalid multipart/form-data payload" }, 400);
  }

  const file = formData.get("file");
  const format = String(formData.get("format") || "png").toLowerCase();

  if (!(file instanceof File)) {
    return jsonResponse(request, { detail: "PDF file is required" }, 400);
  }
  if (!["png", "jpg", "jpeg"].includes(format)) {
    return jsonResponse(request, { detail: "Supported formats: png, jpg, jpeg" }, 400);
  }
  if (getExtension(file.name || "") !== ".pdf" && file.type !== "application/pdf") {
    return jsonResponse(request, { detail: "Only PDF files are allowed" }, 400);
  }
  if (file.size > MAX_PDF_SIZE) {
    return jsonResponse(request, { detail: "PDF exceeds 50MB limit" }, 400);
  }

  return jsonResponse(
    request,
    {
      detail:
        "Server-side PDF rasterization is not supported on Cloudflare Workers Free (requires Poppler/pdftoppm and exceeds the 10 ms CPU limit). Use the MaygamsTools browser converter powered by PDF.js.",
      code: "FREE_PLAN_CPU_LIMIT",
      blocked_dependencies: ["poppler-utils", "pdf2image"],
      browser_supported: true,
    },
    501
  );
}

async function handleImageResizer(request: Request): Promise<Response> {
  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return jsonResponse(request, { detail: "Invalid multipart/form-data payload" }, 400);
  }

  const file = formData.get("file");
  const resizeMethod = String(formData.get("resize_method") || "").toLowerCase();

  if (!(file instanceof File)) {
    return jsonResponse(request, { detail: "Image file is required" }, 400);
  }
  if (!ALLOWED_IMAGE_EXTS.includes(getExtension(file.name || ""))) {
    return jsonResponse(request, { detail: "Only JPG, PNG and WEBP files are supported" }, 400);
  }
  if (file.size > MAX_IMAGE_SIZE) {
    return jsonResponse(request, { detail: "Maximum file size is 20MB" }, 400);
  }
  if (resizeMethod === "dimensions") {
    const w = Number(formData.get("width"));
    const h = Number(formData.get("height"));
    if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
      return jsonResponse(request, { detail: "Valid positive width and height are required" }, 400);
    }
  } else if (resizeMethod === "size") {
    const target = Number(formData.get("target_size"));
    if (!Number.isFinite(target) || target <= 0) {
      return jsonResponse(request, { detail: "Valid positive target size is required" }, 400);
    }
  } else {
    return jsonResponse(request, { detail: "Invalid resize method" }, 400);
  }

  return jsonResponse(
    request,
    {
      detail:
        "Server-side image resampling and JPEG compression are not supported on Cloudflare Workers Free (exceeds the 10 ms CPU limit). Use the MaygamsTools browser Image Resizer powered by Canvas.",
      code: "FREE_PLAN_CPU_LIMIT",
      blocked_dependencies: ["Pillow"],
      browser_supported: true,
    },
    501
  );
}

async function handleBackgroundRemover(request: Request): Promise<Response> {
  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return jsonResponse(request, { detail: "Invalid multipart/form-data payload" }, 400);
  }

  const file = formData.get("file");
  if (!(file instanceof File)) {
    return jsonResponse(request, { detail: "Image file is required" }, 400);
  }
  if (!ALLOWED_IMAGE_EXTS.includes(getExtension(file.name || ""))) {
    return jsonResponse(request, { detail: "Only JPG, PNG and WEBP files are supported" }, 400);
  }
  if (file.size > MAX_IMAGE_SIZE) {
    return jsonResponse(request, { detail: "Maximum file size is 20MB" }, 400);
  }

  return jsonResponse(
    request,
    {
      detail:
        "AI Background Removal (rembg / ONNX Runtime) is NOT supported on Cloudflare Free Plan. Workers Free enforces a 10 ms CPU limit, 128 MB RAM, and 64 MiB bundle limit, and no background-removal model is available in the free Workers AI catalog.",
      code: "NOT_SUPPORTED_ON_FREE_PLAN",
      blocked_dependencies: ["rembg", "onnxruntime", "u2net.onnx (~176 MB)"],
      workers_ai_available: false,
      browser_supported: false,
    },
    501
  );
}

async function handlePhotoEnhancer(request: Request): Promise<Response> {
  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return jsonResponse(request, { detail: "Invalid multipart/form-data payload" }, 400);
  }

  const file = formData.get("file");
  const upscaleFactor = Number(formData.get("upscale_factor") || "2");

  if (!(file instanceof File)) {
    return jsonResponse(request, { detail: "Image file is required" }, 400);
  }
  if (!ALLOWED_IMAGE_EXTS.includes(getExtension(file.name || ""))) {
    return jsonResponse(request, { detail: "Only JPG, PNG and WEBP files are supported" }, 400);
  }
  if (file.size > MAX_IMAGE_SIZE) {
    return jsonResponse(request, { detail: "Maximum file size is 20MB" }, 400);
  }
  if (upscaleFactor !== 2 && upscaleFactor !== 4) {
    return jsonResponse(request, { detail: "Upscale factor must be 2 or 4" }, 400);
  }

  return jsonResponse(
    request,
    {
      detail:
        "Real-ESRGAN and GFPGAN AI enhancement are NOT supported on Cloudflare Free Plan (no GPU, 10 ms Worker CPU limit, no free Workers AI upscaling/face-restoration model). Note: the original backend/routers/photo_enhancer.py was also a Pillow LANCZOS placeholder. Non-AI 2x/4x upscaling is available in the browser UI.",
      code: "NOT_SUPPORTED_ON_FREE_PLAN",
      blocked_dependencies: ["torch", "torchvision", "realesrgan", "gfpgan", "basicsr", "facexlib", "opencv"],
      workers_ai_available: false,
      browser_standard_upscale_available: true,
    },
    501
  );
}

async function handlePptResizer(request: Request): Promise<Response> {
  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return jsonResponse(request, { detail: "Invalid multipart/form-data payload" }, 400);
  }

  const file = formData.get("file");
  const width = Number(formData.get("width"));
  const height = Number(formData.get("height"));

  if (!(file instanceof File)) {
    return jsonResponse(request, { detail: "PowerPoint (.pptx) file is required" }, 400);
  }
  if (getExtension(file.name || "") !== ".pptx") {
    return jsonResponse(request, { detail: "Only .pptx PowerPoint files are supported" }, 400);
  }
  if (file.size > MAX_PPTX_CLIENT_SIZE) {
    return jsonResponse(request, { detail: "Maximum file size is 95 MB" }, 400);
  }
  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0 ||
    width > MAX_PPTX_DIMENSION_INCHES ||
    height > MAX_PPTX_DIMENSION_INCHES
  ) {
    return jsonResponse(
      request,
      { detail: `Width and height must be between 0.1 and ${MAX_PPTX_DIMENSION_INCHES} inches` },
      400
    );
  }

  if (file.size > MAX_PPTX_EDGE_SIZE) {
    return jsonResponse(
      request,
      {
        detail:
          "Files larger than 10 MB are processed directly in the browser to stay within Cloudflare Free Worker memory and CPU limits.",
        code: "USE_BROWSER_ENGINE",
        max_edge_bytes: MAX_PPTX_EDGE_SIZE,
      },
      413
    );
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  try {
    const resized = resizePptxSurgical(bytes, width, height);
    const baseName = getBaseName(file.name || "presentation.pptx", "presentation");
    return binaryResponse(
      request,
      resized,
      "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      `${baseName}_resized.pptx`
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Failed to resize PPTX";
    logEvent("warn", "ppt_resizer_failed", { message: msg, size: file.size });
    return jsonResponse(request, { detail: msg }, 400);
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const pathname = url.pathname;

    // Only handle /api and /api/* in Worker logic; fall back to Static Assets otherwise
    if (pathname !== "/api" && !pathname.startsWith("/api/")) {
      return env.ASSETS.fetch(request);
    }

    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: getCorsHeaders(request),
      });
    }

    let route = pathname === "/api" ? "/" : pathname.slice("/api".length);
    if (route.startsWith("/v1")) {
      route = route.slice(3) || "/";
    }
    const v1Aliases: Record<string, string> = {
      "/images/resize": "/image-resizer",
      "/images/compress": "/image-resizer",
      "/images/convert": "/image-resizer",
      "/documents/images-to-pdf": "/img-to-pdf",
      "/documents/pdf-to-images": "/pdf-to-img",
      "/documents/resize-pptx": "/ppt-resizer",
      "/ai/remove-background": "/remove-background",
      "/ai/enhance-photo": "/photo-enhancer",
      "/files/upload-url": "/upload-url",
    };
    route = v1Aliases[route] || route;
    const startMs = Date.now();
    let response: Response;

    try {
      if (request.method === "GET" && (route === "/" || route === "/health")) {
        response = jsonResponse(request, {
          status: "ok",
          service: "maygamstools-api",
          platform: "cloudflare-workers-free",
          limits: {
            cpu_ms_per_invocation: 10,
            memory_mb: 128,
            max_upload_mb: 95,
            r2_enabled: false,
            workers_ai_image_editing_models: false,
          },
          tools: TOOL_CAPABILITIES,
        });
      } else if (request.method === "GET" && route === "/tools") {
        response = jsonResponse(request, { tools: TOOL_CAPABILITIES });
      } else if (request.method === "POST" && route === "/img-to-pdf") {
        response = await handleImgToPdf(request);
      } else if (request.method === "POST" && route === "/pdf-to-img") {
        response = await handlePdfToImg(request);
      } else if (request.method === "POST" && route === "/image-resizer") {
        response = await handleImageResizer(request);
      } else if (request.method === "POST" && route === "/remove-background") {
        response = await handleBackgroundRemover(request);
      } else if (request.method === "POST" && route === "/photo-enhancer") {
        response = await handlePhotoEnhancer(request);
      } else if (request.method === "POST" && route === "/ppt-resizer") {
        response = await handlePptResizer(request);
      } else if (request.method === "GET" && route.startsWith("/download/")) {
        const rawName = decodeURIComponent(route.slice("/download/".length));
        if (!rawName || rawName.includes("..") || rawName.includes("/") || rawName.includes("\\")) {
          response = jsonResponse(request, { detail: "Invalid filename" }, 400);
        } else {
          response = jsonResponse(
            request,
            {
              detail:
                "Stateless Cloudflare Free deployment does not persist converted files on the server (R2 is not enabled). Downloads are served directly in the browser.",
            },
            404
          );
        }
      } else if (
        ["/img-to-pdf", "/pdf-to-img", "/image-resizer", "/remove-background", "/photo-enhancer", "/ppt-resizer"].includes(
          route
        )
      ) {
        response = jsonResponse(request, { detail: `Method ${request.method} not allowed` }, 405);
      } else {
        response = jsonResponse(request, { detail: "API endpoint not found" }, 404);
      }
    } catch (err) {
      logEvent("error", "unhandled_worker_error", {
        route,
        method: request.method,
        message: err instanceof Error ? err.message : String(err),
      });
      response = jsonResponse(request, { detail: "Internal server error" }, 500);
    }

    logEvent("info", "api_request", {
      method: request.method,
      route,
      status: response.status,
      duration_ms: Date.now() - startMs,
    });

    return response;
  },
} satisfies ExportedHandler<Env>;
