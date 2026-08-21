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
  return { ...extra };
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
  const res = await fetch(fullUrl, {
    ...options,
    headers: {
      ...(options.headers || {}),
    },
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
