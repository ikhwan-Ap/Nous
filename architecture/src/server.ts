import 'dotenv/config';
import { createServer, type IncomingMessage } from 'http';
import { existsSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { parseServerEnv, parseRateLimit, type ServerEnv, DEFAULTS } from './lib/core/runtime-config.js';
import { isKnownProject } from './lib/core/domain.js';
import { runtimeStateSummary } from './lib/core/runtime-state.js';
import { isAuthorized as checkAuth } from './lib/security/auth.js';
import { redactSecrets } from './lib/security/redaction.js';
import { corsHeaders } from './lib/http/cors.js';
import { HttpError } from './lib/http/errors.js';
import { createServerRateLimiters } from './lib/http/rate-limit.js';
import { routeBrowseDirs } from './routes/browse-dirs-routes.js';
import { routeEvents } from './routes/events-routes.js';
import { routeLifecycle } from './routes/lifecycle-routes.js';
import { routeHostControlDispatch } from './routes/host-control-dispatch.js';
import { attachHostEndpoint, isNativeAcpActivityPath, isNativeAdmissionPath, isNativeSessionPath, isNativeSessionStartPath } from './lib/integrations/host-endpoint-startup.js';
import { createStartReadiness } from './lib/integrations/native-start-readiness.js';
import { createPostgresCompiledContextCache } from './lib/context/compiled-context-cache.js';
import { readLifecycleOverview } from './lib/lifecycle/overview.js';
import { readLifecycleDecisions } from './lib/lifecycle/decision-ledger-read.js';
import { readRecentWork } from './lib/lifecycle/recent-work.js';
import { ensureNousEventsTable, initAggregatorQueue, initEvidenceLogger } from './lib/events/index.js';
import { createSessionProjectBindingStore } from './lib/server/session-project-binding.js';
import { createServerSessionResolver } from './lib/server/session-resolution.js';
import { createPostTurnProjection } from './lib/server/post-turn-projection.js';
import {
  createGovernanceHandler,
  createNativeSessionHandler,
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
const TRUST_PROXY = env.NOUS_V2_TRUST_PROXY === 'true';

const { resolveSession, requestSessionScope } = createServerSessionResolver({
  configuredProjectSlug,
  sessionBindings,
  databaseUrl: env.NOUS_DATABASE_URL,
  nousRoot: env.NOUS_ROOT,
  isKnownProject,
});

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

const { rateLimited, dispose: disposeRateLimiters } = createServerRateLimiters({
  rateLimit: RATE_LIMIT,
  mutationRateLimit: MUTATION_RATE_LIMIT,
  trustProxy: TRUST_PROXY,
});

function requiresProtection(method: string | undefined, url: string): boolean {
  // Exact GET /api/health (no query string, no extra slashes) is the sole
  // unauthenticated exception, matching routeGovernance's exact path check.
  if (method === 'GET' && url === '/api/health') return false;
  const rawPathname = url.split('?', 1)[0];
  const pathname = rawPathname.replace(/\/+/g, '/');
  if (pathname === '/api' || pathname.startsWith('/api/')) return true;
  return pathname.split('/').filter(Boolean)[0] === 'api';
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
  configuredProjectSlug,
  allowedOrigins: ALLOWED_ORIGINS,
  maxBodyBytes: MAX_BODY_BYTES,
  sessionBindings,
  resolveSession,
};

const routeHandlers: readonly RouteHandler[] = [
  createNativeSessionHandler(routeFactoryDeps),
  createGovernanceHandler(routeFactoryDeps),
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
  (req, res) => routeBrowseDirs(req, res, {
    allowedOrigins: ALLOWED_ORIGINS,
    nousRoot: env.NOUS_ROOT,
  }),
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

// Graceful shutdown on SIGINT/SIGTERM. Idempotent.
let _shutdownOnce = false;
async function _gracefulShutdown(signal: string) {
  if (_shutdownOnce) return;
  _shutdownOnce = true;
  postTurnProjection.dispose();
  disposeRateLimiters();
  console.log(`Nous received ${signal}, shutting down...`);
  server.close(() => { process.exit(0); });
  setTimeout(() => { process.exit(0); }, 5000).unref();
}
process.once('SIGINT', () => { void _gracefulShutdown('SIGINT'); });
process.once('SIGTERM', () => { void _gracefulShutdown('SIGTERM'); });
