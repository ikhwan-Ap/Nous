// Hermes Dashboard API Client
// Uses fetch with Bearer token auth + projectSlug injection

import { get } from 'svelte/store';
import { token, activeProject } from './stores';

export function getAuthToken(): string {
  return get(token) || '';
}

export function getCurrentProject(): string {
  return get(activeProject) || 'my-monorepo';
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
    ...extra
  };
}

export async function fetchWithAuth<T>(url: string, options: RequestInit = {}): Promise<T> {
  const t = getAuthToken();
  if (!t) throw new Error('unauthorized - click Key button');

  const headers = {
    'Content-Type': 'application/json',
    ...authHeaders(options.headers as Record<string, string>)
  };

  const res = await fetch(url, {
    ...options,
    headers
  });

  if (res.status === 401) {
    throw new Error('unauthorized');
  }

  const data = await res.json().catch(() => ({}));

  if (!res.ok) {
    const msg = (data.error && (data.error.message || data.error)) || data.error || `${url} ${res.status}`;
    throw new Error(msg);
  }

  return data as T;
}

export async function fetchJson<T>(url: string, options?: RequestInit): Promise<T> {
  const res = await fetch(url, options || { headers: authHeaders() });
  if (res.status === 401) throw new Error('unauthorized');
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = (data.error && (data.error.message || data.error)) || data.error || `${url} ${res.status}`;
    throw new Error(msg);
  }
  return data as T;
}