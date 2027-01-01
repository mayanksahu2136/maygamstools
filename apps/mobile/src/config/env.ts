const raw = (process.env.EXPO_PUBLIC_API_URL || "http://10.0.2.2:8000").replace(/\/+$/, "");

export const API_URL = raw.endsWith("/api/v1") ? raw : `${raw}/api/v1`;
