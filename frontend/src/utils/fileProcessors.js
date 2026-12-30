import { GlobalWorkerOptions, getDocument } from "pdfjs-dist";
import pdfjsWorker from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { PDFDocument } from "pdf-lib";
import JSZip from "jszip";

// Locally bundled PDF.js worker served from Cloudflare Static Assets (no external CDN)
GlobalWorkerOptions.workerSrc = pdfjsWorker;

export const EMU_PER_INCH = 914400;
export const MAX_IMAGE_SIZE = 20 * 1024 * 1024; // 20 MB
export const MAX_PDF_SIZE = 50 * 1024 * 1024; // 50 MB
export const MAX_PDF_PAGES = 100;
export const MAX_IMG_TO_PDF_FILES = 50;
export const MAX_PPTX_SIZE = 95 * 1024 * 1024; // 95 MB (safe below 100 MB CF Free upload limit)
export const MAX_PPTX_EDGE_SIZE = 10 * 1024 * 1024; // 10 MB edge surgical rewrite cap
export const MAX_EDGE_JPG_PDF_TOTAL = 25 * 1024 * 1024; // 25 MB edge direct JPEG->PDF cap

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

function loadHtmlImage(file) {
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
export async function convertPdfToImages(file, format = "png", onProgress) {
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

  const buffer = await file.arrayBuffer();
  const loadingTask = getDocument({ data: new Uint8Array(buffer) });
  const pdf = await loadingTask.promise;

  try {
    const totalPages = pdf.numPages;
    if (totalPages === 0) {
      throw new Error("PDF contains no pages");
    }
    if (totalPages > MAX_PDF_PAGES) {
      throw new Error(`PDF exceeds ${MAX_PDF_PAGES} pages limit`);
    }

    const mimeType = normalizedFormat === "png" ? "image/png" : "image/jpeg";
    const scale = 150 / 72; // 150 DPI, matching legacy backend
    const baseName = getBaseName(file.name, "document");
    const images = [];

    for (let pageNumber = 1; pageNumber <= totalPages; pageNumber++) {
      const page = await pdf.getPage(pageNumber);
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.floor(viewport.width));
      canvas.height = Math.max(1, Math.floor(viewport.height));

      const ctx = canvas.getContext("2d");
      if (!ctx) {
        throw new Error("Canvas 2D context is unavailable");
      }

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

      // Release canvas backing memory promptly on multi-page PDFs
      canvas.width = 0;
      canvas.height = 0;
      page.cleanup();
      onProgress?.(pageNumber, totalPages);
    }

    return {
      totalPages,
      format: normalizedFormat,
      images,
    };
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
      // Fallback via canvas for non-standard JPEG encodings
    }
  }

  if (ext === ".png") {
    const bytes = await file.arrayBuffer();
    try {
      return await pdfDoc.embedPng(bytes);
    } catch {
      // Fallback via canvas for unusual PNG bit depths / color spaces
    }
  }

  // WEBP or fallback conversion via Canvas -> PNG (preserving transparency composited on white)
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
 * Converts 1..50 JPG/PNG/WEBP images into a single valid multi-page PDF using pdf-lib.
 */
export async function convertImagesToPdf(files) {
  if (!files || files.length === 0) {
    throw new Error("No images uploaded");
  }
  if (files.length > MAX_IMG_TO_PDF_FILES) {
    throw new Error(`Maximum ${MAX_IMG_TO_PDF_FILES} images allowed`);
  }

  const pdfDoc = await PDFDocument.create();
  const dpi = 100;

  for (const file of files) {
    const ext = getExtension(file.name);
    if (!ALLOWED_IMAGE_EXTS.includes(ext)) {
      throw new Error(`Unsupported file type: ${file.name || "unknown"}`);
    }
    if (file.size > MAX_IMAGE_SIZE) {
      throw new Error(`${file.name || "Image"} exceeds 20MB limit`);
    }

    const embedded = await fileToEmbeddedImage(pdfDoc, file);
    const widthPt = (embedded.width * 72) / dpi;
    const heightPt = (embedded.height * 72) / dpi;
    const page = pdfDoc.addPage([widthPt, heightPt]);
    page.drawImage(embedded, {
      x: 0,
      y: 0,
      width: widthPt,
      height: heightPt,
    });
  }

  const pdfBytes = await pdfDoc.save();
  return new Blob([pdfBytes], { type: "application/pdf" });
}

