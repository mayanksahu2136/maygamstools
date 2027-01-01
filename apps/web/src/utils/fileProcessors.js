import { GlobalWorkerOptions, getDocument } from "pdfjs-dist";
import pdfjsWorker from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { PDFDocument } from "pdf-lib";
import JSZip from "jszip";

// Locally bundled PDF.js worker served from static assets (no external CDN)
GlobalWorkerOptions.workerSrc = pdfjsWorker;

export const EMU_PER_INCH = 914400;
export const MAX_IMAGE_SIZE = 20 * 1024 * 1024; // 20 MB
export const MAX_PDF_SIZE = 50 * 1024 * 1024; // 50 MB
export const MAX_PDF_PAGES = 100;
export const MAX_IMG_TO_PDF_FILES = 50;
export const MAX_PPTX_SIZE = 50 * 1024 * 1024; // 50 MB (aligned with AWS Lambda 1024 MB / 29 s safety cap)
export const MAX_PPTX_EDGE_SIZE = 10 * 1024 * 1024;
export const MAX_EDGE_JPG_PDF_TOTAL = 25 * 1024 * 1024;

export const SOCIAL_PRESETS = [
  { id: "instagram_post", label: "Instagram Post", width: 1080, height: 1080 },
  { id: "instagram_portrait", label: "Instagram Portrait", width: 1080, height: 1350 },
  { id: "instagram_story", label: "Instagram Story / Reel", width: 1080, height: 1920 },
  { id: "youtube_thumbnail", label: "YouTube Thumbnail", width: 1280, height: 720 },
  { id: "facebook_post", label: "Facebook Post", width: 1200, height: 630 },
  { id: "linkedin_post", label: "LinkedIn Post", width: 1200, height: 627 },
  { id: "linkedin_banner", label: "LinkedIn Banner", width: 1584, height: 396 },
];

const ALLOWED_IMAGE_EXTS = [".jpg", ".jpeg", ".png", ".webp"];

export function getExtension(filename = "") {
  const idx = filename.lastIndexOf(".");
  return idx >= 0 ? filename.slice(idx).toLowerCase() : "";
}

export function getBaseName(filename = "", fallback = "file") {
  const clean = filename.split(/[/\\]/).pop() || fallback;
  const idx = clean.lastIndexOf(".");
  return idx > 0 ? clean.slice(0, idx) : clean || fallback;
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function canvasToBlob(canvas, mimeType, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error("Failed to encode image in browser"));
      },
      mimeType,
      quality
    );
  });
}

export function loadHtmlImage(file) {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error(`Unable to decode image: ${file.name || "unknown"}`));
    };
    img.src = objectUrl;
  });
}

/**
 * Converts a single-page or multi-page PDF into PNG/JPG/JPEG images using bundled PDF.js.
 */
export async function convertPdfToImages(file, format = "png", dpi = 150, onProgress) {
  const normalizedFormat = format.toLowerCase();
  if (!["png", "jpg", "jpeg"].includes(normalizedFormat)) {
    throw new Error("Supported formats: png, jpg, jpeg");
  }
  if (getExtension(file.name) !== ".pdf" && file.type !== "application/pdf") {
    throw new Error("Only PDF files are allowed");
  }
  if (file.size > MAX_PDF_SIZE) {
    throw new Error("PDF exceeds 50MB limit");
  }

  const safeDpi = Math.max(72, Math.min(300, Number(dpi) || 150));
  const buffer = await file.arrayBuffer();
  const loadingTask = getDocument({ data: new Uint8Array(buffer) });
  const pdf = await loadingTask.promise;

  try {
    const totalPages = pdf.numPages;
    if (totalPages === 0) throw new Error("PDF contains no pages");
    if (totalPages > MAX_PDF_PAGES) {
      throw new Error(`PDF exceeds ${MAX_PDF_PAGES} pages limit`);
    }

    const mimeType = normalizedFormat === "png" ? "image/png" : "image/jpeg";
    const scale = safeDpi / 72;
    const baseName = getBaseName(file.name, "document");
    const images = [];

    for (let pageNumber = 1; pageNumber <= totalPages; pageNumber++) {
      const page = await pdf.getPage(pageNumber);
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.floor(viewport.width));
      canvas.height = Math.max(1, Math.floor(viewport.height));

      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Canvas 2D context is unavailable");

      if (mimeType === "image/jpeg") {
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      }

      await page.render({ canvasContext: ctx, viewport }).promise;
      const blob = await canvasToBlob(canvas, mimeType, mimeType === "image/jpeg" ? 0.92 : undefined);
      const filename = `${baseName}_page_${pageNumber}.${normalizedFormat}`;
      const url = URL.createObjectURL(blob);

      images.push({
        page: pageNumber,
        filename,
        blob,
        url,
        width: canvas.width,
        height: canvas.height,
        sizeBytes: blob.size,
      });

      canvas.width = 0;
      canvas.height = 0;
      page.cleanup();
      onProgress?.(pageNumber, totalPages);
    }

    return { totalPages, format: normalizedFormat, dpi: safeDpi, images };
  } finally {
    await loadingTask.destroy();
  }
}

