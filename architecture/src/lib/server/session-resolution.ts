/**
 * Per-request session extraction, durable session lookup, and session-scoped
 * project resolution for the Nous HTTP server.
 *
 * Extracted from architecture/src/server.ts (US-12a).
 */
import type { IncomingMessage } from 'http';
import {
  getWorkspaceSession,
  initWorkspaceSession,
  type EventSource,
  type WorkspaceState,
} from '../conversation/workspace-state.js';
import { HttpError } from '../http/errors.js';
import {
  resolveSessionProjectSlug,
  type ResolvedSessionProject,
  type SessionProjectBindingStore,
} from './session-project-binding.js';

export type ResolvedSession = {
  sessionToken: string | null;
  projectSlug: string;
  source: EventSource;
  session: WorkspaceState | null;
  reason: string;
};

export interface ServerSessionResolverDeps {
  configuredProjectSlug: string;
  sessionBindings: SessionProjectBindingStore;
  databaseUrl: string;
  nousRoot: string;
  isKnownProject: (slug: string) => boolean;
}

export function extractSessionToken(
  req: IncomingMessage,
  body?: { sessionId?: unknown } | null,
): string | null {
  const headerToken = String(req.headers['x-nous-session'] || '').trim();
  if (headerToken) return headerToken;
  if (body && typeof body.sessionId === 'string' && body.sessionId.trim()) return body.sessionId.trim();
  if (body && body.sessionId && typeof body.sessionId === 'object') return null;
  return null;
}

export function inferEventSource(
  req: IncomingMessage,
  body?: { source?: unknown } | null,
): EventSource {
  const bodySource = body && typeof body.source === 'string' ? body.source.toLowerCase() : '';
  if (bodySource === 'cli') return 'cli';
  const headerSource = String(req.headers['x-nous-source'] || '').toLowerCase();
  if (headerSource === 'cli') return 'cli';
  return 'unknown';
}

export function createServerSessionResolver(deps: ServerSessionResolverDeps) {
  const { configuredProjectSlug, sessionBindings, databaseUrl, nousRoot, isKnownProject } = deps;

  async function resolveSession(
    req: IncomingMessage,
    body?: { sessionId?: unknown; source?: unknown; projectSlug?: unknown } | null,
    options: { autoInit?: boolean } = {},
  ): Promise<ResolvedSession> {
    const source = inferEventSource(req, body);
    const explicitSlug = body && typeof body.projectSlug === 'string' ? body.projectSlug.trim() : '';
    const token = extractSessionToken(req, body);
    // Without a DB the caller's own in-process binding is the only scope it has.
    const memoryScope = sessionBindings.get(token || '') || configuredProjectSlug;

    if (!databaseUrl) {
      if (explicitSlug && explicitSlug !== memoryScope) {
        throw new HttpError(503, 'project scope override requested but workspace DB is unavailable');
      }
      return { sessionToken: token, projectSlug: memoryScope, source, session: null, reason: 'db_unavailable' };
    }

    if (token) {
      try {
        const session = await getWorkspaceSession(token, databaseUrl);
        if (session) {
          // Cross-project guard
          if (explicitSlug && explicitSlug !== session.activeProject) {
            throw new HttpError(
              403,
              `project scope mismatch: session is locked to '${session.activeProject}', requested '${explicitSlug}'. Use POST /api/project/switch with confirm=true first.`,
            );
          }
          return { sessionToken: token, projectSlug: session.activeProject, source, session, reason: 'session_lookup' };
        }
        // Token provided but expired/not-found -> ignore and fall through to auto-init
      } catch (err) {
        if (err instanceof HttpError) throw err;
        if (process.env.NOUS_DEBUG) {
          console.warn('Nous resolveSession: token lookup failed', err instanceof Error ? err.message : String(err));
        }
      }
    }

    // Auto-init for HTTP sources (Dashboard / CLI). Best-effort.
    if (options.autoInit !== false) {
      try {
        const session = await initWorkspaceSession({
          databaseUrl,
          source,
          projectSlug: explicitSlug || memoryScope,
          nousRoot,
        });
        // sessionId here is the DB id; we expose session_token via separate endpoint if needed.
        return { sessionToken: session.sessionId, projectSlug: session.activeProject, source, session, reason: 'auto_init' };
      } catch (err) {
        if (process.env.NOUS_DEBUG) {
          console.warn('Nous resolveSession: auto-init failed', err instanceof Error ? err.message : String(err));
        }
      }
    }

    // Final fallback: explicit slug if provided AND known, else this session's scope
    if (explicitSlug && !isKnownProject(explicitSlug)) {
      throw new HttpError(409, `unknown project '${explicitSlug}'`);
    }
    return { sessionToken: token, projectSlug: explicitSlug || memoryScope, source, session: null, reason: 'fallback_global' };
  }

  /**
   * The active project for one request, bound to its session, resolved ONCE.
   *
   * The full result is returned rather than just the slug so a surface that
   * scopes writes by session reuses this exact trusted outcome instead of
   * re-reading the raw header afterwards. Re-extracting the header would hand
   * back a token this resolution may have already rejected as stale.
   */
  async function requestSessionScope(req: IncomingMessage): Promise<ResolvedSessionProject> {
    return resolveSessionProjectSlug({
      // Body is deliberately null: no caller JSON field may steer scope.
      sessionToken: extractSessionToken(req, null),
      defaultProjectSlug: configuredProjectSlug,
      bindings: sessionBindings,
      isKnownProject,
      lookupDurableSession: databaseUrl
        ? async (token) => getWorkspaceSession(token, databaseUrl)
        : undefined,
    });
  }

  return { resolveSession, requestSessionScope };
}
