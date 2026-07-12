import 'dotenv/config';
import { createServer } from 'http';
import { timingSafeEqual } from 'crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'fs';
import { join, extname, dirname, resolve, relative, isAbsolute } from 'path';
import { fileURLToPath } from 'url';
import { spawnSync } from 'child_process';
import { z } from 'zod';
import { parseServerEnv, type ServerEnv, DEFAULTS, localDashboardUrl, bindDisplayLabel, localOriginRegex, DEFAULT_MODEL_ALIAS_MAP } from './lib/core/runtime-config.js';
import { createLlmClient, type LlmClient, type LlmRole } from './lib/core/llm.js';
import { answerWithHermesV2 } from './lib/core/orchestrator.js';
import { memoryStats, memoryAnalytics, memoryGraph } from './lib/conversation/memory.js';
import { listKnownProjects, isKnownProject, projectLabel, projectRoot, projectProfile, resolveProjectFile, HERMES_META_SLUG } from './lib/core/domain.js';
import { runtimeStateSummary, runtimeLabel, runtimeMode, isRuntimeEnabled } from './lib/core/runtime-state.js';
import { buildContextPack, summarizeContextPack, type ContextPackRole } from './lib/context/context-pack.js';
import { runAdvisorLoop } from './lib/persistence/advisor-loop.js';
import { buildHandoffProposal, validateHandoff, executionReadiness } from './lib/conversation/handoff.js';
import { getLlmMetricsSummary, recordLlmMetricPersist } from './lib/server/llm-metrics.js';
import { routeTask } from './lib/tools/task-router.js';
import { sanitizePromptInjection } from './lib/security/redaction.js';
import { getCodeIndex } from './lib/search/code-index.js';
import { reconcileHighRisk } from './lib/tools/reconcile.js';
import { searchSourcesForTopic, searchSources } from './lib/search/search.js';
import { getRegistryIndex } from './lib/search/registry-index.js';
import { storeFeedback } from './lib/conversation/memory.js';
import { backupStatus, buildProjectImportFromPath, controlRoomHealth, detectProjectStack, detectProjectStackAt, importProject, listProjects as listControlRoomProjects, projectsRoot, readAuditEvents, riskLogs, sessions as listControlRoomSessions, tokenMetrics, validateAuditEvent, validateProjectImport, validateProjectPathImport, writeAuditEvent, ingestAuditEventToMemory, learningLoopStatus, writeProjectRuntimeProfile } from './lib/reporting/control-room.js';
import { acknowledgeAlertById, acknowledgeAlertsBulk, createAlert, listAlerts, type AlertSeverity } from './lib/reporting/alerts.js';
import { getWorkspaceSession, initWorkspaceSession, switchProject as switchWorkspaceProject, type WorkspaceState, type EventSource } from './lib/conversation/workspace-state.js';
import { checkGraphifyStatus, generateGraphifyNotes, graphifyOutputDir, runGraphifyBuild, runGraphifyQuery } from './lib/integrations/graphify.js';
import { listScannerReports, readScannerDetail } from './lib/search/scanners.js';
import { buildMdIndex, resolveProjectRoot } from './lib/search/md-index.js';
import { recordImplementationEvent, readImplementationEvents } from './lib/reporting/impl-events.js';
import { inferExternalWorkerCraftRole, inferExternalWorkerLane, loadHermesLlmRuntimeConfig, planExternalWorkerBatches, type ExternalWorkerRole, type ExternalWorkerTool } from './lib/integrations/external-worker.js';
import { assignProxiesToKeys, assignProxyToSingleKey } from './lib/integrations/nine-router.js';
import {
  connectMysterium,
  disconnectMysterium,
  getMysteriumConfig,
  getMysteriumProxyUrl,
  getMysteriumStatus,
  rotateMysterium,
} from './lib/integrations/mysterium.js';
import { modelDiscoverySnapshot, getAllRoles, clearDiscoveryCache } from './lib/integrations/model-discovery.js';
import { runExecutorPool } from './lib/persistence/executor-pool.js';
import { getPersistedExecutorJob, listPersistedExecutorJobs, persistExecutorPoolRun, listArtifacts, getArtifactDetail, promoteToKnowledge, canPromoteToKnowledge, resolveProjectIdForArtifact } from './lib/persistence/executor-persistence.js';
import { getPersistedAdvisorJob, listPersistedAdvisorJobs } from './lib/persistence/advisor-persistence.js';
import { smokeChecklistSummary, smokeChecklistV2Payload, toggleSmokeChecklistItem, updateSmokeChecklistNotes, updateSmokeChecklistSignoff } from './lib/reporting/smoke-checklist.js';
import { smokeSummaryPayload, dashboardPlansPayload, dashboardEvidencePayload, dashboardSettingsPayload } from './lib/reporting/dashboard-payloads.js';
import { AdvisorJobManager, type AdvisorJobState } from './lib/persistence/advisor-job-state.js';
import { routeAlerts } from './routes/alerts-routes.js';
import { routeExecutor } from './routes/executor-pool-routes.js';
import { routeMysterium } from './routes/mysterium-routes.js';
import { routeNineRouter } from './routes/nine-router-routes.js';
import { routeProjectIntel } from './routes/project-intel-routes.js';
import { routeAdvisor } from './routes/advisor-routes.js';
import { routeChat } from './routes/chat-routes.js';
import { routeGovernance } from './routes/governance-routes.js';
import { routeDashboard } from './routes/dashboard-routes.js';
import { routeExternalWorker } from './routes/external-worker-routes.js';
import { routeGovernanceData } from './routes/governance-data-routes.js';
import { routeControlRoom } from './routes/control-room-routes.js';
import { routeBrowser } from './routes/browser-routes.js';
import { routeBrowserTasks } from './routes/browser-tasks-routes.js';
import { routeArtifacts } from './routes/artifact-routes.js';
import { routeCompose } from './routes/compose-routes.js';
import { routeBrowseDirs } from './routes/browse-dirs-routes.js';
import { routeProjectImport } from './routes/project-import-routes.js';
import { routeEvents } from './routes/events-routes.js';
import { ensureHermesEventsTable, initAggregatorQueue, initEvidenceLogger } from './lib/events/index.js';
import { ensureBrowserSelectionsTable, cleanupOldSelections } from './lib/browser/index.js';
import { ensureBrowserTasksTable } from './lib/browser-tasks/index.js';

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
      // Token provided but expired/not-found â†’ ignore and fall through to auto-init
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

