import * as FileSystem from "expo-file-system";
import * as Sharing from "expo-sharing";
import { API_URL } from "../config/env";
import { getAccessToken, refreshAccessToken } from "./authService";

export type UploadCategory = "image" | "pdf" | "pptx";

export interface LocalFile {
  uri: string;
  name: string;
  mimeType: string;
  size: number;
}

export interface ToolItem {
  id: string;
  name: string;
  api_path: string;
  async: boolean;
}

export interface HealthResponse {
  status: string;
  api_version: string;
  auth_enabled: boolean;
  ai_container_enabled: boolean;
  tools: ToolItem[];
}

export interface PresignedUploadResponse {
  key: string;
  method: "POST" | "PUT";
  upload_url: string;
  fields?: Record<string, string>;
  content_type: string;
  expires_in: number;
  max_bytes: number;
}

export interface JobStatusResponse {
  job_id: string;
  status: "queued" | "processing" | "completed" | "failed";
  progress?: number;
  message?: string;
  detail?: string;
  filename?: string;
  download_url?: string;
  width?: number;
  height?: number;
  output_width?: number;
  output_height?: number;
  faces_restored?: number;
  size_bytes?: number;
  model?: string;
}

async function authorizedFetch(path: string, init: RequestInit = {}, retry = true): Promise<Response> {
  const token = await getAccessToken();
  const headers: Record<string, string> = {
    Accept: "application/json",
    ...(init.headers as Record<string, string> | undefined),
  };
  if (token && !headers.Authorization) {
    headers.Authorization = `Bearer ${token}`;
  }
  const resp = await fetch(`${API_URL}${path}`, { ...init, headers });
  if (resp.status === 401 && retry && token) {
    const newToken = await refreshAccessToken();
    if (newToken) {
      return authorizedFetch(path, init, false);
    }
  }
  return resp;
}

export async function apiJson<T>(path: string, body?: unknown, method = "POST"): Promise<T> {
  const resp = await authorizedFetch(path, {
    method,
    headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = (await resp.json().catch(() => ({}))) as T & { detail?: string };
  if (!resp.ok) {
    throw new Error(data.detail || `Request failed (HTTP ${resp.status})`);
  }
  return data;
}

export async function getHealth(): Promise<HealthResponse> {
  return apiJson<HealthResponse>("/health", undefined, "GET");
}

export async function uploadFileToS3(
  file: LocalFile,
  category: UploadCategory,
  onProgress?: (fraction: number) => void
): Promise<string> {
  const meta = await apiJson<PresignedUploadResponse>("/files/upload-url", {
    filename: file.name,
    category,
    content_type: file.mimeType,
    file_size: file.size,
  });

  if (meta.method === "POST" && meta.fields) {
    const task = FileSystem.createUploadTask(
      meta.upload_url,
      file.uri,
      {
        httpMethod: "POST",
        uploadType: FileSystem.FileSystemUploadType.MULTIPART,
        fieldName: "file",
        parameters: meta.fields,
        mimeType: meta.content_type,
      },
      (progress) => {
        if (progress.totalBytesExpectedToSend > 0) {
          onProgress?.(progress.totalBytesSent / progress.totalBytesExpectedToSend);
        }
      }
    );
    const result = await task.uploadAsync();
    if (!result || result.status < 200 || result.status >= 300) {
      throw new Error(`Upload failed (HTTP ${result?.status ?? "network error"})`);
    }
    return meta.key;
  }

  const putResult = await FileSystem.uploadAsync(meta.upload_url, file.uri, {
    httpMethod: "PUT",
    uploadType: FileSystem.FileSystemUploadType.BINARY_CONTENT,
    headers: { "Content-Type": meta.content_type },
  });
  if (putResult.status < 200 || putResult.status >= 300) {
    throw new Error(`Upload failed (HTTP ${putResult.status})`);
  }
  onProgress?.(1);
  return meta.key;
}

export async function pollJobStatus(
  jobId: string,
  onProgress?: (status: JobStatusResponse) => void,
  maxWaitMs = 240_000
): Promise<JobStatusResponse> {
  const started = Date.now();
  while (Date.now() - started < maxWaitMs) {
    const data = await apiJson<JobStatusResponse>(`/jobs/${jobId}`, undefined, "GET");
    onProgress?.(data);
    if (data.status === "completed") return data;
    if (data.status === "failed") throw new Error(data.detail || "Processing failed");
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  throw new Error("Processing timed out. Try a smaller file.");
}

export async function downloadAndShare(url: string, filename: string): Promise<string> {
  const safe = filename.replace(/[^A-Za-z0-9._-]+/g, "_") || "output.bin";
  const dest = `${FileSystem.cacheDirectory ?? ""}${Date.now()}_${safe}`;
  const dl = await FileSystem.downloadAsync(url, dest);
  if (dl.status < 200 || dl.status >= 300) {
    throw new Error(`Download failed (HTTP ${dl.status})`);
  }
  if (await Sharing.isAvailableAsync()) {
    await Sharing.shareAsync(dl.uri);
  }
  return dl.uri;
}
