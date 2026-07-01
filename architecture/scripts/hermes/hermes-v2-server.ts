import 'dotenv/config';
import { createServer } from 'http';
import { randomUUID, timingSafeEqual } from 'crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'fs';
import { join, extname, dirname, resolve, relative, isAbsolute } from 'path';
import { fileURLToPath } from 'url';
import { spawnSync } from 'child_process';
import { z } from 'zod';
import { parseServerEnv, type ServerEnv, DEFAULTS, localDashboardUrl, bindDisplayLabel, localOriginRegex, DEFAULT_MODEL_ALIAS_MAP } from './lib/runtime-config.js';
import { createLlmClient, type LlmClient, type LlmRole } from './lib/llm.js';
import { answerWithHermesV2 } from './lib/orchestrator.js';
import { memoryStats, memoryAnalytics, memoryGraph } from './lib/memory.js';
import { listKnownProjects, isKnownProject, projectLabel, projectRoot, projectProfile, resolveProjectFile, HERMES_META_SLUG } from './lib/domain.js';
import { runtimeStateSummary, runtimeLabel, runtimeMode, isRuntimeEnabled } from './lib/runtime-state.js';
import { buildContextPack, summarizeContextPack, type ContextPackRole } from './lib/context-pack.js';
import { runAdvisorLoop } from './lib/advisor-loop.js';
import { buildHandoffProposal, validateHandoff, executionReadiness } from './lib/handoff.js';
import { getLlmMetricsSummary, recordLlmMetricPersist } from './lib/llm-metrics.js';
import { routeTask } from './lib/task-router.js';
import { sanitizePromptInjection } from './lib/redaction.js';
import { getCodeIndex } from './lib/code-index.js';
import { reconcileHighRisk } from './lib/reconcile.js';
import { searchSourcesForTopic, searchSources } from './lib/search.js';
import { getRegistryIndex } from './lib/registry-index.js';
import { storeFeedback } from './lib/memory.js';
import { backupStatus, buildProjectImportFromPath, controlRoomHealth, detectProjectStack, importProject, listProjects as listControlRoomProjects, readAuditEvents, riskLogs, sessions as listControlRoomSessions, tokenMetrics, validateAuditEvent, validateProjectImport, validateProjectPathImport, writeAuditEvent, ingestAuditEventToMemory, learningLoopStatus } from './lib/control-room.js';
import { acknowledgeAlertById, acknowledgeAlertsBulk, createAlert, listAlerts, type AlertSeverity } from './lib/alerts.js';
import { getWorkspaceSession, initWorkspaceSession, switchProject as switchWorkspaceProject, type WorkspaceState, type EventSource } from './lib/workspace-state.js';
import { checkGraphifyStatus, generateGraphifyNotes, graphifyOutputDir, runGraphifyBuild, runGraphifyQuery } from './lib/graphify.js';
import { listScannerReports, readScannerDetail } from './lib/scanners.js';
import { buildMdIndex, resolveProjectRoot } from './lib/md-index.js';
import { recordImplementationEvent, readImplementationEvents } from './lib/impl-events.js';
import { inferExternalWorkerCraftRole, inferExternalWorkerLane, loadHermesLlmRuntimeConfig, planExternalWorkerBatches, type ExternalWorkerRole, type ExternalWorkerTool } from './lib/external-worker.js';
import { bulkAddProviders, deleteProvider, fetch9routerModels, fetchModelsFromEndpoint, getApiKeyById, getApiKeyForGroup, getProviderModels, importModelsForGroup, importModelsForProvider, listProviders, testModelConnection, toggleProvider, toggleProviderGroup, harvestProxies, assignProxiesToKeys, assignProxyToSingleKey, clearProxiesFromKeys, getProxyStats, smokeTestOpenAICompatibleModels } from './lib/nine-router.js';
import {
  connectMysterium,
  disconnectMysterium,
  getMysteriumConfig,
  getMysteriumProxyUrl,
  getMysteriumStatus,
  rotateMysterium,
} from './lib/mysterium.js';
import { modelDiscoverySnapshot, getAllRoles, clearDiscoveryCache } from './lib/model-discovery.js';
import { runExecutorPool, type WorkerPatch } from './lib/executor-pool.js';
import { getPersistedExecutorJob, listPersistedExecutorJobs, persistExecutorPoolRun, listArtifacts, getArtifactDetail, promoteToKnowledge, canPromoteToKnowledge } from './lib/executor-persistence.js';
import { getPersistedAdvisorJob, listPersistedAdvisorJobs } from './lib/advisor-persistence.js';
import { routeAlerts } from './routes/alerts-routes.js';
import { routeExecutor } from './routes/executor-pool-routes.js';
import { routeMysterium } from './routes/mysterium-routes.js';

const env: ServerEnv = parseServerEnv(process.env);

let activeProjectSlug = env.HERMES_PROJECT_SLUG;
const n8nStatusCache = { at: 0, ttlMs: 10_000, value: null as null | object };

const llm = createLlmClient(env.HERMES_ROOT, {
  default: env.HERMES_LLM_MODEL_DEFAULT,
  rag: env.HERMES_LLM_MODEL_RAG,
  audit: env.HERMES_LLM_MODEL_AUDIT,
  reviewer: env.HERMES_LLM_MODEL_REVIEWER,
  planner: env.HERMES_LLM_MODEL_PLANNER,
  executor: env.HERMES_LLM_MODEL_EXECUTOR,
}, { projectSlug: activeProjectSlug });

function meteredLlm(base: LlmClient, opts: { projectId?: string | null; sessionId?: string | null; provider: string }): LlmClient {
  return {
    chat: async (userQuestion: string, context: string, role: LlmRole = 'rag') => {
      const started = Date.now();
      const model = base.modelFor(role);
      const inputTokensEst = Math.round((userQuestion.length + context.length) / 4);
      try {
        const answer = await base.chat(userQuestion, context, role);
        recordLlmMetricPersist({
          role: String(role),
          model,
          provider: opts.provider,
          inputTokensEst,
          outputLength: Math.round((answer?.length || 0) / 4),
          latencyMs: Date.now() - started,
          status: answer ? 'ok' : 'error',
          escalationHops: 0,
          at: new Date().toISOString(),
        }, { databaseUrl: env.HERMES_DATABASE_URL, projectId: opts.projectId || undefined, sessionId: opts.sessionId || undefined });
        return answer;
      } catch (err) {
        recordLlmMetricPersist({
          role: String(role),
          model,
          provider: opts.provider,
          inputTokensEst,
          outputLength: 0,
          latencyMs: Date.now() - started,
          status: 'error',
          escalationHops: 0,
          at: new Date().toISOString(),
        }, { databaseUrl: env.HERMES_DATABASE_URL, projectId: opts.projectId || undefined, sessionId: opts.sessionId || undefined });
        throw err;
      }
    },
    modelFor: (role: LlmRole) => base.modelFor(role),
    escalationFor: (role: LlmRole) => base.escalationFor?.(role) ?? null,
    hasConfig: () => base.hasConfig(),
  };
}

function landingHtml(): string {
  return [
    '<!doctype html><html><head><meta charset="utf-8"><title>Hermes v2 Backend</title>',
    '<style>body{font-family:system-ui;background:#0b0f14;color:#d8e0e8;margin:40px;line-height:1.5}code{background:#151b23;padding:2px 6px;border-radius:6px}</style>',
    '</head><body>',
    '<h1>Hermes v2 Backend</h1>',
    '<p><b>Status:</b> RUNTIME ' + runtimeLabel() + (isRuntimeEnabled() ? ' &#8212; actions evaluated against policy matrix; PM gate still required for writes; no autonomous execution.' : ' &#8212; analysis-only assistant (read-only). No autonomous action, no production write, no auto-fix.') + '</p>',
    '<p>Use an external OpenAI-compatible UI.</p>',
    '<ul>',
    '<li>Base URL: <code>http://' + (env.HERMES_V2_BIND === '0.0.0.0' ? 'localhost' : env.HERMES_V2_BIND) + ':' + port + '/v1</code></li>',
    '<li>Model: <code>hermes-v2</code></li>',
    '<li>Auth: <code>Authorization: Bearer &lt;HE...i>',
    '</ul>',
    '<p><a href="/dashboard" style="color:#7dd3fc">Open Hermes Analytics Dashboard</a></p>',
    '<p>Recommended UI: n8n, NextChat, LobeChat, Chatbot UI, or Open WebUI.</p>',
    '</body></html>',
  ].join('');
}


const __dirname = dirname(fileURLToPath(import.meta.url));
const DASHBOARD_DIR = join(__dirname, 'dashboard');
function isValidAbsPath(p: string | undefined): p is string {
  if (!p) return false;
  // reject corrupted Windows paths like "D:Applaragon..." (drive letter without separator)
  if (/^[A-Za-z]:[^\\/]/.test(p)) return false;
  return existsSync(p);
}
const HERMES_REPO_ROOT = isValidAbsPath(env.HERMES_ROOT) ? env.HERMES_ROOT : join(__dirname, '..', '..', '..');


function analyticsDashboardHtml(): string {
  try {
    return readFileSync(join(DASHBOARD_DIR, 'index.html'), 'utf8');
  } catch {
    return '<!doctype html><html><head><title>Hermes Dashboard</title></head><body style="background:#0a0e14;color:#e2e8f0;font-family:system-ui;padding:40px"><h1>Dashboard not found</h1><p style="color:#94a3b8">Missing dashboard/index.html. Rebuild dashboard assets.</p></body></html>';
  }
}

function serveStatic(pathname: string): { body: string; contentType: string } | null {
  const normalized = pathname.replace(/^\/dashboard\//, '').replace(/\.\./g, '');
  const allowed = ['index.html', 'dashboard.css', 'dashboard.js', 'dashboard-memory-graph.js'];
  if (!allowed.includes(normalized)) return null;
  try {
    const body = readFileSync(join(DASHBOARD_DIR, normalized), 'utf8');
    const ext = extname(normalized);
    const mimes: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'application/javascript; charset=utf-8' };
    return { body, contentType: mimes[ext] || 'text/plain' };
  } catch { return null; }
}


class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

const MAX_BODY_BYTES = Math.max(1024, Number(env.HERMES_V2_MAX_BODY_BYTES) || 262144);
const MAX_MESSAGE_CHARS = Math.max(256, Number(env.HERMES_V2_MAX_MESSAGE_CHARS) || 16000);
const TRUST_PROXY = env.HERMES_V2_TRUST_PROXY === 'true';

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

const OPENAI_MODEL_ID = 'hermes-v2';

type ChatMessage = { role: 'system' | 'user' | 'assistant'; content: string | Array<{ type?: string; text?: string }> };

function validateMessages(value: unknown): ChatMessage[] {
  if (!Array.isArray(value)) throw new HttpError(400, 'messages must be an array');
  if (value.length === 0 || value.length > 40) throw new HttpError(400, 'messages must contain 1..40 items');
  return value.map((item, index) => {
    if (!item || typeof item !== 'object') throw new HttpError(400, `messages[${index}] must be an object`);
    const raw = item as { role?: unknown; content?: unknown };
    if (raw.role !== 'system' && raw.role !== 'user' && raw.role !== 'assistant') throw new HttpError(400, `messages[${index}].role is invalid`);
    if (typeof raw.content === 'string') {
      if (raw.content.length > MAX_MESSAGE_CHARS) throw new HttpError(413, `messages[${index}].content too large`);
      return { role: raw.role, content: raw.content };
    }
    if (Array.isArray(raw.content)) {
      const parts = raw.content.map((part, partIndex) => {
        if (!part || typeof part !== 'object') throw new HttpError(400, `messages[${index}].content[${partIndex}] must be an object`);
        const text = (part as { text?: unknown }).text;
        if (typeof text !== 'string') throw new HttpError(400, `messages[${index}].content[${partIndex}].text must be a string`);
        if (text.length > MAX_MESSAGE_CHARS) throw new HttpError(413, `messages[${index}].content[${partIndex}].text too large`);
        return { type: typeof (part as { type?: unknown }).type === 'string' ? String((part as { type?: unknown }).type) : 'text', text };
      });
      return { role: raw.role, content: parts };
    }
    throw new HttpError(400, `messages[${index}].content is invalid`);
  });
}

function lastUserMessage(messages: ChatMessage[] | undefined): string {
  if (!Array.isArray(messages)) return '';
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message.role !== 'user') continue;
    if (typeof message.content === 'string') return message.content.trim();
    const text = message.content.map((part) => part.text || '').join(' ').trim();
    if (text) return text;
  }
  return '';
}

