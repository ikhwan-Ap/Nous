#!/usr/bin/env tsx
/**
 * Hermes MCP Server — exposes Hermes governance + evidence to Nous hermes-agent.
 *
 * Read-only. Stdio transport (line-delimited JSON-RPC 2.0, MCP-compatible).
 * No SmartPOS source mutation. PM final gate. HERMES_AUTONOMOUS_ENABLED stays false.
 *
 * Tools exposed:
 *   classify_project_context(question, manualOverride?)
 *   reconcile_high_risk(question, evidenceHits?)
 *   task_index()
 *   registry_lookup(path)
 *   retrieval_failure_message(ctx)
 *
 * Tested via stdin/stdout JSON lines (one request per line, one response per line).
 */

// ── Instance marker: never terminate another process from an unverified PID file ──
import { writeFileSync as pidWrite, unlinkSync as pidUnlink } from 'fs';
import { tmpdir } from 'os';
import { join as pidJoin } from 'path';
const PID_FILE = pidJoin(tmpdir(), `hermes-mcp-${process.pid}.pid`);
try {
  pidWrite(PID_FILE, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString(), argv: process.argv }));
  process.on('exit', () => { try { pidUnlink(PID_FILE); } catch { /* ignore */ } });
} catch { /* non-fatal */ }
// ── End instance marker ──

import './lib/server/mcp-redirect-stdout.js'; // FIRST: redirect console.log/info to stderr

// ── Fix: CWD is my-monorepo (not hermes dir) when launched via Cline MCP.
//    dotenv/config alone loads .env from CWD → misses hermes/.env.
//    HERMES_ROOT not set → llm.ts config path resolves to wrong directory.
import { resolve, dirname, join as pathJoin } from 'path';
import { fileURLToPath } from 'url';
import { existsSync, readFileSync } from 'fs';
import dotenv from 'dotenv';

const __HERMES_MCP_DIR = dirname(fileURLToPath(import.meta.url)); // hermes/architecture/src
const __HERMES_REPO_ROOT = resolve(__HERMES_MCP_DIR, '..', '..'); // hermes/
const __ENV_HERMES_ROOT = process.env.HERMES_ROOT ? resolve(process.env.HERMES_ROOT) : '';
function hasValidLlmConfig(root: string): boolean {
  const path = pathJoin(root, 'config', 'hermes-llm.json');
  if (!existsSync(path)) return false;
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
    return Boolean(raw.providers && raw.models && raw.limits);
  } catch {
    return false;
  }
}
const HERMES_ROOT = __ENV_HERMES_ROOT && hasValidLlmConfig(__ENV_HERMES_ROOT)
  ? __ENV_HERMES_ROOT
  : __HERMES_REPO_ROOT;
process.env.HERMES_ROOT = HERMES_ROOT;
dotenv.config({ path: resolve(HERMES_ROOT, '.env'), quiet: true });
import { join } from 'path';
import type { ActionGateFlowConfig } from './lib/tools/action-gate.js';
import { classifyMission } from './lib/tools/mission-classifier.js';
import { createLlmClient } from './lib/core/llm.js';
import { routeTask } from './lib/tools/task-router.js';
import { createArtifactRegistry, type ArtifactRegistry } from './lib/persistence/artifact-registry.js';
import { detectSignal, deriveToolPolicy, formatPolicyRefusal } from './lib/tools/signal-detector.js';
import { hooks } from './lib/commands/hooks.js';
import { DEFAULTS } from './lib/core/runtime-config.js';
import { SERVER_INFO as MCP_SERVER_INFO, TOOLS as MCP_TOOLS } from './mcp/tool-schemas.js';
import { createToolHandlers } from './mcp/tool-handlers.js';
import type { McpHandlerContext } from './mcp/handler-context.js';
import { isTerminalTaskStatus, jobNotifications, maybeJobTarget, type JobStatusNotificationTarget } from './mcp/job-notifications.js';

