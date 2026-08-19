import 'dotenv/config';
import { createServer } from 'http';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'fs';
import { join, extname, dirname, resolve, relative, isAbsolute } from 'path';
import { fileURLToPath } from 'url';
import { spawnSync } from 'child_process';
import { parseServerEnv, type ServerEnv, DEFAULTS } from './lib/core/runtime-config.js';
import { listKnownProjects, isKnownProject, projectLabel, projectRoot, projectProfile, resolveProjectFile, NOUS_META_SLUG } from './lib/core/domain.js';
import { runtimeStateSummary, runtimeLabel, runtimeMode, isRuntimeEnabled } from './lib/core/runtime-state.js';
import { sanitizePromptInjection } from './lib/security/redaction.js';
import { isAuthorized as checkAuth } from './lib/security/auth.js';
import { getCodeIndex } from './lib/search/code-index.js';
import { reconcileHighRisk } from './lib/tools/reconcile.js';
import { searchSourcesForTopic, searchSources } from './lib/search/search.js';
import { backupStatus, buildProjectImportFromPath, controlRoomHealth, detectProjectStack, detectProjectStackAt, importProject, listProjects as listControlRoomProjects, projectsRoot, readAuditEvents, riskLogs, sessions as listControlRoomSessions, validateAuditEvent, validateProjectImport, validateProjectPathImport, writeAuditEvent, writeProjectRuntimeProfile } from './lib/reporting/control-room.js';
import { acknowledgeAlertById, acknowledgeAlertsBulk, createAlert, listAlerts, type AlertSeverity } from './lib/reporting/alerts.js';
import { getWorkspaceSession, initWorkspaceSession, switchProject as switchWorkspaceProject, type WorkspaceState, type EventSource } from './lib/conversation/workspace-state.js';
import { checkGraphifyStatus, generateGraphifyNotes, graphifyOutputDir, runGraphifyBuild, runGraphifyQuery } from './lib/integrations/graphify.js';
import { buildMdIndex, resolveProjectRoot } from './lib/search/md-index.js';
import { recordImplementationEvent, readImplementationEvents } from './lib/reporting/impl-events.js';
import { inferExternalWorkerCraftRole, inferExternalWorkerLane, loadNousLlmRuntimeConfig, planExternalWorkerBatches, sanitizeExternalWorkerRole, type ExternalWorkerTool } from './lib/integrations/external-worker.js';
import { assignProxiesToKeys, assignProxyToSingleKey } from './lib/integrations/nine-router.js';
import { modelDiscoverySnapshot, getAllRoles, clearDiscoveryCache } from './lib/integrations/model-discovery.js';
import { runExecutorPool } from './lib/persistence/executor-pool.js';
import { getPersistedExecutorJob, listPersistedExecutorJobs, persistExecutorPoolRun, listArtifacts, getArtifactDetail } from './lib/persistence/executor-persistence.js';
import { smokeChecklistSummary, smokeChecklistV2Payload, toggleSmokeChecklistItem, updateSmokeChecklistNotes, updateSmokeChecklistSignoff } from './lib/reporting/smoke-checklist.js';
import { smokeSummaryPayload, dashboardPlansPayload, dashboardEvidencePayload, dashboardSettingsPayload } from './lib/reporting/dashboard-payloads.js';
import { routeAlerts } from './routes/alerts-routes.js';
import { routeExecutor } from './routes/executor-pool-routes.js';
import { routeNineRouter } from './routes/nine-router-routes.js';
import { routeProjectIntel } from './routes/project-intel-routes.js';
import { routeGovernance } from './routes/governance-routes.js';
import { routeDashboard } from './routes/dashboard-routes.js';
import { routeExternalWorker } from './routes/external-worker-routes.js';
import { routeGovernanceData } from './routes/governance-data-routes.js';
import { routeControlRoom } from './routes/control-room-routes.js';
import { routeBrowser } from './routes/browser-routes.js';
import { routeBrowserTasks } from './routes/browser-tasks-routes.js';
import { routeArtifacts } from './routes/artifact-routes.js';
import { routeBrowseDirs } from './routes/browse-dirs-routes.js';
import { routeProjectImport } from './routes/project-import-routes.js';
import { routeEvents } from './routes/events-routes.js';
import { routeLifecycle } from './routes/lifecycle-routes.js';
import { readLifecycleOverview } from './lib/lifecycle/overview.js';
import { ensureNousEventsTable, initAggregatorQueue, initEvidenceLogger } from './lib/events/index.js';
import { ensureBrowserSelectionsTable, cleanupOldSelections } from './lib/browser/index.js';
import { ensureBrowserTasksTable, reconcileStaleLocks } from './lib/browser-tasks/index.js';
import { drainAllBrowsersForShutdown } from './lib/browser/engine.js';

