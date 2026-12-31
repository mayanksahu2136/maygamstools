const rawApiUrl = import.meta.env.VITE_API_URL || "/api";

export const API_URL = rawApiUrl.replace(/\/+$/, "");

export const BACKEND_MODE =
  import.meta.env.VITE_BACKEND_MODE ||
  (API_URL.includes("execute-api") || API_URL.includes("amazonaws.com")
    ? "aws"
    : "cloudflare");

export const IS_AWS = BACKEND_MODE === "aws";

export default API_URL;
