import 'dotenv/config';
import { createServer } from 'http';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'fs';
import { join, extname, dirname, resolve, relative, isAbsolute } from 'path';
import { fileURLToPath } from 'url';
import { parseServerEnv, parseRateLimit, type ServerEnv, DEFAULTS } from './lib/core/runtime-config.js';
import { listKnownProjects, isKnownProject, projectLabel, projectRoot, projectProfile, resolveProjectFile, NOUS_META_SLUG } from './lib/core/domain.js';
import { runtimeStateSummary, runtimeLabel, runtimeMode, isRuntimeEnabled } from './lib/core/runtime-state.js';
import { redactSecrets, sanitizePromptInjection } from './lib/security/redaction.js';
import { isAuthorized as checkAuth } from './lib/security/auth.js';
import { corsHeaders } from './lib/http/cors.js';
import { FixedWindowLimiter, MAX_BUCKETS, clientIp as resolveClientIp } from './lib/http/rate-limiter.js';
import { getCodeIndex } from './lib/search/code-index.js';
import { reconcileHighRisk } from './lib/tools/reconcile.js';
import { searchSourcesForTopic, searchSources } from './lib/search/search.js';
import { backupStatus, buildProjectImportFromPath, controlRoomHealth, detectProjectStack, detectProjectStackAt, importProject, listProjects as listControlRoomProjects, projectsRoot, readAuditEvents, riskLogs, sessions as listControlRoomSessions, validateAuditEvent, validateProjectImport, validateProjectPathImport, writeAuditEvent, writeProjectRuntimeProfile } from './lib/reporting/control-room.js';
import { acknowledgeAlertById, acknowledgeAlertsBulk, createAlert, listAlerts, type AlertSeverity } from './lib/reporting/alerts.js';
import { getWorkspaceSession, initWorkspaceSession, switchProject as switchWorkspaceProject, type WorkspaceState, type EventSource } from './lib/conversation/workspace-state.js';
// No `runGraphifyBuild` here: the HTTP server records a rebuild REQUEST and the
// graphify_schedule / graphify_publication lanes own preparation and publication.
import { checkGraphifyStatus, generateGraphifyNotes, graphifyOutputDir, graphifyViewDto, runGraphifyQuery } from './lib/integrations/graphify.js';
import { buildMdIndex, resolveProjectRoot } from './lib/search/md-index.js';
import { recordImplementationEvent, readImplementationEvents } from './lib/reporting/impl-events.js';
import { listArtifacts, getArtifactDetail } from './lib/persistence/executor-persistence.js';
import { smokeChecklistSummary, smokeChecklistV2Payload, toggleSmokeChecklistItem, updateSmokeChecklistNotes, updateSmokeChecklistSignoff } from './lib/reporting/smoke-checklist.js';
import { smokeSummaryPayload, dashboardPlansPayload, dashboardEvidencePayload, dashboardSettingsPayload } from './lib/reporting/dashboard-payloads.js';
import { routeAlerts } from './routes/alerts-routes.js';
import { routeExecutor } from './routes/executor-pool-routes.js';
import { routeProjectIntel } from './routes/project-intel-routes.js';
import { routeGovernance } from './routes/governance-routes.js';
import { routeDashboard } from './routes/dashboard-routes.js';
import { routeGovernanceData } from './routes/governance-data-routes.js';
import { routeControlRoom } from './routes/control-room-routes.js';
import { routeBrowser } from './routes/browser-routes.js';
import { routeBrowserTasks } from './routes/browser-tasks-routes.js';
import { routeArtifacts } from './routes/artifact-routes.js';
import { routeBrowseDirs } from './routes/browse-dirs-routes.js';
import { routeProjectImport } from './routes/project-import-routes.js';
import { routeEvents } from './routes/events-routes.js';
import { routeLifecycle } from './routes/lifecycle-routes.js';
import { routeHostControl } from './routes/host-control-routes.js';
import { createDebouncedPostTurnTrigger, routeAcpActivity } from './routes/acp-activity-routes.js';
import { createHostControlService, type HostControlServiceOptions } from './lib/integrations/host-control-adapter.js';
import { attachHostEndpoint, isNativeAcpActivityPath, isNativeAdmissionPath, isNativeSessionPath, isNativeSessionStartPath } from './lib/integrations/host-endpoint-startup.js';
import { createStartReadiness } from './lib/integrations/native-start-readiness.js';
import { routeNativeStartReadiness } from './routes/native-start-readiness-route.js';
import { routeNativeSession } from './routes/native-session-routes.js';
import { routeDesktopSessionStart } from './routes/desktop-session-routes.js';
import { routeNativeAdmission, routeNativeStartContext } from './routes/native-admission-routes.js';
import { createCanonicalExecutionResolver } from './lib/persistence/host-control-executions.js';
import { composeMandatoryTaskProjection } from './lib/context/mandatory-task-projection.js';
import { createPostgresCompiledContextCache } from './lib/context/compiled-context-cache.js';
import { resolveOrientationKnowledgeOverview } from './lib/knowledge/orientation-overview.js';
import { resolveRegisteredLifecycleProjectId } from './lib/lifecycle/project-identity.js';
import { requestGraphifyRebuild, resolveRegisteredProjectIdOrThrow } from './lib/lifecycle/graphify-rebuild-request.js';
import { readLifecycleOverview } from './lib/lifecycle/overview.js';
import { readRecentWork } from './lib/lifecycle/recent-work.js';
import { appendNousEvent, ensureNousEventsTable, initAggregatorQueue, initEvidenceLogger, withNousEventClient } from './lib/events/index.js';
import { projectPendingLifecycleEvents } from './lib/events/subscribers/host-event-projector.js';
import { repairPendingWorkspaceProjections } from './lib/lifecycle/achievement.js';
import { ensureBrowserSelectionsTable, cleanupOldSelections } from './lib/browser/index.js';
import { ensureBrowserTasksTable, reconcileStaleLocks } from './lib/browser-tasks/index.js';
import { drainAllBrowsersForShutdown } from './lib/browser/engine.js';
import { createSessionProjectBindingStore, resolveSessionProjectSlug, type ResolvedSessionProject } from './lib/server/session-project-binding.js';

