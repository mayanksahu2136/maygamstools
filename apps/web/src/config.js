const rawApiUrl = import.meta.env.VITE_API_URL || "/api";

export const API_BASE = rawApiUrl.replace(/\/+$/, "");

export const BACKEND_MODE =
  import.meta.env.VITE_BACKEND_MODE ||
  (API_BASE.includes("execute-api") || API_BASE.includes("amazonaws.com")
    ? "aws"
    : "cloudflare");

export const IS_AWS = BACKEND_MODE === "aws";

// Shared versioned REST prefix (/api/v1) for AWS & future mobile apps; Cloudflare worker aliases /api/v1 -> /api
export const API_URL =
  IS_AWS && !API_BASE.endsWith("/api/v1") ? `${API_BASE}/api/v1` : API_BASE;

export default API_URL;