async function fileToEmbeddedImage(pdfDoc, file) {
  const ext = getExtension(file.name);
  if (ext === ".jpg" || ext === ".jpeg") {
    const bytes = await file.arrayBuffer();
    try {
      return await pdfDoc.embedJpg(bytes);
    } catch {
      // Fallback via canvas
    }
  }
  if (ext === ".png") {
    const bytes = await file.arrayBuffer();
    try {
      return await pdfDoc.embedPng(bytes);
    } catch {
      // Fallback via canvas
    }
  }

  const img = await loadHtmlImage(file);
  const canvas = document.createElement("canvas");
  canvas.width = img.naturalWidth || img.width;
  canvas.height = img.naturalHeight || img.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D context is unavailable");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0);
  const jpegBlob = await canvasToBlob(canvas, "image/jpeg", 0.95);
  canvas.width = 0;
  canvas.height = 0;
  return pdfDoc.embedJpg(await jpegBlob.arrayBuffer());
}

/**
 * Converts 1..50 JPG/PNG/WEBP images into a valid multi-page PDF with page sizing & orientation.
 */
export async function convertImagesToPdf(files, { pageSize = "fit", orientation = "auto" } = {}) {
  if (!files || files.length === 0) throw new Error("No images uploaded");
  if (files.length > MAX_IMG_TO_PDF_FILES) {
    throw new Error(`Maximum ${MAX_IMG_TO_PDF_FILES} images allowed`);
  }

  const pdfDoc = await PDFDocument.create();
  const dpi = 100;
  const PAGE_DIMS = {
    a4: [595.28, 841.89],
    letter: [612, 792],
  };

  for (const file of files) {
    const ext = getExtension(file.name);
    if (!ALLOWED_IMAGE_EXTS.includes(ext)) {
      throw new Error(`Unsupported file type: ${file.name || "unknown"}`);
    }
    if (file.size > MAX_IMAGE_SIZE) {
      throw new Error(`${file.name || "Image"} exceeds 20MB limit`);
    }

    const embedded = await fileToEmbeddedImage(pdfDoc, file);
    if (pageSize === "fit") {
      const widthPt = (embedded.width * 72) / dpi;
      const heightPt = (embedded.height * 72) / dpi;
      const page = pdfDoc.addPage([widthPt, heightPt]);
      page.drawImage(embedded, { x: 0, y: 0, width: widthPt, height: heightPt });
    } else {
      let [pw, ph] = PAGE_DIMS[pageSize] || PAGE_DIMS.a4;
      if (orientation === "landscape" || (orientation === "auto" && embedded.width > embedded.height)) {
        [pw, ph] = [ph, pw];
      }
      const margin = Math.min(pw, ph) * 0.03;
      const maxW = pw - 2 * margin;
      const maxH = ph - 2 * margin;
      const scale = Math.min(maxW / embedded.width, maxH / embedded.height);
      const dw = embedded.width * scale;
      const dh = embedded.height * scale;
      const page = pdfDoc.addPage([pw, ph]);
      page.drawImage(embedded, {
        x: (pw - dw) / 2,
        y: (ph - dh) / 2,
        width: dw,
        height: dh,
      });
    }
  }

  const pdfBytes = await pdfDoc.save();
  return new Blob([pdfBytes], { type: "application/pdf" });
}

/**
 * Upgraded Canvas Image Resizer supporting dimensions, aspect lock, percentage,
 * social media presets, target size compression, and JPG/PNG/WebP output.
 */