const env: ServerEnv = parseServerEnv(process.env);
const taskContextCache = createPostgresCompiledContextCache({ databaseUrl: env.NOUS_DATABASE_URL });

/**
 * Correlated native-session startup observations, held for the host to read.
 *
 * A start-context pickup can only be made by a CLI this host spawned, so the
 * delivery itself is evidence that the process launched and ran its
 * SessionStart hook. In-memory and process-lifetime by design: this is a
 * transport observation, never lifecycle state, and it is never persisted.
 */
const startReadiness = createStartReadiness();

/**
 * The server's configured project. Immutable: it is the scope for requests that
 * carry no session identity, and it is never rewritten by a project switch.
 * A switch binds the requesting *session*, so two concurrent sessions cannot
 * re-scope each other's reads.
 */
const configuredProjectSlug = env.NOUS_PROJECT_SLUG;
const sessionBindings = createSessionProjectBindingStore();
const n8nStatusCache = { at: 0, ttlMs: 10_000, value: null as null | object };

const __dirname = dirname(fileURLToPath(import.meta.url));
function isValidAbsPath(p: string | undefined): p is string {
  if (!p) return false;
  // reject corrupted Windows paths like "D:Applaragon..." (drive letter without separator)
  if (/^[A-Za-z]:[^\\/]/.test(p)) return false;
  return existsSync(p);
}
const NOUS_REPO_ROOT = isValidAbsPath(env.NOUS_ROOT) ? env.NOUS_ROOT : join(__dirname, '..', '..', '..');

const POST_TURN_PROJECTION_DEBOUNCE_MS = (() => {
  const raw = process.env.NOUS_POST_TURN_PROJECTION_DEBOUNCE_MS?.trim();
  if (!raw || !/^\d+$/.test(raw)) return 250;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) ? Math.max(0, Math.min(parsed, 60_000)) : 250;
})();

function logPostTurnProjectionError(context: string, detail: unknown): void {
  const raw = detail instanceof Error ? detail.message : String(detail);
  const safe = redactSecrets(raw).redacted;
  console.error(`[post-turn-projection] ${context}: ${safe}`);
}

async function runPostTurnProjectionPass(): Promise<void> {
  const databaseUrl = (process.env.NOUS_WORKER_DATABASE_URL?.trim() || env.NOUS_DATABASE_URL || '').trim();
  if (!databaseUrl) return;

  // Bounded drain: pass 1 may observe & persist the commit-visibility watermark
  // (returning eventsProcessed=0, halted=true), and pass 2 consumes once settled.
  const MAX_PROJECTION_PASSES = 4;
  for (let pass = 0; pass < MAX_PROJECTION_PASSES; pass += 1) {
    const projected = await projectPendingLifecycleEvents({ databaseUrl, limit: 100 });
    if (!projected.ok) {
      logPostTurnProjectionError('projection failed', projected.error);
      break;
    }
    if (!projected.halted) break;
    if (projected.eventsProcessed === 0 && pass + 1 < MAX_PROJECTION_PASSES) {
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 25));
    }
  }

  const repaired = await repairPendingWorkspaceProjections({
    nousRoot: NOUS_REPO_ROOT,
    databaseUrl,
    limit: 100,
  });
  if (!repaired.ok) {
    logPostTurnProjectionError('workspace_projection failed', repaired.error);
  }
}

const postTurnProjection = createDebouncedPostTurnTrigger({
  debounceMs: POST_TURN_PROJECTION_DEBOUNCE_MS,
  run: runPostTurnProjectionPass,
  onError: (err) => logPostTurnProjectionError('unexpected error', err),
});


class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

const MAX_BODY_BYTES = Math.max(1024, Number(env.NOUS_V2_MAX_BODY_BYTES) || 262144);
const MAX_MESSAGE_CHARS = Math.max(256, Number(env.NOUS_V2_MAX_MESSAGE_CHARS) || 16000);
const TRUST_PROXY = env.NOUS_V2_TRUST_PROXY === 'true';


type ResolvedSession = {
  sessionToken: string | null;
  projectSlug: string;
  source: EventSource;
  session: WorkspaceState | null;
  reason: string;
};

function extractSessionToken(req: import('http').IncomingMessage, body?: { sessionId?: unknown } | null): string | null {
  const headerToken = String(req.headers['x-nous-session'] || '').trim();
  if (headerToken) return headerToken;
  if (body && typeof body.sessionId === 'string' && body.sessionId.trim()) return body.sessionId.trim();
  if (body && body.sessionId && typeof body.sessionId === 'object') return null;
  return null;
}

