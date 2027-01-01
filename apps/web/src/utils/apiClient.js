import { API_URL } from "../config";

const TOKEN_STORAGE_KEY = "maygamstools_access_token";

export function setAccessToken(token) {
  if (token) localStorage.setItem(TOKEN_STORAGE_KEY, token);
  else localStorage.removeItem(TOKEN_STORAGE_KEY);
}

export function getAccessToken() {
  try {
    return localStorage.getItem(TOKEN_STORAGE_KEY) || "";
  } catch {
    return "";
  }
}

export async function parseApiError(response, fallbackMessage) {
  try {
    const contentType = response.headers.get("content-type") || "";
    if (contentType.includes("application/json")) {
      const data = await response.json();
      if (data?.detail) return data.detail;
      if (data?.error?.message) return data.error.message;
      if (typeof data?.error === "string") return data.error;
    } else {
      const text = await response.text();
      if (text && text.length < 300) return text;
    }
  } catch {
    // Ignore parse failure
  }
  return fallbackMessage;
}

export async function apiFetch(path, options = {}) {
  const url = path.startsWith("http")
    ? path
    : `${API_URL}${path.startsWith("/") ? path : `/${path}`}`;
  const token = getAccessToken();
  const headers = new Headers(options.headers || {});
  if (token && !headers.has("Authorization")) {
    headers.set("Authorization", `Bearer ${token}`);
  }
  return fetch(url, { ...options, headers });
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

export async function uploadFileToS3(file, category) {
  const meta = await apiJson("/files/upload-url", {
    filename: file.name,
    category,
    content_type: file.type || undefined,
    file_size: file.size,
  });

  if (meta.method === "POST" && meta.fields) {
    const formData = new FormData();
    Object.entries(meta.fields).forEach(([k, v]) => formData.append(k, v));
    formData.append("file", file);
    const postResp = await fetch(meta.upload_url, { method: "POST", body: formData });
    if (!postResp.ok) throw new Error(`Upload to storage failed (HTTP ${postResp.status})`);
    return meta.key;
  }

  const putResp = await fetch(meta.upload_url, {
    method: "PUT",
    headers: { "Content-Type": meta.content_type },
    body: file,
  });
  if (!putResp.ok) throw new Error(`Upload to storage failed (HTTP ${putResp.status})`);
  return meta.key;
}

export async function pollJobStatus(jobId, onProgress, maxWaitMs = 240_000) {
  const started = Date.now();
  while (Date.now() - started < maxWaitMs) {
    const data = await apiJson(`/jobs/${jobId}`, undefined, "GET");
    onProgress?.(data);
    if (data.status === "completed") return data;
    if (data.status === "failed") throw new Error(data.detail || "AI job failed");
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error("Processing timed out. Please try a smaller image.");
}