const advisorJobManager = new AdvisorJobManager({
  hermesRoot: env.HERMES_ROOT,
  llmModels: {
    default: env.HERMES_LLM_MODEL_DEFAULT,
    rag: env.HERMES_LLM_MODEL_RAG,
    audit: env.HERMES_LLM_MODEL_AUDIT,
    reviewer: env.HERMES_LLM_MODEL_REVIEWER,
    planner: env.HERMES_LLM_MODEL_PLANNER,
    executor: env.HERMES_LLM_MODEL_EXECUTOR,
  },
}, Number(process.env.HERMES_ADVISOR_JOB_TTL_MS) || undefined);
advisorJobManager.start();

const advisorJobs = advisorJobManager.getAllJobs();
function advisorRolesFromBody(body: { roles?: unknown; mode?: unknown }) { return advisorJobManager.rolesFromBody(body); }
function enqueueAdvisorJob(job: AdvisorJobState, role: ContextPackRole, timeoutMs: number) { advisorJobManager.enqueueJob(job, role, timeoutMs); }
function advisorQueueSnapshot() { return advisorJobManager.queueSnapshot(); }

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
  // Skip auth for localhost in development (local API calls don't need Bearer token)
  const remoteAddr = req.socket.remoteAddress || '';
  const isLocalhost = remoteAddr === '127.0.0.1' || 
                      remoteAddr === '::1' || 
                      remoteAddr === '::ffff:127.0.0.1' ||
                      remoteAddr.startsWith('127.') ||
                      remoteAddr === 'localhost';
  if (isLocalhost && process.env.NODE_ENV === 'development') {
    return true;
  }
  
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

const PROTECTED_PREFIXES = ['/v1/', '/api/ask', '/api/chat', '/chat/completions', '/api/models', '/models', '/api/memory', '/api/analytics', '/api/compose', '/api/advisor', '/api/external-workers', '/api/external-workers/models', '/api/external-workers/discovery-cache-clear', '/api/external-workers/wiring-update', '/api/9router', '/api/mysterium', '/api/handoff', '/api/llm-metrics', '/api/project', '/api/projects', '/api/session', '/api/sessions', '/api/metrics', '/api/audit', '/api/risk', '/api/control-room', '/api/browser', '/api/browser-tasks', '/api/reconcile', '/api/feedback', '/api/smoke', '/api/dashboard', '/api/artifacts', '/api/executor-pool', '/api/alerts', '/api/scanners', '/api/graphify', '/api/browse-dirs', '/api/storage', '/api/signal', '/api/md-index', '/api/impl-events', '/api/governance', '/api/n8n'];

