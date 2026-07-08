// Hermes Dashboard API Client
// Ported from Svelte lib/api.ts — uses Zustand authStore instead of Svelte stores

import { config } from '@/config';
import { useAuthStore } from '@/stores/authStore';

export function getAuthToken(): string {
  return useAuthStore.getState().token || '';
}

export function getCurrentProject(): string {
  return useAuthStore.getState().activeProject || 'hermes';
}

export function withProjectSlug(url: string, slug?: string): string {
  const s = slug || getCurrentProject();
  const sep = url.includes('?') ? '&' : '?';
  return url + sep + 'projectSlug=' + encodeURIComponent(s);
}

export function authHeaders(extra?: Record<string, string>): Record<string, string> {
  const t = getAuthToken();
  return {
    'Authorization': `Bearer ${t}`,
    ...extra,
  };
}

export async function fetchWithAuth<T>(url: string, options: RequestInit = {}): Promise<T> {
  const t = getAuthToken();
  if (!t) throw new Error('Missing API token. Use the Token button in the header.');

  const headers = {
    'Content-Type': 'application/json',
    ...authHeaders(options.headers as Record<string, string>),
  };

  const fullUrl = url.startsWith('http') ? url : `${config.api.baseUrl}${url}`;

  const res = await fetch(fullUrl, {
    ...options,
    headers,
  });

  if (res.status === 401) {
    throw new Error('unauthorized');
  }

  const data = await res.json().catch(() => ({}));

  if (!res.ok) {
    const msg =
      (data.error && (data.error.message || data.error)) ||
      data.error ||
      `${url} ${res.status}`;
    throw new Error(msg);
  }

  return data as T;
}

export async function fetchJson<T>(url: string, options?: RequestInit): Promise<T> {
  const fullUrl = url.startsWith('http') ? url : `${config.api.baseUrl}${url}`;
  const res = await fetch(fullUrl, {
    ...options,
    headers: {
      ...(options?.headers || {}),
      ...authHeaders(),
    },
  });

  if (res.status === 401) throw new Error('unauthorized');

  const data = await res.json().catch(() => ({}));

  if (!res.ok) {
    const msg =
      (data.error && (data.error.message || data.error)) ||
      data.error ||
      `${url} ${res.status}`;
    throw new Error(msg);
  }

  return data as T;
}
