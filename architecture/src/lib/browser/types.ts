export type BrowserToolErrorCode =
  | 'BROWSER_INVALID_ARGUMENT'
  | 'BROWSER_CDP_CONNECT_FAILED'
  | 'BROWSER_NOT_CONNECTED'
  | 'BROWSER_INJECT_FAILED'
  | 'BROWSER_SELECTION_STORE_FAILED'
  | 'BROWSER_SELECTION_NOT_FOUND'
  | 'BROWSER_ACTION_FAILED'
  | 'BROWSER_DB_UNAVAILABLE'
  | 'BROWSER_URL_BLOCKED'
  | 'SESSION_NO_CONTROL_MARKER'
  | 'SESSION_MARKER_MISMATCH'
  | 'SESSION_NOT_FOUND'
  | 'SESSION_INVALID_ARGUMENT'
  | 'SESSION_CANCELLED'
  | 'SESSION_TARGET_NOT_FOUND'
  | 'SESSION_TAB_GONE'
  | 'SESSION_APPROVAL_REQUIRED'
  | 'SESSION_APPROVAL_EXPIRED'
  | 'SESSION_APPROVAL_SCOPE'
  | 'SESSION_APPROVAL_ORIGIN'
  | 'SESSION_REDIRECT_BLOCKED'
  | 'SESSION_LOCK_BUSY'
  | 'SESSION_CAPACITY_FULL'
  | 'SESSION_DRAINING';

export type BrowserToolResult<T> =
  | ({ ok: true } & T)
  | { ok: false; error: BrowserToolError };

export interface BrowserToolError {
  code: BrowserToolErrorCode;
  message: string;
  where: string;
  hint?: string;
  details?: Record<string, unknown>;
}

export interface BrowserSelectionPayload {
  token: string;
  selector: string;
  textContent?: string;
  outerHtml?: string;
  boundingRect?: Record<string, unknown>;
  pageUrl?: string;
  pageTitle?: string;
  viewport?: Record<string, unknown>;
}

export interface BrowserEvidencePaths {
  text_digest?: string;
  dom_digest?: string;
  errors?: string[];
}

export interface BrowserSelectionInput {
  /** Host-owned active project slug. Required for all new selections. */
  projectSlug: string;
  selector: string;
  textContent: string | null;
  outerHtml: string | null;
  boundingRect: Record<string, unknown> | null;
  pageUrl: string | null;
  pageTitle: string | null;
  viewport: Record<string, unknown> | null;
  sourceFileCandidates: unknown[];
  evidencePaths: BrowserEvidencePaths;
  taskId?: string | null;
  jobId?: string | null;
  sessionId?: string | null;
}

export interface BrowserSelection extends Omit<BrowserSelectionInput, 'projectSlug'> {
  projectSlug: string | null;
  id: string;
  createdAt: string;
  consumedBy: string | null;
}

/**
 * Controlled launch only: the server owns the browser, its disposable profile,
 * and its debug port. Callers supply no provenance (no marker/host/port/ws).
 */
export interface BrowserConnectOptions {
  nousRoot: string;
  /** Host-owned active project; no caller body/query override. */
  projectSlug: string;
}

export interface BrowserDisconnectOptions {
  sessionId: string;
  projectSlug: string;
}

export interface BrowserActionOptions {
  selector?: string;
  text?: string;
  url?: string;
  sessionId?: string;
  targetId?: string;
  taskId?: string;
  jobId?: string;
  nousRoot: string;
  projectSlug: string;
  signal?: AbortSignal;
}

export interface MutationApproval {
  approvalId: string;
  origin: string;
  action?: 'navigate' | 'click' | 'fill' | 'evaluate';
  expiresAt: string;
  taskId?: string;
}