// Self-contained flow config (mirrors telegram-assistant flowBriefs) for action_gate.
const PROJECT_REL = `projects/${process.env.HERMES_PROJECT_SLUG || DEFAULTS.PROJECT_SLUG}`;
const FLOW_BRIEFS: ActionGateFlowConfig = {
  rbac: { label: 'RBAC / Permission', file: `${PROJECT_REL}/business_flow_briefs/rbac-permission.md` },
  multi_tenant: { label: 'Multi-tenant / Context Card', file: `${PROJECT_REL}/business_flow_briefs/multi-tenant-context-card.md` },
  stock: { label: 'Stock / Inventory', file: `${PROJECT_REL}/business_flow_briefs/stock-inventory.md` },
  payment: { label: 'Payment / Financial / Billing', file: `${PROJECT_REL}/business_flow_briefs/payment-financial-billing.md` },
  pos: { label: 'POS / Cashier Session', file: `${PROJECT_REL}/business_flow_briefs/pos-cashier-session.md` },
  restaurant: { label: 'Restaurant Flow', file: `${PROJECT_REL}/business_flow_briefs/restaurant-flow.md` },
  laundry: { label: 'Laundry Flow', file: `${PROJECT_REL}/business_flow_briefs/laundry-flow.md` },
  sidebar: { label: 'Sidebar / Module Boundary', file: `${PROJECT_REL}/business_flow_briefs/sidebar-module-boundary.md` },
  owner_package: { label: 'Owner Package / Entitlement', file: `${PROJECT_REL}/business_flow_briefs/owner-package-entitlement.md` },
  notification: { label: 'Notification', file: `${PROJECT_REL}/business_flow_briefs/notification.md` },
};
const FLOW_ALIASES: Record<string, RegExp> = {
  rbac: /rbac|permission|role|kasir.*role|cashier.*role|delete role|hapus role/i,
  multi_tenant: /multi.?tenant|multi.?branch|context card|tenant.*branch|branch.*tenant/i,
  stock: /stock|stok|inventory|product\.stock|stockbalance/i,
  payment: /payment|financial|billing|fee payer|tax|pkp|gateway|invoice/i,
  pos: /\bpos\b|cashier|kasir|cashier session|sesi kasir/i,
  restaurant: /restaurant|resto|kds|table|meja/i,
  laundry: /laundry|kiloan|cucian/i,
  sidebar: /sidebar|module boundary|module|menu|boundary/i,
  owner_package: /owner package|entitlement|commercial package|package|addon|add-on/i,
  notification: /notification|notifikasi|telegram|whatsapp|wa/i,
};
function flowFromText(text: string): string | null {
  return Object.keys(FLOW_ALIASES).find((k) => FLOW_ALIASES[k].test(text)) || null;
}

const PROJECT_SLUG = process.env.HERMES_PROJECT_SLUG || DEFAULTS.PROJECT_SLUG;
const MONOREPO_ROOT = join(HERMES_ROOT, '..', PROJECT_SLUG);

// Hermes multi-model LLM client (8 roles via 9router) — lets Nous tap any Hermes model on demand.
const HERMES_LLM = createLlmClient(HERMES_ROOT, {
  default: process.env.HERMES_LLM_MODEL_DEFAULT || DEFAULTS.LLM_MODEL_DEFAULT,
  rag: process.env.HERMES_LLM_MODEL_RAG || DEFAULTS.LLM_MODEL_RAG,
  audit: process.env.HERMES_LLM_MODEL_AUDIT || DEFAULTS.LLM_MODEL_AUDIT,
  reviewer: process.env.HERMES_LLM_MODEL_REVIEWER || DEFAULTS.LLM_MODEL_REVIEWER,
  planner: process.env.HERMES_LLM_MODEL_PLANNER || DEFAULTS.LLM_MODEL_PLANNER,
  executor: process.env.HERMES_LLM_MODEL_EXECUTOR || DEFAULTS.LLM_MODEL_EXECUTOR,
  architect: process.env.HERMES_LLM_MODEL_ARCHITECT || DEFAULTS.LLM_MODEL_ARCHITECT,
}, { projectSlug: PROJECT_SLUG });
const HERMES_LLM_ROLES = ['architect', 'planner', 'audit', 'reviewer', 'rag', 'general', 'light', 'executor'];

const ARTIFACT_REGISTRY: ArtifactRegistry = createArtifactRegistry(HERMES_ROOT, MONOREPO_ROOT);

// Bootstrap hook system — MUST run before any tool handler calls
import { registerBuiltinHooks } from './lib/commands/hook-builtins.js';
registerBuiltinHooks();

