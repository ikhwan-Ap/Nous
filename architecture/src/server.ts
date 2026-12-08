import 'dotenv/config';
import { createServer, type IncomingMessage } from 'http';
import { existsSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { parseServerEnv, parseRateLimit, type ServerEnv, DEFAULTS } from './lib/core/runtime-config.js';
import { listKnownProjects, isKnownProject, projectRoot, NOUS_META_SLUG } from './lib/core/domain.js';
import { runtimeStateSummary } from './lib/core/runtime-state.js';
import { isAuthorized as checkAuth } from './lib/security/auth.js';
import { redactSecrets } from './lib/security/redaction.js';
import { corsHeaders } from './lib/http/cors.js';
import { HttpError } from './lib/http/errors.js';
import { createServerRateLimiters } from './lib/http/rate-limit.js';
import { backupStatus, controlRoomHealth, detectProjectStackAt, importProject, listProjects as listControlRoomProjects, writeAuditEvent, writeProjectRuntimeProfile } from './lib/reporting/control-room.js';
// No `runGraphifyBuild` here: the HTTP server records a rebuild REQUEST and the
// graphify_schedule / graphify_publication lanes own preparation and publication.
import { checkGraphifyStatus, generateGraphifyNotes, graphifyOutputDir, graphifyViewDto, runGraphifyQuery } from './lib/integrations/graphify.js';
import { listArtifacts, getArtifactDetail } from './lib/persistence/executor-persistence.js';
import { routeExecutor } from './routes/executor-pool-routes.js';
import { routeProjectIntel } from './routes/project-intel-routes.js';
import { routeControlRoom } from './routes/control-room-routes.js';
import { routeBrowser } from './routes/browser-routes.js';
import { routeBrowserTasks } from './routes/browser-tasks-routes.js';
import { routeArtifacts } from './routes/artifact-routes.js';
import { routeBrowseDirs } from './routes/browse-dirs-routes.js';
import { routeEvents } from './routes/events-routes.js';
import { routeLifecycle } from './routes/lifecycle-routes.js';
import { routeHostControlDispatch } from './routes/host-control-dispatch.js';
import { attachHostEndpoint, isNativeAcpActivityPath, isNativeAdmissionPath, isNativeSessionPath, isNativeSessionStartPath } from './lib/integrations/host-endpoint-startup.js';
import { createStartReadiness } from './lib/integrations/native-start-readiness.js';
import { createPostgresCompiledContextCache } from './lib/context/compiled-context-cache.js';
import { resolveRegisteredLifecycleProjectId } from './lib/lifecycle/project-identity.js';
import { requestGraphifyRebuild, resolveRegisteredProjectIdOrThrow } from './lib/lifecycle/graphify-rebuild-request.js';
import { readLifecycleOverview } from './lib/lifecycle/overview.js';
import { readLifecycleDecisions } from './lib/lifecycle/decision-ledger-read.js';
import { readRecentWork } from './lib/lifecycle/recent-work.js';
import { readKnowledgeK3Overview } from './lib/knowledge/k3-overview-read.js';
import { appendNousEvent, ensureNousEventsTable, initAggregatorQueue, initEvidenceLogger, withNousEventClient } from './lib/events/index.js';
import { ensureBrowserSelectionsTable, cleanupOldSelections } from './lib/browser/index.js';
import { ensureBrowserTasksTable, reconcileStaleLocks } from './lib/browser-tasks/index.js';
import { drainAllBrowsersForShutdown } from './lib/browser/engine.js';
import { createSessionProjectBindingStore } from './lib/server/session-project-binding.js';
import { createServerSessionResolver } from './lib/server/session-resolution.js';
import { createPostTurnProjection } from './lib/server/post-turn-projection.js';
import {
  createAlertsHandler,
  createDashboardHandler,
  createGovernanceDataHandler,
  createGovernanceHandler,
  createNativeSessionHandler,
  createProjectImportHandler,
  type RouteDispatchContext,
  type RouteHandler,
} from './lib/server/route-handlers.js';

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

const __dirname = dirname(fileURLToPath(import.meta.url));
function isValidAbsPath(p: string | undefined): p is string {
  if (!p) return false;
  // reject corrupted Windows paths like "D:Applaragon..." (drive letter without separator)
  if (/^[A-Za-z]:[^\\/]/.test(p)) return false;
  return existsSync(p);
}
const NOUS_REPO_ROOT = isValidAbsPath(env.NOUS_ROOT) ? env.NOUS_ROOT : join(__dirname, '..', '..', '..');

const postTurnProjection = createPostTurnProjection({
  databaseUrl: env.NOUS_DATABASE_URL,
  nousRoot: NOUS_REPO_ROOT,
});

const MAX_BODY_BYTES = Math.max(1024, Number(env.NOUS_V2_MAX_BODY_BYTES) || 262144);
const MAX_MESSAGE_CHARS = Math.max(256, Number(env.NOUS_V2_MAX_MESSAGE_CHARS) || 16000);
const TRUST_PROXY = env.NOUS_V2_TRUST_PROXY === 'true';

const { resolveSession, requestSessionScope } = createServerSessionResolver({
  configuredProjectSlug,
  sessionBindings,
  databaseUrl: env.NOUS_DATABASE_URL,
  nousRoot: env.NOUS_ROOT,
  isKnownProject,
});

function wantsDebug(req: IncomingMessage): boolean {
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

function authorized(req: IncomingMessage): boolean {
  const header = req.headers['authorization'];
  const authValue = Array.isArray(header) ? header[0] : (typeof header === 'string' ? header : null);
  return checkAuth(authValue, API_TOKEN);
}

const { rateLimited, mutationRateLimited, dispose: disposeRateLimiters } = createServerRateLimiters({
  rateLimit: RATE_LIMIT,
  mutationRateLimit: MUTATION_RATE_LIMIT,
  trustProxy: TRUST_PROXY,
});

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
    let nativeAuthorized = false;
    if (requiresProtection(req.method, req.url)) {
      // The desktop holds the native handoff credential and nothing else: its
      // packaged origin has no Vite proxy, so it never sees NOUS_V2_API_TOKEN.
      // A renderer `fetch` always sends an Origin; the Rust host's loopback
      // request does not, so an absent Origin is what distinguishes the trusted
      // local host from the webview it owns. The allow-list and method live in
      // the endpoint module, not here.
      nativeAuthorized = req.headers.origin === undefined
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
    const routeCtx: RouteDispatchContext = { requestSession, requestProject, nativeAuthorized };
    for (const handle of routeHandlers) {
      if (await handle(req, res, routeCtx)) return;
    }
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

const routeFactoryDeps = {
  env,
  nousRepoRoot: NOUS_REPO_ROOT,
  configuredProjectSlug,
  allowedOrigins: ALLOWED_ORIGINS,
  maxBodyBytes: MAX_BODY_BYTES,
  maxMessageChars: MAX_MESSAGE_CHARS,
  trustProxy: TRUST_PROXY,
  sessionBindings,
  resolveSession,
  mutationRateLimited,
  controlRoomDbUnavailable,
  wantsDebug,
  listProjectsWithProfiles,
  importProjectAndPersistProfile,
};

const routeHandlers: readonly RouteHandler[] = [
  createNativeSessionHandler(routeFactoryDeps),
  createGovernanceHandler(routeFactoryDeps),
  createDashboardHandler(routeFactoryDeps),
  (req, res, { requestProject }) => routeEvents(req, res, {
    allowedOrigins: ALLOWED_ORIGINS,
    activeProjectSlug: requestProject,
  }),
  (req, res, { requestSession, requestProject, nativeAuthorized }) => routeLifecycle(req, res, {
    allowedOrigins: ALLOWED_ORIGINS,
    activeProjectSlug: requestProject,
    requestSession,
    nativeAuthorized,
    isKnownProject,
    readOverview: (input) => readLifecycleOverview(input, { databaseUrl: env.NOUS_DATABASE_URL }),
    readRecentWork: (input) => readRecentWork(input, { databaseUrl: env.NOUS_DATABASE_URL }),
    readDecisions: (input) => readLifecycleDecisions(input, { databaseUrl: env.NOUS_DATABASE_URL }),
    readKnowledgeOverview: (input) => readKnowledgeK3Overview(input, { databaseUrl: env.NOUS_DATABASE_URL }),
  }),
  (req, res, { requestSession, requestProject }) => routeHostControlDispatch(req, res, {
    env,
    allowedOrigins: ALLOWED_ORIGINS,
    maxBodyBytes: MAX_BODY_BYTES,
    requestSession,
    requestProject,
    taskContextCache,
    startReadiness,
    postTurnProjection,
  }),
  createGovernanceDataHandler(routeFactoryDeps),
  (req, res, { requestProject }) => routeControlRoom(req, res, {
    allowedOrigins: ALLOWED_ORIGINS,
    nousRoot: env.NOUS_ROOT,
    databaseUrl: env.NOUS_DATABASE_URL,
    activeProjectSlug: requestProject,
    controlRoomHealth,
    backupStatus,
  }),
  (req, res, { requestProject }) => routeBrowser(req, res, {
    allowedOrigins: ALLOWED_ORIGINS,
    databaseUrl: env.NOUS_DATABASE_URL,
    nousRoot: env.NOUS_ROOT,
    projectSlug: requestProject,
    maxBodyBytes: MAX_BODY_BYTES,
  }),
  (req, res, { requestProject }) => routeBrowserTasks(req, res, {
    allowedOrigins: ALLOWED_ORIGINS,
    databaseUrl: env.NOUS_DATABASE_URL,
    maxBodyBytes: MAX_BODY_BYTES,
    projectSlug: requestProject,
  }),
  (req, res) => routeExecutor(req, res, { allowedOrigins: ALLOWED_ORIGINS }),
  (req, res, { requestProject }) => routeArtifacts(req, res, {
    allowedOrigins: ALLOWED_ORIGINS,
    activeProjectSlug: requestProject,
    listArtifacts,
    getArtifactDetail,
  }),
  createProjectImportHandler(routeFactoryDeps),
  (req, res) => routeBrowseDirs(req, res, {
    allowedOrigins: ALLOWED_ORIGINS,
    nousRoot: env.NOUS_ROOT,
  }),
  (req, res, { requestProject }) => routeProjectIntel(req, res, {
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
  }),
  createAlertsHandler(routeFactoryDeps),
];

const nativeEndpoint = attachHostEndpoint(server);
const port = Number(env.NOUS_V2_PORT) || Number(DEFAULTS.V2_PORT);
server.listen(port, env.NOUS_V2_BIND, () => {
  void ensureNousEventsTable(env.NOUS_DATABASE_URL).then((result) => {
    if (!result.ok) {
      const safeError = redactSecrets(result.error)
        .redacted
        .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s]+/gi, '[REDACTED_URL]')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 300);
      console.error(`Nous events schema init failed: ${safeError || 'unknown_error'}`);
    }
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
  disposeRateLimiters();
  console.log(`Nous received ${signal}, draining browser sessions...`);
  try { await drainAllBrowsersForShutdown(); } catch { /* non-blocking */ }
  server.close(() => { process.exit(0); });
  setTimeout(() => { process.exit(0); }, 5000).unref();
}
process.once('SIGINT', () => { void _gracefulShutdown('SIGINT'); });
process.once('SIGTERM', () => { void _gracefulShutdown('SIGTERM'); });