async function runHermes(question: string, messages?: ChatMessage[], projectSlugOverride?: string, llmOverride?: LlmClient) {
  return answerWithHermesV2(question, {
    hermesRoot: env.HERMES_ROOT,
    databaseUrl: env.HERMES_DATABASE_URL,
    projectSlug: projectSlugOverride || activeProjectSlug,
    llm: llmOverride || llm,
    messages,
    pmApproved: false,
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
  const headerToken = String(req.headers['x-hermes-session'] || '').trim();
  if (headerToken) return headerToken;
  if (body && typeof body.sessionId === 'string' && body.sessionId.trim()) return body.sessionId.trim();
  if (body && body.sessionId && typeof body.sessionId === 'object') return null;
  return null;
}

function inferEventSource(req: import('http').IncomingMessage, body?: { source?: unknown } | null): EventSource {
  const bodySource = body && typeof body.source === 'string' ? body.source.toLowerCase() : '';
  if (bodySource === 'n8n' || bodySource === 'telegram' || bodySource === 'openwebui' || bodySource === 'cli') return bodySource as EventSource;
  const headerSource = String(req.headers['x-hermes-source'] || '').toLowerCase();
  if (headerSource === 'n8n' || headerSource === 'telegram' || headerSource === 'openwebui' || headerSource === 'cli') return headerSource as EventSource;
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

  if (!env.HERMES_DATABASE_URL) {
    if (explicitSlug && explicitSlug !== activeProjectSlug) {
      throw new HttpError(503, 'project scope override requested but workspace DB is unavailable');
    }
    return { sessionToken: null, projectSlug: activeProjectSlug, source, session: null, reason: 'db_unavailable' };
  }

  if (token) {
    try {
      const session = await getWorkspaceSession(token, env.HERMES_DATABASE_URL);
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
      // Token provided but expired/not-found → ignore and fall through to auto-init
    } catch (err) {
      if (err instanceof HttpError) throw err;
      if (process.env.HERMES_DEBUG) console.warn('Hermes resolveSession: token lookup failed', err instanceof Error ? err.message : String(err));
    }
  }

  // Auto-init for HTTP sources (n8n / Dashboard / OpenWebUI). Best-effort.
  if (options.autoInit !== false) {
    try {
      const session = await initWorkspaceSession({
        databaseUrl: env.HERMES_DATABASE_URL,
        source,
        projectSlug: explicitSlug || activeProjectSlug,
        hermesRoot: env.HERMES_ROOT,
      });
      // sessionId here is the DB id; we expose session_token via separate endpoint if needed.
      return { sessionToken: session.sessionId, projectSlug: session.activeProject, source, session, reason: 'auto_init' };
    } catch (err) {
      if (process.env.HERMES_DEBUG) console.warn('Hermes resolveSession: auto-init failed', err instanceof Error ? err.message : String(err));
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
  const header = String(req.headers['x-hermes-debug'] || '').toLowerCase();
  return url.searchParams.get('debug') === '1' || header === '1' || header === 'true';
}

function riskBadge(result: Awaited<ReturnType<typeof runHermes>>): string | null {
  const reconcileLine = result.reconcile?.oneLine || '';
  const ownershipFlag = result.ownership?.pmGateRequired ? 'Gate: PM review required' : '';
  if (/blocked|needs_pm|CONFLICT|STALE|MD_ONLY_UNVERIFIED/i.test(reconcileLine) || ownershipFlag) {
    return [reconcileLine, ownershipFlag].filter(Boolean).join('\n');
  }
  return null;
}

function splitFooter(answer: string): { body: string; footer: string | null } {
  const marker = /\n\nsubjectProject\s*:/;
  const match = answer.match(marker);
  if (!match || match.index === undefined) return { body: answer, footer: null };
  return { body: answer.slice(0, match.index).trimEnd(), footer: answer.slice(match.index + 2).trim() };
}

function presentAnswer(result: Awaited<ReturnType<typeof runHermes>>, req: import('http').IncomingMessage, opts: { source?: string; wantsDetail?: boolean } = {}): { answer: string; footer: string | null; debug: boolean } {
  const { body, footer } = splitFooter(result.answer);
  const debug = wantsDebug(req);
  const source = opts.source || 'unknown';
  const isDashboard = source === 'dashboard' || source === 'n8n' || source === 'chat';
  const wantsDetail = opts.wantsDetail || debug;
  const badge = riskBadge(result);
  if (debug) return { answer: result.answer, footer, debug: true };
  if (isDashboard && !wantsDetail) {
    // Dashboard default: clean answer like Telegram; no evidence footer unless detail mode
    return { answer: body, footer: null, debug: false };
  }
  return { answer: [body, badge].filter(Boolean).join('\n\n'), footer, debug: false };
}

// Phase 4: optional multi-stage advisor enrichment for high-complexity chat questions.
// Default OFF (HERMES_ADVISOR_IN_CHAT) to keep latency/cost predictable; PM opt-in only.
const ADVISOR_IN_CHAT = (process.env.HERMES_ADVISOR_IN_CHAT ?? 'false').toLowerCase() === 'true';

async function maybeAdvisorEnrich(question: string): Promise<{ verdict: string; reason: string; stages: Array<{ role: string; status: string }> } | null> {
  if (!ADVISOR_IN_CHAT) return null;
  try {
    const pack = buildContextPack({ hermesRoot: env.HERMES_ROOT, projectSlug: activeProjectSlug, userInput: question, role: 'planner' });
    const route = routeTask({ userInput: question, mission: pack.mission.classification, evidence: pack.evidence.hits, memoryHit: false });
    if (route.complexity !== 'high' && route.complexity !== 'execution') return null;
    const advisor = await runAdvisorLoop({ pack, llm, route });
    return { verdict: advisor.verdict, reason: advisor.reason, stages: advisor.stages.map((s) => ({ role: s.role, status: s.status })) };
  } catch {
    return null;
  }
}

type AdvisorJobStatus = 'accepted' | 'running' | 'partial' | 'complete' | 'error';
type AdvisorJobState = {
  id: string;
  status: AdvisorJobStatus;
  input: string;
  mode: 'team_review' | 'execution' | 'custom';
  roles: string[];
  parallel: boolean;
  createdAt: string;
  updatedAt: string;
  projectSlug: string;
  source: string;
  pmApproved?: boolean;
  approvalScope?: string;
  strictWorkerJson?: boolean;
  artifactOnly?: boolean;
  safeExecutor?: boolean;
  applyPatches?: boolean;
  allowedFiles?: string[];
  autoLoop?: boolean;
  maxLoops?: number;
  forcedCommands?: string[];
  externalWorkers?: boolean;
  requestedModelOverrides?: Record<string, string>;
  summary?: string;
  route?: Record<string, unknown>;
  verdict?: string;
  reason?: string;
  blockedByMission?: boolean;
  stages: Array<Record<string, unknown>>;
  authority?: Record<string, unknown>;
  runtime?: ReturnType<typeof runtimeStateSummary>;
  error?: string;
  queuedAt?: string;
  startedAt?: string;
  finishedAt?: string;
  queuePosition?: number;
  concurrency?: { maxActiveBatches: number; activeBatches: number; queueDepth: number };
  slotIndex?: number;
  modelOverrides?: Record<string, string>;
};

const advisorJobs = new Map<string, AdvisorJobState>();
const ADVISOR_JOB_TTL_MS = Math.max(60_000, Number(process.env.HERMES_ADVISOR_JOB_TTL_MS) || 3_600_000);
function advisorConcurrencyConfig(): { maxActiveBatches: number; maxQueueDepth: number } {
  let configured: { maxActiveBatches?: unknown; maxQueueDepth?: unknown } = {};
  try {
    const configPath = join(env.HERMES_ROOT, 'config', 'hermes-llm.json');
    if (existsSync(configPath)) {
      const parsed = JSON.parse(readFileSync(configPath, 'utf8')) as { parallel?: { maxActiveBatches?: unknown; maxQueueDepth?: unknown } };
      configured = parsed.parallel || {};
    }
  } catch {
    configured = {};
  }
  const maxActiveBatches = Math.max(1, Math.min(3, Number(process.env.HERMES_ADVISOR_MAX_ACTIVE_BATCHES || configured.maxActiveBatches) || 2));
  const maxQueueDepth = Math.max(0, Math.min(50, Number(process.env.HERMES_ADVISOR_MAX_QUEUE_DEPTH || configured.maxQueueDepth) || 20));
  return { maxActiveBatches, maxQueueDepth };
}
let activeAdvisorBatches = 0;
const activeAdvisorProjectLocks = new Set<string>();
const advisorQueue: Array<{ job: AdvisorJobState; role: ContextPackRole; timeoutMs: number }> = [];

function advisorJobNeedsProjectLock(job: AdvisorJobState): boolean {
  return Boolean(job.pmApproved && (job.applyPatches || job.safeExecutor));
}

function cleanupAdvisorJobs(): void {
  const cutoff = Date.now() - ADVISOR_JOB_TTL_MS;
  for (const [id, job] of advisorJobs.entries()) {
    if (Date.parse(job.updatedAt) < cutoff) advisorJobs.delete(id);
  }
}

setInterval(cleanupAdvisorJobs, 60_000);

function advisorRolesFromBody(body: { roles?: unknown; mode?: unknown }): { mode: 'team_review' | 'execution' | 'custom'; roles: string[] } {
  const allowed = new Set(['architect', 'planner', 'executor', 'reviewer', 'qa', 'audit', 'general', 'composer', 'composer_judge_primary', 'composer_judge_secondary', 'composer_judge_tertiary']);
  if (Array.isArray(body.roles) && body.roles.length) {
    const roles = body.roles.map((r) => String(r)).filter((r) => allowed.has(r)).slice(0, 6);
    if (!roles.length) throw new HttpError(400, 'roles must include at least one allowed role');
    return { mode: 'custom', roles };
  }
  const mode = body.mode === 'execution' ? 'execution' : 'team_review';
  return { mode, roles: mode === 'execution' ? ['architect', 'planner', 'executor', 'reviewer', 'audit'] : ['reviewer', 'audit', 'qa'] };
}

function advisorQueueSnapshot(): { maxActiveBatches: number; activeBatches: number; queueDepth: number } {
  const { maxActiveBatches } = advisorConcurrencyConfig();
  return { maxActiveBatches, activeBatches: activeAdvisorBatches, queueDepth: advisorQueue.length };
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
  const config = loadHermesLlmRuntimeConfig(env.HERMES_ROOT);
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
    const lineup = planExternalWorkerBatches({ hermesRoot: env.HERMES_ROOT, role, task: '', maxBatches: config.parallel?.maxActiveBatches || 2 });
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
    configPath: 'config/hermes-llm.json',
    configFound: existsSync(join(env.HERMES_ROOT, 'config', 'hermes-llm.json')),
    readOnly: true,
    note: 'Dashboard shows sanitized runtime config and preview only. No API keys returned. No config writes yet.',
    concurrency: advisorQueueSnapshot(),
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

function sanitizeExternalWorkerRole(value: unknown): ExternalWorkerRole {
  return typeof value === 'string' && value.trim() ? value.trim() : 'executor';
}

function sanitizeExternalWorkerTools(value: unknown): ExternalWorkerTool[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const allowed = new Set(['opencode', 'claude-code']);
  const tools = value.filter((tool): tool is ExternalWorkerTool => typeof tool === 'string' && allowed.has(tool)).slice(0, 2);
  return tools.length ? tools : undefined;
}

function appendAdvisorJobLog(event: Record<string, unknown>): void {
  try {
    const dir = join(env.HERMES_ROOT, 'Hermes', 'evidence', 'advisor-runs');
    mkdirSync(dir, { recursive: true });
    appendFileSync(join(dir, 'job-log.jsonl'), JSON.stringify({ at: new Date().toISOString(), ...event }) + '\n', 'utf8');
  } catch {
    // best-effort runtime visibility only
  }
}

function refreshAdvisorQueuePositions(): void {
  advisorQueue.forEach((entry, index) => {
    entry.job.queuePosition = index + 1;
    entry.job.concurrency = advisorQueueSnapshot();
    entry.job.updatedAt = new Date().toISOString();
  });
}

function drainAdvisorQueue(): void {
  const { maxActiveBatches } = advisorConcurrencyConfig();
  while (activeAdvisorBatches < maxActiveBatches && advisorQueue.length > 0) {
    const index = advisorQueue.findIndex((entry) => !advisorJobNeedsProjectLock(entry.job) || !activeAdvisorProjectLocks.has(entry.job.projectSlug));
    if (index < 0) break;
    const [next] = advisorQueue.splice(index, 1);
    if (!next) break;
    next.job.queuePosition = undefined;
    runAdvisorJob(next.job, next.role, next.timeoutMs);
  }
  refreshAdvisorQueuePositions();
}

function enqueueAdvisorJob(job: AdvisorJobState, role: ContextPackRole, timeoutMs: number): void {
  const { maxActiveBatches, maxQueueDepth } = advisorConcurrencyConfig();
  job.queuedAt = new Date().toISOString();
  const locked = advisorJobNeedsProjectLock(job) && activeAdvisorProjectLocks.has(job.projectSlug);
  if (!locked && activeAdvisorBatches < maxActiveBatches) {
    runAdvisorJob(job, role, timeoutMs);
    return;
  }
  if (advisorQueue.length >= maxQueueDepth) {
    job.status = 'error';
    job.error = 'advisor queue full';
    job.concurrency = advisorQueueSnapshot();
    job.updatedAt = new Date().toISOString();
    return;
  }
  advisorQueue.push({ job, role, timeoutMs });
  job.status = 'accepted';
  job.queuePosition = advisorQueue.length;
  job.concurrency = advisorQueueSnapshot();
  job.updatedAt = new Date().toISOString();
}

function advisorRoleModelOverrides(roles: string[], slotIndex: number): Record<string, string> {
  try {
    const configPath = join(env.HERMES_ROOT, 'config', 'hermes-llm.json');
    if (!existsSync(configPath)) return {};
    const parsed = JSON.parse(readFileSync(configPath, 'utf8')) as { parallel?: { roles?: Record<string, string[]> } };
    const pools = parsed.parallel?.roles || {};
    const out: Record<string, string> = {};
    for (const r of roles) {
      const pool = Array.isArray(pools[r]) ? pools[r].filter((m): m is string => typeof m === 'string' && m.trim().length > 0) : [];
      if (pool.length) out[r] = pool[slotIndex % pool.length];
    }
    return out;
  } catch {
    return {};
  }
}

function runAdvisorJob(job: AdvisorJobState, role: ContextPackRole, timeoutMs: number): void {
  const slotIndex = activeAdvisorBatches;
  activeAdvisorBatches += 1;
  const lockedProject = advisorJobNeedsProjectLock(job) ? job.projectSlug : null;
  if (lockedProject) activeAdvisorProjectLocks.add(lockedProject);
  job.concurrency = advisorQueueSnapshot();
  setTimeout(async () => {
    try {
      job.status = 'running';
      job.startedAt = new Date().toISOString();
      job.updatedAt = job.startedAt;
      job.concurrency = advisorQueueSnapshot();
      const pack = buildContextPack({ hermesRoot: env.HERMES_ROOT, projectSlug: job.projectSlug, userInput: job.input, role, pmApproved: job.pmApproved, approvalScope: job.approvalScope ?? undefined });
      const route = routeTask({ userInput: job.input, mission: pack.mission.classification, evidence: pack.evidence.hits, memoryHit: false });
      job.summary = summarizeContextPack(pack);
      job.route = { complexity: route.complexity, primaryRole: route.primaryRole, escalateTo: route.escalateTo, maxIterations: route.maxIterations, verdict: route.verdict, reason: route.reason };
      job.authority = pack.authority;
      job.runtime = runtimeStateSummary();
      const pipeline = job.roles.map((r) => ({ role: r as any, timeoutMs, required: true, fallback: 'escalate' as const }));
      const jobLlm = createLlmClient(env.HERMES_ROOT, {
        default: env.HERMES_LLM_MODEL_DEFAULT,
        rag: env.HERMES_LLM_MODEL_RAG,
        audit: env.HERMES_LLM_MODEL_AUDIT,
        reviewer: env.HERMES_LLM_MODEL_REVIEWER,
        planner: env.HERMES_LLM_MODEL_PLANNER,
        executor: env.HERMES_LLM_MODEL_EXECUTOR,
      }, { projectSlug: job.projectSlug });
      const modelOverrides = Object.keys(job.requestedModelOverrides || {}).length
        ? job.requestedModelOverrides || {}
        : advisorRoleModelOverrides(job.roles, slotIndex);
      job.slotIndex = slotIndex;
      job.modelOverrides = modelOverrides;
      job.updatedAt = new Date().toISOString();
      console.info(`[advisor-job] ${job.id} slot=${slotIndex} roles=${job.roles.join(',')} models=${JSON.stringify(modelOverrides)}`);
      appendAdvisorJobLog({ event: 'start', jobId: job.id, projectSlug: job.projectSlug, slotIndex, roles: job.roles, modelOverrides, concurrency: job.concurrency });
      for (const [overrideRole, model] of Object.entries(modelOverrides)) jobLlm.overrideModel?.(overrideRole, model);
      const result = await runAdvisorLoop({
        pack,
        llm: jobLlm,
        pipeline,
        parallel: job.parallel,
        pmApproved: job.pmApproved,
        approvalScope: job.approvalScope,
        strictWorkerJson: job.strictWorkerJson,
        artifactOnly: job.artifactOnly,
        safeExecutor: job.safeExecutor,
        applyPatches: job.applyPatches,
        allowedFiles: job.allowedFiles,
        autoLoop: job.autoLoop,
        maxLoops: job.maxLoops,
        forcedCommands: job.forcedCommands,
        externalWorkers: job.externalWorkers,
        runId: job.id,
      });
      job.verdict = result.verdict;
      job.reason = result.reason;
      job.blockedByMission = result.blockedByMission;
      job.stages = result.stages.map((stage) => ({ ...stage }));
      const degraded = result.stages.some((stage) => stage.status === 'timeout' || stage.status === 'error');
      job.status = degraded ? 'partial' : 'complete';
      job.finishedAt = new Date().toISOString();
      job.updatedAt = job.finishedAt;
      appendAdvisorJobLog({
        event: 'finish',
        jobId: job.id,
        projectSlug: job.projectSlug,
        slotIndex: job.slotIndex,
        status: job.status,
        verdict: job.verdict,
        stages: job.stages.map((stage) => ({
          role: stage.role,
          status: stage.status,
          model: stage.model,
          durationMs: stage.durationMs,
          attempts: stage.attempts,
        })),
      });
    } catch (err) {
      job.status = 'error';
      job.error = err instanceof Error ? err.message : String(err);
      job.finishedAt = new Date().toISOString();
      job.updatedAt = job.finishedAt;
      appendAdvisorJobLog({ event: 'error', jobId: job.id, projectSlug: job.projectSlug, slotIndex: job.slotIndex, error: job.error });
    } finally {
      activeAdvisorBatches = Math.max(0, activeAdvisorBatches - 1);
      if (lockedProject) activeAdvisorProjectLocks.delete(lockedProject);
      job.concurrency = advisorQueueSnapshot();
      drainAdvisorQueue();
    }
  }, 0);
}

const ALLOWED_ORIGINS = env.HERMES_V2_ALLOWED_ORIGIN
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

const API_TOKEN = env.HERMES_V2_API_TOKEN.trim();
const RATE_LIMIT = Math.max(0, Number(env.HERMES_V2_RATE_LIMIT_PER_MINUTE) || 0);
const COMPOSE_RATE_LIMIT = Math.max(0, Number(process.env.HERMES_V2_COMPOSE_RATE_LIMIT_PER_MINUTE) || 20);
const STREAM_CHUNK_SIZE = Math.max(8, Number(env.HERMES_V2_STREAM_CHUNK_SIZE) || 80);
const STREAM_DELAY_MS = Math.max(0, Number(env.HERMES_V2_STREAM_DELAY_MS) || 0);

function constantTimeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

function authorized(req: import('http').IncomingMessage): boolean {
  if (!API_TOKEN) return false;
  const header = req.headers['authorization'];
  if (!header) return false;
  const token = Array.isArray(header) ? header[0] : header;
  return constantTimeEqual(token, `Bearer ${API_TOKEN}`) || constantTimeEqual(token, API_TOKEN);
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

// M3: per-route rate limit untuk endpoint compose/handoff (light pipeline tetap rentan DoS).
const composeBuckets = new Map<string, { count: number; resetAt: number }>();
function composeRateLimited(req: import('http').IncomingMessage): boolean {
  if (COMPOSE_RATE_LIMIT <= 0) return false;
  const key = clientIp(req);
  const now = Date.now();
  const bucket = composeBuckets.get(key);
  if (!bucket || now >= bucket.resetAt) {
    composeBuckets.set(key, { count: 1, resetAt: now + 60_000 });
    return false;
  }
  bucket.count += 1;
  return bucket.count > COMPOSE_RATE_LIMIT;
}

// Cleanup stale rate limit buckets every 60 seconds
setInterval(() => {
  const now = Date.now();
  for (const [key, bucket] of rateBuckets.entries()) {
    if (now >= bucket.resetAt) rateBuckets.delete(key);
  }
  for (const [key, bucket] of composeBuckets.entries()) {
    if (now >= bucket.resetAt) composeBuckets.delete(key);
  }
}, 60_000);

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function chunkText(text: string, size: number): string[] {
  const chunks: string[] = [];
  for (let i = 0; i < text.length; i += size) chunks.push(text.slice(i, i + size));
  return chunks.length ? chunks : [''];
}

function isMissingRelationError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /relation ".+" does not exist/i.test(msg);
}

function controlRoomDbUnavailable(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return isMissingRelationError(err) || /HERMES_DATABASE_URL is required|connection|ECONNREFUSED|password authentication failed/i.test(msg);
}

function emptyTokenMetrics(projectSlug: string | undefined, days: number) {
  return { projectSlug, days, summary: { totalInput: 0, totalOutput: 0, totalCalls: 0, avgLatency: 0, byRole: {} }, safety: { executorCalls: 0, errors: 0, timeouts: 0 }, schemaReady: false, migrationRequired: 'architecture/db/migrations/2026-06-08_workspace_sessions_llm_metrics.sql' };
}

const PROTECTED_PREFIXES = ['/v1/', '/api/ask', '/api/chat', '/chat/completions', '/api/models', '/models', '/api/memory', '/api/analytics', '/api/compose', '/api/advisor', '/api/external-workers', '/api/external-workers/models', '/api/external-workers/discovery-cache-clear', '/api/external-workers/wiring-update', '/api/9router', '/api/mysterium', '/api/handoff', '/api/llm-metrics', '/api/project', '/api/projects', '/api/session', '/api/sessions', '/api/metrics', '/api/audit', '/api/risk', '/api/control-room', '/api/reconcile', '/api/feedback', '/api/smoke', '/api/dashboard', '/api/artifacts', '/api/executor-pool', '/api/alerts', '/api/scanners', '/api/graphify', '/api/browse-dirs', '/api/storage', '/api/signal', '/api/md-index', '/api/impl-events', '/api/governance', '/api/n8n'];

function requiresProtection(url: string): boolean {
  return PROTECTED_PREFIXES.some((prefix) => url.startsWith(prefix));
}

type SmokeChecklistItem = { label: string; checked: boolean };

function smartposRepoRoot(): string {
  // Backward-compat shim for SmartPOS-only sites. Prefer per-project resolution.
  const root = projectRoot(DEFAULTS.PROJECT_SLUG);
  if (root) return root;
  // Last-ditch fallback: file-relative sibling of Hermes repo (no env dependency).
  return join(HERMES_REPO_ROOT, '..', DEFAULTS.PROJECT_SLUG);
}

function resolveProjectRootSafe(slug: string): string {
  const root = projectRoot(slug);
  if (root) return root;
  if (slug === DEFAULTS.PROJECT_SLUG) return smartposRepoRoot();
  if (slug === HERMES_META_SLUG) return HERMES_REPO_ROOT;
  // unknown -> sibling fallback (will likely not exist; caller should handle)
  return join(HERMES_REPO_ROOT, '..', slug);
}

function readJsonFileSafe(path: string): unknown | null {
  try {
    if (!existsSync(path)) return null;
    return JSON.parse(readFileSync(path, 'utf8')) as unknown;
  } catch {
    return null;
  }
}

function latestReportFile(dir: string, prefix: string): string | null {
  try {
    if (!existsSync(dir)) return null;
    const files = readdirSync(dir)
      .filter((name) => name.startsWith(prefix) && name.endsWith('.json'))
      .map((name) => join(dir, name))
      .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
    return files[0] || null;
  } catch {
    return null;
  }
}

function smokeChecklistSummary(slug: string = DEFAULTS.PROJECT_SLUG) {
  const profile = projectProfile(slug);
  const rel = profile?.smokeChecklist ?? null;
  const path = resolveProjectFile(slug, rel);
  if (!path || !existsSync(path)) return { path: path || null, exists: false, total: 0, checked: 0, pending: 0, items: [] as SmokeChecklistItem[], mtime: null as string | null };
  const stat = statSync(path);
  const lines = readFileSync(path, 'utf8').split(/\r?\n/);
  const items = lines
    .map((line) => line.match(/^\s*- \[([ xX])]\s+(.+)$/))
    .filter((match): match is RegExpMatchArray => Boolean(match))
    .map((match) => ({ checked: match[1].toLowerCase() === 'x', label: match[2].trim() }));
  const checked = items.filter((item) => item.checked).length;
  return { path, exists: true, total: items.length, checked, pending: items.length - checked, items, mtime: stat.mtime.toISOString() };
}

// ── Enhanced Smoke Checklist Parser (v2) ─────────────────────────────────────

type SmokeSectionGroup = { label: string; items: SmokeChecklistItem[] };
type SmokeSection = {
  id: string;
  title: string;
  goal?: string;
  groups: SmokeSectionGroup[];
  notes?: { result?: string; screenshot?: string };
  signoff?: Record<string, string>;
};
type SmokeChecklistV2 = {
  path: string | null;
  exists: boolean;
  mtime: string | null;
  totalItems: number;
  checkedItems: number;
  sections: SmokeSection[];
};

function parseSmokeChecklistV2(slug: string = DEFAULTS.PROJECT_SLUG): SmokeChecklistV2 {
  const profile = projectProfile(slug);
  const rel = profile?.smokeChecklist ?? null;
  const path = resolveProjectFile(slug, rel);
  if (!path || !existsSync(path)) {
    return { path: path || null, exists: false, mtime: null, totalItems: 0, checkedItems: 0, sections: [] };
  }
  const stat = statSync(path);
  const raw = readFileSync(path, 'utf8');
  const lines = raw.split(/\r?\n/);

  const sections: SmokeSection[] = [];
  let current: SmokeSection | null = null;
  let currentGroupLabel: string | null = null;
  let sectionCounter = 0;

  function makeId(title: string): string {
    const m = title.match(/Smoke\s+(\d+)/i);
    if (m) return `smoke-${m[1]}`;
    if (/environment/i.test(title)) return 'env';
    if (/final/i.test(title)) return 'final';
    return `section-${++sectionCounter}`;
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    // Section header (## ...)
    const h2 = line.match(/^##\s+(.+)$/);
    if (h2) {
      const title = h2[1].trim();
      current = { id: makeId(title), title, groups: [], notes: {} };
      currentGroupLabel = null;
      sections.push(current);
      continue;
    }

    // Goal line
    if (current && /^Goal:\s*/i.test(line.trim())) {
      current.goal = line.replace(/^Goal:\s*/i, '').trim();
      continue;
    }

    // Group label (Steps:, PASS:, Safe manual variant:, Optional disruptive variant:, Expected status:, Observe during ...:, Light check:, Full check:, PM sign-off:)
    const groupMatch = line.match(/^(Steps|PASS|Safe manual variant|Optional disruptive variant|Expected status|Observe during[^:]*|Light check|Full check|PM sign-off)\s*:\s*$/i);
    if (groupMatch && current) {
      currentGroupLabel = groupMatch[1].trim();
      if (!current.groups.find(g => g.label.toLowerCase() === currentGroupLabel!.toLowerCase())) {
        current.groups.push({ label: currentGroupLabel!, items: [] });
      }
      continue;
    }

    // Checklist item
    const checkMatch = line.match(/^\s*- \[([ xX])]\s+(.+)$/);
    if (checkMatch && current) {
      const label = checkMatch[2].trim();
      const checked = checkMatch[1].toLowerCase() === 'x';
      // Find or create group
      let group = currentGroupLabel
        ? current.groups.find(g => g.label.toLowerCase() === currentGroupLabel!.toLowerCase())
        : current.groups.length > 0 ? current.groups[current.groups.length - 1] : null;
      if (!group) {
        group = { label: 'Items', items: [] };
        current.groups.push(group);
      }
      group.items.push({ label, checked });
      continue;
    }

    // Notes fields (Result:, Screenshot:)
    if (current) {
      const resultMatch = line.match(/^-\s*Result:\s*(.*)$/);
      if (resultMatch) {
        if (!current.notes) current.notes = {};
        current.notes.result = resultMatch[1].trim() || undefined;
        continue;
      }
      const screenshotMatch = line.match(/^-\s*Screenshot(?:\/log)?:\s*(.*)$/);
      if (screenshotMatch) {
        if (!current.notes) current.notes = {};
        current.notes.screenshot = screenshotMatch[1].trim() || undefined;
        continue;
      }
      // PM sign-off fields (Date:, Tester:, Verdict:)
      if (/^PM sign-off/i.test(line)) {
        currentGroupLabel = 'PM sign-off';
        if (!current.groups.find(g => g.label === 'PM sign-off')) {
          current.groups.push({ label: 'PM sign-off', items: [] });
        }
        continue;
      }
      const signoffField = line.match(/^-\s*(Date|Tester|Verdict):\s*(.*)$/);
      if (signoffField && currentGroupLabel === 'PM sign-off') {
        if (!current.signoff) current.signoff = {};
        current.signoff[signoffField[1].toLowerCase()] = signoffField[2].trim();
        continue;
      }
    }
  }

  let totalItems = 0;
  let checkedItems = 0;
  for (const s of sections) {
    for (const g of s.groups) {
      totalItems += g.items.length;
      checkedItems += g.items.filter(i => i.checked).length;
    }
  }

  return { path, exists: true, mtime: stat.mtime.toISOString(), totalItems, checkedItems, sections };
}

function rebuildSmokeChecklistMd(sections: SmokeSection[]): string {
  const lines: string[] = [];
  lines.push('# SmartPOS Restaurant Runtime — Manual Smoke Checklist');
  lines.push('');
  lines.push('Last updated: ' + new Date().toISOString().slice(0, 10));
  lines.push('Owner: PM / manual tester');
  lines.push('Branch: `feature/smartpos-redesign`');
  lines.push('Purpose: PM can smoke when ready without blocking agent audit/execution. Tick results one by one.');
  lines.push('');
  lines.push('## Rules');
  lines.push('');
  lines.push('- This checklist is product/UI smoke. `tsc PASS` is not enough.');
  lines.push('- Test as real user, not only static scanner.');
  lines.push('- If fail, record:');
  lines.push('  - route');
  lines.push('  - role');
  lines.push('  - exact click path');
  lines.push('  - expected vs actual');
  lines.push('  - screenshot or console/network note');
  lines.push('- Do not mark PASS if page only compiles but flow feels broken.');

  for (const section of sections) {
    lines.push('');
    lines.push(`## ${section.title}`);
    if (section.goal) {
      lines.push('');
      lines.push(`Goal: ${section.goal}`);
    }
    for (const group of section.groups) {
      // Special handling for PM sign-off
      if (group.label === 'PM sign-off') {
        lines.push('');
        lines.push('PM sign-off:');
        if (section.signoff) {
          lines.push(`- Date: ${section.signoff.date || ''}`);
          lines.push(`- Tester: ${section.signoff.tester || ''}`);
          lines.push(`- Verdict: ${section.signoff.verdict || ''}`);
        } else {
          lines.push('- Date:');
          lines.push('- Tester:');
          lines.push('- Verdict: PASS / NEEDS_FIX / BLOCKED');
        }
        continue;
      }
      lines.push('');
      lines.push(`${group.label}:`);
      for (const item of group.items) {
        lines.push(`- [${item.checked ? 'x' : ' '}] ${item.label}`);
      }
    }
    // Notes
    if (section.notes && (section.notes.result !== undefined || section.notes.screenshot !== undefined)) {
      lines.push('');
      lines.push('Notes:');
      lines.push(`- Result: ${section.notes.result || ''}`);
      lines.push(`- Screenshot: ${section.notes.screenshot || ''}`);
    }
  }

  return lines.join('\n');
}

function smokeChecklistV2Payload(slug: string = DEFAULTS.PROJECT_SLUG): SmokeChecklistV2 {
  return parseSmokeChecklistV2(slug);
}

function toggleSmokeChecklistItem(slug: string, sectionId: string, groupLabel: string, itemIndex: number, checked: boolean): SmokeChecklistV2 {
  const parsed = parseSmokeChecklistV2(slug);
  const section = parsed.sections.find(s => s.id === sectionId);
  if (!section) throw new HttpError(404, `section '${sectionId}' not found`);
  const group = section.groups.find(g => g.label === groupLabel);
  if (!group) throw new HttpError(404, `group '${groupLabel}' not found in section '${sectionId}'`);
  if (itemIndex < 0 || itemIndex >= group.items.length) throw new HttpError(400, `item index ${itemIndex} out of range`);
  group.items[itemIndex].checked = checked;

  const profile = projectProfile(slug);
  const rel = profile?.smokeChecklist ?? null;
  const path = resolveProjectFile(slug, rel);
  if (!path) throw new HttpError(500, 'checklist path not configured');
  const newMd = rebuildSmokeChecklistMd(parsed.sections);
  writeFileSync(path, newMd, 'utf8');
  return parseSmokeChecklistV2(slug);
}

function updateSmokeChecklistNotes(slug: string, sectionId: string, notes: { result?: string; screenshot?: string }): SmokeChecklistV2 {
  const parsed = parseSmokeChecklistV2(slug);
  const section = parsed.sections.find(s => s.id === sectionId);
  if (!section) throw new HttpError(404, `section '${sectionId}' not found`);
  if (!section.notes) section.notes = {};
  if (notes.result !== undefined) section.notes.result = notes.result;
  if (notes.screenshot !== undefined) section.notes.screenshot = notes.screenshot;

  const profile = projectProfile(slug);
  const rel = profile?.smokeChecklist ?? null;
  const path = resolveProjectFile(slug, rel);
  if (!path) throw new HttpError(500, 'checklist path not configured');
  const newMd = rebuildSmokeChecklistMd(parsed.sections);
  writeFileSync(path, newMd, 'utf8');
  return parseSmokeChecklistV2(slug);
}

function updateSmokeChecklistSignoff(slug: string, sectionId: string, signoff: Record<string, string>): SmokeChecklistV2 {
  const parsed = parseSmokeChecklistV2(slug);
  const section = parsed.sections.find(s => s.id === sectionId);
  if (!section) throw new HttpError(404, `section '${sectionId}' not found`);
  section.signoff = { ...(section.signoff || {}), ...signoff };

  const profile = projectProfile(slug);
  const rel = profile?.smokeChecklist ?? null;
  const path = resolveProjectFile(slug, rel);
  if (!path) throw new HttpError(500, 'checklist path not configured');
  const newMd = rebuildSmokeChecklistMd(parsed.sections);
  writeFileSync(path, newMd, 'utf8');
  return parseSmokeChecklistV2(slug);
}

function smokeSummaryPayload(slug: string = DEFAULTS.PROJECT_SLUG) {
  const profile = projectProfile(slug);
  const repo = resolveProjectRootSafe(slug);
  const runtimeRel = profile?.runtimeProbe ?? null;
  const runtimePath = runtimeRel ? resolveProjectFile(slug, runtimeRel) : null;
  const juryPath = latestReportFile(join(repo, 'scripts', 'reports'), 'smoke-jury-');
  const runtime = runtimePath ? readJsonFileSafe(runtimePath) : null;
  const jury = juryPath ? readJsonFileSafe(juryPath) : null;
  return {
    projectSlug: slug,
    generatedAt: new Date().toISOString(),
    runtimeProbe: {
      path: runtimePath,
      exists: runtimePath ? existsSync(runtimePath) : false,
      mtime: runtimePath && existsSync(runtimePath) ? statSync(runtimePath).mtime.toISOString() : null,
      data: runtime,
    },
    judge: {
      path: juryPath,
      exists: Boolean(juryPath),
      mtime: juryPath && existsSync(juryPath) ? statSync(juryPath).mtime.toISOString() : null,
      data: jury,
    },
    checklist: smokeChecklistSummary(slug),
  };
}

type DashboardPlanSummary = {
  id: string;
  title: string;
  status: string;
  relativePath: string;
  updatedAt: string;
  sizeBytes: number;
  excerpt: string;
  tags: string[];
};

function inferPlanStatus(content: string): string {
  const status = content.match(/^Status:\s*(.+)$/im)?.[1]?.trim();
  if (status) return status;
  if (/\b(DRAFT|PM review required)\b/i.test(content)) return 'draft';
  if (/\b(BLOCKED|blocker)\b/i.test(content)) return 'needs_review';
  if (/\b(PASS|completed|done)\b/i.test(content)) return 'active';
  return 'unknown';
}

function dashboardPlansPayload() {
  const plansDir = join(HERMES_REPO_ROOT, 'docs', 'plans');
  if (!existsSync(plansDir)) {
    return { generatedAt: new Date().toISOString(), root: plansDir, exists: false, count: 0, plans: [] as DashboardPlanSummary[] };
  }
  const plans = readdirSync(plansDir)
    .filter((name) => name.endsWith('.md'))
    .map((name) => {
      const fullPath = join(plansDir, name);
      const stat = statSync(fullPath);
      const content = readFileSync(fullPath, 'utf8');
      const title = content.match(/^#\s+(.+)$/m)?.[1]?.trim() || name.replace(/\.md$/, '').replace(/[_-]+/g, ' ');
      const excerpt = content
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line && !line.startsWith('#') && !/^Status:/i.test(line) && !/^Date:/i.test(line) && !/^Owner:/i.test(line))
        .slice(0, 2)
        .join(' ')
        .slice(0, 240);
      const tags = [
        /dashboard/i.test(name + content) ? 'dashboard' : '',
        /smoke/i.test(name + content) ? 'smoke' : '',
        /composer|advisor/i.test(name + content) ? 'composer' : '',
        /security|gate|policy/i.test(name + content) ? 'governance' : '',
      ].filter(Boolean);
      return {
        id: name.replace(/\.md$/, ''),
        title,
        status: inferPlanStatus(content),
        relativePath: `docs/plans/${name}`,
        updatedAt: stat.mtime.toISOString(),
        sizeBytes: stat.size,
        excerpt,
        tags,
      };
    })
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return { generatedAt: new Date().toISOString(), root: plansDir, exists: true, count: plans.length, plans };
}

type DashboardEvidenceSummary = {
  id: string;
  name: string;
  relativePath: string;
  ext: string;
  sizeBytes: number;
  updatedAt: string;
  preview: string;
};

function dashboardEvidencePayload() {
  const evidenceDir = join(HERMES_REPO_ROOT, 'Hermes', 'evidence');
  if (!existsSync(evidenceDir)) {
    return { generatedAt: new Date().toISOString(), root: evidenceDir, exists: false, count: 0, items: [] as DashboardEvidenceSummary[] };
  }
  const items = readdirSync(evidenceDir)
    .filter((name) => /\.(md|json|txt|log)$/i.test(name))
    .map((name): DashboardEvidenceSummary => {
      const fullPath = join(evidenceDir, name);
      const stat = statSync(fullPath);
      const ext = extname(name).slice(1).toLowerCase();
      let preview = '';
      try {
        const raw = readFileSync(fullPath, 'utf8').slice(0, 4096);
        preview = raw
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter((line) => line && !line.startsWith('#') && !/^---$/.test(line))
          .slice(0, 2)
          .join(' ')
          .slice(0, 220);
      } catch { preview = ''; }
      return {
        id: name,
        name,
        relativePath: `Hermes/evidence/${name}`,
        ext,
        sizeBytes: stat.size,
        updatedAt: stat.mtime.toISOString(),
        preview,
      };
    })
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return { generatedAt: new Date().toISOString(), root: evidenceDir, exists: true, count: items.length, items };
}

function dashboardSettingsPayload() {
  const safeBindings = {
    bind: env.HERMES_V2_BIND || '127.0.0.1',
    port: env.HERMES_V2_PORT || DEFAULTS.V2_PORT,
    maxBodyBytes: MAX_BODY_BYTES,
    maxMessageChars: MAX_MESSAGE_CHARS,
    trustProxy: TRUST_PROXY,
  };
  const runtime = runtimeStateSummary();
  return {
    generatedAt: new Date().toISOString(),
    runtime,
    server: safeBindings,
    protectedRoutes: PROTECTED_PREFIXES.slice(),
    activeProject: activeProjectSlug,
    knownProjects: listKnownProjects(),
    notes: [
      'Read-only settings projection.',
      'Tokens never leave the server. Rotate via .env (HERMES_V2_API_TOKEN).',
      'PM gate still required for every write/run action.',
    ],
  };
}

const server = createServer(async (req, res) => {
  if (!req.url) { res.writeHead(400).end('no url'); return; }
  if (req.method === 'OPTIONS') {
    res.writeHead(204, corsHeaders(req));
    res.end();
    return;
  }
  if (requiresProtection(req.url)) {
    if (!authorized(req)) {
      res.writeHead(401, corsHeaders(req, { 'Content-Type': 'application/json', 'WWW-Authenticate': 'Bearer realm="hermes-v2"' }));
      res.end(JSON.stringify({ error: { message: 'unauthorized', type: 'invalid_request_error' } }));
      return;
    }
    if (rateLimited(req)) {
      res.writeHead(429, corsHeaders(req, { 'Content-Type': 'application/json', 'Retry-After': '60' }));
      res.end(JSON.stringify({ error: { message: 'rate limit exceeded', type: 'rate_limit_error' } }));
      return;
    }
  }
  if (req.method === 'GET' && (req.url === '/' || req.url === '/index.html')) {
    res.writeHead(200, corsHeaders(req, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }));
    res.end(landingHtml());
    return;
  }
  if (req.method === 'GET' && (req.url === '/dashboard' || req.url === '/dashboard.html' || req.url === '/dashboard/' || req.url === '/dashboard-legacy' || req.url === '/dashboard-legacy/' || req.url === '/dashboard-legacy.html')) {
    res.writeHead(200, corsHeaders(req, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }));
    res.end(analyticsDashboardHtml());
    return;
  }
  if (req.method === 'GET' && req.url && req.url.startsWith('/dashboard/')) {
    const static_ = serveStatic(req.url.split('?')[0]);
    if (static_) {
      res.writeHead(200, corsHeaders(req, { 'Content-Type': static_.contentType, 'Cache-Control': 'no-store' }));
      res.end(static_.body);
    } else {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('not found');
    }
    return;
  }
  if (req.method === 'GET' && (req.url === '/api/governance/gates' || req.url.startsWith('/api/governance/gates?'))) {
    // Returns gates split into GLOBAL (P-003 + Hermes-wide) and PROJECT (per-slug from registry).
    // Lets dashboard render Health correctly across projects without hardcoding SmartPOS-specific
    // gates into frontend. Dynamic fields (DEC-007 runtime, A8 writeAccess) resolved from runtime state.
    const url = new URL(req.url, 'http://localhost');
    const slug = (url.searchParams.get('projectSlug') || activeProjectSlug || DEFAULTS.PROJECT_SLUG).trim();
    const profile = projectProfile(slug);
    const rt = runtimeStateSummary();
    const resolveDynamic = (g: { name: string; status: string; level: 'g' | 'r' | 'a'; dynamic?: string }) => {
      if (g.dynamic === 'runtime') {
        const status = rt.runtime === 'ENABLED' ? 'ENABLED' : 'NOT_ENABLED';
        return { name: g.name, status, level: rt.runtime === 'ENABLED' ? 'g' : 'r' };
      }
      if (g.dynamic === 'writeAccess') {
        const status = rt.writeAccess ? 'WIRED' : 'DEFERRED';
        return { name: g.name, status, level: rt.writeAccess ? 'g' : 'a' };
      }
      return { name: g.name, status: g.status, level: g.level };
    };
    // GLOBAL gates apply Hermes-wide regardless of project. P-003 is policy-level, never per-project.
    const globalGates = [
      { name: 'P-003 — Auto-fix / Executor', status: 'BLOCKED', level: 'r' as const },
    ];
    const projectGates = (profile?.gates || []).map(resolveDynamic);
    res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
    res.end(JSON.stringify({ projectSlug: slug, global: globalGates, project: projectGates }));
    return;
  }
  if (req.method === 'GET' && req.url === '/api/health') {
    const rt = runtimeStateSummary();
    res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
    res.end(JSON.stringify({
      status: 'ok',
      llm: llm.hasConfig(),
      runtime: rt.runtime,
      phase4: rt.runtime,
      mode: rt.mode,
      autonomousExecution: rt.autonomousExecution,
      writeAccess: rt.writeAccess,
      activeProject: activeProjectSlug,
      assistantLayers: ['code-source-search', 'trust-label-canonical/code/curated/governance/reference/unverified', 'ownership-gate-resolver', 'domain-guard', 'project-switch'],
      note: rt.runtime === 'ENABLED'
        ? 'Runtime enabled: actions evaluated against policy matrix. PM gate still required for writes. Bounded autonomous loop available for PM-approved strict worker jobs with allowedFiles.'
        : 'Read-only assistant. No autonomous action, no production write, no auto-fix.',
    }));
    return;
  }
  if (req.method === 'GET' && req.url === '/api/project') {
    res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
    res.end(JSON.stringify({ activeProject: activeProjectSlug, label: projectLabel(activeProjectSlug), runtime: runtimeLabel(), mode: runtimeMode(), known: listKnownProjects() }));
    return;
  }
  if (req.method === 'POST' && req.url === '/api/project') {
    try {
      const body = await readJson(req) as { slug?: string; confirm?: boolean };
      const slug = (body.slug || '').trim();
      if (!slug) { res.writeHead(400, corsHeaders(req, { 'Content-Type': 'application/json' })).end(JSON.stringify({ error: 'slug required' })); return; }
      if (!isKnownProject(slug)) {
        res.writeHead(409, corsHeaders(req, { 'Content-Type': 'application/json' }));
        res.end(JSON.stringify({ error: `unknown project '${slug}'`, hint: 'add a project profile in lib/domain.ts before switching', known: listKnownProjects() }));
        return;
      }
      if (body.confirm !== true) {
        res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
        res.end(JSON.stringify({ requiresConfirmation: true, from: activeProjectSlug, to: slug, label: projectLabel(slug), message: `Switching project context from '${activeProjectSlug}' to '${slug}'. Re-send with confirm=true.` }));
        return;
      }
      const previous = activeProjectSlug;
      activeProjectSlug = slug;
      res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ switched: true, from: previous, to: activeProjectSlug, label: projectLabel(activeProjectSlug) }));
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      const msg = err instanceof Error ? err.message : String(err);
      res.writeHead(status, corsHeaders(req, { 'Content-Type': 'application/json' })).end(JSON.stringify({ error: msg }));
    }
    return;
  }

  // TOPIC-0: per-session project introspection
  if (req.method === 'GET' && (req.url === '/api/session' || req.url.startsWith('/api/session?'))) {
    try {
      const resolved = await resolveSession(req, null, { autoInit: false });
      res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({
        sessionToken: resolved.sessionToken,
        projectSlug: resolved.projectSlug,
        label: projectLabel(resolved.projectSlug),
        eventSource: resolved.source,
        reason: resolved.reason,
        branch: resolved.session?.activeBranch || null,
        touchedFiles: resolved.session?.recentTouchedFiles || [],
        activeFile: resolved.session?.activeFile || null,
        globalFallback: !resolved.session,
      }));
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      const msg = err instanceof Error ? err.message : String(err);
      res.writeHead(status, corsHeaders(req, { 'Content-Type': 'application/json' })).end(JSON.stringify({ error: msg }));
    }
    return;
  }

  // TOPIC-0: per-session project switch (does not touch global activeProjectSlug)
  if (req.method === 'POST' && req.url === '/api/session/switch') {
    try {
      const body = await readJson(req) as { slug?: unknown; sessionId?: unknown; confirm?: boolean };
      const slug = String(body.slug || '').trim();
      if (!slug) throw new HttpError(400, 'slug required');
      if (!isKnownProject(slug)) {
        res.writeHead(409, corsHeaders(req, { 'Content-Type': 'application/json' }));
        res.end(JSON.stringify({ error: `unknown project '${slug}'`, known: listKnownProjects() }));
        return;
      }
      if (!env.HERMES_DATABASE_URL) throw new HttpError(503, 'workspace DB unavailable; cannot persist session switch');
      const token = extractSessionToken(req, body);
      if (!token) throw new HttpError(400, 'sessionId required (header X-Hermes-Session or body.sessionId)');
      const updated = await switchWorkspaceProject(token, slug, env.HERMES_DATABASE_URL, env.HERMES_ROOT);
      res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({
        switched: true,
        sessionToken: token,
        projectSlug: updated.activeProject,
        label: projectLabel(updated.activeProject),
        branch: updated.activeBranch,
        eventSource: updated.eventSource,
        message: `Session locked to project '${updated.activeProject}'.`,
      }));
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      const msg = err instanceof Error ? err.message : String(err);
      res.writeHead(status, corsHeaders(req, { 'Content-Type': 'application/json' })).end(JSON.stringify({ error: msg }));
    }
    return;
  }

  if (req.method === 'GET' && (req.url === '/api/memory' || req.url.startsWith('/api/memory?'))) {
    const url = new URL(req.url, 'http://localhost');
    const topicFilter = url.searchParams.get('topic') || undefined;
    const limit = Number(url.searchParams.get('limit') || '8');
    const stats = await memoryStats({ databaseUrl: env.HERMES_DATABASE_URL, projectSlug: activeProjectSlug }, { limit, topicFilter }).catch(() => null);
    res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
    res.end(JSON.stringify({ projectSlug: activeProjectSlug, stats }));
    return;
  }
  if (req.method === 'GET' && (req.url === '/api/memory/graph' || req.url.startsWith('/api/memory/graph?'))) {
    const url = new URL(req.url, 'http://localhost');
    const projectSlug = url.searchParams.get('projectSlug') || activeProjectSlug;
    const limit = Number(url.searchParams.get('limit') || '60');
    const graph = await memoryGraph({ databaseUrl: env.HERMES_DATABASE_URL, projectSlug }, { limit }).catch((err) => ({ error: err instanceof Error ? err.message : String(err) }));
    res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
    res.end(JSON.stringify({ projectSlug, graph }));
    return;
  }
  if (req.method === 'GET' && (req.url === '/api/analytics' || req.url.startsWith('/api/analytics?'))) {
    const url = new URL(req.url, 'http://localhost');
    const slug = (url.searchParams.get('projectSlug') || activeProjectSlug || DEFAULTS.PROJECT_SLUG).trim();
    const analytics = await memoryAnalytics({ databaseUrl: env.HERMES_DATABASE_URL, projectSlug: slug }).catch(() => null);
    res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
    res.end(JSON.stringify({ projectSlug: slug, analytics }));
    return;
  }
  if (req.method === 'GET' && (req.url === '/api/llm-metrics' || req.url.startsWith('/api/llm-metrics?'))) {
    res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
    res.end(JSON.stringify(getLlmMetricsSummary()));
    return;
  }
  // Smoke Dashboard V1 (read-only): per-project runtime-probe + judge + manual checklist.
  if (req.method === 'GET' && (req.url === '/api/smoke/summary' || req.url.startsWith('/api/smoke/summary?'))) {
    const u = new URL(req.url, 'http://x');
    const slug = (u.searchParams.get('projectSlug') || activeProjectSlug || DEFAULTS.PROJECT_SLUG).trim();
    res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
    res.end(JSON.stringify(smokeSummaryPayload(slug)));
    return;
  }
  if (req.method === 'GET' && (req.url === '/api/smoke/checklist' || req.url.startsWith('/api/smoke/checklist?'))) {
    const u = new URL(req.url, 'http://x');
    const slug = (u.searchParams.get('projectSlug') || activeProjectSlug || DEFAULTS.PROJECT_SLUG).trim();
    res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
    res.end(JSON.stringify(smokeChecklistSummary(slug)));
    return;
  }
  // Smoke Checklist V2 (structured): full sections with goals, groups, notes, signoff.
  if (req.method === 'GET' && (req.url === '/api/smoke/checklist/v2' || req.url.startsWith('/api/smoke/checklist/v2?'))) {
    const u = new URL(req.url, 'http://x');
    const slug = (u.searchParams.get('projectSlug') || activeProjectSlug || DEFAULTS.PROJECT_SLUG).trim();
    res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
    res.end(JSON.stringify(smokeChecklistV2Payload(slug)));
    return;
  }
  // Toggle checkbox item
  if (req.method === 'POST' && req.url === '/api/smoke/checklist/toggle') {
    try {
      const body = await readJson(req) as { projectSlug?: string; sectionId: string; groupLabel: string; itemIndex: number; checked: boolean };
      const slug = (body.projectSlug || activeProjectSlug || DEFAULTS.PROJECT_SLUG).trim();
      if (!body.sectionId || !body.groupLabel || body.itemIndex == null || body.checked == null) {
        res.writeHead(400, corsHeaders(req, { 'Content-Type': 'application/json' }));
        res.end(JSON.stringify({ error: 'sectionId, groupLabel, itemIndex, checked required' }));
        return;
      }
      const result = toggleSmokeChecklistItem(slug, body.sectionId, body.groupLabel, body.itemIndex, body.checked);
      res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify(result));
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      const msg = err instanceof Error ? err.message : String(err);
      res.writeHead(status, corsHeaders(req, { 'Content-Type': 'application/json' })).end(JSON.stringify({ error: msg }));
    }
    return;
  }
  // Update notes for a section
  if (req.method === 'POST' && req.url === '/api/smoke/checklist/notes') {
    try {
      const body = await readJson(req) as { projectSlug?: string; sectionId: string; result?: string; screenshot?: string };
      const slug = (body.projectSlug || activeProjectSlug || DEFAULTS.PROJECT_SLUG).trim();
      if (!body.sectionId) {
        res.writeHead(400, corsHeaders(req, { 'Content-Type': 'application/json' }));
        res.end(JSON.stringify({ error: 'sectionId required' }));
        return;
      }
      const result = updateSmokeChecklistNotes(slug, body.sectionId, { result: body.result, screenshot: body.screenshot });
      res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify(result));
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      const msg = err instanceof Error ? err.message : String(err);
      res.writeHead(status, corsHeaders(req, { 'Content-Type': 'application/json' })).end(JSON.stringify({ error: msg }));
    }
    return;
  }
  // Update PM sign-off fields
  if (req.method === 'POST' && req.url === '/api/smoke/checklist/signoff') {
    try {
      const body = await readJson(req) as { projectSlug?: string; sectionId: string; date?: string; tester?: string; verdict?: string };
      const slug = (body.projectSlug || activeProjectSlug || DEFAULTS.PROJECT_SLUG).trim();
      if (!body.sectionId) {
        res.writeHead(400, corsHeaders(req, { 'Content-Type': 'application/json' }));
        res.end(JSON.stringify({ error: 'sectionId required' }));
        return;
      }
      const signoff: Record<string, string> = {};
      if (body.date !== undefined) signoff.date = body.date;
      if (body.tester !== undefined) signoff.tester = body.tester;
      if (body.verdict !== undefined) signoff.verdict = body.verdict;
      const result = updateSmokeChecklistSignoff(slug, body.sectionId, signoff);
      res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify(result));
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      const msg = err instanceof Error ? err.message : String(err);
      res.writeHead(status, corsHeaders(req, { 'Content-Type': 'application/json' })).end(JSON.stringify({ error: msg }));
    }
    return;
  }
  if (req.method === 'GET' && (req.url === '/api/dashboard/plans' || req.url.startsWith('/api/dashboard/plans?'))) {
    res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
    res.end(JSON.stringify(dashboardPlansPayload()));
    return;
  }
  if (req.method === 'GET' && (req.url === '/api/dashboard/evidence' || req.url.startsWith('/api/dashboard/evidence?'))) {
    res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
    res.end(JSON.stringify(dashboardEvidencePayload()));
    return;
  }
  if (req.method === 'GET' && (req.url === '/api/dashboard/settings' || req.url.startsWith('/api/dashboard/settings?'))) {
    res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
    res.end(JSON.stringify(dashboardSettingsPayload()));
    return;
  }
  // Stage 4: reconciliation coverage for dashboard (read-only). Returns code-index coverage by domain/kind.
  if (req.method === 'GET' && (req.url === '/api/reconcile' || req.url.startsWith('/api/reconcile?'))) {
    const monorepoRoot = join(env.HERMES_ROOT, '..', activeProjectSlug);
    const code = getCodeIndex(monorepoRoot);
    const byKind: Record<string, number> = {};
    for (const [kind, set] of code.byKind) byKind[kind] = set.size;
    const byDomain: Record<string, number> = {};
    for (const [dom, set] of code.byDomain) byDomain[dom] = set.size;
    res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
    res.end(JSON.stringify({
      project: activeProjectSlug,
      codeIndex: { fileCount: code.fileCount, symbolCount: code.symbols.length, byKind, byDomain, loaded: Boolean(code.loadedFrom) },
      roleSlugs: [...(code.byKind.get('role_slug') ?? [])].sort(),
      scopeRoles: [...(code.byKind.get('scope_role') ?? [])].sort(),
      highRiskDomains: ['rbac', 'tenant', 'stock', 'payment'],
      note: 'Code = source of truth. MD claims reconciled per-query in chat/api responses (field: hermes.reconcile).',
    }));
    return;
  }
  // Stage 4: per-query reconciliation (POST { question }). Read-only.
  if (req.method === 'POST' && req.url === '/api/reconcile') {
    if (composeRateLimited(req)) {
      res.writeHead(429, corsHeaders(req, { 'Content-Type': 'application/json', 'Retry-After': '60' }));
      res.end(JSON.stringify({ error: { message: 'reconcile rate limit exceeded', type: 'rate_limit_error' } }));
      return;
    }
    try {
      const body = await readJson(req) as { question?: unknown };
      if (typeof body.question !== 'string' || !body.question.trim()) throw new HttpError(400, 'question must be a non-empty string');
      const question = sanitizePromptInjection(body.question).sanitized;
      const sources = searchSourcesForTopic({ hermesRoot: env.HERMES_ROOT, monorepoRoot: join(env.HERMES_ROOT, '..', activeProjectSlug), hermesMappingRoot: join(env.HERMES_ROOT, '..', 'hermes-mapping', 'mapping'), projectSlug: activeProjectSlug }, 'project');
      const idx = getRegistryIndex(env.HERMES_ROOT, activeProjectSlug);
      const hits = searchSources(question, sources, 12, idx);
      const summary = reconcileHighRisk({ question, hits, monorepoRoot: join(env.HERMES_ROOT, '..', activeProjectSlug) });
      res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ project: activeProjectSlug, reconcile: summary }));
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      const msg = err instanceof Error ? err.message : String(err);
      res.writeHead(status, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ error: { message: msg } }));
    }
    return;
  }
  if (req.method === 'POST' && req.url === '/api/compose') {
    if (composeRateLimited(req)) {
      res.writeHead(429, corsHeaders(req, { 'Content-Type': 'application/json', 'Retry-After': '60' }));
      res.end(JSON.stringify({ error: { message: 'compose rate limit exceeded', type: 'rate_limit_error' } }));
      return;
    }
    try {
      const body = await readJson(req) as { input?: unknown; role?: unknown; runAdvisor?: unknown };
      if (typeof body.input !== 'string' || !body.input.trim()) throw new HttpError(400, 'input must be a non-empty string');
      if (body.input.length > MAX_MESSAGE_CHARS) throw new HttpError(413, 'input too large');
      const role = (typeof body.role === 'string' ? body.role : 'planner') as ContextPackRole;
      const pack = buildContextPack({ hermesRoot: env.HERMES_ROOT, projectSlug: activeProjectSlug, userInput: body.input, role });
      const route = routeTask({ userInput: body.input, mission: pack.mission.classification, evidence: pack.evidence.hits, memoryHit: false });
      const wantAdvisor = body.runAdvisor === true;
      const advisor = wantAdvisor ? await runAdvisorLoop({ pack, llm, route }) : null;
      res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({
        summary: summarizeContextPack(pack),
        mission: pack.mission.classification,
        posture: pack.mission.classification.responsePosture,
        pmPersona: pack.pmPersona.patterns,
        authority: pack.authority,
        evidenceCount: pack.evidence.hits.length,
        route: { complexity: route.complexity, primaryRole: route.primaryRole, escalateTo: route.escalateTo, maxIterations: route.maxIterations, verdict: route.verdict, reason: route.reason },
        advisor: advisor ? { verdict: advisor.verdict, reason: advisor.reason, blockedByMission: advisor.blockedByMission, stages: advisor.stages.map((s) => ({ role: s.role, status: s.status })) } : null,
        runtime: runtimeStateSummary(),
      }));
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      const msg = err instanceof Error ? err.message : String(err);
      res.writeHead(status, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ error: { message: msg } }));
    }
    return;
  }
  if (req.method === 'POST' && req.url === '/api/advisor/run') {
    if (composeRateLimited(req)) {
      res.writeHead(429, corsHeaders(req, { 'Content-Type': 'application/json', 'Retry-After': '60' }));
      res.end(JSON.stringify({ error: { message: 'advisor rate limit exceeded', type: 'rate_limit_error' } }));
      return;
    }
    try {
      const body = await readJson(req) as { input?: unknown; role?: unknown; roles?: unknown; mode?: unknown; parallel?: unknown; source?: unknown; projectSlug?: unknown; timeoutMs?: unknown; pmApproved?: unknown; approvalScope?: unknown; strictWorkerJson?: unknown; artifactOnly?: unknown; safeExecutor?: unknown; applyPatches?: unknown; allowedFiles?: unknown; autoLoop?: unknown; maxLoops?: unknown; forcedCommands?: unknown; modelOverrides?: unknown; externalWorkers?: unknown };
      if (typeof body.input !== 'string' || !body.input.trim()) throw new HttpError(400, 'input must be a non-empty string');
      if (body.input.length > MAX_MESSAGE_CHARS) throw new HttpError(413, 'input too large');
      const resolved = await resolveSession(req, body, { autoInit: true });
      const input = sanitizePromptInjection(body.input).sanitized;
      const role = (typeof body.role === 'string' ? body.role : 'planner') as ContextPackRole;
      const { mode, roles } = advisorRolesFromBody(body);
      const parallel = body.parallel !== false;
      const timeoutMs = Math.max(5_000, Math.min(180_000, Number(body.timeoutMs) || 30_000));
      const pmApproved = body.pmApproved === true;
      const approvalScope = typeof body.approvalScope === 'string' ? body.approvalScope.trim().slice(0, 200) : undefined;
      const strictWorkerJson = body.strictWorkerJson === false ? false : pmApproved;
      const artifactOnly = body.artifactOnly === false ? false : strictWorkerJson;
      const maxLoops = Math.max(0, Math.min(3, Number(body.maxLoops) || 1));
      const rawAllowedFiles = Array.isArray(body.allowedFiles)
        ? body.allowedFiles.filter((p): p is string => typeof p === 'string').slice(0, 50)
        : [];
      const allowedFiles = rawAllowedFiles
        .map((p) => p.replace(/\\/g, '/').trim())
        .filter((p) => p && !p.includes('..') && !p.startsWith('/') && !/^[A-Za-z]:/.test(p));
      const scopedPmApproval = Boolean(pmApproved && strictWorkerJson && approvalScope && allowedFiles.length > 0);
      const safeExecutor = Boolean(body.safeExecutor === true && pmApproved && approvalScope);
      const applyPatches = body.applyPatches === false ? false : scopedPmApproval;
      const autoLoop = body.autoLoop === false ? false : scopedPmApproval;
      const forcedCommands = Array.isArray(body.forcedCommands)
        ? body.forcedCommands.filter((c): c is string => typeof c === 'string' && c.length > 0).slice(0, 5)
        : [];
      const externalWorkers = body.externalWorkers === true;
      const requestedModelOverrides = body.modelOverrides && typeof body.modelOverrides === 'object' && !Array.isArray(body.modelOverrides)
        ? Object.fromEntries(Object.entries(body.modelOverrides as Record<string, unknown>)
          .filter(([roleKey, model]) => roles.includes(roleKey) && typeof model === 'string' && model.trim().length > 0 && model.length <= 160)
          .map(([roleKey, model]) => [roleKey, (model as string).trim()]))
        : {};
      const id = `adv_${Date.now()}_${randomUUID().slice(0, 8)}`;
      const now = new Date().toISOString();
      const job: AdvisorJobState = {
        id,
        status: 'accepted',
        input,
        mode,
        roles,
        parallel,
        createdAt: now,
        updatedAt: now,
        projectSlug: resolved.projectSlug,
        source: String(body.source || resolved.source || 'http'),
        pmApproved,
        approvalScope,
        strictWorkerJson,
        artifactOnly,
        safeExecutor,
        applyPatches,
        allowedFiles,
        autoLoop,
        maxLoops,
        forcedCommands,
        externalWorkers,
        requestedModelOverrides,
        stages: [],
        runtime: runtimeStateSummary(),
      };
      advisorJobs.set(id, job);
      enqueueAdvisorJob(job, role, timeoutMs);
      res.writeHead(202, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({
        jobId: id,
        status: job.status,
        mode,
        roles,
        parallel,
        project: resolved.projectSlug,
        poll: `/api/advisor/jobs/${id}`,
        concurrency: job.concurrency,
        queuePosition: job.queuePosition ?? null,
        pmApproved,
        approvalScope: approvalScope ?? null,
        strictWorkerJson,
        artifactOnly,
        safeExecutor,
        applyPatches,
        allowedFiles,
        autoLoop,
        maxLoops,
        externalWorkers,
        modelOverrides: requestedModelOverrides,
        note: pmApproved ? 'Hermes v2 advisor accepted with bounded autonomous loop: project-scoped artifacts, allowedFiles-only patches, and per-project write lock.' : 'Hermes v2 direct advisor job accepted. No executor unlock.',
      }));
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      const msg = err instanceof Error ? err.message : String(err);
      res.writeHead(status, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ error: { message: msg } }));
    }
    return;
  }
  if (req.method === 'POST' && req.url === '/api/executor-pool/run') {
    if (composeRateLimited(req)) {
      res.writeHead(429, corsHeaders(req, { 'Content-Type': 'application/json', 'Retry-After': '60' }));
      res.end(JSON.stringify({ error: { message: 'executor pool rate limit exceeded', type: 'rate_limit_error' } }));
      return;
    }
    try {
      const body = await readJson(req) as { task?: unknown; patches?: unknown; allowedFiles?: unknown; pmApproved?: unknown; approvalScope?: unknown; safeExecutor?: unknown; externalWorkers?: unknown; workerCount?: unknown; workerTools?: unknown; commands?: unknown; projectSlug?: unknown };
      const resolved = await resolveSession(req, body, { autoInit: true });
      const task = typeof body.task === 'string' ? sanitizePromptInjection(body.task).sanitized.slice(0, 4000) : '';
      const patchesRaw = Array.isArray(body.patches) ? body.patches : [];
      const patches: WorkerPatch[] = patchesRaw.slice(0, 10).map((p: any) => ({
        path: String(p?.path ?? ''),
        oldString: String(p?.oldString ?? ''),
        newString: String(p?.newString ?? ''),
      })).filter((p: WorkerPatch) => p.path && p.oldString);
      const allowedFiles = Array.isArray(body.allowedFiles)
        ? body.allowedFiles.filter((p): p is string => typeof p === 'string').slice(0, 50).map((p) => p.replace(/\\/g, '/').trim()).filter((p) => p && !p.includes('..') && !p.startsWith('/') && !/^[A-Za-z]:/.test(p))
        : [];
      const commands = Array.isArray(body.commands) ? body.commands.filter((c): c is string => typeof c === 'string' && c.length > 0).slice(0, 5) : [];
      const workerTools = Array.isArray(body.workerTools) ? body.workerTools.filter((v): v is ExternalWorkerTool => v === 'opencode' || v === 'claude-code').slice(0, 2) : undefined;
      const runId = `exec_${Date.now()}_${randomUUID().slice(0, 8)}`;
      const pmApproved = body.pmApproved === true;
      const approvalScope = typeof body.approvalScope === 'string' ? body.approvalScope.trim().slice(0, 200) : '';
      const result = runExecutorPool({
        task,
        patches,
        allowedFiles,
        pmApproved,
        approvalScope,
        safeExecutor: body.safeExecutor === true,
        commands,
        repoRoot: env.HERMES_ROOT,
        hermesRoot: env.HERMES_ROOT,
        runId,
        projectSlug: resolved.projectSlug,
        externalWorkers: body.externalWorkers === true,
        workerCount: typeof body.workerCount === 'number' ? body.workerCount : undefined,
        workerTools,
      });
      const persistence = await persistExecutorPoolRun({
        databaseUrl: env.HERMES_DATABASE_URL,
        jobId: runId,
        projectSlug: resolved.projectSlug,
        task,
        pmApproved,
        approvalScope,
        allowedFiles,
        result,
      });
      res.writeHead(result.status === 'blocked' ? 403 : result.status === 'needs_pm_review' ? 202 : 200, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ jobId: runId, project: resolved.projectSlug, persistence, ...result }));
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      const msg = err instanceof Error ? err.message : String(err);
      res.writeHead(status, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ error: { message: msg } }));
    }
    return;
  }
  // ── Executor pool routes (extracted to routes/executor-pool-routes.ts) ──
  if (await routeExecutor(req, res, {
    listPersistedExecutorJobs,
    getPersistedExecutorJob,
    allowedOrigins: ALLOWED_ORIGINS,
  })) return;
  // ── Artifact Query API (Batch B) ─────────────────────────────
  // Batch C: Promote artifact → assistant_knowledge
  if (req.method === 'POST' && req.url.match(/^\/api\/artifacts\/[^/]+\/promote$/)) {
    try {
      const id = decodeURIComponent(req.url.slice('/api/artifacts/'.length, -'/promote'.length));
      // Pre-check: can promote?
      const check = await canPromoteToKnowledge(id);
      if (!check.promotable) {
        res.writeHead(400, corsHeaders(req, { 'Content-Type': 'application/json' }));
        res.end(JSON.stringify({ error: { message: `cannot promote: ${check.reason}`, state: check.state, expiresAt: check.expiresAt } }));
        return;
      }
      // Resolve project_id from active project
      const { withClient: wsWithClient } = await import('./lib/workspace-state.js');
      let projectId: string | null = null;
      if (env.HERMES_DATABASE_URL) {
        projectId = await wsWithClient(env.HERMES_DATABASE_URL, async (client) => {
          const artifact = await client.query(`SELECT project_slug FROM artifact_registry WHERE id = $1`, [id]);
          const slug = artifact.rows[0]?.project_slug || activeProjectSlug;
          const r = await client.query(`SELECT id FROM projects WHERE slug = $1`, [slug]);
          return (r.rows[0]?.id as string | undefined) ?? null;
        });
      }
      if (!projectId) {
        res.writeHead(503, corsHeaders(req, { 'Content-Type': 'application/json' }));
        res.end(JSON.stringify({ error: { message: 'project not resolved or DB unavailable' } }));
        return;
      }
      const result = await promoteToKnowledge(id, projectId);
      if (!result.ok) {
        res.writeHead(400, corsHeaders(req, { 'Content-Type': 'application/json' }));
        res.end(JSON.stringify({ error: { message: `promote failed: ${result.reason}` } }));
        return;
      }
      res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ ok: true, knowledgeId: result.knowledgeId, artifactId: id }));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.writeHead(500, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ error: { message: msg } }));
    }
    return;
  }
  if (req.method === 'GET' && req.url.startsWith('/api/artifacts/')) {
    try {
      const id = decodeURIComponent(req.url.slice('/api/artifacts/'.length).split('?')[0]);
      const artifact = await getArtifactDetail(id);
      if (!artifact) {
        res.writeHead(404, corsHeaders(req, { 'Content-Type': 'application/json' }));
        res.end(JSON.stringify({ error: { message: 'artifact not found' } }));
        return;
      }
      res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify(artifact));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.writeHead(500, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ error: { message: msg } }));
    }
    return;
  }
  if (req.method === 'GET' && req.url.startsWith('/api/artifacts')) {
    try {
      const url = new URL(req.url, 'http://localhost');
      const artifacts = await listArtifacts({
        projectSlug: url.searchParams.get('project') ?? undefined,
        type: url.searchParams.get('type') ?? undefined,
        state: url.searchParams.get('state') ?? undefined,
        jobId: url.searchParams.get('job_id') ?? undefined,
        limit: url.searchParams.get('limit') ? Number(url.searchParams.get('limit')) : undefined,
        offset: url.searchParams.get('offset') ? Number(url.searchParams.get('offset')) : undefined,
      });
      res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ artifacts, count: artifacts.length }));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.writeHead(500, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ error: { message: msg } }));
    }
    return;
  }
  if (req.method === 'GET' && (req.url === '/api/external-workers/status' || req.url.startsWith('/api/external-workers/status?'))) {
    res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
    res.end(JSON.stringify(externalWorkerStatusPayload()));
    return;
  }
  if (req.method === 'GET' && (req.url === '/api/external-workers/config' || req.url.startsWith('/api/external-workers/config?'))) {
    res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
    res.end(JSON.stringify(externalWorkerStatusPayload()));
    return;
  }
  if (req.method === 'POST' && req.url === '/api/external-workers/preview') {
    try {
      const body = await readJson(req) as { role?: unknown; task?: unknown; tools?: unknown; maxBatches?: unknown };
      const role = sanitizeExternalWorkerRole(body.role);
      const task = typeof body.task === 'string' ? body.task.slice(0, MAX_MESSAGE_CHARS) : '';
      const tools = sanitizeExternalWorkerTools(body.tools);
      const maxBatches = Number(body.maxBatches);
      const batches = planExternalWorkerBatches({
        hermesRoot: env.HERMES_ROOT,
        role,
        task,
        tools,
        maxBatches: Number.isFinite(maxBatches) ? maxBatches : undefined,
      });
      res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({
        generatedAt: new Date().toISOString(),
        readOnly: true,
        role,
        taskPreview: task.slice(0, 240),
        inferredLane: inferExternalWorkerLane(role, task),
        inferredCraftRole: inferExternalWorkerCraftRole(role, task),
        batches: batches.map((b) => ({ id: b.id, role: b.role, tool: b.tool, model: b.model, source: b.source, batchIndex: b.batchIndex })),
        note: 'Preview only. No external CLI spawned, no config write, no patch.',
      }));
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      const msg = err instanceof Error ? err.message : String(err);
      res.writeHead(status, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ error: { message: msg } }));
    }
    return;
  }
  if (req.method === 'GET' && (req.url === '/api/external-workers/models' || req.url.startsWith('/api/external-workers/models?'))) {
    try {
      const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      const role = urlObj.searchParams.get('role') || 'executor';
      const roles = urlObj.searchParams.get('roles') === 'all' ? getAllRoles(env.HERMES_ROOT) : [role];
      const snapshots = await Promise.all(roles.map((r) => modelDiscoverySnapshot(env.HERMES_ROOT, r)));
      res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({
        generatedAt: new Date().toISOString(),
        snapshots: roles.length > 1 ? snapshots : snapshots[0],
        allRoles: getAllRoles(env.HERMES_ROOT),
      }));
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      const msg = err instanceof Error ? err.message : String(err);
      res.writeHead(status, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ error: { message: msg } }));
    }
    return;
  }
  if (req.method === 'POST' && req.url === '/api/external-workers/discovery-cache-clear') {
    clearDiscoveryCache();
    res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
    res.end(JSON.stringify({ ok: true, clearedAt: new Date().toISOString() }));
    return;
  }
  if (req.method === 'POST' && req.url === '/api/external-workers/wiring-update') {
    try {
      const body = await readJson(req) as { role?: unknown; primaryModel?: unknown; parallelModels?: unknown };
      const role = typeof body.role === 'string' && body.role.trim() ? body.role.trim() : '';
      if (!role) throw new HttpError(400, 'role is required');
      const primaryModel = typeof body.primaryModel === 'string' && body.primaryModel.trim() ? body.primaryModel.trim() : null;
      const parallelModels = Array.isArray(body.parallelModels) ? body.parallelModels.filter((m): m is string => typeof m === 'string' && m.trim().length > 0).map((m: string) => m.trim()) : undefined;
      const configPath = join(env.HERMES_ROOT, 'config', 'hermes-llm.json');
      if (!existsSync(configPath)) throw new HttpError(404, 'config/hermes-llm.json not found');
      const raw = readFileSync(configPath, 'utf8');
      const config = JSON.parse(raw);
      if (primaryModel !== null) {
        if (!config.models) config.models = {};
        config.models[role] = primaryModel;
      } else {
        if (config.models) delete config.models[role];
      }
      if (parallelModels !== undefined) {
        if (!config.parallel) config.parallel = {};
        if (!config.parallel.roles) config.parallel.roles = {};
        config.parallel.roles[role] = parallelModels;
      }
      writeFileSync(configPath, JSON.stringify(config, null, 2), 'utf8');
      clearDiscoveryCache();
      res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({
        ok: true,
        role,
        primaryModel: primaryModel || null,
        parallelModels: parallelModels || [],
        savedAt: new Date().toISOString(),
      }));
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      const msg = err instanceof Error ? err.message : String(err);
      res.writeHead(status, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ ok: false, error: { message: msg } }));
    }
    return;
  }
  if (req.method === 'GET' && (req.url === '/api/9router/providers' || req.url.startsWith('/api/9router/providers?'))) {
    try {
      const payload = await listProviders();
      res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify(payload));
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      const msg = err instanceof Error ? err.message : String(err);
      res.writeHead(status, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ error: { message: msg } }));
    }
    return;
  }
  if (req.method === 'GET' && (req.url === '/api/9router/models' || req.url.startsWith('/api/9router/models?'))) {
    try {
      const result = await fetch9routerModels();
      res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ models: result.models, total: result.models.length, online: !result.error, error: result.error || null }));
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      const msg = err instanceof Error ? err.message : String(err);
      res.writeHead(status, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ error: { message: msg } }));
    }
    return;
  }
  if (req.method === 'POST' && req.url === '/api/9router/providers/fetch-models') {
    try {
      const body = await readJson(req) as { baseUrl?: unknown; apiKey?: unknown };
      const baseUrl = typeof body.baseUrl === 'string' ? body.baseUrl.trim() : '';
      const apiKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
      if (!baseUrl || !apiKey) throw new HttpError(400, 'baseUrl and apiKey are required');
      const result = await fetchModelsFromEndpoint(baseUrl, apiKey);
      res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ models: result.models, total: result.models.length, error: result.error || null }));
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      const msg = err instanceof Error ? err.message : String(err);
      res.writeHead(status, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ error: { message: msg } }));
    }
    return;
  }
  if (req.method === 'POST' && req.url === '/api/9router/providers/bulk-add') {
    try {
      const body = await readJson(req) as { entries?: unknown; autoFetchModels?: unknown; confirmBulk?: unknown };
      if (!Array.isArray(body.entries) || body.entries.length === 0) {
        throw new HttpError(400, 'entries must be non-empty array');
      }
      const entries = body.entries
        .filter((entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === 'object'))
        .map((entry) => {
          const apiKey = typeof entry.apiKey === 'string' ? entry.apiKey.trim() : '';
          const baseUrl = typeof entry.baseUrl === 'string' ? entry.baseUrl.trim() : '';
          const nameRaw = typeof entry.name === 'string' ? entry.name.trim() : '';
          const prefix = typeof entry.prefix === 'string' ? entry.prefix.trim() : '';
          const defaultModel = typeof entry.defaultModel === 'string' ? entry.defaultModel.trim() : '';
          const nodeName = typeof entry.nodeName === 'string' ? entry.nodeName.trim() : '';
          const autoName = nameRaw || `Key-${apiKey.slice(0, 6)}${apiKey.slice(-4)}`;
          const autoPrefix = prefix || `k${randomUUID().slice(0, 4)}`;
          return { name: autoName, apiKey, baseUrl, prefix: autoPrefix, defaultModel, nodeName: nodeName || autoName };
        })
        .filter((entry) => entry.apiKey && entry.baseUrl && entry.defaultModel)
        .slice(0, 100);
      if (!entries.length) throw new HttpError(400, 'no valid entries after validation');

      const result = await bulkAddProviders(entries);
      let modelsDiscovered = 0;
      if (body.autoFetchModels === true && result.added > 0) {
        for (const entry of entries.slice(0, 20)) {
          const fetched = await fetchModelsFromEndpoint(entry.baseUrl, entry.apiKey);
          modelsDiscovered += fetched.models.length;
        }
      }
      res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ ...result, modelsDiscovered }));
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      const msg = err instanceof Error ? err.message : String(err);
      res.writeHead(status, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ error: { message: msg } }));
    }
    return;
  }
  if (req.method === 'POST' && req.url === '/api/9router/providers/import-models') {
    try {
      const body = await readJson(req) as { id?: unknown; baseUrl?: unknown; models?: unknown; prefix?: unknown; autoFetch?: unknown; scope?: unknown };
      const scope = typeof body.scope === 'string' ? body.scope : 'key';
      const prefix = typeof body.prefix === 'string' ? body.prefix.trim() : '';

      if (scope === 'group') {
        const baseUrl = typeof body.baseUrl === 'string' ? body.baseUrl.trim() : '';
        if (!baseUrl) throw new HttpError(400, 'baseUrl is required for group scope');

        const apiKey = getApiKeyForGroup(baseUrl);
        if (!apiKey) throw new HttpError(400, 'no active key found for this provider group');
        const fetched = await fetchModelsFromEndpoint(baseUrl, apiKey);
        if (fetched.error) throw new HttpError(400, `fetch models failed: ${fetched.error}`);
        const availableModels = new Set(fetched.models.map((m) => m.id));

        let models: string[] = [];
        if (body.autoFetch === true) {
          models = Array.from(availableModels);
        } else {
          const requested = Array.isArray(body.models)
            ? body.models.filter((m): m is string => typeof m === 'string' && m.trim().length > 0).map((m) => m.trim()).slice(0, 500)
            : [];
          const valid: string[] = [];
          const invalid: string[] = [];
          for (const m of requested) {
            if (availableModels.has(m)) valid.push(m);
            else invalid.push(m);
          }
          if (invalid.length && !valid.length) throw new HttpError(400, `none of the models exist on endpoint: ${invalid.slice(0, 5).join(', ')}`);
          models = valid;
          if (invalid.length) {
            const result = importModelsForGroup(baseUrl, models);
            res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
            res.end(JSON.stringify({ ...result, totalRequested: requested.length, validated: valid.length, rejected: invalid.length, rejectedModels: invalid.slice(0, 20) }));
            return;
          }
        }
        if (!models.length) throw new HttpError(400, 'no valid models to import');

        const result = importModelsForGroup(baseUrl, models);
        res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
        res.end(JSON.stringify({ ...result, totalRequested: models.length, validated: models.length, rejected: 0 }));
      } else {
        const id = typeof body.id === 'string' ? body.id.trim() : '';
        if (!id) throw new HttpError(400, 'id is required');

        const resolved = getApiKeyById(id);
        if (!resolved) throw new HttpError(400, 'could not resolve key/baseUrl from id');

        const fetched = await fetchModelsFromEndpoint(resolved.baseUrl, resolved.apiKey);
        const availableModels = new Set(fetched.models.map((m) => m.id));

        let models: string[] = [];
        if (body.autoFetch === true) {
          if (fetched.error) throw new HttpError(400, `fetch models failed: ${fetched.error}`);
          models = Array.from(availableModels);
        } else {
          const requested = Array.isArray(body.models)
            ? body.models.filter((m): m is string => typeof m === 'string' && m.trim().length > 0).map((m) => m.trim()).slice(0, 500)
            : [];
          const valid: string[] = [];
          const invalid: string[] = [];
          for (const m of requested) {
            if (availableModels.has(m)) valid.push(m);
            else invalid.push(m);
          }
          models = valid;
          if (invalid.length && !valid.length) throw new HttpError(400, `none of the models exist on endpoint: ${invalid.slice(0, 5).join(', ')}`);
          if (invalid.length) {
            const result = importModelsForProvider(id, models, prefix);
            res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
            res.end(JSON.stringify({ ...result, totalRequested: requested.length, validated: valid.length, rejected: invalid.length, rejectedModels: invalid.slice(0, 20) }));
            return;
          }
        }
        if (!models.length) throw new HttpError(400, 'no valid models to import');

        const result = importModelsForProvider(id, models, prefix);
        res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
        res.end(JSON.stringify({ ...result, totalRequested: models.length, validated: models.length, rejected: 0 }));
      }
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      const msg = err instanceof Error ? err.message : String(err);
      res.writeHead(status, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ error: { message: msg } }));
    }
    return;
  }
  if (req.method === 'GET' && req.url.startsWith('/api/9router/providers/') && req.url.endsWith('/models')) {
    try {
      const id = decodeURIComponent(req.url.slice('/api/9router/providers/'.length, -'/models'.length));
      if (!id) throw new HttpError(400, 'id is required');
      const models = getProviderModels(id);
      res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ models, total: models.length }));
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      const msg = err instanceof Error ? err.message : String(err);
      res.writeHead(status, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ error: { message: msg } }));
    }
    return;
  }
  if (req.method === 'POST' && req.url === '/api/9router/providers/toggle') {
    try {
      const body = await readJson(req) as { id?: unknown; isActive?: unknown; scope?: unknown };
      const id = typeof body.id === 'string' ? body.id.trim() : '';
      if (!id) throw new HttpError(400, 'id is required');
      const isActive = Boolean(body.isActive);
      const scope = typeof body.scope === 'string' ? body.scope : 'key';

      if (scope === 'group') {
        const result = toggleProviderGroup(id, isActive);
        if (!result.success) throw new HttpError(400, result.error || 'toggle group failed');
        res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
        res.end(JSON.stringify({ success: true, affected: result.affected }));
      } else {
        const result = toggleProvider(id, isActive);
        if (!result.success) throw new HttpError(400, result.error || 'toggle failed');
        res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
        res.end(JSON.stringify({ success: true }));
      }
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      const msg = err instanceof Error ? err.message : String(err);
      res.writeHead(status, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ error: { message: msg } }));
    }
    return;
  }
  if (req.method === 'POST' && req.url === '/api/9router/providers/test-connection') {
    try {
      const body = await readJson(req) as { baseUrl?: unknown; apiKey?: unknown; model?: unknown; id?: unknown };
      let baseUrl = typeof body.baseUrl === 'string' ? body.baseUrl.trim() : '';
      let apiKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
      const model = typeof body.model === 'string' ? body.model.trim() : '';
      const id = typeof body.id === 'string' ? body.id.trim() : '';

      if (!model) throw new HttpError(400, 'model is required');

      if (id && !apiKey) {
        const resolved = getApiKeyById(id);
        if (resolved) {
          apiKey = resolved.apiKey;
          if (!baseUrl) baseUrl = resolved.baseUrl;
        }
      }

      if (!apiKey && baseUrl) {
        apiKey = getApiKeyForGroup(baseUrl) || '';
      }

      if (!baseUrl || !apiKey) {
        throw new HttpError(400, 'could not resolve baseUrl/apiKey');
      }

      const result = await testModelConnection(baseUrl, apiKey, model, id || undefined);
      res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify(result));
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      const msg = err instanceof Error ? err.message : String(err);
      res.writeHead(status, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ error: { message: msg } }));
    }
    return;
  }
  if (req.method === 'POST' && req.url === '/api/9router/models/smoke') {
    try {
      const body = await readJson(req) as {
        models?: unknown;
        prefix?: unknown;
        attemptsPerModel?: unknown;
        concurrency?: unknown;
        delayMs?: unknown;
        timeoutMs?: unknown;
      };
      const models = Array.isArray(body.models)
        ? body.models.filter((m): m is string => typeof m === 'string' && m.trim().length > 0).map((m) => m.trim()).slice(0, 20)
        : undefined;
      const result = await smokeTestOpenAICompatibleModels({
        models,
        prefix: typeof body.prefix === 'string' ? body.prefix : 'al',
        attemptsPerModel: Number(body.attemptsPerModel),
        concurrency: Number(body.concurrency),
        delayMs: Number(body.delayMs),
        timeoutMs: Number(body.timeoutMs),
      });
      res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify(result));
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      const msg = err instanceof Error ? err.message : String(err);
      res.writeHead(status, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ error: { message: msg } }));
    }
    return;
  }
  if (req.method === 'POST' && req.url === '/api/9router/proxies/harvest') {
    try {
      const result = await harvestProxies();
      res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ proxies: result.proxies, total: result.proxies.length, errors: result.errors }));
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      const msg = err instanceof Error ? err.message : String(err);
      res.writeHead(status, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ error: { message: msg } }));
    }
    return;
  }
  if (req.method === 'POST' && req.url === '/api/9router/proxies/auto-assign') {
    try {
      const body = await readJson(req) as { proxies?: unknown; mode?: unknown };
      const proxyList = Array.isArray(body.proxies) ? body.proxies.filter((p: unknown) => typeof p === 'string') as string[] : [];
      const mode = typeof body.mode === 'string' && body.mode === 'round-robin' ? 'round-robin' : 'random';
      if (!proxyList.length) throw new HttpError(400, 'proxies must be non-empty string array');
      const result = assignProxiesToKeys(mode, proxyList);
      res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify(result));
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      const msg = err instanceof Error ? err.message : String(err);
      res.writeHead(status, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ error: { message: msg } }));
    }
    return;
  }
  if (req.method === 'POST' && req.url === '/api/9router/proxies/clear') {
    try {
      const result = clearProxiesFromKeys();
      res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify(result));
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      const msg = err instanceof Error ? err.message : String(err);
      res.writeHead(status, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ error: { message: msg } }));
    }
    return;
  }
  if (req.method === 'GET' && req.url === '/api/9router/proxies/stats') {
    try {
      const result = getProxyStats();
      res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify(result));
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      const msg = err instanceof Error ? err.message : String(err);
      res.writeHead(status, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ error: { message: msg } }));
    }
    return;
  }
  // ── Mysterium VPN proxy routes (extracted to routes/mysterium-routes.ts) ──
  if (await routeMysterium(req, res, {
    allowedOrigins: ALLOWED_ORIGINS,
    maxBodyBytes: MAX_BODY_BYTES,
    getMysteriumStatus,
    connectMysterium,
    disconnectMysterium,
    rotateMysterium,
    getMysteriumConfig,
    getMysteriumProxyUrl,
    assignProxyToSingleKey,
    assignProxiesToKeys,
  })) return;

  if (req.method === 'POST' && req.url === '/api/9router/providers/delete') {
    try {
      const body = await readJson(req) as { id?: unknown };
      const id = typeof body.id === 'string' ? body.id.trim() : '';
      if (!id) throw new HttpError(400, 'id is required');
      const result = await deleteProvider(id);
      if (!result.success) throw new HttpError(400, result.error || 'delete failed');
      res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ success: true }));
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      const msg = err instanceof Error ? err.message : String(err);
      res.writeHead(status, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ error: { message: msg } }));
    }
    return;
  }
  if (req.method === 'GET' && (req.url === '/api/advisor/jobs' || req.url.startsWith('/api/advisor/jobs?'))) {
    let dbJobs: Awaited<ReturnType<typeof listPersistedAdvisorJobs>> = [];
    try {
      dbJobs = await listPersistedAdvisorJobs(50);
    } catch (err) {
      if (process.env.HERMES_DEBUG) console.warn('advisor jobs DB list failed', err instanceof Error ? err.message : String(err));
    }
    const dbIds = new Set(dbJobs.map((job) => job.id));
    const memoryJobs = Array.from(advisorJobs.values())
      .filter((job) => !dbIds.has(job.id))
      .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''))
      .map((job) => ({
        id: job.id,
        status: job.status,
        mode: job.mode,
        roles: job.roles,
        parallel: job.parallel,
        createdAt: job.createdAt,
        updatedAt: job.updatedAt,
        projectSlug: job.projectSlug,
        source: job.source,
        pmApproved: job.pmApproved,
        approvalScope: job.approvalScope ?? null,
        applyPatches: job.applyPatches,
        safeExecutor: job.safeExecutor,
        stageCount: Array.isArray(job.stages) ? job.stages.length : 0,
        inputPreview: typeof job.input === 'string' ? job.input.slice(0, 160) : '',
        verdict: job.verdict ?? null,
        reason: job.reason ?? null,
      }));
    const all = [...dbJobs, ...memoryJobs]
      .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''))
      .slice(0, 50);
    res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
    res.end(JSON.stringify({ generatedAt: new Date().toISOString(), source: dbJobs.length ? 'db_first' : 'memory', count: all.length, jobs: all }));
    return;
  }
  if (req.method === 'GET' && req.url.startsWith('/api/advisor/jobs/')) {
    const id = decodeURIComponent(req.url.slice('/api/advisor/jobs/'.length).split('?')[0]);
    try {
      const persisted = await getPersistedAdvisorJob(id);
      if (persisted) {
        res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
        res.end(JSON.stringify({ ...persisted, source: 'db' }));
        return;
      }
    } catch (err) {
      if (process.env.HERMES_DEBUG) console.warn('advisor job DB detail failed', err instanceof Error ? err.message : String(err));
    }
    const job = advisorJobs.get(id);
    if (!job) {
      res.writeHead(404, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ error: { message: 'advisor job not found or expired' } }));
      return;
    }
    res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
    res.end(JSON.stringify(job));
    return;
  }
  if (req.method === 'POST' && req.url === '/api/handoff') {
    if (composeRateLimited(req)) {
      res.writeHead(429, corsHeaders(req, { 'Content-Type': 'application/json', 'Retry-After': '60' }));
      res.end(JSON.stringify({ error: { message: 'handoff rate limit exceeded', type: 'rate_limit_error' } }));
      return;
    }
    try {
      const body = await readJson(req) as { input?: unknown; role?: unknown; allowedPaths?: unknown };
      if (typeof body.input !== 'string' || !body.input.trim()) throw new HttpError(400, 'input must be a non-empty string');
      if (body.input.length > MAX_MESSAGE_CHARS) throw new HttpError(413, 'input too large');
      const role = (typeof body.role === 'string' ? body.role : 'planner') as ContextPackRole;
      let allowedPaths: string[] = [];
      if (Array.isArray(body.allowedPaths)) {
        allowedPaths = body.allowedPaths.filter((p): p is string => typeof p === 'string' && p.length > 0).slice(0, 64);
      }
      const pack = buildContextPack({ hermesRoot: env.HERMES_ROOT, projectSlug: activeProjectSlug, userInput: body.input, role });
      const proposal = buildHandoffProposal(pack, allowedPaths);
      const validation = validateHandoff(proposal);
      const readiness = executionReadiness();
      res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({
        mode: 'dry_run',
        note: 'Proposal only. No file edits, no execution. Executor wiring is intentionally absent.',
        proposal,
        validation,
        executionReadiness: readiness,
        runtime: runtimeStateSummary(),
      }));
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      const msg = err instanceof Error ? err.message : String(err);
      res.writeHead(status, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ error: { message: msg } }));
    }
    return;
  }
  if (req.method === 'GET' && (req.url === '/v1/models' || req.url === '/api/models' || req.url === '/models')) {
    res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
    res.end(JSON.stringify({
      object: 'list',
      data: [{ id: OPENAI_MODEL_ID, object: 'model', created: Math.floor(Date.now() / 1000), owned_by: 'hermes' }],
    }));
    return;
  }
  if (req.method === 'POST' && (req.url === '/v1/chat/completions' || req.url === '/chat/completions' || req.url === '/api/chat/completions')) {
    try {
      const body = await readJson(req) as { messages?: unknown; stream?: boolean; model?: string; sessionId?: unknown; source?: unknown; projectSlug?: unknown };
      const messages = validateMessages(body.messages);
      const question = lastUserMessage(messages);
      if (!question) { res.writeHead(400, corsHeaders(req, { 'Content-Type': 'application/json' })).end(JSON.stringify({ error: { message: 'no user message' } })); return; }
      const sanitized = sanitizePromptInjection(question).sanitized;

      // TOPIC-0: resolve session → projectSlug + cross-project guard
      const resolved = await resolveSession(req, body, { autoInit: true });
      const sessionProjectSlug = resolved.projectSlug;

      // Persist session token in response so dashboard can bind to workspace_sessions
      const sessionToken = resolved.sessionToken;

      const wantsDetail = /\b(detail|detailed|sumber|bukti|evidence|lengkap|rinci|panjang|mendalam|full|deep|analisa penuh|analisis penuh)\b/i.test(sanitized);
      const wantsShort = /\b(short|ringkas|singkat|compact|pendek)\b/i.test(sanitized);
      const source = String(body.source || 'dashboard');
      const isDashboard = source === 'dashboard' || source === 'n8n' || source === 'chat';
      const compact = isDashboard ? !wantsDetail : false;
      const showEvidence = isDashboard ? wantsDetail : true;
      const fastLlm = isDashboard ? !wantsDetail : false;
      const maxLlmIterations = isDashboard ? (wantsDetail ? 2 : 1) : undefined;
      const stackInfo = detectProjectStack(env.HERMES_ROOT, sessionProjectSlug);
      const requestLlm = meteredLlm(llm, { projectId: resolved.session?.projectId, sessionId: resolved.session?.sessionId, provider: `hermes-v2:${source}` });
      const result = await answerWithHermesV2(sanitized, {
        hermesRoot: env.HERMES_ROOT,
        databaseUrl: env.HERMES_DATABASE_URL,
        projectSlug: sessionProjectSlug,
        llm: requestLlm,
        messages,
        compact,
        showEvidence,
        fastLlm,
        maxLlmIterations,
        pmApproved: false,
      });
      const presented = presentAnswer(result, req, { source, wantsDetail });
      const advisorMeta = await maybeAdvisorEnrich(sanitized);
      const created = Math.floor(Date.now() / 1000);
      const id = `chatcmpl-hermes-${created}`;
      if (body.stream) {
        res.writeHead(200, corsHeaders(req, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache', Connection: 'keep-alive' }));
        const first = { id, object: 'chat.completion.chunk', created, model: OPENAI_MODEL_ID, choices: [{ index: 0, delta: { role: 'assistant' }, finish_reason: null }] };
        res.write(`data: ${JSON.stringify(first)}\n\n`);
        for (const piece of chunkText(presented.answer, STREAM_CHUNK_SIZE)) {
          const chunk = { id, object: 'chat.completion.chunk', created, model: OPENAI_MODEL_ID, choices: [{ index: 0, delta: { content: piece }, finish_reason: null }] };
          res.write(`data: ${JSON.stringify(chunk)}\n\n`);
          if (STREAM_DELAY_MS > 0) await sleep(STREAM_DELAY_MS);
        }
        const done = { id, object: 'chat.completion.chunk', created, model: OPENAI_MODEL_ID, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] };
        res.write(`data: ${JSON.stringify(done)}\n\n`);
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }
      res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({
        id,
        object: 'chat.completion',
        created,
        model: OPENAI_MODEL_ID,
        choices: [{ index: 0, message: { role: 'assistant', content: presented.answer }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
        hermes: { memoryHit: result.memoryHit, llmUsed: result.llmUsed, iterations: result.iterations, confidence: result.confidence, sourceType: result.sourceType, awareness: result.awareness, posture: result.posture, route: result.route, advisor: advisorMeta, footer: presented.footer, debug: presented.debug, detailMode: wantsDetail, reconcile: result.reconcile ? { domain: result.reconcile.domain, status: result.reconcile.status, oneLine: result.reconcile.oneLine, claimCount: result.reconcile.claims.length } : null, project: sessionProjectSlug, stack: stackInfo.stack, languages: stackInfo.languages, frameworks: stackInfo.frameworks, stackMarkers: stackInfo.markers, sessionToken: resolved.sessionToken, sessionReason: resolved.reason, eventSource: resolved.source, scope: result.scope?.mode, topic: result.topic?.currentTopic, topicShifted: result.topic?.topicShifted ?? false, needsScopeChoice: result.needsScopeChoice ?? false, scopeOptions: result.needsScopeChoice ? result.topic?.scopeOptions : undefined },
      }));
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      const msg = err instanceof Error ? err.message : String(err);
      if (!res.headersSent) {
        res.writeHead(status, corsHeaders(req, { 'Content-Type': 'application/json' }));
        res.end(JSON.stringify({ error: { message: msg } }));
      }
    }
    return;
  }
  if (req.method === 'POST' && req.url === '/api/ask') {
    try {
      const body = await readJson(req) as { question?: unknown; sessionId?: unknown; source?: unknown; projectSlug?: unknown };
      if (typeof body.question !== 'string') throw new HttpError(400, 'question must be a string');
      if (body.question.length > MAX_MESSAGE_CHARS) throw new HttpError(413, 'question too large');
      const question = body.question.trim();
      if (!question) { res.writeHead(400, corsHeaders(req, { 'Content-Type': 'application/json' })).end(JSON.stringify({ error: 'empty question' })); return; }
      // TOPIC-0: session resolution + cross-project guard
      const resolved = await resolveSession(req, body, { autoInit: true });
      const requestLlm = meteredLlm(llm, { projectId: resolved.session?.projectId, sessionId: resolved.session?.sessionId, provider: `hermes-v2:${resolved.source}` });
      const result = await runHermes(sanitizePromptInjection(question).sanitized, undefined, resolved.projectSlug, requestLlm);
      const presented = presentAnswer(result, req);
      const advisorMeta = await maybeAdvisorEnrich(question);
      res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({
        answer: presented.answer,
        memoryHit: result.memoryHit,
        llmUsed: result.llmUsed,
        iterations: result.iterations,
        confidence: result.confidence,
        sourceType: result.sourceType,
        awareness: result.awareness,
        posture: result.posture,
        route: result.route,
        advisor: advisorMeta,
        footer: presented.footer,
        debug: presented.debug,
        reconcile: result.reconcile ? { domain: result.reconcile.domain, status: result.reconcile.status, oneLine: result.reconcile.oneLine, claimCount: result.reconcile.claims.length } : null,
        project: resolved.projectSlug,
        sessionToken: resolved.sessionToken,
        sessionReason: resolved.reason,
        eventSource: resolved.source,
        scope: result.scope,
        topic: result.topic ? { currentTopic: result.topic.currentTopic, priorTopic: result.topic.priorTopic, topicShifted: result.topic.topicShifted, ambiguous: result.topic.ambiguous } : undefined,
        needsScopeChoice: result.needsScopeChoice ?? false,
        scopeOptions: result.needsScopeChoice ? result.topic?.scopeOptions : undefined,
        ownership: result.ownership,
        evidence: result.hits.slice(0, 8).map((hit) => ({ path: hit.path, trust: hit.trust, score: hit.score })),
      }));
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      const msg = err instanceof Error ? err.message : String(err);
      if (!res.headersSent) {
        res.writeHead(status, corsHeaders(req, { 'Content-Type': 'application/json' }));
        res.end(JSON.stringify({ error: msg }));
      }
    }
    return;
  }
  if (req.method === 'GET' && req.url === '/api/control-room/health') {
    res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
    res.end(JSON.stringify({ ...controlRoomHealth(env.HERMES_ROOT, activeProjectSlug, env.HERMES_DATABASE_URL), backup: backupStatus(env.HERMES_ROOT) }));
    return;
  }
  if (req.method === 'GET' && req.url === '/api/n8n/status') {
    try {
      const now = Date.now();
      if (n8nStatusCache.value && now - n8nStatusCache.at < n8nStatusCache.ttlMs) {
        res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json', 'X-Cache': 'HIT' }));
        res.end(JSON.stringify(n8nStatusCache.value));
        return;
      }

      const ac = new AbortController();
      const timeout = setTimeout(() => ac.abort(), 5000);
      let n8nOnline = false;
      try {
        const h = await fetch(`${env.N8N_BASE_URL}/healthz`, { signal: ac.signal });
        n8nOnline = h.ok;
      } catch { n8nOnline = false; }

      type WorkflowMeta = { id: string; name: string; active: boolean; updatedAt?: string };
      let workflows: WorkflowMeta[] = [];
      let workflowsError: string | null = null;
      if (n8nOnline && env.N8N_API_KEY) {
        try {
          const w = await fetch(`${env.N8N_BASE_URL}/api/v1/workflows`, {
            headers: { 'X-N8N-API-KEY': env.N8N_API_KEY, Accept: 'application/json' },
            signal: ac.signal,
          });
          if (w.ok) {
            const json = await w.json() as { data?: WorkflowMeta[] };
            workflows = Array.isArray(json.data) ? json.data : [];
          } else {
            workflowsError = `workflows API ${w.status}`;
          }
        } catch (err) {
          workflowsError = err instanceof Error ? err.message : String(err);
        }
      } else if (n8nOnline && !env.N8N_API_KEY) {
        workflowsError = 'N8N_API_KEY not set';
      }
      clearTimeout(timeout);

      const expected = ['control-room-intake', 'metrics-monitor', 'risk-audit-ledger', 'security-health-ops', 'project-onboarding'];
      const workflowNames = workflows.map((w) => w.name.toLowerCase());
      const missing = expected.filter((slug) => !workflowNames.some((name) => name.includes(slug)));
      const body = {
        n8nOnline,
        apiKeyConfigured: Boolean(env.N8N_API_KEY),
        totalWorkflows: workflows.length,
        activeWorkflows: workflows.filter((w) => w.active).length,
        inactiveWorkflows: workflows.filter((w) => !w.active).length,
        expectedWorkflows: expected,
        missingWorkflows: missing,
        workflows: workflows.map((w) => ({ id: w.id, name: w.name, active: w.active, updatedAt: w.updatedAt ?? null })),
        workflowsError,
        checkedAt: new Date().toISOString(),
      };
      n8nStatusCache.value = body;
      n8nStatusCache.at = now;
      res.writeHead(n8nOnline ? 200 : 503, corsHeaders(req, { 'Content-Type': 'application/json', 'X-Cache': 'MISS' }));
      res.end(JSON.stringify(body));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (controlRoomDbUnavailable(err)) {
        const url = new URL(req.url, 'http://localhost');
        const projectSlug = url.searchParams.get('projectSlug') || undefined;
        const days = Number(url.searchParams.get('days') || '7');
        res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
        res.end(JSON.stringify({ ...emptyTokenMetrics(projectSlug, days), warning: msg }));
      } else {
        res.writeHead(503, corsHeaders(req, { 'Content-Type': 'application/json' }));
        res.end(JSON.stringify({ error: { message: msg } }));
      }
    }
    return;
  }
  if (req.method === 'GET' && (req.url === '/api/control-room/learning-loop' || req.url.startsWith('/api/control-room/learning-loop?'))) {
    try {
      const url = new URL(req.url, 'http://localhost');
      const projectSlug = url.searchParams.get('projectSlug') || activeProjectSlug;
      const status = await learningLoopStatus(env.HERMES_DATABASE_URL, env.HERMES_ROOT, projectSlug);
      res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify(status));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.writeHead(503, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ error: { message: msg } }));
    }
    return;
  }
  if (req.method === 'GET' && (req.url === '/api/projects' || req.url.startsWith('/api/projects?'))) {
    try {
      const projects = await listControlRoomProjects(env.HERMES_DATABASE_URL, env.HERMES_ROOT);
      res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ projects }));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (controlRoomDbUnavailable(err)) {
        const fallback = { slug: activeProjectSlug, name: projectLabel(activeProjectSlug), topicCount: 0, ...detectProjectStack(env.HERMES_ROOT, activeProjectSlug) };
        res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
        res.end(JSON.stringify({ projects: [fallback], schemaReady: false, migrationRequired: 'architecture/db/migrations/2026-06-08_workspace_sessions_llm_metrics.sql', warning: msg }));
      } else {
        res.writeHead(503, corsHeaders(req, { 'Content-Type': 'application/json' }));
        res.end(JSON.stringify({ error: { message: msg }, projects: [] }));
      }
    }
    return;
  }
  if (req.method === 'POST' && req.url === '/api/projects/import') {
    if (composeRateLimited(req)) {
      res.writeHead(429, corsHeaders(req, { 'Content-Type': 'application/json', 'Retry-After': '60' }));
      res.end(JSON.stringify({ error: { message: 'import rate limit exceeded', type: 'rate_limit_error' } }));
      return;
    }
    try {
      const body = await readJson(req);
      const input = validateProjectImport(body);
      const result = await importProject(env.HERMES_DATABASE_URL, input);
      writeAuditEvent(env.HERMES_ROOT, { source: 'http', eventType: 'project_import', projectSlug: result.slug, severity: 'low', summary: `imported ${result.slug} (${result.topicCount} topics)`, payload: { topics: result.topics } });
      await ingestAuditEventToMemory(env.HERMES_DATABASE_URL, result.slug, { source: 'http', eventType: 'project_import', projectSlug: result.slug, severity: 'low', summary: `imported ${result.slug} (${result.topicCount} topics)`, payload: { topics: result.topics } }).catch((err) => { if (process.env.HERMES_DEBUG) console.warn('Hermes learning-loop ingest (import) failed', err instanceof Error ? err.message : String(err)); });
      res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ imported: true, ...result }));
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 400;
      const msg = err instanceof Error ? err.message : String(err);
      res.writeHead(status, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ error: { message: msg } }));
    }
    return;
  }
  if (req.method === 'POST' && req.url === '/api/projects/import-path') {
    if (composeRateLimited(req)) {
      res.writeHead(429, corsHeaders(req, { 'Content-Type': 'application/json', 'Retry-After': '60' }));
      res.end(JSON.stringify({ error: { message: 'import rate limit exceeded', type: 'rate_limit_error' } }));
      return;
    }
    try {
      const body = await readJson(req);
      const pathInput = validateProjectPathImport(body);
      const input = buildProjectImportFromPath(env.HERMES_ROOT, pathInput);
      const result = await importProject(env.HERMES_DATABASE_URL, input);
      writeAuditEvent(env.HERMES_ROOT, { source: 'http', eventType: 'project_import_path', projectSlug: result.slug, severity: 'low', summary: `imported ${result.slug} from path (${result.topicCount} topics)`, payload: { root: input.root, stack: input.stack, topics: result.topics } });
      await ingestAuditEventToMemory(env.HERMES_DATABASE_URL, result.slug, { source: 'http', eventType: 'project_import_path', projectSlug: result.slug, severity: 'low', summary: `imported ${result.slug} from path (${result.topicCount} topics)`, payload: { stack: input.stack, topics: result.topics } }).catch((err) => { if (process.env.HERMES_DEBUG) console.warn('Hermes learning-loop ingest (import path) failed', err instanceof Error ? err.message : String(err)); });
      res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ imported: true, ...result, root: input.root, stack: input.stack }));
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 400;
      const msg = err instanceof Error ? err.message : String(err);
      res.writeHead(status, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ error: { message: msg } }));
    }
    return;
  }
  if (req.method === 'POST' && req.url === '/api/projects/preview-path') {
    try {
      const body = await readJson(req);
      const pathInput = validateProjectPathImport(body);
      const input = buildProjectImportFromPath(env.HERMES_ROOT, pathInput);
      res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ preview: true, ...input, root: input.root, stack: input.stack }));
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 400;
      const msg = err instanceof Error ? err.message : String(err);
      res.writeHead(status, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ error: { message: msg } }));
    }
    return;
  }
  // Browse directories for project import folder picker
  if (req.method === 'GET' && req.url && req.url.startsWith('/api/browse-dirs')) {
    try {
      const url = new URL(req.url, 'http://localhost');
      const requestedPath = url.searchParams.get('path') || '';
      const workspaceRoot = resolve(env.HERMES_ROOT, '..');
      const target = requestedPath ? resolve(workspaceRoot, requestedPath) : workspaceRoot;
      const resolved = resolve(target);
      // Security: must be inside workspace root
      const rel = relative(workspaceRoot, resolved);
      if (rel.startsWith('..') || isAbsolute(rel)) {
        res.writeHead(403, corsHeaders(req, { 'Content-Type': 'application/json' }));
        res.end(JSON.stringify({ error: 'path must be inside workspace root' }));
        return;
      }
      if (!existsSync(resolved) || !statSync(resolved).isDirectory()) {
        res.writeHead(400, corsHeaders(req, { 'Content-Type': 'application/json' }));
        res.end(JSON.stringify({ error: 'path must be an existing directory' }));
        return;
      }
      const entries = readdirSync(resolved, { withFileTypes: true })
        .filter(d => d.isDirectory() && !d.name.startsWith('.') && d.name !== 'node_modules')
        .map(d => d.name)
        .sort();
      const parent = rel && rel !== '.' ? relative(workspaceRoot, resolve(resolved, '..')) : null;
      res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({
        current: rel || '.',
        parent: parent && !parent.startsWith('..') ? parent : null,
        entries,
        workspaceRoot
      }));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.writeHead(500, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ error: msg }));
    }
    return;
  }
  if (req.method === 'GET' && req.url && req.url.startsWith('/api/graphify/status')) {
    try {
      const url = new URL(req.url, 'http://localhost');
      const slug = url.searchParams.get('projectSlug') || activeProjectSlug;
      const status = await checkGraphifyStatus(env.HERMES_ROOT, slug);
      res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify(status));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.writeHead(503, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ available: false, error: msg }));
    }
    return;
  }
  // Tier 2.9: list scanner reports under <projectRoot>/scripts/reports/.
  if (req.method === 'GET' && req.url && req.url.startsWith('/api/scanners')) {
    try {
      const url = new URL(req.url, 'http://localhost');
      const slug = url.searchParams.get('projectSlug') || activeProjectSlug;
      const id = url.searchParams.get('id');
      if (id) {
        const severity = url.searchParams.get('severity') as 'critical' | 'high' | 'medium' | 'low' | 'info' | 'any' | null;
        const limit = Number(url.searchParams.get('limit') || '200');
        const detail = readScannerDetail(slug, id, { limit, severity: severity || 'any' });
        if (!detail) {
          res.writeHead(404, corsHeaders(req, { 'Content-Type': 'application/json' }));
          res.end(JSON.stringify({ error: 'scanner report not found', slug, id }));
          return;
        }
        res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
        res.end(JSON.stringify(detail));
        return;
      }
      const reports = listScannerReports(slug);
      res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ projectSlug: slug, reports }));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.writeHead(500, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ error: msg }));
    }
    return;
  }
  if (req.method === 'GET' && req.url && req.url.startsWith('/api/graphify/tree')) {
    try {
      const url = new URL(req.url, 'http://localhost');
      const slug = decodeURIComponent(url.searchParams.get('projectSlug') || '');
      if (!slug) {
        res.writeHead(400, corsHeaders(req, { 'Content-Type': 'application/json' }));
        res.end(JSON.stringify({ error: { message: 'projectSlug is required' } }));
        return;
      }
      const treePath = join(graphifyOutputDir(env.HERMES_ROOT, slug), 'GRAPH_TREE.html');
      if (!existsSync(treePath)) {
        res.writeHead(404, corsHeaders(req, { 'Content-Type': 'application/json' }));
        res.end(JSON.stringify({ error: { message: 'GRAPH_TREE.html not found — build Graphify first' } }));
        return;
      }
      const html = readFileSync(treePath, 'utf8');
      res.writeHead(200, corsHeaders(req, { 'Content-Type': 'text/html; charset=utf-8' }));
      res.end(html);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.writeHead(500, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ error: { message: msg } }));
    }
    return;
  }
  if (req.method === 'GET' && req.url && req.url.startsWith('/api/graphify/report')) {
    try {
      const url = new URL(req.url, 'http://localhost');
      const slug = decodeURIComponent(url.searchParams.get('projectSlug') || '');
      if (!slug) {
        res.writeHead(400, corsHeaders(req, { 'Content-Type': 'application/json' }));
        res.end(JSON.stringify({ error: { message: 'projectSlug is required' } }));
        return;
      }
      const reportPath = join(graphifyOutputDir(env.HERMES_ROOT, slug), 'GRAPH_REPORT.md');
      if (!existsSync(reportPath)) {
        res.writeHead(404, corsHeaders(req, { 'Content-Type': 'application/json' }));
        res.end(JSON.stringify({ error: { message: 'GRAPH_REPORT.md not found — build Graphify first' } }));
        return;
      }
      const report = readFileSync(reportPath, 'utf8');
      res.writeHead(200, corsHeaders(req, { 'Content-Type': 'text/markdown; charset=utf-8' }));
      res.end(report);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.writeHead(500, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ error: { message: msg } }));
    }
    return;
  }
  if (req.method === 'POST' && req.url === '/api/graphify/query') {
    if (composeRateLimited(req)) {
      res.writeHead(429, corsHeaders(req, { 'Content-Type': 'application/json', 'Retry-After': '60' }));
      res.end(JSON.stringify({ error: { message: 'query rate limit exceeded', type: 'rate_limit_error' } }));
      return;
    }
    try {
      const body = await readJson(req) as { projectSlug?: string; question?: string };
      const projectSlug = body.projectSlug || activeProjectSlug;
      const question = body.question || '';
      const result = await runGraphifyQuery(env.HERMES_ROOT, projectSlug, question);
      writeAuditEvent(env.HERMES_ROOT, { source: 'http', eventType: 'graphify_query', projectSlug, severity: 'low', summary: `graphify query: ${question}`, payload: { question, nodes: result.nodes } });
      res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify(result));
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 400;
      const msg = err instanceof Error ? err.message : String(err);
      res.writeHead(status, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ error: { message: msg } }));
    }
    return;
  }
  if (req.method === 'POST' && req.url === '/api/graphify/notes') {
    if (composeRateLimited(req)) {
      res.writeHead(429, corsHeaders(req, { 'Content-Type': 'application/json', 'Retry-After': '60' }));
      res.end(JSON.stringify({ error: { message: 'notes rate limit exceeded', type: 'rate_limit_error' } }));
      return;
    }
    try {
      const body = await readJson(req) as { projectSlug?: string };
      const projectSlug = body.projectSlug || activeProjectSlug;
      const result = generateGraphifyNotes(env.HERMES_ROOT, projectSlug);
      writeAuditEvent(env.HERMES_ROOT, { source: 'http', eventType: 'graphify_notes', projectSlug, severity: 'low', summary: `graphify notes: ${projectSlug} (${result.files.length} files)`, payload: { files: result.files, counts: result.counts } });
      res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify(result));
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 400;
      const msg = err instanceof Error ? err.message : String(err);
      res.writeHead(status, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ error: { message: msg } }));
    }
    return;
  }
  if (req.method === 'POST' && req.url === '/api/projects/build-graphify') {
    if (composeRateLimited(req)) {
      res.writeHead(429, corsHeaders(req, { 'Content-Type': 'application/json', 'Retry-After': '60' }));
      res.end(JSON.stringify({ error: { message: 'build rate limit exceeded', type: 'rate_limit_error' } }));
      return;
    }
    try {
      const body = await readJson(req) as { path?: string; projectSlug?: string; autoWriteGraphifyIgnore?: boolean };
      const projectSlug = body.projectSlug || activeProjectSlug;
      const path = body.path || projectRoot(projectSlug) || smartposRepoRoot();
      const profile = projectProfile(projectSlug);
      const result = await runGraphifyBuild(HERMES_REPO_ROOT, path, projectSlug, undefined, {
        autoWriteGraphifyIgnore: body.autoWriteGraphifyIgnore === true,
        profileStack: profile?.stack ?? null,
        extraIgnore: profile?.extraIgnore ?? [],
      });
      writeAuditEvent(HERMES_REPO_ROOT, { source: 'http', eventType: 'graphify_build', projectSlug, severity: 'low', summary: `graphify build: ${result.slug} (${result.nodes} nodes, ${result.edges} edges, stack=${result.stack || 'unknown'})`, payload: { slug: result.slug, nodes: result.nodes, edges: result.edges, stack: result.stack, ignoreSource: result.ignoreSource, autoWritten: result.autoWritten, extraIgnoreApplied: result.extraIgnoreApplied } });
      res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ imported: true, ...result }));
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 400;
      const msg = err instanceof Error ? err.message : String(err);
      res.writeHead(status, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ error: { message: msg } }));
    }
    return;
  }
  if (req.method === 'POST' && req.url === '/api/projects/import-graphify') {
    if (composeRateLimited(req)) {
      res.writeHead(429, corsHeaders(req, { 'Content-Type': 'application/json', 'Retry-After': '60' }));
      res.end(JSON.stringify({ error: { message: 'import rate limit exceeded', type: 'rate_limit_error' } }));
      return;
    }
    try {
      const body = await readJson(req) as { path?: string; projectSlug?: string; slug?: string; name?: string };
      const projectSlug = body.projectSlug || body.slug || activeProjectSlug;
      const path = body.path || projectRoot(projectSlug) || smartposRepoRoot();
      const name = body.name || projectSlug;
      const profile = projectProfile(projectSlug);
      const buildResult = await runGraphifyBuild(HERMES_REPO_ROOT, path, projectSlug, undefined, {
        autoWriteGraphifyIgnore: (body as { autoWriteGraphifyIgnore?: boolean }).autoWriteGraphifyIgnore === true,
        profileStack: profile?.stack ?? null,
        extraIgnore: profile?.extraIgnore ?? [],
      });
      const importInput = buildProjectImportFromPath(HERMES_REPO_ROOT, { path, slug: projectSlug, name });
      const importResult = await importProject(env.HERMES_DATABASE_URL, importInput);
      writeAuditEvent(env.HERMES_ROOT, { source: 'http', eventType: 'graphify_import', projectSlug: importResult.slug, severity: 'low', summary: `graphify import: ${importResult.slug} (${buildResult.nodes} nodes, ${buildResult.edges} edges)`, payload: { ...buildResult, topics: importResult.topics } });
      await ingestAuditEventToMemory(env.HERMES_DATABASE_URL, importResult.slug, { source: 'http', eventType: 'graphify_import', projectSlug: importResult.slug, severity: 'low', summary: `graphify import: ${importResult.slug} (${buildResult.nodes} nodes, ${buildResult.edges} edges)`, payload: { ...buildResult, topics: importResult.topics } }).catch((err) => { if (process.env.HERMES_DEBUG) console.warn('Hermes learning-loop ingest (graphify import) failed', err instanceof Error ? err.message : String(err)); });
      res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ imported: true, ...buildResult, ...importResult, root: importInput.root, stack: importInput.stack }));
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 400;
      const msg = err instanceof Error ? err.message : String(err);
      res.writeHead(status, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ error: { message: msg } }));
    }
    return;
  }
  if (req.method === 'GET' && (req.url === '/api/sessions' || req.url.startsWith('/api/sessions?'))) {
    try {
      const url = new URL(req.url, 'http://localhost');
      const projectSlug = url.searchParams.get('projectSlug') || undefined;
      const debug = wantsDebug(req);
      const rows = await listControlRoomSessions(env.HERMES_DATABASE_URL, projectSlug);
      const out = rows.map((row) => ({ sessionToken: debug ? row.sessionToken : row.redactedToken, activeProject: row.activeProject, eventSource: row.eventSource, expiresAt: row.expiresAt }));
      res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ sessions: out }));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (controlRoomDbUnavailable(err)) {
        res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
        res.end(JSON.stringify({ sessions: [], schemaReady: false, migrationRequired: 'architecture/db/migrations/2026-06-08_workspace_sessions_llm_metrics.sql', warning: msg }));
      } else {
        res.writeHead(503, corsHeaders(req, { 'Content-Type': 'application/json' }));
        res.end(JSON.stringify({ error: { message: msg }, sessions: [] }));
      }
    }
    return;
  }
  if (req.method === 'GET' && (req.url === '/api/metrics/tokens' || req.url.startsWith('/api/metrics/tokens?'))) {
    try {
      const url = new URL(req.url, 'http://localhost');
      const projectSlug = url.searchParams.get('projectSlug') || undefined;
      const days = Number(url.searchParams.get('days') || '7');
      const metrics = await tokenMetrics(env.HERMES_DATABASE_URL, projectSlug, days);
      res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify(metrics));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (controlRoomDbUnavailable(err)) {
        const url = new URL(req.url, 'http://localhost');
        const projectSlug = url.searchParams.get('projectSlug') || undefined;
        const days = Number(url.searchParams.get('days') || '7');
        res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
        res.end(JSON.stringify({ ...emptyTokenMetrics(projectSlug, days), warning: msg }));
      } else {
        res.writeHead(503, corsHeaders(req, { 'Content-Type': 'application/json' }));
        res.end(JSON.stringify({ error: { message: msg } }));
      }
    }
    return;
  }
  if (req.method === 'POST' && req.url === '/api/audit/events') {
    try {
      const body = await readJson(req);
      const event = validateAuditEvent(body);
      const written = writeAuditEvent(env.HERMES_ROOT, event);
      await ingestAuditEventToMemory(env.HERMES_DATABASE_URL, event.projectSlug || activeProjectSlug, event).catch((err) => { if (process.env.HERMES_DEBUG) console.warn('Hermes learning-loop ingest failed', err instanceof Error ? err.message : String(err)); });
      res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ accepted: written.accepted, ts: written.event.ts }));
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 400;
      const msg = err instanceof Error ? err.message : String(err);
      res.writeHead(status, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ error: { message: msg } }));
    }
    return;
  }
  if (req.method === 'GET' && (req.url === '/api/audit/events' || req.url.startsWith('/api/audit/events?'))) {
    const url = new URL(req.url, 'http://localhost');
    const limit = Number(url.searchParams.get('limit') || '50');
    const projectSlug = url.searchParams.get('projectSlug') || undefined;
    res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
    res.end(JSON.stringify({ events: readAuditEvents(env.HERMES_ROOT, limit, projectSlug), projectSlug: projectSlug || null }));
    return;
  }
  if (req.method === 'GET' && (req.url === '/api/signal/audit' || req.url?.startsWith('/api/signal/audit?'))) {
    try {
      const url = new URL(req.url, 'http://localhost');
      const limit = Math.min(Number(url.searchParams.get('limit') || '50'), 200);
      const { getRecentAuditEvents } = await import('./lib/audit-trail.js');
      const events = await getRecentAuditEvents({ databaseUrl: env.HERMES_DATABASE_URL, projectSlug: activeProjectSlug, sessionToken: 'server' }, limit);
      res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ events, count: events.length }));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.writeHead(503, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ error: { message: msg }, events: [] }));
    }
    return;
  }
  if (req.method === 'GET' && (req.url === '/api/md-index' || req.url.startsWith('/api/md-index?'))) {
    try {
      const url = new URL(req.url, 'http://localhost');
      const slug = url.searchParams.get('projectSlug') || activeProjectSlug;
      const projectRoot = resolveProjectRoot(env.HERMES_ROOT, slug);
      const refresh = url.searchParams.get('refresh') === '1';
      const cachedPath = join(env.HERMES_ROOT, 'Hermes', 'registry', `md-index.${slug}.json`);
      let index;
      if (!refresh && existsSync(cachedPath)) {
        index = JSON.parse(readFileSync(cachedPath, 'utf8'));
      } else {
        index = buildMdIndex({ hermesRoot: env.HERMES_ROOT, projectSlug: slug, projectRoot, write: true });
      }
      res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify(index));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.writeHead(500, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ error: { message: msg } }));
    }
    return;
  }
  if (req.method === 'POST' && req.url === '/api/impl-events') {
    try {
      const body = await readJson(req) as { projectSlug?: unknown; kind?: unknown; title?: unknown; files?: unknown; commands?: unknown; verify?: unknown; runId?: unknown; source?: unknown };
      const slug = typeof body.projectSlug === 'string' && body.projectSlug.trim() ? body.projectSlug.trim() : activeProjectSlug;
      const kind = (typeof body.kind === 'string' && ['implementation', 'milestone', 'fix', 'audit', 'decision'].includes(body.kind) ? body.kind : 'implementation') as 'implementation' | 'milestone' | 'fix' | 'audit' | 'decision';
      const title = typeof body.title === 'string' ? body.title.trim().slice(0, 240) : '';
      if (!title) throw new HttpError(400, 'title required');
      const files = Array.isArray(body.files) ? body.files.filter((p): p is string => typeof p === 'string').slice(0, 50) : undefined;
      const commands = Array.isArray(body.commands) ? body.commands.filter((c): c is string => typeof c === 'string').slice(0, 10) : undefined;
      const verify = typeof body.verify === 'string' ? body.verify.slice(0, 500) : undefined;
      const runId = typeof body.runId === 'string' ? body.runId.slice(0, 80) : undefined;
      const source = typeof body.source === 'string' && body.source.trim() ? body.source.slice(0, 80) : 'http';
      const event = recordImplementationEvent(env.HERMES_ROOT, { projectSlug: slug, kind, title, files, commands, verify, runId, source });
      res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ accepted: true, event }));
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 400;
      const msg = err instanceof Error ? err.message : String(err);
      res.writeHead(status, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ error: { message: msg } }));
    }
    return;
  }
  if (req.method === 'GET' && (req.url === '/api/impl-events' || req.url.startsWith('/api/impl-events?'))) {
    try {
      const url = new URL(req.url, 'http://localhost');
      const slug = url.searchParams.get('projectSlug') || activeProjectSlug;
      const limit = Math.min(500, Math.max(1, Number(url.searchParams.get('limit') || '50')));
      const events = readImplementationEvents(env.HERMES_ROOT, slug, limit);
      res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ projectSlug: slug, count: events.length, events }));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.writeHead(500, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ error: { message: msg } }));
    }
    return;
  }
  // ── Alerts routes (extracted to routes/alerts-routes.ts) ──
  if (await routeAlerts(req, res, {
    databaseUrl: env.HERMES_DATABASE_URL,
    activeProjectSlug,
    maxBodyBytes: MAX_BODY_BYTES,
    allowedOrigins: ALLOWED_ORIGINS,
    listAlerts,
    createAlert,
    acknowledgeAlertById,
    acknowledgeAlertsBulk,
    resolveProjectId: async (slug) => {
      if (!env.HERMES_DATABASE_URL) return null;
      const { withClient } = await import('./lib/workspace-state.js');
      return withClient(env.HERMES_DATABASE_URL, async (client) => {
        const r = await client.query(`SELECT id FROM projects WHERE slug = $1`, [slug]);
        return (r.rows[0]?.id as string | undefined) ?? null;
      });
    },
  })) return;
  if (req.method === 'GET' && (req.url === '/api/storage/summary' || req.url.startsWith('/api/storage/summary?'))) {
    // Per-project counts across DB tables + ledger file. Used by Storage tab to show
    // what each project actually has in storage (was previously SmartPOS-only by accident).
    try {
      const url = new URL(req.url, 'http://localhost');
      const slug = (url.searchParams.get('projectSlug') || activeProjectSlug || DEFAULTS.PROJECT_SLUG).trim();
      const { withClient } = await import('./lib/workspace-state.js');
      const counts = await withClient(env.HERMES_DATABASE_URL, async (client) => {
        const q = async (sql: string) => {
          try { const r = await client.query(sql, [slug]); return Number(r.rows[0]?.count || 0); }
          catch { return null; }
        };
        return {
          sessions: await q(`SELECT COUNT(*) FROM workspace_sessions ws JOIN projects p ON p.id=ws.project_id WHERE p.slug=$1`),
          llmMetrics: await q(`SELECT COUNT(*) FROM llm_metrics m JOIN projects p ON p.id=m.project_id WHERE p.slug=$1`),
          riskLogs: await q(`SELECT COUNT(*) FROM risk_heuristic_logs l JOIN projects p ON p.id=l.project_id WHERE p.slug=$1`),
          feedback: await q(`SELECT COUNT(*) FROM feedback f JOIN projects p ON p.id=f.project_id WHERE p.slug=$1`),
          alerts: await q(`SELECT COUNT(*) FROM alerts a JOIN projects p ON p.id=a.project_id WHERE p.slug=$1`),
        };
      });
      const auditCount = readAuditEvents(env.HERMES_ROOT, 500, slug).length;
      res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ projectSlug: slug, db: counts, file: { auditEvents: auditCount } }));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.writeHead(503, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ error: { message: msg } }));
    }
    return;
  }
  if (req.method === 'GET' && (req.url === '/api/risk/logs' || req.url.startsWith('/api/risk/logs?'))) {
    try {
      const url = new URL(req.url, 'http://localhost');
      const projectSlug = url.searchParams.get('projectSlug') || undefined;
      const limit = Number(url.searchParams.get('limit') || '50');
      const logs = await riskLogs(env.HERMES_DATABASE_URL, projectSlug, limit);
      res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ logs }));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (controlRoomDbUnavailable(err)) {
        res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
        res.end(JSON.stringify({ logs: [], schemaReady: false, migrationRequired: 'architecture/db/migrations/2026-06-08_workspace_sessions_llm_metrics.sql', warning: msg }));
      } else {
        res.writeHead(503, corsHeaders(req, { 'Content-Type': 'application/json' }));
        res.end(JSON.stringify({ error: { message: msg }, logs: [] }));
      }
    }
    return;
  }
  if (req.method === 'POST' && req.url === '/api/feedback') {
    try {
      const body = await readJson(req) as { sessionId?: unknown; source?: unknown; projectSlug?: unknown; question?: unknown; answer?: unknown; rating?: unknown; feedbackType?: unknown };
      const question = String(body.question || '').slice(0, 2000);
      const answer = String(body.answer || '').slice(0, 4000);
      const rating = String(body.rating || '');
      const feedbackType = rating === 'good' ? 'reuse' : 'reject';
      await storeFeedback(
        { databaseUrl: env.HERMES_DATABASE_URL, projectSlug: String(body.projectSlug || activeProjectSlug) },
        { question, priorAnswer: answer, feedbackType: feedbackType as any, signal: rating, detail: String(body.source || 'dashboard') }
      );
      res.writeHead(200, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ accepted: true, feedbackType }));
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 400;
      const msg = err instanceof Error ? err.message : String(err);
      res.writeHead(status, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ error: { message: msg } }));
    }
    return;
  }
  res.writeHead(404, { 'Content-Type': 'text/plain' });
  res.end('not found');
});

const port = Number(env.HERMES_V2_PORT) || Number(DEFAULTS.V2_PORT);
server.listen(port, env.HERMES_V2_BIND, () => {
  const rt = runtimeStateSummary();
  console.log(JSON.stringify({
    status: 'HERMES_V2_SERVER_RUNNING',
    bind: env.HERMES_V2_BIND,
    port,
    llm: llm.hasConfig(),
    runtime: rt.runtime,
    phase4: rt.runtime,
    mode: rt.mode,
    autonomousExecution: rt.autonomousExecution,
    writeAccess: rt.writeAccess,
    activeProject: activeProjectSlug,
    assistantLayers: ['code-source-search', 'ownership-gate-resolver', 'domain-guard', 'project-switch'],
    auth: API_TOKEN ? 'token_required' : 'open_localhost',
    allowedOrigins: ALLOWED_ORIGINS.length ? ALLOWED_ORIGINS : 'none (no browser CORS)',
    rateLimitPerMinute: RATE_LIMIT,
    streaming: { chunkSize: STREAM_CHUNK_SIZE, delayMs: STREAM_DELAY_MS },
    openaiCompatible: '/v1/chat/completions',
  }, null, 2));
});
