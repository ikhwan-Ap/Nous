// Local Nous control-plane API client.

import { config } from '@/config';
import { useAuthStore } from '@/stores/authStore';
import type { Project, ProjectListResponse } from '@/types';

export type ApiErrorCode = 'unauthorized' | 'not_found' | 'request_failed' | 'invalid_project_identity';

export class ApiError extends Error {
  readonly code: ApiErrorCode;
  readonly status: number | null;

  constructor(status: number | null, code: ApiErrorCode, message?: string) {
    super(message ?? code);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
  }
}

export type WorkspaceIdentity = {
  activeProject: string;
  projects: Project[];
};

/** The trusted header the service resolves the active project from. */
export const SESSION_HEADER = 'X-Nous-Session';

/**
 * Browser session identity.
 *
 * The service binds an active project to whatever session a request declares.
 * Sending nothing makes every tab anonymous, so they all collapse onto the
 * configured default project. The browser therefore owns exactly one opaque
 * token per browser session: minted from Web Crypto, kept in sessionStorage so
 * it survives a reload but never outlives the session, and derived from nothing
 * the caller supplies. It carries no meaning -- the server binds meaning to it.
 */
const SESSION_STORAGE_KEY = 'nous.session';
const SESSION_TOKEN_BYTES = 16;
/** Hex only: header-safe by construction, and bounded on both ends. */
const SESSION_TOKEN_SHAPE = /^[0-9a-f]{32,64}$/;

/** sessionStorage is absent server-side and throws when the browser blocks it. */
function sessionStore(): Storage | null {
  try {
    const store = (globalThis as { sessionStorage?: Storage }).sessionStorage;
    return store ?? null;
  } catch {
    return null;
  }
}

function mintSessionToken(): string | null {
  const webCrypto = (globalThis as { crypto?: Crypto }).crypto;
  if (!webCrypto || typeof webCrypto.getRandomValues !== 'function') return null;
  const bytes = webCrypto.getRandomValues(new Uint8Array(SESSION_TOKEN_BYTES));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * The stable token for this browser session, or null when it cannot be made
 * stable. Fails closed: an unbound request is better than one carrying a token
 * that changes under the operator, which would silently re-scope their work.
 */
export function browserSessionToken(): string | null {
  const store = sessionStore();
  if (!store) return null;

  try {
    const existing = store.getItem(SESSION_STORAGE_KEY);
    if (typeof existing === 'string' && SESSION_TOKEN_SHAPE.test(existing)) return existing;

    const minted = mintSessionToken();
    if (!minted) return null;
    store.setItem(SESSION_STORAGE_KEY, minted);
    return minted;
  } catch {
    return null;
  }
}

export function getCurrentProject(): string | null {
  return useAuthStore.getState().activeProject;
}

export function withProjectSlug(url: string, slug?: string | null): string {
  const project = slug ?? getCurrentProject();
  if (!project) throw new ApiError(null, 'invalid_project_identity');
  const sep = url.includes('?') ? '&' : '?';
  return url + sep + 'projectSlug=' + encodeURIComponent(project);
}

export function authHeaders(extra?: Record<string, string>): Record<string, string> {
  const session = browserSessionToken();
  // No browser credential is ever attached; the session is an opaque scope, not proof.
  return session ? { ...extra, [SESSION_HEADER]: session } : { ...extra };
}

export function describeApiFailure(error: unknown): string {
  if ((error instanceof ApiError && error.code === 'unauthorized') || (error instanceof Error && error.message === 'unauthorized')) {
    return 'The local Nous service requires backend setup or is unavailable. No browser token entry is supported.';
  }
  if (error instanceof ApiError && error.code === 'not_found') {
    return 'The requested Nous resource was not found.';
  }
  if (error instanceof ApiError && error.code === 'invalid_project_identity') {
    return 'The Nous service did not provide an active project identity.';
  }
  return 'The local Nous service is unavailable.';
}

function projectList(data: ProjectListResponse): Project[] {
  const list = data.known ?? data.projects ?? [];
  return list.filter((project): project is Project => Boolean(project && typeof project.slug === 'string' && project.slug.trim()));
}

export async function loadWorkspaceIdentity(): Promise<WorkspaceIdentity> {
  const project = await request<ProjectListResponse>('/api/project');
  const activeProject = typeof project.activeProject === 'string' ? project.activeProject.trim() : '';
  if (!activeProject) throw new ApiError(null, 'invalid_project_identity');
  const projects = projectList(project);
  const session = await request<{ projectSlug?: string; sessionToken?: string }>('/api/session');
  const sessionProject = typeof session.projectSlug === 'string' ? session.projectSlug.trim() : '';
  if (!sessionProject || sessionProject !== activeProject) {
    throw new ApiError(null, 'invalid_project_identity');
  }
  return { activeProject, projects };
}

async function request<T>(url: string, options: RequestInit = {}): Promise<T> {
  const fullUrl = url.startsWith('http') ? url : `${config.api.baseUrl}${url}`;
  // Session binding belongs to the transport: every request, including a project
  // switch, is scoped by the same token so no call can escape this browser session.
  const res = await fetch(fullUrl, {
    ...options,
    headers: authHeaders(
      options.headers ? Object.fromEntries(new Headers(options.headers as HeadersInit).entries()) : undefined,
    ),
  });

  if (res.status === 401) throw new ApiError(401, 'unauthorized');

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new ApiError(res.status, res.status === 404 ? 'not_found' : 'request_failed');
  }

  return data as T;
}

export function fetchWithAuth<T>(url: string, options: RequestInit = {}): Promise<T> {
  return request<T>(url, options);
}

export function fetchJson<T>(url: string, options?: RequestInit): Promise<T> {
  return request<T>(url, options);
}

export function setWorkspaceBootstrapLoading(): void {
  useAuthStore.getState().setBootstrapStatus('loading');
}

export function commitWorkspaceIdentity(identity: WorkspaceIdentity): void {
  useAuthStore.getState().setWorkspaceIdentity(identity);
}

export function failWorkspaceBootstrap(): void {
  useAuthStore.getState().setBootstrapStatus('error');
}

export function isSameOriginApi(): boolean {
  if (!config.api.baseUrl || typeof window === 'undefined') return true;
  try {
    return new URL(config.api.baseUrl, window.location.origin).origin === window.location.origin;
  } catch {
    return false;
  }
}

export function apiBaseUrl(): string {
  return config.api.baseUrl;
}
