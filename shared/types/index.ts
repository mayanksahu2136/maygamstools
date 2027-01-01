export type ToolEngine = "core" | "ai-bg-remover" | "ai-photo-enhancer";

export type JobState = "queued" | "processing" | "completed" | "failed";

export interface ToolDefinition {
  id: string;
  name: string;
  webRoute: string;
  mobileScreen: string;
  apiEndpoint: string;
  engine: ToolEngine;
  async: boolean;
  description: string;
}

export interface SocialPreset {
  id: string;
  label: string;
  width: number;
  height: number;
}

export interface UploadUrlRequest {
  filename: string;
  category: "image" | "pdf" | "pptx";
  content_type?: string;
  file_size: number;
}

export interface UploadUrlResponse {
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
  status: JobState;
  task: string;
  progress: number;
  message?: string;
  filename?: string;
  download_url?: string;
  width?: number;
  height?: number;
  original_width?: number;
  original_height?: number;
  output_width?: number;
  output_height?: number;
  faces_restored?: number;
  size_bytes?: number;
  model?: string;
  inference_ms?: number;
  detail?: string;
  updated_at?: string;
}

export interface AuthUser {
  user_id: string;
  email: string;
}

export interface AuthTokensResponse {
  access_token: string;
  refresh_token: string;
  token_type: "bearer";
  expires_in: number;
  user: AuthUser;
}

export interface HealthResponse {
  status: "ok";
  version: string;
  service: string;
  region: string;
  auth_enabled: boolean;
  ai_container_enabled: boolean;
  tools: ToolDefinition[];
}

export const API_V1_PREFIX = "/api/v1";
