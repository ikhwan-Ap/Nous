// Local Nous control-plane API client.

import { config } from '@/config';
import { useAuthStore } from '@/stores/authStore';

export function getCurrentProject(): string {
  return useAuthStore.getState().activeProject || 'nous';
}

export function withProjectSlug(url: string, slug?: string): string {
  const s = slug || getCurrentProject();
  const sep = url.includes('?') ? '&' : '?';
  return url + sep + 'projectSlug=' + encodeURIComponent(s);
}

export function authHeaders(extra?: Record<string, string>): Record<string, string> {
  return { ...extra };
}

export function describeApiFailure(error: unknown): string {
  if (error instanceof Error && error.message === 'unauthorized') {
    return 'The local Nous service requires backend setup or is unavailable. No browser token entry is supported.';
  }
  return error instanceof Error ? error.message : 'The local Nous service is unavailable.';
}

async function request<T>(url: string, options: RequestInit = {}): Promise<T> {
  const fullUrl = url.startsWith('http') ? url : `${config.api.baseUrl}${url}`;
  const res = await fetch(fullUrl, {
    ...options,
    headers: {
      ...(options.headers || {}),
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

export function fetchWithAuth<T>(url: string, options: RequestInit = {}): Promise<T> {
  return request<T>(url, options);
}

export function fetchJson<T>(url: string, options?: RequestInit): Promise<T> {
  return request<T>(url, options);
}