/**
 * Resizes an image by exact pixel dimensions or target JPEG file size using HTML5 Canvas.
 */
export async function resizeImageClient({
  file,
  resizeMethod,
  width,
  height,
  targetSize,
  unit = "KB",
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

  if (resizeMethod === "dimensions") {
    const w = Math.round(Number(width));
    const h = Math.round(Number(height));
    if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
      throw new Error("Valid positive width and height are required");
    }
    if (w > 16384 || h > 16384) {
      throw new Error("Maximum output dimension is 16384 px");
    }
    outWidth = w;
    outHeight = h;
  } else if (resizeMethod !== "size") {
    throw new Error("Invalid resize method");
  }

  const canvas = document.createElement("canvas");
  canvas.width = outWidth;
  canvas.height = outHeight;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D context is unavailable");

  // Fill white background because output format is JPEG (matches legacy RGB conversion)
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, outWidth, outHeight);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, 0, 0, outWidth, outHeight);

  if (resizeMethod === "dimensions") {
    const blob = await canvasToBlob(canvas, "image/jpeg", 0.95);
    canvas.width = 0;
    canvas.height = 0;
    return { blob, width: outWidth, height: outHeight, sizeBytes: blob.size, qualityUsed: 95 };
  }

  const targetNum = Number(targetSize);
  if (!Number.isFinite(targetNum) || targetNum <= 0) {
    canvas.width = 0;
    canvas.height = 0;
    throw new Error("Target size must be a positive number");
  }

  const targetBytes =
    unit.toUpperCase() === "MB" ? targetNum * 1024 * 1024 : targetNum * 1024;

  let quality = 95;
  let lastBlob = null;

  while (quality >= 5) {
    lastBlob = await canvasToBlob(canvas, "image/jpeg", quality / 100);
    if (lastBlob.size <= targetBytes) {
      break;
    }
    quality -= 5;
  }

  canvas.width = 0;
  canvas.height = 0;
  return {
    blob: lastBlob,
    width: outWidth,
    height: outHeight,
    sizeBytes: lastBlob.size,
    qualityUsed: Math.max(5, quality),
  };
}

/**
 * Standard non-AI Canvas high-quality upscale (2x or 4x).
 * Clearly NOT Real-ESRGAN or GFPGAN neural enhancement.
 */
export async function upscaleImageStandardClient(file, upscaleFactor = 2) {
  const ext = getExtension(file.name);
  if (!ALLOWED_IMAGE_EXTS.includes(ext)) {
    throw new Error("Only JPG, PNG and WEBP files are supported");
  }
  if (file.size > MAX_IMAGE_SIZE) {
    throw new Error("Maximum file size is 20MB");
  }
  const factor = Number(upscaleFactor);
  if (factor !== 2 && factor !== 4) {
    throw new Error("Upscale factor must be 2 or 4");
  }

  const img = await loadHtmlImage(file);
  const srcWidth = img.naturalWidth || img.width;
  const srcHeight = img.naturalHeight || img.height;
  const outWidth = srcWidth * factor;
  const outHeight = srcHeight * factor;

  if (outWidth > 8192 || outHeight > 8192 || outWidth * outHeight > 40_000_000) {
    throw new Error(
      `Output image (${outWidth}×${outHeight}) is too large for browser memory. Try 2x upscale or a smaller source image.`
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
  return { blob, width: outWidth, height: outHeight, sizeBytes: blob.size };
}

/**
 * Resizes a PowerPoint (.pptx) presentation by updating <p:sldSz cx="..." cy="..." type="custom"/>
 * in ppt/presentation.xml while preserving slides, media, themes, and XML structure.
 */
export async function resizePptxClient(file, widthInches, heightInches) {
  if (getExtension(file.name) !== ".pptx") {
    throw new Error("Please upload a .pptx PowerPoint file");
  }
  if (file.size > MAX_PPTX_SIZE) {
    throw new Error("Maximum file size is 95 MB");
  }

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
