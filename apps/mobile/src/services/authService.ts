import * as SecureStore from "expo-secure-store";
import { API_URL } from "../config/env";

const ACCESS_KEY = "maygamstools_access_token";
const REFRESH_KEY = "maygamstools_refresh_token";
const USER_KEY = "maygamstools_user";

export interface AuthUser {
  user_id: string;
  email: string;
}

export interface AuthSession {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  user: AuthUser;
}

async function saveSession(session: AuthSession): Promise<void> {
  await SecureStore.setItemAsync(ACCESS_KEY, session.access_token);
  await SecureStore.setItemAsync(REFRESH_KEY, session.refresh_token);
  await SecureStore.setItemAsync(USER_KEY, JSON.stringify(session.user));
}

export async function clearSession(): Promise<void> {
  await SecureStore.deleteItemAsync(ACCESS_KEY);
  await SecureStore.deleteItemAsync(REFRESH_KEY);
  await SecureStore.deleteItemAsync(USER_KEY);
}

export async function getAccessToken(): Promise<string | null> {
  return SecureStore.getItemAsync(ACCESS_KEY);
}

export async function getStoredUser(): Promise<AuthUser | null> {
  const raw = await SecureStore.getItemAsync(USER_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as AuthUser;
  } catch {
    return null;
  }
}

async function postAuth(path: string, payload: Record<string, string>): Promise<AuthSession> {
  const resp = await fetch(`${API_URL}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(payload),
  });
  const data = (await resp.json().catch(() => ({}))) as Partial<AuthSession> & { detail?: string };
  if (!resp.ok || !data.access_token || !data.refresh_token || !data.user) {
    throw new Error(data.detail || `Authentication failed (${resp.status})`);
  }
  const session: AuthSession = {
    access_token: data.access_token,
    refresh_token: data.refresh_token,
    expires_in: data.expires_in ?? 900,
    user: data.user,
  };
  await saveSession(session);
  return session;
}

export async function register(email: string, password: string): Promise<AuthSession> {
  return postAuth("/auth/register", { email, password });
}

export async function login(email: string, password: string): Promise<AuthSession> {
  return postAuth("/auth/login", { email, password });
}

export async function refreshAccessToken(): Promise<string | null> {
  const refreshToken = await SecureStore.getItemAsync(REFRESH_KEY);
  if (!refreshToken) return null;
  try {
    const session = await postAuth("/auth/refresh", { refresh_token: refreshToken });
    return session.access_token;
  } catch {
    await clearSession();
    return null;
  }
}