function inferEventSource(req: import('http').IncomingMessage, body?: { source?: unknown } | null): EventSource {
  const bodySource = body && typeof body.source === 'string' ? body.source.toLowerCase() : '';
  if (bodySource === 'n8n' || bodySource === 'openwebui' || bodySource === 'cli') return bodySource as EventSource;
  const headerSource = String(req.headers['x-nous-source'] || '').toLowerCase();
  if (headerSource === 'n8n' || headerSource === 'openwebui' || headerSource === 'cli') return headerSource as EventSource;
  const userAgent = String(req.headers['user-agent'] || '').toLowerCase();
  if (userAgent.includes('n8n')) return 'n8n';
  if (userAgent.includes('open-webui') || userAgent.includes('openwebui')) return 'openwebui';
  return 'unknown';
}

async function resolveSession(
  req: import('http').IncomingMessage,
  body?: { sessionId?: unknown; source?: unknown; projectSlug?: unknown } | null,
  options: { autoInit?: boolean } = {},
): Promise<ResolvedSession> {
  const source = inferEventSource(req, body);
  const explicitSlug = body && typeof body.projectSlug === 'string' ? body.projectSlug.trim() : '';
  const token = extractSessionToken(req, body);
  // Without a DB the caller's own in-process binding is the only scope it has.
  const memoryScope = sessionBindings.get(token || '') || configuredProjectSlug;

  if (!env.NOUS_DATABASE_URL) {
    if (explicitSlug && explicitSlug !== memoryScope) {
      throw new HttpError(503, 'project scope override requested but workspace DB is unavailable');
    }
    return { sessionToken: token, projectSlug: memoryScope, source, session: null, reason: 'db_unavailable' };
  }

  if (token) {
    try {
      const session = await getWorkspaceSession(token, env.NOUS_DATABASE_URL);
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
      // Token provided but expired/not-found â†’ ignore and fall through to auto-init
    } catch (err) {
      if (err instanceof HttpError) throw err;
      if (process.env.NOUS_DEBUG) console.warn('Nous resolveSession: token lookup failed', err instanceof Error ? err.message : String(err));
    }
  }

  // Auto-init for HTTP sources (n8n / Dashboard / OpenWebUI). Best-effort.
  if (options.autoInit !== false) {
    try {
      const session = await initWorkspaceSession({
        databaseUrl: env.NOUS_DATABASE_URL,
        source,
        projectSlug: explicitSlug || memoryScope,
        nousRoot: env.NOUS_ROOT,
      });
      // sessionId here is the DB id; we expose session_token via separate endpoint if needed.
      return { sessionToken: session.sessionId, projectSlug: session.activeProject, source, session, reason: 'auto_init' };
    } catch (err) {
      if (process.env.NOUS_DEBUG) console.warn('Nous resolveSession: auto-init failed', err instanceof Error ? err.message : String(err));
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
async function requestSessionScope(
  req: import('http').IncomingMessage,
): Promise<ResolvedSessionProject> {
  return resolveSessionProjectSlug({
    // Body is deliberately null: no caller JSON field may steer scope.
    sessionToken: extractSessionToken(req, null),
    defaultProjectSlug: configuredProjectSlug,
    bindings: sessionBindings,
    isKnownProject,
    lookupDurableSession: env.NOUS_DATABASE_URL
      ? async (token) => getWorkspaceSession(token, env.NOUS_DATABASE_URL)
      : undefined,
  });
}

function wantsDebug(req: import('http').IncomingMessage): boolean {
  const url = new URL(req.url || '/', 'http://localhost');
  const header = String(req.headers['x-nous-debug'] || '').toLowerCase();
  return url.searchParams.get('debug') === '1' || header === '1' || header === 'true';
}

const ALLOWED_ORIGINS = env.NOUS_V2_ALLOWED_ORIGIN
  .split(',')
  .map((origin) => origin.trim())
  .filter((origin) => origin.length > 0);

const API_TOKEN = env.NOUS_V2_API_TOKEN.trim();
const RATE_LIMIT = parseRateLimit(env.NOUS_V2_RATE_LIMIT_PER_MINUTE, Number(DEFAULTS.V2_RATE_LIMIT_PER_MINUTE));
const MUTATION_RATE_LIMIT = parseRateLimit(process.env.NOUS_V2_MUTATION_RATE_LIMIT_PER_MINUTE, 20);
function authorized(req: import('http').IncomingMessage): boolean {
  const header = req.headers['authorization'];
  const authValue = Array.isArray(header) ? header[0] : (typeof header === 'string' ? header : null);
  return checkAuth(authValue, API_TOKEN);
}

const rateLimiter = new FixedWindowLimiter({
  limit: RATE_LIMIT,
  windowMs: 60_000,
  maxBuckets: MAX_BUCKETS,
});

// Lower per-client limit for expensive mutation endpoints.
const mutationLimiter = new FixedWindowLimiter({
  limit: MUTATION_RATE_LIMIT,
  windowMs: 60_000,
  maxBuckets: MAX_BUCKETS,
});

function clientIp(req: import('http').IncomingMessage): string {
  return resolveClientIp(req, TRUST_PROXY);
}

function rateLimited(req: import('http').IncomingMessage): boolean {
  return rateLimiter.isLimited(clientIp(req));
}

function mutationRateLimited(req: import('http').IncomingMessage): boolean {
  return mutationLimiter.isLimited(clientIp(req));
}

// Cleanup stale rate limit buckets every 60 seconds; unref so shutdown is not held open.
setInterval(() => {
  const now = Date.now();
  rateLimiter.sweep(now);
  mutationLimiter.sweep(now);
}, 60_000).unref();

function isMissingRelationError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /relation ".+" does not exist/i.test(msg);
}

function controlRoomDbUnavailable(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return isMissingRelationError(err) || /NOUS_DATABASE_URL is required|connection|ECONNREFUSED|password authentication failed/i.test(msg);
}

function requiresProtection(method: string | undefined, url: string): boolean {
  // Exact GET /api/health (no query string, no extra slashes) is the sole
  // unauthenticated exception, matching routeGovernance's exact path check.
  if (method === 'GET' && url === '/api/health') return false;
  const rawPathname = url.split('?', 1)[0];
  const pathname = rawPathname.replace(/\/+/g, '/');
  if (pathname === '/api' || pathname.startsWith('/api/')) return true;
  return pathname.split('/').filter(Boolean)[0] === 'api';
}

function defaultProjectRepoRoot(): string {
  const root = projectRoot(DEFAULTS.PROJECT_SLUG);
  if (root) return root;
  return join(NOUS_REPO_ROOT, '..', DEFAULTS.PROJECT_SLUG);
}

function resolveProjectRootSafe(slug: string): string {
  const root = projectRoot(slug);
  if (root) return root;
  if (slug === DEFAULTS.PROJECT_SLUG) return defaultProjectRepoRoot();
  if (slug === NOUS_META_SLUG) return NOUS_REPO_ROOT;
  return join(NOUS_REPO_ROOT, '..', slug);
}

async function importProjectAndPersistProfile(databaseUrl: string, input: Parameters<typeof importProject>[1]) {
  const result = await importProject(databaseUrl, input);
  const importMeta = input as Parameters<typeof importProject>[1] & { root?: string; stack?: { stack: string; languages: string[]; frameworks: string[]; markers: string[]; rootExists?: boolean } };
  if (importMeta.root && existsSync(importMeta.root) && importMeta.stack) {
    writeProjectRuntimeProfile(NOUS_REPO_ROOT, { slug: result.slug, name: result.name, root: importMeta.root, stack: { ...importMeta.stack, rootExists: importMeta.stack.rootExists ?? true } });
  }
  return result;
}

async function listProjectsWithProfiles(databaseUrl: string, nousRoot: string) {
  let dbAvailable = true;
  const dbProjects = await listControlRoomProjects(databaseUrl, nousRoot).catch((err) => {
    if (!controlRoomDbUnavailable(err)) throw err;
    // Topic counts live only in the database: withhold them rather than claim zero.
    dbAvailable = false;
    return [];
  });
  const bySlug = new Map<string, Record<string, unknown>>();
  for (const project of listKnownProjects()) {
    const root = projectRoot(project.slug);
    bySlug.set(project.slug, {
      slug: project.slug,
      name: project.label,
      label: project.label,
      topicCount: dbAvailable ? 0 : null,
      ...(detectProjectStackAtRoot(root || (project.slug === NOUS_META_SLUG ? NOUS_REPO_ROOT : ''))),
      rootExists: !!root,
    });
  }
  for (const project of dbProjects as Array<Record<string, unknown>>) {
    const existing = bySlug.get(String(project.slug));
    const merged = { ...existing, ...project };
    if (existing && existing.rootExists === true) merged.rootExists = true;
    bySlug.set(String(project.slug), merged);
  }
  const projects = [...bySlug.values()].sort((a, b) => String(a.name || a.label || a.slug).localeCompare(String(b.name || b.label || b.slug)));
  // Only this provider knows whether the counts came from a live database.
  return { projects, topicCountsAvailable: dbAvailable };
}

function detectProjectStackAtRoot(root: string) {
  return root && existsSync(root) ? detectProjectStackAt(root) : { stack: 'unknown', languages: [], frameworks: [], markers: [], rootExists: false };
}

const server = createServer((req, res) => {
  void (async () => {
  if (!req.url) { res.writeHead(400).end('no url'); return; }
  if (req.method === 'OPTIONS') {
    res.writeHead(204, corsHeaders(req, ALLOWED_ORIGINS));
    res.end();
    return;
  }
  if (requiresProtection(req.method, req.url)) {
    // The desktop holds the native handoff credential and nothing else: its
    // packaged origin has no Vite proxy, so it never sees NOUS_V2_API_TOKEN.
    // A renderer `fetch` always sends an Origin; the Rust host's loopback
    // request does not, so an absent Origin is what distinguishes the trusted
    // local host from the webview it owns. The allow-list and method live in
    // the endpoint module, not here.
    const nativeAuthorized = req.headers.origin === undefined
      && nativeEndpoint.authorized(req.url, req.headers.authorization, req.method);
    const requestAuthorized = (isNativeAdmissionPath(req.url) || isNativeSessionPath(req.url)
      || isNativeSessionStartPath(req.url) || isNativeAcpActivityPath(req.url))
      // Admission, desktop bootstrap and interactive-session creation are
      // native-only: an API token is neither an execution grant nor authority
      // to initialize native scope.
      ? nativeAuthorized
      // Everything else keeps API-token auth — the website preview depends on
      // it — and additionally accepts the native credential for its reads.
      : authorized(req) || nativeAuthorized;
    if (!requestAuthorized) {
      res.writeHead(401, corsHeaders(req, ALLOWED_ORIGINS, { 'Content-Type': 'application/json', 'WWW-Authenticate': 'Bearer realm="nous-v2"' }));
      res.end(JSON.stringify({ error: { message: 'unauthorized', type: 'invalid_request_error' } }));
      return;
    }
    if (rateLimited(req)) {
      res.writeHead(429, corsHeaders(req, ALLOWED_ORIGINS, { 'Content-Type': 'application/json', 'Retry-After': '60' }));
      res.end(JSON.stringify({ error: { message: 'rate limit exceeded', type: 'rate_limit_error' } }));
      return;
    }
  }
  // Resolved once per request and passed down; every route below is scoped to
  // the requesting session, never to a value another session left behind.
  const requestSession = await requestSessionScope(req);
  const requestProject = requestSession.projectSlug;
  if (await routeNativeSession(req, res, {
    configuredProject: configuredProjectSlug,
    sessionToken: extractSessionToken(req) ?? '',
    maxBodyBytes: MAX_BODY_BYTES,
    lookupSession: async (token) => {
      if (!env.NOUS_DATABASE_URL) throw new Error('database_unavailable');
      return getWorkspaceSession(token, env.NOUS_DATABASE_URL);
    },
    registeredProjectId: async (slug) => {
      if (!isKnownProject(slug) || !env.NOUS_DATABASE_URL) return null;
      const result = await withNousEventClient(async (client) => {
        const rows = await client.query('SELECT id FROM projects WHERE slug = $1', [slug]);
        return typeof rows.rows[0]?.id === 'string' ? rows.rows[0].id : null;
      }, env.NOUS_DATABASE_URL);
      return result.ok ? result.value : null;
    },
    initSession: async (slug) => {
      if (!env.NOUS_DATABASE_URL) throw new Error('database_unavailable');
      return initWorkspaceSession({ databaseUrl: env.NOUS_DATABASE_URL, source: 'cli', projectSlug: slug, nousRoot: env.NOUS_ROOT });
    },
  })) return;
  if (await routeGovernance(req, res, {
    allowedOrigins: ALLOWED_ORIGINS,
    databaseUrl: env.NOUS_DATABASE_URL,
    nousRoot: env.NOUS_ROOT,
    defaultProjectSlug: configuredProjectSlug,
    maxBodyBytes: MAX_BODY_BYTES,
    sessionBindings,
    lookupWorkspaceSession: (token, databaseUrl) => getWorkspaceSession(token, databaseUrl),
    initWorkspaceSession: async (slug) => {
      const session = await initWorkspaceSession({
        databaseUrl: env.NOUS_DATABASE_URL,
        source: inferEventSource(req, null),
        projectSlug: slug,
        nousRoot: env.NOUS_ROOT,
      });
      return { sessionToken: session.sessionToken, activeProject: session.activeProject };
    },
    projectProfile,
    runtimeStateSummary,
    runtimeLabel,
    runtimeMode,
    projectLabel,
    listKnownProjects,
    isKnownProject,
    resolveSession,
    switchWorkspaceProject,
    extractSessionToken,
  })) return;
  if (await routeDashboard(req, res, {
    allowedOrigins: ALLOWED_ORIGINS,
    maxBodyBytes: MAX_BODY_BYTES,
    activeProjectSlug: requestProject,
    defaultProjectSlug: DEFAULTS.PROJECT_SLUG,
    smokeSummaryPayload: (slug: string) => smokeSummaryPayload(slug, NOUS_REPO_ROOT),
    smokeChecklistSummary,
    smokeChecklistV2Payload,
    toggleSmokeChecklistItem,
    updateSmokeChecklistNotes,
    updateSmokeChecklistSignoff,
    dashboardPlansPayload: () => dashboardPlansPayload(NOUS_REPO_ROOT),
    dashboardEvidencePayload: () => dashboardEvidencePayload(NOUS_REPO_ROOT),
    dashboardSettingsPayload: () => dashboardSettingsPayload({
      bind: env.NOUS_V2_BIND,
      port: env.NOUS_V2_PORT || DEFAULTS.V2_PORT,
      maxBodyBytes: MAX_BODY_BYTES,
      maxMessageChars: MAX_MESSAGE_CHARS,
      trustProxy: TRUST_PROXY,
      authPolicy: 'default_deny_api_except_health',
      protectedPrefixes: ['/api/*'],
      activeProjectSlug: requestProject,
      knownProjects: listKnownProjects().map(p => typeof p === 'string' ? p : p.slug),
    }),
  })) return;
  if (await routeEvents(req, res, { allowedOrigins: ALLOWED_ORIGINS, activeProjectSlug: requestProject })) return;
  if (await routeLifecycle(req, res, {
    allowedOrigins: ALLOWED_ORIGINS,
    activeProjectSlug: requestProject,
    isKnownProject,
    readOverview: (input) => readLifecycleOverview(input, { databaseUrl: env.NOUS_DATABASE_URL }),
    readRecentWork: (input) => readRecentWork(input, { databaseUrl: env.NOUS_DATABASE_URL }),
  })) return;
  // H0 host-control seam. Scope is server-owned on every request: the project
  // id comes from the active slug's DURABLE registered lifecycle identity and
  // the session from the request's trusted header token, so a request body can
  // name neither. No adapter is bound in web/dev yet, so the service advertises
  // fail-closed capabilities rather than pretending a host is reachable.
  //
  // Inbound events are the one direction that IS live: the host reports what
  // already happened, which needs no outbound control. One resolver instance
  // serves both the control service and the event ingest so the two can never
  // disagree about which execution an event belongs to.
  if ((req.url || '').startsWith('/api/host-control')) {
    // Session scope is the BOUND session from the one resolution this request
    // already performed. Re-extracting the raw `x-nous-session` header here
    // would resurrect a token that resolution may have just rejected as stale
    // and pair it with the server's default project — an unbound caller
    // speaking under trusted scope. `boundSessionToken` is null unless the
    // token actually resolved to this session's project, so a stale, missing,
    // or mismatched token fails closed instead.
    const sessionToken = requestSession.boundSessionToken ?? '';

    // Registered project identity is the durable authority: resolveLifecycle
    // ProjectId only answers for the one env-paired startup project, so a
    // registered non-default project would falsely fail host controls. The
    // registry-backed resolver serves every registered slug and stays
    // fail-closed for unregistered ones.
    //
    // Identity is only resolved when a bound session exists: without one there
    // is no scope to speak for, so the lookup is skipped rather than paired
    // with an unbound caller. GET /capabilities therefore also costs no query.
    const activeProjectId = sessionToken && env.NOUS_DATABASE_URL
      ? await withNousEventClient(
          (client) => resolveRegisteredLifecycleProjectId(requestProject, client, env),
          env.NOUS_DATABASE_URL,
        ).then((r) => (r.ok ? r.value : null))
      : null;

    const resolveCanonicalExecution = createCanonicalExecutionResolver({
      sessionId: sessionToken,
      databaseUrl: env.NOUS_DATABASE_URL,
    });
    const composeTaskContext: NonNullable<HostControlServiceOptions['composeTaskContext']> = (execution) => composeMandatoryTaskProjection({
          projectId: execution.projectId,
          planId: execution.taskContextIdentity?.planId ?? '',
          runId: execution.taskContextIdentity?.runId ?? '',
          bindingGeneration: execution.taskContextIdentity?.bindingGeneration ?? 0,
          capsuleDigest: execution.taskContextIdentity?.capsuleDigest ?? '',
          taskId: execution.taskId,
          capsuleId: execution.taskContextIdentity?.capsuleId ?? '',
          capsuleGeneration: execution.taskContextIdentity?.capsuleGeneration ?? 0,
          dependencyDigest: execution.taskContextIdentity?.dependencyDigest ?? '',
          databaseUrl: env.NOUS_DATABASE_URL,
        }, {
          cache: taskContextCache,
          registeredProjectSlug: requestProject,
          resolveKnowledgeOverview: (input) =>
            resolveOrientationKnowledgeOverview(input, { env: process.env }),
        });
    const nativeContext = {
      maxBodyBytes: MAX_BODY_BYTES,
      activeProjectId: activeProjectId ?? '',
      activeSessionId: sessionToken,
      // The registered project's own directory. The host launches the CLI
      // here so the project's hooks are found; started anywhere else it
      // collects no task context while still looking like a healthy session.
      // Read from the registry, never from the request.
      activeProjectRoot: projectRoot(requestProject),
      resolveCanonicalExecution,
      composeTaskContext,
      // A delivered pickup is the correlated startup observation: only a CLI
      // this host spawned can reach that route, so the collection proves the
      // process launched and ran its SessionStart hook. The host reads it back
      // below and promotes its owned process to ready on that evidence.
      onStartContextDelivered: (executionId: string) => { startReadiness.record(executionId); },
    };
    // Creation is lifecycle authority, not a launch: it registers the one
    // execution the pane can subsequently ask this same admission/context
    // boundary to resolve. Exact native-only route; empty caller body.
    if (await routeDesktopSessionStart(req, res, {
      maxBodyBytes: MAX_BODY_BYTES,
      activeProjectId: activeProjectId ?? '',
      activeSessionId: sessionToken,
      databaseUrl: env.NOUS_DATABASE_URL,
    })) return;
    if (await routeNativeAdmission(req, res, nativeContext)) return;
    // The host's own readiness read. Not in the desktop read set: taking the
    // signal consumes it, so a renderer that could reach it would steal the one
    // observation the host needs.
    if (routeNativeStartReadiness(req, res, { readiness: startReadiness })) return;
    // Start-context pickup: the same scope, the same resolver, the same
    // composer. Reusing this context is what keeps the pickup from becoming a
    // second, weaker way to reach the mandatory floor.
    if (await routeNativeStartContext(req, res, nativeContext)) return;
    if (await routeAcpActivity(req, res, {
      maxBodyBytes: MAX_BODY_BYTES,
      activeProjectId: activeProjectId ?? '',
      activeSessionId: sessionToken,
      appendHostEvent: (event) => appendNousEvent(event, { databaseUrl: env.NOUS_DATABASE_URL }),
      onTurnCompleted: () => { postTurnProjection.schedule(); },
    })) return;
    if (await routeHostControl(req, res, {
      allowedOrigins: ALLOWED_ORIGINS,
      maxBodyBytes: MAX_BODY_BYTES,
      activeProjectId: activeProjectId ?? '',
      activeSessionId: sessionToken,
      resolveCanonicalExecution,
      appendHostEvent: (event) => appendNousEvent(event, { databaseUrl: env.NOUS_DATABASE_URL }),
      service: createHostControlService({ resolveCanonicalExecution, composeTaskContext }),
    })) return;
  }
  if (await routeGovernanceData(req, res, {
    allowedOrigins: ALLOWED_ORIGINS,
    maxBodyBytes: MAX_BODY_BYTES,
    nousRoot: env.NOUS_ROOT,
    databaseUrl: env.NOUS_DATABASE_URL,
    activeProjectSlug: requestProject,
    defaultProjectSlug: DEFAULTS.PROJECT_SLUG,
    mutationRateLimited,
    controlRoomDbUnavailable,
    wantsDebug,
    listControlRoomSessions,
    validateAuditEvent,
    writeAuditEvent,
    readAuditEvents,
    resolveProjectRoot,
    buildMdIndex,
    recordImplementationEvent,
    readImplementationEvents,
    riskLogs,
    getCodeIndex,
    searchSourcesForTopic,
    searchSources,
    reconcileHighRisk,
    sanitizePromptInjection,
  })) return;
  if (await routeControlRoom(req, res, {
    allowedOrigins: ALLOWED_ORIGINS,
    nousRoot: env.NOUS_ROOT,
    databaseUrl: env.NOUS_DATABASE_URL,
    activeProjectSlug: requestProject,
    n8nBaseUrl: env.N8N_BASE_URL,
    n8nApiKey: env.N8N_API_KEY,
    n8nStatusCache,
    controlRoomHealth,
    backupStatus,
    controlRoomDbUnavailable,
  })) return;
  if (await routeBrowser(req, res, { allowedOrigins: ALLOWED_ORIGINS, databaseUrl: env.NOUS_DATABASE_URL, nousRoot: env.NOUS_ROOT, projectSlug: requestProject, maxBodyBytes: MAX_BODY_BYTES })) return;
  if (await routeBrowserTasks(req, res, { allowedOrigins: ALLOWED_ORIGINS, databaseUrl: env.NOUS_DATABASE_URL, maxBodyBytes: MAX_BODY_BYTES, projectSlug: requestProject })) return;
  // â”€â”€ Executor pool routes (extracted to routes/executor-pool-routes.ts) â”€â”€
  if (await routeExecutor(req, res, { allowedOrigins: ALLOWED_ORIGINS })) return;
  if (await routeArtifacts(req, res, {
    allowedOrigins: ALLOWED_ORIGINS,
    activeProjectSlug: requestProject,
    listArtifacts,
    getArtifactDetail,
  })) return;
  if (await routeProjectImport(req, res, {
    allowedOrigins: ALLOWED_ORIGINS,
    maxBodyBytes: MAX_BODY_BYTES,
    nousRoot: env.NOUS_ROOT,
    databaseUrl: env.NOUS_DATABASE_URL,
    activeProjectSlug: requestProject,
    mutationRateLimited,
    controlRoomDbUnavailable,
    projectLabel,
    detectProjectStack,
    listControlRoomProjects: listProjectsWithProfiles,
    projectsRoot,
    validateProjectImport,
    validateProjectPathImport,
    buildProjectImportFromPath,
    importProject: importProjectAndPersistProfile,
    writeAuditEvent,
  })) return;
  if (await routeBrowseDirs(req, res, {
    allowedOrigins: ALLOWED_ORIGINS,
    nousRoot: env.NOUS_ROOT,
  })) return;
  if (await routeProjectIntel(req, res, {
    allowedOrigins: ALLOWED_ORIGINS,
    maxBodyBytes: MAX_BODY_BYTES,
    nousRoot: env.NOUS_ROOT,
    activeProjectSlug: requestProject,
    mutationRateLimited,
    checkGraphifyStatus,
    graphifyOutputDir,
    graphifyViewDto,
    runGraphifyQuery,
    generateGraphifyNotes,
    // The rebuild endpoints record a durable ask; G2 prepares and G3 publishes.
    // Bound only when a ledger exists, so an unconfigured deployment fails
    // closed rather than accepting a request it cannot persist.
    requestGraphifyRebuild: env.NOUS_DATABASE_URL
      ? (input) => requestGraphifyRebuild(input, {
          // An {ok:false} result is a CONNECTION failure, not proof the project
          // is absent. Flattening it to null answered 404 "unregistered" for a
          // database outage; the translator throws instead so the request layer
          // reports authority_unavailable and a retryable 503. Only
          // {ok:true, value:null} means genuinely unregistered.
          resolveProjectId: (slug) => resolveRegisteredProjectIdOrThrow(
            () => withNousEventClient(
              (client) => resolveRegisteredLifecycleProjectId(slug, client, env),
              env.NOUS_DATABASE_URL,
            ),
          ),
          appendEvent: (event) => appendNousEvent(event, { databaseUrl: env.NOUS_DATABASE_URL }),
        })
      : undefined,
    writeAuditEvent,
  })) return;

  // â”€â”€ Alerts routes (extracted to routes/alerts-routes.ts) â”€â”€
  if (await routeAlerts(req, res, {
    databaseUrl: env.NOUS_DATABASE_URL,
    activeProjectSlug: requestProject,
    maxBodyBytes: MAX_BODY_BYTES,
    allowedOrigins: ALLOWED_ORIGINS,
    listAlerts,
    createAlert,
    acknowledgeAlertById,
    acknowledgeAlertsBulk,
    resolveProjectId: async (slug) => {
      if (!env.NOUS_DATABASE_URL) return null;
      const { withClient } = await import('./lib/conversation/workspace-state.js');
      return withClient(env.NOUS_DATABASE_URL, async (client) => {
        const r = await client.query(`SELECT id FROM projects WHERE slug = $1`, [slug]);
        return (r.rows[0]?.id as string | undefined) ?? null;
      });
    },
  })) return;
  res.writeHead(404, { 'Content-Type': 'text/plain' });
  res.end('not found');
  })().catch((err) => {
    const known = err instanceof HttpError;
    if (process.env.NOUS_DEBUG) console.error('Nous HTTP handler failed', err);
    if (!res.headersSent) {
      res.writeHead(known ? err.status : 500, corsHeaders(req, ALLOWED_ORIGINS, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify(known
        ? { error: { code: 'HTTP_ERROR', message: err.message } }
        : { error: { code: 'INTERNAL', message: 'internal error' } }));
    } else {
      res.destroy(err instanceof Error ? err : new Error('internal error'));
    }
  });
});

const nativeEndpoint = attachHostEndpoint(server);
const port = Number(env.NOUS_V2_PORT) || Number(DEFAULTS.V2_PORT);
server.listen(port, env.NOUS_V2_BIND, () => {
  void ensureNousEventsTable(env.NOUS_DATABASE_URL).then((result) => {
    if (!result.ok && process.env.NOUS_DEBUG) console.error('Nous events schema init failed', result.error);
  });
  void ensureBrowserSelectionsTable(env.NOUS_DATABASE_URL).then((result) => {
    if (!result.ok && process.env.NOUS_DEBUG) console.error('Browser selections schema init failed', result.error);
    // Cleanup old selections on startup (7-day retention). Startup serves no
    // request and so has no session: the configured project is the only
    // identity it may use.
    if (!configuredProjectSlug?.trim()) {
      if (process.env.NOUS_DEBUG) console.error('Browser selection cleanup skipped: project identity absent');
    } else {
      void cleanupOldSelections(NOUS_REPO_ROOT, configuredProjectSlug, 7, env.NOUS_DATABASE_URL).then((cleanup) => {
        if (cleanup.ok && cleanup.deleted > 0) console.log(`Browser selection cleanup: ${cleanup.deleted} old entries removed`);
      });
    }
  });
  void ensureBrowserTasksTable(env.NOUS_DATABASE_URL).then((result) => {
    if (!result.ok) {
      if (process.env.NOUS_DEBUG) console.error('Browser tasks schema init failed', result.error);
      return;
    }
    // Startup stale-lock reconciliation (bounded, startup-only)
    void reconcileStaleLocks(env.NOUS_DATABASE_URL).then((r) => {
      if (r.ok && r.resetCount > 0) console.log(`browser-tasks: reconciled ${r.resetCount} stale lock(s)`);
    }).catch(() => {});
  });
  initEvidenceLogger(NOUS_REPO_ROOT, env.NOUS_PROJECT_SLUG || 'nous');
  initAggregatorQueue();
  const rt = runtimeStateSummary();
  console.log(JSON.stringify({
    status: 'NOUS_V2_SERVER_RUNNING',
    bind: env.NOUS_V2_BIND,
    port,
    runtime: rt.runtime,
    mode: rt.mode,
    autonomousExecution: rt.autonomousExecution,
    writeAccess: rt.writeAccess,
    configuredProject: configuredProjectSlug,
    projectScope: 'per-session (in-process bindings do not survive a restart)',
    assistantLayers: ['code-source-search', 'ownership-gate-resolver', 'domain-guard', 'project-switch'],
    auth: API_TOKEN ? 'token_or_native_handoff' : 'native_handoff_only',
    allowedOrigins: ALLOWED_ORIGINS.length ? ALLOWED_ORIGINS : 'none (no browser CORS)',
    rateLimitPerMinute: RATE_LIMIT,
  }, null, 2));
});

// Graceful shutdown: drain browser sessions on SIGINT/SIGTERM. Idempotent.
let _shutdownOnce = false;
async function _gracefulShutdown(signal: string) {
  if (_shutdownOnce) return;
  _shutdownOnce = true;
  postTurnProjection.dispose();
  console.log(`Nous received ${signal}, draining browser sessions...`);
  try { await drainAllBrowsersForShutdown(); } catch { /* non-blocking */ }
  server.close(() => { process.exit(0); });
  setTimeout(() => { process.exit(0); }, 5000).unref();
}
process.once('SIGINT', () => { void _gracefulShutdown('SIGINT'); });
process.once('SIGTERM', () => { void _gracefulShutdown('SIGTERM'); });
