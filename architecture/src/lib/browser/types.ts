export type BrowserToolErrorCode =
  | 'BROWSER_INVALID_ARGUMENT'
  | 'BROWSER_CDP_CONNECT_FAILED'
  | 'BROWSER_NOT_CONNECTED'
  | 'BROWSER_INJECT_FAILED'
  | 'BROWSER_SELECTION_STORE_FAILED'
  | 'BROWSER_SELECTION_NOT_FOUND'
  | 'BROWSER_EVIDENCE_WRITE_FAILED'
  | 'BROWSER_ACTION_FAILED'
  | 'BROWSER_DB_UNAVAILABLE'
  | 'BROWSER_URL_BLOCKED';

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
  element_screenshot?: string;
  page_screenshot?: string;
  a11y_tree?: string;
  page_text?: string;
  dom_snapshot?: string;
  errors?: string[];
}

export interface BrowserSelectionInput {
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

export interface BrowserSelection extends BrowserSelectionInput {
  id: string;
  createdAt: string;
  consumedBy: string | null;
}

export interface BrowserConnectOptions {
  host?: string;
  port?: number;
  wsEndpoint?: string;
  projectSlug?: string;
  hermesRoot: string;
}

export interface BrowserActionOptions {
  selector?: string;
  text?: string;
  url?: string;
  sessionId?: string;
  taskId?: string;
  jobId?: string;
  hermesRoot: string;
  projectSlug?: string;
}
