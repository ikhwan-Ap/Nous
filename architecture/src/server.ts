import 'dotenv/config';
import { existsSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { parseServerEnv, parseRateLimit, type ServerEnv, DEFAULTS } from './lib/core/runtime-config.js';
import { isKnownProject } from './lib/core/domain.js';
import { runtimeStateSummary } from './lib/core/runtime-state.js';
import { redactSecrets } from './lib/security/redaction.js';
import { attachHostEndpoint } from './lib/integrations/host-endpoint-startup.js';
import { createStartReadiness } from './lib/integrations/native-start-readiness.js';
import { createPostgresCompiledContextCache } from './lib/context/compiled-context-cache.js';
import { ensureNousEventsTable, initAggregatorQueue, initEvidenceLogger } from './lib/events/index.js';
import { createNousHttpServer } from './lib/server/http-app.js';
import { createSessionProjectBindingStore } from './lib/server/session-project-binding.js';
import { createServerSessionResolver } from './lib/server/session-resolution.js';
import { createPostTurnProjection } from './lib/server/post-turn-projection.js';
import { buildServerRouteHandlers } from './lib/server/route-handlers.js';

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

const routeHandlers = buildServerRouteHandlers({
  env,
  configuredProjectSlug,
  allowedOrigins: ALLOWED_ORIGINS,
  maxBodyBytes: MAX_BODY_BYTES,
  sessionBindings,
  resolveSession,
  taskContextCache,
  startReadiness,
  postTurnProjection,
});

const { server, disposeRateLimiters } = createNousHttpServer({
  allowedOrigins: ALLOWED_ORIGINS,
  apiToken: API_TOKEN,
  rateLimit: RATE_LIMIT,
  mutationRateLimit: MUTATION_RATE_LIMIT,
  trustProxy: TRUST_PROXY,
  requestSessionScope,
  routeHandlers,
  nativeEndpoint: {
    authorized: (path, header, method) => nativeEndpoint.authorized(path, header, method),
  },
});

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