export async function resizeImageClient({
  file,
  resizeMethod = "dimensions",
  width,
  height,
  percentage,
  preset,
  maintainAspectRatio = true,
  targetSize,
  unit = "KB",
  outputFormat = "jpeg",
  quality = 92,
  compress = false,
}) {
  const ext = getExtension(file.name);
  if (!ALLOWED_IMAGE_EXTS.includes(ext)) {
    throw new Error("Only JPG, PNG and WEBP files are supported");
  }
  if (file.size > MAX_IMAGE_SIZE) {
    throw new Error("Maximum file size is 20MB");
  }

  const img = await loadHtmlImage(file);
  const srcWidth = img.naturalWidth || img.width;
  const srcHeight = img.naturalHeight || img.height;

  let outWidth = srcWidth;
  let outHeight = srcHeight;

  if (resizeMethod === "preset") {
    const found = SOCIAL_PRESETS.find((p) => p.id === preset);
    if (!found) throw new Error("Please select a valid social preset");
    outWidth = found.width;
    outHeight = found.height;
  } else if (resizeMethod === "percentage") {
    const pct = Number(percentage);
    if (!Number.isFinite(pct) || pct < 1 || pct > 500) {
      throw new Error("Percentage must be between 1 and 500");
    }
    outWidth = Math.max(1, Math.round((srcWidth * pct) / 100));
    outHeight = Math.max(1, Math.round((srcHeight * pct) / 100));
  } else if (resizeMethod === "dimensions") {
    const wNum = width ? Math.round(Number(width)) : 0;
    const hNum = height ? Math.round(Number(height)) : 0;
    if (!wNum && !hNum) {
      throw new Error("Provide width and/or height");
    }
    if (maintainAspectRatio) {
      if (wNum && !hNum) {
        outWidth = wNum;
        outHeight = Math.max(1, Math.round(srcHeight * (wNum / srcWidth)));
      } else if (hNum && !wNum) {
        outHeight = hNum;
        outWidth = Math.max(1, Math.round(srcWidth * (hNum / srcHeight)));
      } else {
        const scale = Math.min(wNum / srcWidth, hNum / srcHeight);
        outWidth = Math.max(1, Math.round(srcWidth * scale));
        outHeight = Math.max(1, Math.round(srcHeight * scale));
      }
    } else {
      if (!wNum || !hNum) throw new Error("Width and height are required");
      outWidth = wNum;
      outHeight = hNum;
    }
  } else if (resizeMethod !== "size") {
    throw new Error("Invalid resize method");
  }

  if (outWidth <= 0 || outHeight <= 0 || outWidth > 16384 || outHeight > 16384) {
    throw new Error("Output dimensions must be between 1 and 16384 px");
  }

  const canvas = document.createElement("canvas");
  canvas.width = outWidth;
  canvas.height = outHeight;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D context is unavailable");

  let fmt = outputFormat.toLowerCase();
  if (fmt === "jpg") fmt = "jpeg";
  if (resizeMethod === "size" && fmt === "png") fmt = "jpeg";
  const mimeType = fmt === "png" ? "image/png" : fmt === "webp" ? "image/webp" : "image/jpeg";
  const outExt = fmt === "png" ? ".png" : fmt === "webp" ? ".webp" : ".jpg";

  if (mimeType === "image/jpeg") {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, outWidth, outHeight);
  }

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";

  if (resizeMethod === "preset") {
    // Center-crop cover fit matching Pillow ImageOps.fit
    const srcRatio = srcWidth / srcHeight;
    const dstRatio = outWidth / outHeight;
    let sx = 0, sy = 0, sw = srcWidth, sh = srcHeight;
    if (srcRatio > dstRatio) {
      sw = srcHeight * dstRatio;
      sx = (srcWidth - sw) / 2;
    } else {
      sh = srcWidth / dstRatio;
      sy = (srcHeight - sh) / 2;
    }
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, outWidth, outHeight);
  } else {
    ctx.drawImage(img, 0, 0, outWidth, outHeight);
  }

  let effectiveQuality = Math.max(5, Math.min(100, Number(quality) || 92));
  if (compress && effectiveQuality > 80) effectiveQuality = 75;

  let blob;
  if (resizeMethod === "size") {
    const targetNum = Number(targetSize);
    if (!Number.isFinite(targetNum) || targetNum <= 0) {
      canvas.width = 0;
      canvas.height = 0;
      throw new Error("Target size must be a positive number");
    }
    const targetBytes =
      unit.toUpperCase() === "MB" ? targetNum * 1024 * 1024 : targetNum * 1024;
    let q = Math.min(95, effectiveQuality);
    while (q >= 5) {
      blob = await canvasToBlob(canvas, mimeType, q / 100);
      effectiveQuality = q;
      if (blob.size <= targetBytes) break;
      q -= 5;
    }
  } else {
    blob = await canvasToBlob(
      canvas,
      mimeType,
      mimeType === "image/png" ? undefined : effectiveQuality / 100
    );
  }

  canvas.width = 0;
  canvas.height = 0;
  return {
    blob,
    extension: outExt,
    format: fmt,
    originalWidth: srcWidth,
    originalHeight: srcHeight,
    outputWidth: outWidth,
    outputHeight: outHeight,
    originalBytes: file.size,
    outputBytes: blob.size,
    qualityUsed: mimeType === "image/png" ? null : effectiveQuality,
  };
}

