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
  const url = path.startsWith("http") ? path : `${API_URL}${path.startsWith("/") ? path : `/${path}`}`;
  // Never manually set Content-Type for FormData requests so the browser adds the multipart boundary.
  return fetch(url, options);
}