function requiresProtection(url: string): boolean {
  return PROTECTED_PREFIXES.some((prefix) => url.startsWith(prefix));
}

function smartposRepoRoot(): string {
  const root = projectRoot(DEFAULTS.PROJECT_SLUG);
  if (root) return root;
  return join(HERMES_REPO_ROOT, '..', DEFAULTS.PROJECT_SLUG);
}

function resolveProjectRootSafe(slug: string): string {
  const root = projectRoot(slug);
  if (root) return root;
  if (slug === DEFAULTS.PROJECT_SLUG) return smartposRepoRoot();
  if (slug === HERMES_META_SLUG) return HERMES_REPO_ROOT;
  return join(HERMES_REPO_ROOT, '..', slug);
}

async function importProjectAndPersistProfile(databaseUrl: string, input: Parameters<typeof importProject>[1]) {
  const result = await importProject(databaseUrl, input);
  const importMeta = input as Parameters<typeof importProject>[1] & { root?: string; stack?: { stack: string; languages: string[]; frameworks: string[]; markers: string[]; rootExists?: boolean } };
  if (importMeta.root && existsSync(importMeta.root) && importMeta.stack) {
    writeProjectRuntimeProfile(HERMES_REPO_ROOT, { slug: result.slug, name: result.name, root: importMeta.root, stack: { ...importMeta.stack, rootExists: importMeta.stack.rootExists ?? true } });
  }
  return result;
}