const env: ServerEnv = parseServerEnv(process.env);

let activeProjectSlug = env.NOUS_PROJECT_SLUG;
const n8nStatusCache = { at: 0, ttlMs: 10_000, value: null as null | object };

const __dirname = dirname(fileURLToPath(import.meta.url));
function isValidAbsPath(p: string | undefined): p is string {
  if (!p) return false;
  // reject corrupted Windows paths like "D:Applaragon..." (drive letter without separator)
  if (/^[A-Za-z]:[^\\/]/.test(p)) return false;
  return existsSync(p);
}
const NOUS_REPO_ROOT = isValidAbsPath(env.NOUS_ROOT) ? env.NOUS_ROOT : join(__dirname, '..', '..', '..');


class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

const MAX_BODY_BYTES = Math.max(1024, Number(env.NOUS_V2_MAX_BODY_BYTES) || 262144);
const MAX_MESSAGE_CHARS = Math.max(256, Number(env.NOUS_V2_MAX_MESSAGE_CHARS) || 16000);
const TRUST_PROXY = env.NOUS_V2_TRUST_PROXY === 'true';

async function readJson(req: import('http').IncomingMessage): Promise<unknown> {
  const contentType = (req.headers['content-type'] || '').toString().toLowerCase();
  if (contentType && !contentType.includes('application/json')) {
    throw new HttpError(415, 'unsupported content type, expected application/json');
  }
  const declared = Number(req.headers['content-length'] || '0');
  if (declared > MAX_BODY_BYTES) throw new HttpError(413, 'request body too large');
  return await new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let received = 0;
    let aborted = false;
    req.on('data', (chunk: Buffer) => {
      if (aborted) return;
      received += chunk.length;
      if (received > MAX_BODY_BYTES) {
        aborted = true;
        reject(new HttpError(413, 'request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (aborted) return;
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch (err) {
        const message = err instanceof Error ? err.message : 'invalid json';
        reject(new HttpError(400, `invalid json: ${message}`));
      }
    });
    req.on('error', (err) => {
      if (!aborted) reject(new HttpError(400, err.message));
    });
  });
}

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

  if (!env.NOUS_DATABASE_URL) {
    if (explicitSlug && explicitSlug !== activeProjectSlug) {
      throw new HttpError(503, 'project scope override requested but workspace DB is unavailable');
    }
    return { sessionToken: null, projectSlug: activeProjectSlug, source, session: null, reason: 'db_unavailable' };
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
        projectSlug: explicitSlug || activeProjectSlug,
        nousRoot: env.NOUS_ROOT,
      });
      // sessionId here is the DB id; we expose session_token via separate endpoint if needed.
      return { sessionToken: session.sessionId, projectSlug: session.activeProject, source, session, reason: 'auto_init' };
    } catch (err) {
      if (process.env.NOUS_DEBUG) console.warn('Nous resolveSession: auto-init failed', err instanceof Error ? err.message : String(err));
    }
  }

  // Final fallback: explicit slug if provided AND known, else global
  if (explicitSlug && !isKnownProject(explicitSlug)) {
    throw new HttpError(409, `unknown project '${explicitSlug}'`);
  }
  return { sessionToken: null, projectSlug: explicitSlug || activeProjectSlug, source, session: null, reason: 'fallback_global' };
}