/**
 * Standard non-AI Canvas high-quality upscale (2x or 4x) used only as fallback on Cloudflare Free.
 */
export async function upscaleImageStandardClient(file, upscaleFactor = 2) {
  const ext = getExtension(file.name);
  if (!ALLOWED_IMAGE_EXTS.includes(ext)) {
    throw new Error("Only JPG, PNG and WEBP files are supported");
  }
  if (file.size > MAX_IMAGE_SIZE) throw new Error("Maximum file size is 20MB");
  const factor = Number(upscaleFactor);
  if (factor !== 2 && factor !== 4) throw new Error("Upscale factor must be 2 or 4");

  const img = await loadHtmlImage(file);
  const srcWidth = img.naturalWidth || img.width;
  const srcHeight = img.naturalHeight || img.height;
  const outWidth = srcWidth * factor;
  const outHeight = srcHeight * factor;

  if (outWidth > 8192 || outHeight > 8192 || outWidth * outHeight > 40_000_000) {
    throw new Error(
      `Output image (${outWidth}×${outHeight}) is too large for browser memory. Try 2x upscale or a smaller image.`
    );
  }

  const canvas = document.createElement("canvas");
  canvas.width = outWidth;
  canvas.height = outHeight;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D context is unavailable");
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, 0, 0, outWidth, outHeight);

  const blob = await canvasToBlob(canvas, "image/png");
  canvas.width = 0;
  canvas.height = 0;
  return {
    blob,
    originalWidth: srcWidth,
    originalHeight: srcHeight,
    outputWidth: outWidth,
    outputHeight: outHeight,
    sizeBytes: blob.size,
  };
}

/**
 * Resizes a PowerPoint (.pptx) presentation by updating <p:sldSz> in ppt/presentation.xml.
 */
export async function resizePptxClient(file, widthInches, heightInches) {
  if (getExtension(file.name) !== ".pptx") {
    throw new Error("Please upload a .pptx PowerPoint file");
  }
  if (file.size > MAX_PPTX_SIZE) throw new Error("Maximum file size is 95 MB");

  const w = Number(widthInches);
  const h = Number(heightInches);
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0 || w > 56 || h > 56) {
    throw new Error("Width and height must be between 0.1 and 56 inches");
  }

  const zip = await JSZip.loadAsync(await file.arrayBuffer());
  const presentationEntry = zip.file("ppt/presentation.xml");
  if (!presentationEntry) {
    throw new Error("Invalid PPTX file: missing ppt/presentation.xml");
  }

  const xml = await presentationEntry.async("string");
  const cx = Math.round(w * EMU_PER_INCH);
  const cy = Math.round(h * EMU_PER_INCH);
  const replacement = `<p:sldSz cx="${cx}" cy="${cy}" type="custom"/>`;

  let updatedXml;
  if (/<p:sldSz\b[^>]*\/?>/.test(xml)) {
    updatedXml = xml.replace(/<p:sldSz\b[^>]*\/?>/, replacement);
  } else if (xml.includes("</p:presentation>")) {
    updatedXml = xml.replace("</p:presentation>", `${replacement}</p:presentation>`);
  } else {
    throw new Error("Invalid PPTX file: ppt/presentation.xml is missing <p:presentation> root");
  }

  zip.file("ppt/presentation.xml", updatedXml);
  return zip.generateAsync({
    type: "blob",
    mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    compression: "DEFLATE",
    compressionOptions: { level: 6 },
  });
}