import { initAggregatorQueue, initEvidenceLogger } from './lib/events/index.js';
import { ensureBrowserSelectionsTable } from './lib/browser/index.js';
import { ensureBrowserTasksTable } from './lib/browser-tasks/index.js';
import { batchExpireArtifacts } from './lib/persistence/artifact-retention.js';

initEvidenceLogger(HERMES_ROOT, PROJECT_SLUG);
initAggregatorQueue();
void ensureBrowserSelectionsTable().then((result) => {
  if (!result.ok && process.env.HERMES_DEBUG) console.error('Browser selections schema init failed', result.error);
});
void ensureBrowserTasksTable().then((result) => {
  if (!result.ok && process.env.HERMES_DEBUG) console.error('Browser tasks schema init failed', result.error);
});
// Auto-cleanup expired artifacts on startup
void batchExpireArtifacts().then((result) => {
  if (result.ok && result.expiredCount && result.expiredCount > 0) {
    console.info(`[mcp-server] startup: expired ${result.expiredCount} stale artifacts`);
  }
}).catch(() => { /* non-blocking */ });

// R2B.0 — Explicit handler context (replaces implicit server-local globals)
const MCP_HANDLER_CTX: McpHandlerContext = {
  hermesRoot: HERMES_ROOT,
  monorepoRoot: MONOREPO_ROOT,
  projectSlug: PROJECT_SLUG,
  llm: HERMES_LLM,
  llmRoles: HERMES_LLM_ROLES,
  artifactRegistry: ARTIFACT_REGISTRY,
  flowBriefs: FLOW_BRIEFS,
  flowFromText,
  flowAliases: FLOW_ALIASES,
};
const _toolHandlers = createToolHandlers(MCP_HANDLER_CTX);

type JsonRpcRequest = { jsonrpc?: '2.0'; id?: number | string | null; method: string; params?: any };
type JsonRpcResponse = { jsonrpc: '2.0'; id: number | string | null; result?: unknown; error?: { code: number; message: string; data?: unknown } };

function ok(id: number | string | null, result: unknown): JsonRpcResponse { return { jsonrpc: '2.0', id, result }; }
function err(id: number | string | null, code: number, message: string): JsonRpcResponse { return { jsonrpc: '2.0', id, error: { code, message } }; }