function wantsDebug(req: import('http').IncomingMessage): boolean {
  const url = new URL(req.url || '/', 'http://localhost');
  const header = String(req.headers['x-nous-debug'] || '').toLowerCase();
  return url.searchParams.get('debug') === '1' || header === '1' || header === 'true';
}

function redactEnvName(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function commandProbe(candidates: string[]): { available: boolean; command: string | null; note?: string } {
  for (const command of candidates) {
    const result = spawnSync(command, ['--version'], { encoding: 'utf8', shell: false, timeout: 3000 });
    if (!result.error && result.status === 0) return { available: true, command };
  }
  return { available: false, command: null, note: 'not_found_or_not_executable' };
}

function local9RouterAutoLimitPayload(): Record<string, unknown> {
  const appData = process.env.APPDATA;
  if (!appData) return { available: false, note: 'APPDATA_missing' };
  const base = join(appData, '9router');
  const logPath = join(base, 'logs', 'openai-compatible-auto-limits.log');
  const pidPath = join(base, 'runtime', 'openai-compatible-auto-limits.pid');
  let pid: number | null = null;
  let running = false;
  try {
    const rawPid = readFileSync(pidPath, 'utf8').trim();
    pid = rawPid ? Number(rawPid) : null;
    if (pid) process.kill(pid, 0), running = true;
  } catch {
    running = false;
  }
  try {
    if (!existsSync(logPath)) return { available: false, running, pid, logPath, note: 'log_missing' };
    const lines = readFileSync(logPath, 'utf8').split(/\r?\n/).filter(Boolean).slice(-200);
    const entries = lines.map((line) => {
      try { return JSON.parse(line); } catch { return null; }
    }).filter(Boolean) as Array<Record<string, unknown>>;
    const latest = entries[entries.length - 1] || null;
    const totalChanged = entries.reduce((sum, entry) => sum + (Number(entry.changed) || 0), 0);
    const lastChanged = [...entries].reverse().find((entry) => (Number(entry.changed) || 0) > 0) || null;
    return {
      available: true,
      running,
      pid,
      logPath,
      latest,
      totalChanged,
      lastChanged,
      recentRuns: entries.length,
    };
  } catch (error) {
    return { available: false, running, pid, logPath, error: error instanceof Error ? error.message : String(error) };
  }
}

function externalWorkerStatusPayload(): Record<string, unknown> {
  const config = loadNousLlmRuntimeConfig(env.NOUS_ROOT);
  const configuredRoles = Object.keys(config.models || {});
  const parallelRoles = Object.keys(config.parallel?.roles || {});
  const roles = [...new Set([...configuredRoles, ...parallelRoles])].sort();
  const providers = Object.fromEntries(Object.entries(config.providers || {}).map(([key, provider]) => [key, {
    type: provider.type,
    baseUrl: provider.baseUrl,
    apiKeyEnv: redactEnvName(provider.apiKeyEnv),
    apiKeyConfigured: Boolean(provider.apiKeyEnv && process.env[provider.apiKeyEnv]),
  }]));
  const modelAliases = Object.fromEntries(Object.entries(config.models || {}).map(([role, model]) => [role, { model }]));
  const roleRouting = roles.map((role) => {
    const lineup = planExternalWorkerBatches({ nousRoot: env.NOUS_ROOT, role, task: '', maxBatches: config.parallel?.maxActiveBatches || 2 });
    return {
      role,
      model: config.models?.[role] || null,
      parallelModels: config.parallel?.roles?.[role] || [],
      lane: inferExternalWorkerLane(role),
      batches: lineup.map((b) => ({ id: b.id, role: b.role, tool: b.tool, model: b.model, source: b.source })),
    };
  });
  return {
    generatedAt: new Date().toISOString(),
    configPath: 'config/nous-llm.json',
    configFound: existsSync(join(env.NOUS_ROOT, 'config', 'nous-llm.json')),
    readOnly: true,
    note: 'Dashboard shows sanitized runtime config and preview only. No API keys returned. No config writes yet.',
    providers,
    modelAliases,
    routing: config.routing || {},
    parallel: config.parallel || {},
    externalWorkers: config.externalWorkers || {},
    local9RouterAutoLimit: local9RouterAutoLimitPayload(),
    roleRouting,
    cli: {
      opencode: commandProbe(process.platform === 'win32' ? ['opencode.cmd', 'opencode'] : ['opencode']),
      claudeCode: commandProbe(process.platform === 'win32' ? ['claude.cmd', 'claude'] : ['claude']),
      env: {
        OPENCODE_BIN: Boolean(process.env.OPENCODE_BIN),
        CLAUDE_CODE_BIN: Boolean(process.env.CLAUDE_CODE_BIN),
        ANTHROPIC_API_KEY: Boolean(process.env.ANTHROPIC_API_KEY),
        ANTHROPIC_AUTH_TOKEN: Boolean(process.env.ANTHROPIC_AUTH_TOKEN),
      },
    },
  };
}

function sanitizeExternalWorkerTools(value: unknown): ExternalWorkerTool[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const allowed = new Set(['opencode', 'claude-code']);
  const tools = value.filter((tool): tool is ExternalWorkerTool => typeof tool === 'string' && allowed.has(tool)).slice(0, 2);
  return tools.length ? tools : undefined;
}

const ALLOWED_ORIGINS = env.NOUS_V2_ALLOWED_ORIGIN
  .split(',')
  .map((origin) => origin.trim())
  .filter((origin) => origin.length > 0);

function resolveOrigin(req: import('http').IncomingMessage): string | null {
  const origin = req.headers.origin;
  if (typeof origin !== 'string' || !origin) return null;
  if (ALLOWED_ORIGINS.includes('*')) return origin;
  return ALLOWED_ORIGINS.includes(origin) ? origin : null;
}

function corsHeaders(req: import('http').IncomingMessage, extra: Record<string, string> = {}): Record<string, string> {
  const headers: Record<string, string> = {
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    Vary: 'Origin',
    ...extra,
  };
  const allowed = resolveOrigin(req);
  if (allowed) {
    headers['Access-Control-Allow-Origin'] = allowed;
    headers['Access-Control-Allow-Credentials'] = 'true';
  }
  return headers;
}

const API_TOKEN = env.NOUS_V2_API_TOKEN.trim();
const RATE_LIMIT = Math.max(0, Number(env.NOUS_V2_RATE_LIMIT_PER_MINUTE) || 0);
const MUTATION_RATE_LIMIT = Math.max(0, Number(process.env.NOUS_V2_MUTATION_RATE_LIMIT_PER_MINUTE) || 20);
function authorized(req: import('http').IncomingMessage): boolean {
  const header = req.headers['authorization'];
  const authValue = Array.isArray(header) ? header[0] : (typeof header === 'string' ? header : null);
  return checkAuth(authValue, API_TOKEN);
}

const rateBuckets = new Map<string, { count: number; resetAt: number }>();

function clientIp(req: import('http').IncomingMessage): string {
  if (TRUST_PROXY) {
    const forwarded = req.headers['x-forwarded-for'];
    if (typeof forwarded === 'string') return forwarded.split(',')[0].trim();
  }
  return req.socket.remoteAddress || 'unknown';
}

function rateLimited(req: import('http').IncomingMessage): boolean {
  if (RATE_LIMIT <= 0) return false;
  const key = clientIp(req);
  const now = Date.now();
  const bucket = rateBuckets.get(key);
  if (!bucket || now >= bucket.resetAt) {
    rateBuckets.set(key, { count: 1, resetAt: now + 60_000 });
    return false;
  }
  bucket.count += 1;
  return bucket.count > RATE_LIMIT;
}

// Lower per-client limit for expensive mutation endpoints.
const mutationBuckets = new Map<string, { count: number; resetAt: number }>();
function mutationRateLimited(req: import('http').IncomingMessage): boolean {
  if (MUTATION_RATE_LIMIT <= 0) return false;
  const key = clientIp(req);
  const now = Date.now();
  const bucket = mutationBuckets.get(key);
  if (!bucket || now >= bucket.resetAt) {
    mutationBuckets.set(key, { count: 1, resetAt: now + 60_000 });
    return false;
  }
  bucket.count += 1;
  return bucket.count > MUTATION_RATE_LIMIT;
}

// Cleanup stale rate limit buckets every 60 seconds
setInterval(() => {
  const now = Date.now();
  for (const [key, bucket] of rateBuckets.entries()) {
    if (now >= bucket.resetAt) rateBuckets.delete(key);
  }
  for (const [key, bucket] of mutationBuckets.entries()) {
    if (now >= bucket.resetAt) mutationBuckets.delete(key);
  }
}, 60_000);

function isMissingRelationError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /relation ".+" does not exist/i.test(msg);
}

