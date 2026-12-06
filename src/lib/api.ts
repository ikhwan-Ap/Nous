// Local Nous control-plane API client.

import { z } from 'zod';

import { BRAND_SESSION_HEADER, BRAND_SESSION_STORAGE_KEY } from './brand-identity';
import { config } from '@/config';
import {
  desktopTransportAvailable,
  bootstrapDesktopSession,
  desktopSessionToken,
  readThroughDesktopHost,
  type DesktopApiResult,
} from './desktop-api-transport';
import { useAuthStore } from '@/stores/authStore';
import type { Project } from '@/types';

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
export const SESSION_HEADER = BRAND_SESSION_HEADER;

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
const SESSION_STORAGE_KEY = BRAND_SESSION_STORAGE_KEY;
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

/**
 * Identity decoders.
 *
 * Schemas are built once at module scope: a schema is a compiled validator, so
 * rebuilding one per request would pay that cost on every call.
 *
 * Objects stay open (no `.strict()`) on purpose. `/api/project` already answers
 * with `label`, `runtime`, `mode`, and `sessionToken` beside the fields read
 * here, and `/api/session` adds `eventSource`, `branch`, and more. Rejecting
 * unknown keys would make any additive backend change a client outage, so the
 * boundary pins the fields it depends on and ignores the rest. What it will not
 * accept is a *wrong* value for a field it does read.
 */

/**
 * An identity is only real once trimmed, and it is compared trimmed -- the
 * previous implementation normalised `activeProject` and `projectSlug` this way
 * before comparing them, and that is the behaviour callers depend on.
 */
const identitySlug = z.string().trim().min(1);

/**
 * An entry's slug must be non-blank, but is carried through unchanged: it is a
 * value being listed, not an identity being normalised for comparison.
 */
const projectEntrySchema = z.object({
  slug: z.string().refine((slug) => slug.trim().length > 0),
  label: z.string(),
  name: z.string().optional(),
  rootExists: z.boolean().optional(),
});

/**
 * One malformed row must not blank the whole project switcher, so entries are
 * filtered rather than validated all-or-nothing. A wrong `activeProject`, by
 * contrast, has no safe fallback and fails the entire call below.
 */
const projectEntriesSchema = z
  .array(z.unknown())
  .transform((entries) => entries.flatMap((entry): Project[] => {
    const parsed = projectEntrySchema.safeParse(entry);
    return parsed.success ? [parsed.data] : [];
  }));

const projectIdentitySchema = z.object({
  activeProject: identitySlug,
  known: projectEntriesSchema.optional(),
  projects: projectEntriesSchema.optional(),
});

const sessionIdentitySchema = z.object({
  projectSlug: identitySlug,
});

/**
 * Identity validation failure is a single closed outcome. A ZodError names
 * backend fields and echoes received values; it is diagnostic detail, not UI
 * text and not wire content, so it is discarded at this boundary and callers
 * keep seeing exactly the ApiError contract they already handle.
 */
function decodeIdentity<T>(schema: z.ZodType<T>, payload: unknown): T {
  const result = schema.safeParse(payload);
  if (!result.success) throw new ApiError(null, 'invalid_project_identity');
  return result.data;
}

export async function loadWorkspaceIdentity(): Promise<WorkspaceIdentity> {
  const native = desktopTransportAvailable() ? await bootstrapDesktopSession() : null;
  const project = await request('/api/project', {}, (payload) => decodeIdentity(projectIdentitySchema, payload));
  const activeProject = project.activeProject;
  const projects = project.known ?? project.projects ?? [];

  const session = await request('/api/session', {}, (payload) => decodeIdentity(sessionIdentitySchema, payload));
  if (session.projectSlug !== activeProject || (native && native.projectSlug !== activeProject)) {
    throw new ApiError(null, 'invalid_project_identity');
  }

  return { activeProject, projects };
}

/**
 * Validates a parsed body and returns the trusted value, or throws the failure
 * the endpoint's own contract defines. Kept as a plain function rather than a
 * Zod type so the transport stays validator-agnostic and each caller decides
 * what its own malformed-response failure means.
 */
type Decoder<T> = (payload: unknown) => T;

/**
 * Read through the desktop host when that is what this build is.
 *
 * Returns `null` whenever the request must go over `fetch` instead: outside
 * Tauri, for anything that is not a plain GET, and for any path the host does
 * not allow-list. A mutation must never be silently routed through a
 * credential the browser build does not have — the two builds would then
 * disagree about what is permitted.
 */
async function readViaDesktopHost(url: string, options: RequestInit): Promise<DesktopApiResult | null> {
  const method = (options.method ?? 'GET').toUpperCase();
  if (method !== 'GET' || url.startsWith('http') || !desktopTransportAvailable()) return null;
  const session = desktopSessionToken();
  if (!session) throw new ApiError(null, 'invalid_project_identity');
  const result = await readThroughDesktopHost(url, session);
  if (!result) throw new ApiError(null, 'request_failed');
  return result;
}

/**
 * With a decoder, `T` is whatever the decoder proves and the body is validated
 * before it reaches the caller. Without one, the body is returned as `T` on the
 * caller's assertion, exactly as before -- migration is per endpoint, and an
 * unmigrated caller is unaffected.
 */
async function request<T>(url: string, options?: RequestInit, decode?: Decoder<T>): Promise<T>;
async function request<T>(url: string, options: RequestInit = {}, decode?: Decoder<T>): Promise<T> {
  // The packaged desktop has no API token — no development proxy stands in
  // front of `tauri.localhost` — so its reads travel through the host, which
  // holds the local endpoint credential. Only reads the host allow-lists take
  // this path; everything else falls through to `fetch` and is answered by the
  // service exactly as it is in the browser.
  const desktop = await readViaDesktopHost(url, options);
  if (desktop) {
    if (!desktop.ok) {
      throw new ApiError(desktop.status || null,
        desktop.status === 401 ? 'unauthorized' : desktop.status === 404 ? 'not_found' : 'request_failed');
    }
    return decode ? decode(desktop.data) : (desktop.data as T);
  }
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

  // Transport failures outrank shape: a non-ok status is reported as itself
  // above, so a decoder only ever judges a body the service meant to return.
  return decode ? decode(data) : (data as T);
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
