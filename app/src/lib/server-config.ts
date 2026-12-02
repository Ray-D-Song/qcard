import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';

export const DEFAULT_NATIVE_SERVER_URL = 'https://qcard.ray-d-song.com';

const SERVER_URL_KEY = 'qcard_server_url';
const AUTH_TOKEN_KEY = 'qcard_bearer_token';
const AUTH_HINT_KEY = 'qcard_auth_hint';

let memServerUrl = Platform.OS === 'web' ? '' : DEFAULT_NATIVE_SERVER_URL;
let memAuthToken: string | null = null;
let hydrated = false;

export function normalizeServerUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return Platform.OS === 'web' ? '' : DEFAULT_NATIVE_SERVER_URL;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `https://${trimmed}`;
}

export async function hydrateClientConfig(): Promise<void> {
  if (hydrated) return;
  hydrated = true;
  if (Platform.OS === 'web') {
    try {
      const savedUrl = window.localStorage.getItem(SERVER_URL_KEY);
      if (savedUrl) memServerUrl = normalizeServerUrl(savedUrl);
    } catch {
      // Ignore web storage restrictions
    }
    return;
  }

  try {
    const [storedUrl, storedToken] = await Promise.all([
      AsyncStorage.getItem(SERVER_URL_KEY),
      AsyncStorage.getItem(AUTH_TOKEN_KEY),
    ]);
    if (storedUrl) {
      memServerUrl = normalizeServerUrl(storedUrl);
    }
    memAuthToken = storedToken || null;
  } catch {
    // Ignore native storage errors
  }
}

export function getServerUrl(): string {
  return memServerUrl;
}

export async function setServerUrl(raw: string): Promise<string> {
  const normalized = raw.trim() ? normalizeServerUrl(raw) : Platform.OS === 'web' ? '' : DEFAULT_NATIVE_SERVER_URL;
  memServerUrl = normalized;
  if (Platform.OS === 'web') {
    try {
      if (normalized) window.localStorage.setItem(SERVER_URL_KEY, normalized);
      else window.localStorage.removeItem(SERVER_URL_KEY);
    } catch {
      // Ignore storage errors
    }
    return normalized;
  }

  try {
    await AsyncStorage.setItem(SERVER_URL_KEY, normalized);
  } catch {
    // Ignore storage errors
  }
  return normalized;
}

export function getAuthToken(): string | null {
  return memAuthToken;
}

export async function setAuthToken(token: string | null): Promise<void> {
  memAuthToken = token;
  if (Platform.OS === 'web') return;
  try {
    if (token) await AsyncStorage.setItem(AUTH_TOKEN_KEY, token);
    else await AsyncStorage.removeItem(AUTH_TOKEN_KEY);
  } catch {
    // Ignore storage errors
  }
}

export async function getStoredAuthHint<T>(): Promise<T | null> {
  try {
    const raw =
      Platform.OS === 'web'
        ? window.localStorage.getItem(AUTH_HINT_KEY)
        : await AsyncStorage.getItem(AUTH_HINT_KEY);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

export async function setStoredAuthHint<T>(value: T | null): Promise<void> {
  try {
    if (Platform.OS === 'web') {
      if (value) window.localStorage.setItem(AUTH_HINT_KEY, JSON.stringify(value));
      else window.localStorage.removeItem(AUTH_HINT_KEY);
      return;
    }
    if (value) await AsyncStorage.setItem(AUTH_HINT_KEY, JSON.stringify(value));
    else await AsyncStorage.removeItem(AUTH_HINT_KEY);
  } catch {
    // Ignore storage errors
  }
}