function controlRoomDbUnavailable(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return isMissingRelationError(err) || /NOUS_DATABASE_URL is required|connection|ECONNREFUSED|password authentication failed/i.test(msg);
}

const PROTECTED_PREFIXES = ['/api/external-workers', '/api/external-workers/models', '/api/external-workers/discovery-cache-clear', '/api/external-workers/wiring-update', '/api/9router', '/api/project', '/api/projects', '/api/session', '/api/sessions', '/api/metrics', '/api/audit', '/api/risk', '/api/control-room', '/api/browser', '/api/browser-tasks', '/api/reconcile', '/api/smoke', '/api/dashboard', '/api/artifacts', '/api/executor-pool', '/api/alerts', '/api/graphify', '/api/browse-dirs', '/api/storage', '/api/signal', '/api/md-index', '/api/impl-events', '/api/governance', '/api/n8n', '/api/lifecycle'];

function requiresProtection(url: string): boolean {
  return PROTECTED_PREFIXES.some((prefix) => url.startsWith(prefix));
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
  const dbProjects = await listControlRoomProjects(databaseUrl, nousRoot).catch((err) => {
    if (controlRoomDbUnavailable(err)) return [];
    throw err;
  });
  const bySlug = new Map<string, Record<string, unknown>>();
  for (const project of listKnownProjects()) {
    const root = projectRoot(project.slug);
    bySlug.set(project.slug, {
      slug: project.slug,
      name: project.label,
      label: project.label,
      topicCount: 0,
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
  return [...bySlug.values()].sort((a, b) => String(a.name || a.label || a.slug).localeCompare(String(b.name || b.label || b.slug)));
}

function detectProjectStackAtRoot(root: string) {
  return root && existsSync(root) ? detectProjectStackAt(root) : { stack: 'unknown', languages: [], frameworks: [], markers: [], rootExists: false };
}

const server = createServer((req, res) => {
  void (async () => {
  if (!req.url) { res.writeHead(400).end('no url'); return; }
  if (req.method === 'OPTIONS') {
    res.writeHead(204, corsHeaders(req));
    res.end();
    return;
  }
  if (requiresProtection(req.url)) {
    if (!authorized(req)) {
      res.writeHead(401, corsHeaders(req, { 'Content-Type': 'application/json', 'WWW-Authenticate': 'Bearer realm="nous-v2"' }));
      res.end(JSON.stringify({ error: { message: 'unauthorized', type: 'invalid_request_error' } }));
      return;
    }
    if (rateLimited(req)) {
      res.writeHead(429, corsHeaders(req, { 'Content-Type': 'application/json', 'Retry-After': '60' }));
      res.end(JSON.stringify({ error: { message: 'rate limit exceeded', type: 'rate_limit_error' } }));
      return;
    }
  }
  if (await routeGovernance(req, res, {
    allowedOrigins: ALLOWED_ORIGINS,
    databaseUrl: env.NOUS_DATABASE_URL,
    nousRoot: env.NOUS_ROOT,
    defaultProjectSlug: DEFAULTS.PROJECT_SLUG,
    maxBodyBytes: MAX_BODY_BYTES,
    getActiveProjectSlug: () => activeProjectSlug,
    setActiveProjectSlug: (slug) => { activeProjectSlug = slug; },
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
    activeProjectSlug,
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
      protectedPrefixes: PROTECTED_PREFIXES,
      activeProjectSlug,
      knownProjects: listKnownProjects().map(p => typeof p === 'string' ? p : p.slug),
    }),
  })) return;
  if (await routeEvents(req, res, { allowedOrigins: ALLOWED_ORIGINS })) return;
  if (await routeLifecycle(req, res, {
    allowedOrigins: ALLOWED_ORIGINS,
    activeProjectSlug,
    isKnownProject,
    readOverview: (input) => readLifecycleOverview(input, { databaseUrl: env.NOUS_DATABASE_URL }),
  })) return;
  if (await routeGovernanceData(req, res, {
    allowedOrigins: ALLOWED_ORIGINS,
    maxBodyBytes: MAX_BODY_BYTES,
    nousRoot: env.NOUS_ROOT,
    databaseUrl: env.NOUS_DATABASE_URL,
    activeProjectSlug,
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
    activeProjectSlug,
    n8nBaseUrl: env.N8N_BASE_URL,
    n8nApiKey: env.N8N_API_KEY,
    n8nStatusCache,
    controlRoomHealth,
    backupStatus,
    controlRoomDbUnavailable,
  })) return;
  if (await routeBrowser(req, res, { allowedOrigins: ALLOWED_ORIGINS, databaseUrl: env.NOUS_DATABASE_URL, nousRoot: env.NOUS_ROOT, projectSlug: activeProjectSlug, maxBodyBytes: MAX_BODY_BYTES })) return;
  if (await routeBrowserTasks(req, res, { allowedOrigins: ALLOWED_ORIGINS, databaseUrl: env.NOUS_DATABASE_URL, maxBodyBytes: MAX_BODY_BYTES, projectSlug: activeProjectSlug })) return;
  // â”€â”€ Executor pool routes (extracted to routes/executor-pool-routes.ts) â”€â”€
  if (await routeExecutor(req, res, {
    listPersistedExecutorJobs,
    getPersistedExecutorJob,
    allowedOrigins: ALLOWED_ORIGINS,
    maxBodyBytes: MAX_BODY_BYTES,
    nousRoot: env.NOUS_ROOT,
    databaseUrl: env.NOUS_DATABASE_URL,
    mutationRateLimited,
    resolveSession,
    sanitizePromptInjection,
    runExecutorPool,
    persistExecutorPoolRun,
  })) return;
  if (await routeArtifacts(req, res, {
    allowedOrigins: ALLOWED_ORIGINS,
    activeProjectSlug,
    listArtifacts,
    getArtifactDetail,
  })) return;
  if (await routeExternalWorker(req, res, {
    allowedOrigins: ALLOWED_ORIGINS,
    maxBodyBytes: MAX_BODY_BYTES,
    maxMessageChars: MAX_MESSAGE_CHARS,
    nousRoot: env.NOUS_ROOT,
    externalWorkerStatusPayload,
    sanitizeExternalWorkerRole,
    sanitizeExternalWorkerTools,
    planExternalWorkerBatches,
    inferExternalWorkerLane,
    inferExternalWorkerCraftRole,
    getAllRoles,
    modelDiscoverySnapshot,
    clearDiscoveryCache,
  })) return;
  if (await routeNineRouter(req, res, { allowedOrigins: ALLOWED_ORIGINS, maxBodyBytes: MAX_BODY_BYTES })) return;

  if (await routeProjectImport(req, res, {
    allowedOrigins: ALLOWED_ORIGINS,
    maxBodyBytes: MAX_BODY_BYTES,
    nousRoot: env.NOUS_ROOT,
    databaseUrl: env.NOUS_DATABASE_URL,
    activeProjectSlug,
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
    nousRepoRoot: NOUS_REPO_ROOT,
    databaseUrl: env.NOUS_DATABASE_URL,
    activeProjectSlug,
    mutationRateLimited,
    projectRoot,
    defaultProjectRepoRoot,
    projectProfile,
    checkGraphifyStatus,
    graphifyOutputDir,
    runGraphifyQuery,
    generateGraphifyNotes,
    runGraphifyBuild,
    buildProjectImportFromPath,
    importProject: importProjectAndPersistProfile,
    writeAuditEvent,
  })) return;

  // â”€â”€ Alerts routes (extracted to routes/alerts-routes.ts) â”€â”€
  if (await routeAlerts(req, res, {
    databaseUrl: env.NOUS_DATABASE_URL,
    activeProjectSlug,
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
    const message = err instanceof Error ? err.message : String(err);
    if (process.env.NOUS_DEBUG) console.error('Nous HTTP handler failed', err);
    if (!res.headersSent) {
      res.writeHead(500, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ error: { message } }));
    } else {
      res.destroy(err instanceof Error ? err : new Error(message));
    }
  });
});

const port = Number(env.NOUS_V2_PORT) || Number(DEFAULTS.V2_PORT);
server.listen(port, env.NOUS_V2_BIND, () => {
  void ensureNousEventsTable(env.NOUS_DATABASE_URL).then((result) => {
    if (!result.ok && process.env.NOUS_DEBUG) console.error('Nous events schema init failed', result.error);
  });
  void ensureBrowserSelectionsTable(env.NOUS_DATABASE_URL).then((result) => {
    if (!result.ok && process.env.NOUS_DEBUG) console.error('Browser selections schema init failed', result.error);
    // Cleanup old selections on startup (7-day retention)
    void cleanupOldSelections(NOUS_REPO_ROOT, env.NOUS_PROJECT_SLUG || 'nous', 7, env.NOUS_DATABASE_URL).then((cleanup) => {
      if (cleanup.ok && cleanup.deleted > 0) console.log(`Browser selection cleanup: ${cleanup.deleted} old entries removed`);
    });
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
    activeProject: activeProjectSlug,
    assistantLayers: ['code-source-search', 'ownership-gate-resolver', 'domain-guard', 'project-switch'],
    auth: API_TOKEN ? 'token_required' : 'open_localhost',
    allowedOrigins: ALLOWED_ORIGINS.length ? ALLOWED_ORIGINS : 'none (no browser CORS)',
    rateLimitPerMinute: RATE_LIMIT,
  }, null, 2));
});

// Graceful shutdown: drain browser sessions on SIGINT/SIGTERM. Idempotent.
let _shutdownOnce = false;
async function _gracefulShutdown(signal: string) {
  if (_shutdownOnce) return;
  _shutdownOnce = true;
  console.log(`Nous received ${signal}, draining browser sessions...`);
  try { await drainAllBrowsersForShutdown(); } catch { /* non-blocking */ }
  server.close(() => { process.exit(0); });
  setTimeout(() => { process.exit(0); }, 5000).unref();
}
process.once('SIGINT', () => { void _gracefulShutdown('SIGINT'); });
process.once('SIGTERM', () => { void _gracefulShutdown('SIGTERM'); });