async function listProjectsWithProfiles(databaseUrl: string, hermesRoot: string) {
  const dbProjects = await listControlRoomProjects(databaseUrl, hermesRoot).catch((err) => {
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
      ...(detectProjectStackAtRoot(root || (project.slug === HERMES_META_SLUG ? HERMES_REPO_ROOT : ''))),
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
  if (await routeGovernance(req, res, {
    allowedOrigins: ALLOWED_ORIGINS,
    databaseUrl: env.HERMES_DATABASE_URL,
    hermesRoot: env.HERMES_ROOT,
    defaultProjectSlug: DEFAULTS.PROJECT_SLUG,
    maxBodyBytes: MAX_BODY_BYTES,
    getActiveProjectSlug: () => activeProjectSlug,
    setActiveProjectSlug: (slug) => { activeProjectSlug = slug; },
    projectProfile,
    runtimeStateSummary,
    runtimeLabel,
    runtimeMode,
    llmHasConfig: () => llm.hasConfig(),
    projectLabel,
    listKnownProjects,
    isKnownProject,
    resolveSession,
    switchWorkspaceProject,
    extractSessionToken,
    memoryStats,
    memoryGraph,
    memoryAnalytics,
    getLlmMetricsSummary,
  })) return;
  if (await routeDashboard(req, res, {
    allowedOrigins: ALLOWED_ORIGINS,
    maxBodyBytes: MAX_BODY_BYTES,
    activeProjectSlug,
    defaultProjectSlug: DEFAULTS.PROJECT_SLUG,
    landingHtml,
    dashboardDir: DASHBOARD_DIR,
    smokeSummaryPayload: (slug: string) => smokeSummaryPayload(slug, HERMES_REPO_ROOT),
    smokeChecklistSummary,
    smokeChecklistV2Payload,
    toggleSmokeChecklistItem,
    updateSmokeChecklistNotes,
    updateSmokeChecklistSignoff,
    dashboardPlansPayload: () => dashboardPlansPayload(HERMES_REPO_ROOT),
    dashboardEvidencePayload: () => dashboardEvidencePayload(HERMES_REPO_ROOT),
    dashboardSettingsPayload: () => dashboardSettingsPayload({
      bind: env.HERMES_V2_BIND,
      port: env.HERMES_V2_PORT || DEFAULTS.V2_PORT,
      maxBodyBytes: MAX_BODY_BYTES,
      maxMessageChars: MAX_MESSAGE_CHARS,
      trustProxy: TRUST_PROXY,
      protectedPrefixes: PROTECTED_PREFIXES,
      activeProjectSlug,
      knownProjects: listKnownProjects().map(p => typeof p === 'string' ? p : p.slug),
    }),
  })) return;
  if (await routeEvents(req, res, { allowedOrigins: ALLOWED_ORIGINS })) return;
  if (await routeGovernanceData(req, res, {
    allowedOrigins: ALLOWED_ORIGINS,
    maxBodyBytes: MAX_BODY_BYTES,
    hermesRoot: env.HERMES_ROOT,
    databaseUrl: env.HERMES_DATABASE_URL,
    activeProjectSlug,
    defaultProjectSlug: DEFAULTS.PROJECT_SLUG,
    composeRateLimited,
    controlRoomDbUnavailable,
    emptyTokenMetrics,
    wantsDebug,
    listControlRoomSessions,
    tokenMetrics,
    validateAuditEvent,
    writeAuditEvent,
    ingestAuditEventToMemory,
    readAuditEvents,
    resolveProjectRoot,
    buildMdIndex,
    recordImplementationEvent,
    readImplementationEvents,
    riskLogs,
    storeFeedback,
    getCodeIndex,
    searchSourcesForTopic,
    getRegistryIndex,
    searchSources,
    reconcileHighRisk,
    sanitizePromptInjection,
  })) return;
  if (await routeControlRoom(req, res, {
    allowedOrigins: ALLOWED_ORIGINS,
    hermesRoot: env.HERMES_ROOT,
    databaseUrl: env.HERMES_DATABASE_URL,
    activeProjectSlug,
    n8nBaseUrl: env.N8N_BASE_URL,
    n8nApiKey: env.N8N_API_KEY,
    n8nStatusCache,
    controlRoomHealth,
    backupStatus,
    learningLoopStatus,
    controlRoomDbUnavailable,
    emptyTokenMetrics,
  })) return;
  if (await routeBrowser(req, res, { allowedOrigins: ALLOWED_ORIGINS, databaseUrl: env.HERMES_DATABASE_URL, hermesRoot: env.HERMES_ROOT, projectSlug: activeProjectSlug, maxBodyBytes: MAX_BODY_BYTES })) return;
  if (await routeBrowserTasks(req, res, { allowedOrigins: ALLOWED_ORIGINS, databaseUrl: env.HERMES_DATABASE_URL, maxBodyBytes: MAX_BODY_BYTES })) return;
  if (await routeCompose(req, res, {
    allowedOrigins: ALLOWED_ORIGINS,
    activeProjectSlug,
    hermesRoot: env.HERMES_ROOT,
    maxMessageChars: MAX_MESSAGE_CHARS,
    maxBodyBytes: MAX_BODY_BYTES,
    composeRateLimited,
    buildContextPack,
    summarizeContextPack,
    routeTask,
    runAdvisorLoop,
    runtimeStateSummary,
    llm,
  })) return;
  // â”€â”€ Executor pool routes (extracted to routes/executor-pool-routes.ts) â”€â”€
  if (await routeExecutor(req, res, {
    listPersistedExecutorJobs,
    getPersistedExecutorJob,
    allowedOrigins: ALLOWED_ORIGINS,
    maxBodyBytes: MAX_BODY_BYTES,
    hermesRoot: env.HERMES_ROOT,
    databaseUrl: env.HERMES_DATABASE_URL,
    composeRateLimited,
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
    canPromoteToKnowledge,
    promoteToKnowledge,
    resolveProjectIdForArtifact,
  })) return;
  if (await routeExternalWorker(req, res, {
    allowedOrigins: ALLOWED_ORIGINS,
    maxBodyBytes: MAX_BODY_BYTES,
    maxMessageChars: MAX_MESSAGE_CHARS,
    hermesRoot: env.HERMES_ROOT,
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

  if (await routeAdvisor(req, res, {
    allowedOrigins: ALLOWED_ORIGINS,
    maxBodyBytes: MAX_BODY_BYTES,
    maxMessageChars: MAX_MESSAGE_CHARS,
    advisorJobs,
    listPersistedAdvisorJobs,
    getPersistedAdvisorJob,
    composeRateLimited,
    resolveSession,
    sanitizePromptInjection,
    advisorRolesFromBody,
    enqueueAdvisorJob,
    runtimeStateSummary,
  })) return;

  if (await routeChat(req, res, {
    allowedOrigins: ALLOWED_ORIGINS,
    hermesRoot: env.HERMES_ROOT,
    databaseUrl: env.HERMES_DATABASE_URL,
    activeProjectSlug,
    maxMessageChars: MAX_MESSAGE_CHARS,
    openaiModelId: OPENAI_MODEL_ID,
    streamChunkSize: STREAM_CHUNK_SIZE,
    streamDelayMs: STREAM_DELAY_MS,
    composeRateLimited,
    validateMessages,
    lastUserMessage,
    resolveSession,
    meteredLlm,
    llm,
    detectProjectStack,
    answerWithHermesV2,
    runHermes,
    presentAnswer,
    maybeAdvisorEnrich,
    chunkText,
    sleep,
  })) return;

  if (await routeProjectImport(req, res, {
    allowedOrigins: ALLOWED_ORIGINS,
    maxBodyBytes: MAX_BODY_BYTES,
    hermesRoot: env.HERMES_ROOT,
    databaseUrl: env.HERMES_DATABASE_URL,
    activeProjectSlug,
    composeRateLimited,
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
    ingestAuditEventToMemory,
  })) return;
  if (await routeBrowseDirs(req, res, {
    allowedOrigins: ALLOWED_ORIGINS,
    hermesRoot: env.HERMES_ROOT,
  })) return;
  if (await routeProjectIntel(req, res, {
    allowedOrigins: ALLOWED_ORIGINS,
    maxBodyBytes: MAX_BODY_BYTES,
    hermesRoot: env.HERMES_ROOT,
    hermesRepoRoot: HERMES_REPO_ROOT,
    databaseUrl: env.HERMES_DATABASE_URL,
    activeProjectSlug,
    composeRateLimited,
    projectRoot,
    smartposRepoRoot,
    projectProfile,
    checkGraphifyStatus,
    graphifyOutputDir,
    runGraphifyQuery,
    generateGraphifyNotes,
    runGraphifyBuild,
    buildProjectImportFromPath,
    importProject: importProjectAndPersistProfile,
    writeAuditEvent,
    ingestAuditEventToMemory,
    listScannerReports,
    readScannerDetail,
  })) return;

  // â”€â”€ Alerts routes (extracted to routes/alerts-routes.ts) â”€â”€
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
      const { withClient } = await import('./lib/conversation/workspace-state.js');
      return withClient(env.HERMES_DATABASE_URL, async (client) => {
        const r = await client.query(`SELECT id FROM projects WHERE slug = $1`, [slug]);
        return (r.rows[0]?.id as string | undefined) ?? null;
      });
    },
  })) return;
  res.writeHead(404, { 'Content-Type': 'text/plain' });
  res.end('not found');
  })().catch((err) => {
    const message = err instanceof Error ? err.message : String(err);
    if (process.env.HERMES_DEBUG) console.error('Hermes HTTP handler failed', err);
    if (!res.headersSent) {
      res.writeHead(500, corsHeaders(req, { 'Content-Type': 'application/json' }));
      res.end(JSON.stringify({ error: { message } }));
    } else {
      res.destroy(err instanceof Error ? err : new Error(message));
    }
  });
});