function notify(method: string, params: Record<string, unknown>): void {
  try { process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n'); } catch { /* best-effort */ }
}

function watchJobProgress(target: JobStatusNotificationTarget): void {
  const intervalMs = Math.max(1_000, Math.min(60_000, target.pollIntervalMs || target.task?.pollInterval || 5_000));
  let lastStatus = target.task?.status || 'working';
  let lastMessage = target.task?.statusMessage || '';
  for (const msg of jobNotifications(target)) notify(msg.method, msg.params);
  if (isTerminalTaskStatus(lastStatus)) return;

  const startedAt = Date.now();
  const maxWatchMs = Number(process.env.HERMES_MCP_JOB_WATCH_MAX_MS || 30 * 60_000);
  const timer = setInterval(async () => {
    try {
      const latest = target.statusTool === 'job_status'
        ? await _toolHandlers.job_status({ jobId: target.jobId, kind: 'auto' })
        : target.statusTool === 'executor_status'
          ? await _toolHandlers.executor_status({ jobId: target.jobId })
          : await _toolHandlers.parallel_composer_status({ jobId: target.jobId });
      const next = maybeJobTarget({ ...(latest as Record<string, unknown>), jobId: target.jobId, statusTool: target.statusTool }) || (latest as JobStatusNotificationTarget);
      const nextStatus = next.task?.status || lastStatus;
      const nextMessage = next.task?.statusMessage || '';
      if (nextStatus !== lastStatus || nextMessage !== lastMessage) {
        const taskMessage = jobNotifications({ ...next, jobId: target.jobId, statusTool: target.statusTool }).find((msg) => msg.method === 'notifications/tasks/status');
        if (taskMessage) notify(taskMessage.method, taskMessage.params);
        lastStatus = nextStatus;
        lastMessage = nextMessage;
      }
      const progressMessage = jobNotifications({ ...next, jobId: target.jobId, statusTool: target.statusTool }).find((msg) => msg.method === 'notifications/progress');
      if (progressMessage) notify(progressMessage.method, progressMessage.params);
      if (isTerminalTaskStatus(nextStatus) || Date.now() - startedAt > maxWatchMs) clearInterval(timer);
    } catch {
      clearInterval(timer);
    }
  }, intervalMs);
  timer.unref?.();
}

async function handleToolCall(name: string, args: Record<string, unknown>): Promise<unknown> {
  switch (name) {
    case 'detect_signal':
      return _toolHandlers.detect_signal(args);
    case 'classify_project_context':
      return _toolHandlers.classify_project_context(args);
    case 'reconcile_high_risk':
      return _toolHandlers.reconcile_high_risk(args);
    case 'task_index':
      return _toolHandlers.task_index(args);
    case 'registry_lookup':
      return _toolHandlers.registry_lookup(args);
    case 'retrieval_failure_message':
      return _toolHandlers.retrieval_failure_message(args);
    // Stage F
    case 'action_gate':
      return _toolHandlers.action_gate(args);
    case 'mission_boundary_check':
      return _toolHandlers.mission_boundary_check(args);
    case 'runtime_state':
      return _toolHandlers.runtime_state(args);
    case 'get_pending_notifications':
      return _toolHandlers.get_pending_notifications(args);
    // Stage G
    case 'quiet_decision_lookup':
      return _toolHandlers.quiet_decision_lookup(args);
    case 'code_index_summary':
      return _toolHandlers.code_index_summary(args);
    case 'registry_overview':
      return _toolHandlers.registry_overview(args);
    case 'list_briefs':
      return _toolHandlers.list_briefs(args);
    // Stage H
    case 'governance_memory_search':
      return _toolHandlers.governance_memory_search(args);
    // Stage I
    case 'critique_answer':
      return _toolHandlers.critique_answer(args);
    case 'synthesize_with_role':
      return _toolHandlers.synthesize_with_role(args);
    case 'record_answer_learning':
      return _toolHandlers.record_answer_learning(args);
    case 'llm_models':
      return _toolHandlers.llm_models(args);
    case 'compose_context':
      return _toolHandlers.compose_context(args);
    case 'project_brief':
      return _toolHandlers.project_brief(args);
    // ========================================
    // TOPIC-0 Phase 3: Repo Tool Handlers
    // ========================================
    case 'repo_status':
    case 'repo_diff_stat':
    case 'repo_diff_files':
    case 'repo_diff_hunks':
    case 'repo_show_commit':
    case 'repo_recent_commits':
    case 'repo_read_file':
    case 'repo_search':
      return await _toolHandlers[name]!(args);
    case 'composer_chain':
      return _toolHandlers.composer_chain(args);
    case 'parallel_composer_chain':
      return _toolHandlers.parallel_composer_chain(args);
    case 'parallel_composer_status':
      return _toolHandlers.parallel_composer_status(args);
    case 'cancel_composer_job':
      return _toolHandlers.cancel_composer_job(args);
    case 'job_status':
      return _toolHandlers.job_status(args);
    case 'pm_approve_next_role':
      return _toolHandlers.pm_approve_next_role(args);
    case 'promote_to_evidence':
      return _toolHandlers.promote_to_evidence(args);
    case 'evidence_inspect':
      return _toolHandlers.evidence_inspect(args);
    case 'graphify_status':
      return _toolHandlers.graphify_status(args);
    case 'graphify_query':
      return _toolHandlers.graphify_query(args);
    case 'project_ensure':
      return _toolHandlers.project_ensure(args);
    case 'memory_retain':
      return _toolHandlers.memory_retain(args);
    case 'memory_checkpoint':
      return _toolHandlers.memory_checkpoint(args);
    case 'memory_recall':
      return _toolHandlers.memory_recall(args);
    case 'memory_status':
      return _toolHandlers.memory_status(args);
    case 'memory_forget_plan':
      return _toolHandlers.memory_forget_plan(args);
    case 'memory_forget_apply':
      return _toolHandlers.memory_forget_apply(args);
    case 'feedback_rules':
      return _toolHandlers.feedback_rules(args);
    case 'governance_health_check':
      return _toolHandlers.governance_health_check(args);
    case 'executor_pool':
      return _toolHandlers.executor_pool(args);
    case 'executor_dispatch':
      return _toolHandlers.executor_dispatch(args);
    case 'executor_status':
      return _toolHandlers.executor_status(args);
    case 'executor_list':
      return _toolHandlers.executor_list(args);

    case 'request_context_compaction':
      return _toolHandlers.request_context_compaction(args);
    case 'browser_connect':
      return _toolHandlers.browser_connect(args);
    case 'browser_disconnect':
      return _toolHandlers.browser_disconnect(args);
    case 'browser_status':
      return _toolHandlers.browser_status(args);
    case 'browser_get_selected':
      return _toolHandlers.browser_get_selected(args);
    case 'browser_get_selection_by_id':
      return _toolHandlers.browser_get_selection_by_id(args);
    case 'browser_get_evidence_by_task':
      return _toolHandlers.browser_get_evidence_by_task(args);
    case 'browser_get_evidence_by_job':
      return _toolHandlers.browser_get_evidence_by_job(args);
    case 'browser_screenshot':
      return _toolHandlers.browser_screenshot(args);
    case 'browser_navigate':
      return _toolHandlers.browser_navigate(args);
    case 'browser_click':
      return _toolHandlers.browser_click(args);
    case 'browser_type':
      return _toolHandlers.browser_type(args);
    case 'browser_read':
      return _toolHandlers.browser_read(args);
    case 'task_create':
      return _toolHandlers.task_create(args);
    case 'task_claim':
      return _toolHandlers.task_claim(args);
    case 'task_release':
      return _toolHandlers.task_release(args);
    case 'task_update_status':
      return _toolHandlers.task_update_status(args);
    case 'task_heartbeat':
      return _toolHandlers.task_heartbeat(args);
    case 'task_get':
      return _toolHandlers.task_get(args);
    case 'task_list':
      return _toolHandlers.task_list(args);
    case 'task_append_activity':
      return _toolHandlers.task_append_activity(args);
    case 'task_reconcile_stale_locks':
      return _toolHandlers.task_reconcile_stale_locks(args);
    default:
      throw new Error(`unknown tool: ${name}`);
  }
}

function asMcpContent(result: unknown): { content: Array<{ type: 'text'; text: string }>; isError?: boolean } {
  return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
}

function questionFromArgs(args: Record<string, unknown>): string {
  const raw = typeof args.question === 'string'
    ? args.question
    : typeof args.query === 'string'
      ? args.query
      : typeof args.action === 'string'
        ? args.action
        : JSON.stringify(args).slice(0, 4000);
  return raw.trim();
}

function enforceSignalToolPolicy(name: string, args: Record<string, unknown>): { allowed: true } | { allowed: false; reason: string; signal: ReturnType<typeof detectSignal> } {
  if (name === 'detect_signal' || name === 'request_context_compaction' || name === 'executor_status' || name === 'executor_list' || name === 'job_status' || name === 'evidence_inspect' || name === 'graphify_status' || name === 'graphify_query' || name === 'project_ensure' || name === 'parallel_composer_status' || name === 'cancel_composer_job' || name === 'get_pending_notifications' || name === 'browser_status' || name === 'browser_get_evidence_by_task' || name === 'browser_get_evidence_by_job' || name === 'task_get' || name === 'task_list') return { allowed: true };
  // G-005: PM override bypasses signal-tier heuristic gate
  if (args.pmApproved === true) return { allowed: true };
  const question = questionFromArgs(args) || name;
  const mission = classifyMission(question, { projectSlug: PROJECT_SLUG });
  const route = routeTask({ userInput: question, mission, evidence: [], memoryHit: false });
  const signal = detectSignal({ question, inputSize: question.length, mission, route, projectSlug: PROJECT_SLUG, sessionToken: 'mcp-preflight' });
  const policy = deriveToolPolicy(signal);
  if (!policy.allows(name)) {
    return { allowed: false, reason: formatPolicyRefusal(name, signal.tier), signal };
  }
  return { allowed: true };
}

async function dispatch(req: JsonRpcRequest): Promise<JsonRpcResponse | null> {
  const id = req.id;
  const method = req.method;
  if (!method) return err(id ?? null, -32600, 'invalid request: missing method');
  // Notifications (no id) must not receive a response.
  if (id === undefined) {
    return null;
  }
  if (method === 'initialize') {
    return ok(id, { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: MCP_SERVER_INFO });
  }
  if (method === 'initialized' || method === 'notifications/initialized') {
    return null; // notification, no response
  }
  if (method === 'tools/list') {
    return ok(id, { tools: MCP_TOOLS });
  }
  if (method === 'tools/call') {
    const name = String((req.params?.name ?? ''));
    const args = (req.params?.arguments ?? {}) as Record<string, unknown>;
    try {
      const policy = enforceSignalToolPolicy(name, args);
      if (!policy.allowed) {
        return ok(id, {
          content: [{
            type: 'text',
            text: JSON.stringify({ blocked: true, reason: policy.reason, signal: policy.signal }, null, 2),
          }],
          isError: true,
        });
      }
      await hooks.emit('pre_tool', { toolName: name, args, hermesRoot: HERMES_ROOT });
      const result = await handleToolCall(name, args);
      const watchTarget = maybeJobTarget(result);
      if (watchTarget) setTimeout(() => watchJobProgress(watchTarget), 0).unref?.();
      await hooks.emit('post_tool', { toolName: name, result, hermesRoot: HERMES_ROOT });
      // G-004: Tool output budget guard
      const resultText = JSON.stringify(result, null, 2);
      const { checkToolOutputBudget } = await import('./lib/context/context-budget.js');
      const check = checkToolOutputBudget(resultText, name);
      
      if (check.action === 'pass') {
        return ok(id, asMcpContent(result));
      } else if (check.action === 'summarize') {
        // Return summarized version with artifact pointer
        return ok(id, { 
          content: [{ 
            type: 'text', 
            text: check.summary || resultText.slice(0, 12_000) + '\n\n[...output truncated...]' 
          }],
          metadata: { 
            originalSize: check.chars, 
            action: 'summarized',
            tool: name,
            artifactPath: check.artifactPath 
          }
        });
      } else if (check.action === 'artifact_only') {
        // >30K: Only artifact pointer, no raw content
        return ok(id, { 
          content: [{ 
            type: 'text', 
            text: check.summary || `Output stored as artifact (${check.chars.toLocaleString()} chars). Use artifact retrieval.` 
          }],
          metadata: { 
            originalSize: check.chars, 
            action: 'artifact_only',
            tool: name,
            artifactPath: check.artifactPath 
          }
        });
      } else {
        // Fallback (should not reach here)
        return ok(id, { 
          content: [{ 
            type: 'text', 
            text: `Error: Tool output too large (${check.chars.toLocaleString()} chars). Use more specific query or increase limit.` 
          }], 
          isError: true 
        });
      }
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      return ok(id, { content: [{ type: 'text', text: `Error: ${message}` }], isError: true });
    }
  }
  if (method === 'shutdown') {
    return ok(id, null);
  }
  return err(id, -32601, `method not found: ${method}`);
}

async function main() {
  process.stdin.setEncoding('utf8');
  let buffer = '';
  let chain: Promise<void> = Promise.resolve();
  let pending = 0;
  let ended = false;

  const enqueue = (line: string) => {
    pending += 1;
    chain = chain.then(async () => {
      let req: JsonRpcRequest;
      try { req = JSON.parse(line) as JsonRpcRequest; }
      catch {
        process.stdout.write(JSON.stringify(err(null, -32700, 'parse error')) + '\n');
        return;
      }
      try {
        const res = await dispatch(req);
        if (res) process.stdout.write(JSON.stringify(res) + '\n');
      } catch (e) {
        process.stdout.write(JSON.stringify(err(req.id ?? null, -32603, (e as Error)?.message ?? 'internal error')) + '\n');
      }
    }).finally(() => {
      pending -= 1;
      // Only exit once stdin closed AND all in-flight requests resolved.
      if (ended && pending === 0) process.exit(0);
    });
  };

  process.stdin.on('data', (chunk) => {
    buffer += chunk;
    let nl: number;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (line) enqueue(line);
    }
  });
  process.stdin.on('end', () => {
    const rest = buffer.trim();
    if (rest) enqueue(rest);
    ended = true;
    // If nothing pending, exit after the microtask queue drains.
    if (pending === 0) chain.then(() => process.exit(0));
  });
  // Announce on stderr so Nous can show the agent picked us up; stdout is reserved for JSON-RPC.
  process.stderr.write(`hermes-mcp ready (project=${PROJECT_SLUG}, root=${HERMES_ROOT})\n`);
}

main().catch((e) => { process.stderr.write('hermes-mcp fatal: ' + (e?.message ?? String(e)) + '\n'); process.exit(1); });
