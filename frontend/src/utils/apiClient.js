import { API_URL } from "../config";

export async function parseApiError(response, fallbackMessage) {
  try {
    const contentType = response.headers.get("content-type") || "";
    if (contentType.includes("application/json")) {
      const data = await response.json();
      if (data?.detail) return data.detail;
      if (data?.error) return data.error;
    } else {
      const text = await response.text();
      if (text && text.length < 300) return text;
    }
  } catch {
    // Ignore parsing error and return fallback
  }
  return fallbackMessage;
}

export async function apiFetch(path, options = {}) {
  const url = path.startsWith("http")
    ? path
    : `${API_URL}${path.startsWith("/") ? path : `/${path}`}`;
  // Never manually set Content-Type for FormData requests so the browser adds the multipart boundary.
  return fetch(url, options);
}

export async function apiJson(path, body, method = "POST") {
  const response = await apiFetch(path, {
    method,
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data?.detail || data?.error || `Request failed (${response.status})`);
  }
  return data;
}

export async function getBackendHealth() {
  return apiJson("/health", undefined, "GET");
}

/**
 * Requests a short-lived S3 presigned POST policy from API Gateway/Lambda,
 * enforcing Content-Type and strict [1, max_bytes] size limits at S3 edge.
 */
export async function uploadFileToS3(file, category) {
  const meta = await apiJson("/upload-url", {
    filename: file.name,
    category,
    content_type: file.type || undefined,
    file_size: file.size,
  });

  if (meta.method === "POST" && meta.fields) {
    const formData = new FormData();
    Object.entries(meta.fields).forEach(([k, v]) => {
      formData.append(k, v);
    });
    formData.append("file", file);

    const postResp = await fetch(meta.upload_url, {
      method: "POST",
      body: formData,
    });
    if (!postResp.ok) {
      throw new Error(`Upload to storage failed (HTTP ${postResp.status})`);
    }
    return meta.key;
  }

  const putResp = await fetch(meta.upload_url, {
    method: "PUT",
    headers: { "Content-Type": meta.content_type },
    body: file,
  });
  if (!putResp.ok) {
    throw new Error(`Upload to storage failed (HTTP ${putResp.status})`);
  }
  return meta.key;
}

/**
 * Polls an asynchronous AWS AI job stored in S3 until completed or failed.
 */
export async function pollJobStatus(jobId, onProgress, maxWaitMs = 240_000) {
  const started = Date.now();
  while (Date.now() - started < maxWaitMs) {
    const data = await apiJson(`/jobs/${jobId}`, undefined, "GET");
    onProgress?.(data);
    if (data.status === "completed") return data;
    if (data.status === "failed") {
      throw new Error(data.detail || "AI job failed");
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error("Processing timed out. Please try a smaller image.");
}