const port = Number(env.HERMES_V2_PORT) || Number(DEFAULTS.V2_PORT);
server.listen(port, env.HERMES_V2_BIND, () => {
  void ensureHermesEventsTable(env.HERMES_DATABASE_URL).then((result) => {
    if (!result.ok && process.env.HERMES_DEBUG) console.error('Hermes events schema init failed', result.error);
  });
  void ensureBrowserSelectionsTable(env.HERMES_DATABASE_URL).then((result) => {
    if (!result.ok && process.env.HERMES_DEBUG) console.error('Browser selections schema init failed', result.error);
    // Cleanup old selections on startup (7-day retention)
    void cleanupOldSelections(HERMES_REPO_ROOT, env.HERMES_PROJECT_SLUG || 'hermes', 7, env.HERMES_DATABASE_URL).then((cleanup) => {
      if (cleanup.ok && cleanup.deleted > 0) console.log(`Browser selection cleanup: ${cleanup.deleted} old entries removed`);
    });
  });
  void ensureBrowserTasksTable(env.HERMES_DATABASE_URL).then((result) => {
    if (!result.ok && process.env.HERMES_DEBUG) console.error('Browser tasks schema init failed', result.error);
  });
  initEvidenceLogger(HERMES_REPO_ROOT, env.HERMES_PROJECT_SLUG || 'hermes');
  initAggregatorQueue();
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
