#!/usr/bin/env tsx
/**
 * Nous MCP Server — exposes the 13 neutral Nous governance, lifecycle, and
 * evidence contracts to compatible coding-agent hosts over stdio
 * (line-delimited JSON-RPC 2.0, MCP-compatible).
 *
 * Project binding is resolved once at startup via `bootstrapWorkspace`; caller
 * arguments cannot select project scope, audience, trust, or approval.
 *
 * Neutral contracts (13 total, audience-filtered via NOUS_MCP_NEUTRAL_AUDIENCE):
 *   route_request (diagnostic), authorize_action, workspace, authority,
 *   answer_guard, repo, graph, evidence, memory, orchestrate,
 *   submit_result (host_adapter), job_status, knowledge_dispatch.
 *
 * Mutating facade modes (`workspace.ensure`, `evidence.promote`,
 * `memory.checkpoint`, `knowledge_dispatch.claim`, `knowledge_dispatch.submit`)
 * fail closed unless explicitly granted at startup via
 * NOUS_MCP_NEUTRAL_APPROVED_OPERATIONS. Read-only by default; no direct
 * project source mutation.
 *
 * Tested via stdin/stdout JSON lines (one request per line, one response per line).
 */

// ── Instance marker: never terminate another process from an unverified PID file ──
import { writeFileSync as pidWrite, unlinkSync as pidUnlink } from 'fs';
import { tmpdir } from 'os';
import { join as pidJoin } from 'path';
const PID_FILE = pidJoin(tmpdir(), `nous-mcp-${process.pid}.pid`);
try {
  pidWrite(PID_FILE, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString(), argv: process.argv }));
  process.on('exit', () => { try { pidUnlink(PID_FILE); } catch { /* ignore */ } });
} catch { /* non-fatal */ }
// ── End instance marker ──

import './lib/server/mcp-redirect-stdout.js'; // FIRST: redirect console.log/info to stderr

// Resolve configuration from the Nous installation rather than the caller's CWD.
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';

const __NOUS_MCP_DIR = dirname(fileURLToPath(import.meta.url)); // nous/architecture/src
const __NOUS_REPO_ROOT = resolve(__NOUS_MCP_DIR, '..', '..'); // nous/
const NOUS_ROOT = process.env.NOUS_ROOT
  ? resolve(process.env.NOUS_ROOT)
  : __NOUS_REPO_ROOT;
process.env.NOUS_ROOT = NOUS_ROOT;
dotenv.config({ path: resolve(NOUS_ROOT, '.env'), quiet: true });
import { hooks, isHookVeto } from './lib/commands/hooks.js';
import { SERVER_INFO as MCP_SERVER_INFO } from './mcp/server-info.js';
import { dispatchRegisteredTool } from './mcp/tool-registry.js';
import { parseNeutralFacadeAudience } from './mcp/facades/catalog.js';
import {
  authorizeNeutralFacadeCall,
  parseNeutralApprovedOperations,
} from './mcp/facades/policy.js';
import {
  createAppendSubmissionEventsAtomically,
  createResolveActiveSubmission,
} from './lib/persistence/orchestration-submissions.js';
import { isTerminalTaskStatus, jobNotifications, maybeJobTarget, type JobStatusNotificationTarget } from './mcp/job-notifications.js';
import {
  bootstrapWorkspace,
  lookupRuntimeProfileRegistration,
  resolveGitRootDefault,
} from './lib/persistence/workspace-bootstrap.js';
import { buildProjectRuntime, type McpProjectRuntime } from './mcp/mcp-runtime.js';
import { createPostgresKnowledgeDispatchDependencies } from './lib/knowledge/knowledge-dispatch-runtime.js';

// Bootstrap hook system — MUST run before any tool handler calls
import { registerBuiltinHooks } from './lib/commands/hook-builtins.js';
import { initAggregatorQueue, initEvidenceLogger } from './lib/events/index.js';
import { ensureBrowserSelectionsTable } from './lib/browser/index.js';
import { ensureBrowserTasksTable } from './lib/browser-tasks/index.js';
registerBuiltinHooks();
initAggregatorQueue();

const databaseUrl = process.env.NOUS_DATABASE_URL || '';
const neutralAudience = parseNeutralFacadeAudience(
  process.env.NOUS_MCP_NEUTRAL_AUDIENCE,
);
const neutralApprovedOperations = parseNeutralApprovedOperations(
  process.env.NOUS_MCP_NEUTRAL_APPROVED_OPERATIONS,
);

// ── Task #308 startup bootstrap: resolve cwd → canonical git root →
//    bounded slug → registration lookup → ensure/profile. Fails before ready
//    on invalid/missing/out-of-scope/conflicting roots. Runs exactly once,
//    BEFORE any project-bound runtime/handler/resource is constructed. ──
const workspaceBootstrap = await bootstrapWorkspace({
  cwd: process.cwd(),
  nousRoot: NOUS_ROOT,
  // A host may declare a sibling project, or narrowly opt into the exact Nous
  // checkout for this repository's project-local MCP. Every root still passes
  // canonical containment; self-project mode additionally requires slug `nous`.
  projectRoot: process.env.NOUS_PROJECT_ROOT || undefined,
  allowNousSelfProject: process.env.NOUS_ALLOW_SELF_PROJECT === 'true',
  explicitSlug: process.env.NOUS_PROJECT_SLUG || undefined,
  allowedWorkspaceRoots: process.env.NOUS_PROJECTS_ROOT
    ? [process.env.NOUS_PROJECTS_ROOT]
    : undefined,
  deps: {
    resolveGitRoot: resolveGitRootDefault,
    // Production lookup uses the runtime profile mapping (the same store
    // domain.ts reads for later projectRoot resolution); the pool seam stays
    // reserved for Task #309+. No DB touch in this slice.
    lookupRegistration: (args) => lookupRuntimeProfileRegistration(args),
  },
});
if (!workspaceBootstrap.ok) {
  process.stderr.write(`nous-mcp fatal: workspace_bootstrap: ${workspaceBootstrap.error}\n`);
  process.exit(1);
}

const PROJECT_SLUG = workspaceBootstrap.slug;
const MONOREPO_ROOT = workspaceBootstrap.sourceRoot;

initEvidenceLogger(NOUS_ROOT, PROJECT_SLUG);
void ensureBrowserSelectionsTable().then((result) => {
  if (!result.ok && process.env.NOUS_DEBUG) console.error('Browser selections schema init failed', result.error);
});
void ensureBrowserTasksTable().then((result) => {
  if (!result.ok && process.env.NOUS_DEBUG) console.error('Browser tasks schema init failed', result.error);
});

const MCP_RUNTIME: McpProjectRuntime = buildProjectRuntime({
  nousRoot: NOUS_ROOT,
  projectSlug: PROJECT_SLUG,
  monorepoRoot: MONOREPO_ROOT,
  neutralAudience,
  submitDeps: databaseUrl
    ? {
        resolveActiveSubmission: createResolveActiveSubmission({ databaseUrl }),
        appendEventsAtomically: createAppendSubmissionEventsAtomically({ databaseUrl }),
      }
    : undefined,
  knowledgeDispatchDeps: databaseUrl
    ? createPostgresKnowledgeDispatchDependencies({
        databaseUrl,
        holderId: `nous-mcp:${process.pid}`,
      })
    : undefined,
});
const MCP_TOOLS = MCP_RUNTIME.tools;
const _toolHandlers = MCP_RUNTIME.registry;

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
  const maxWatchMs = Number(process.env.NOUS_MCP_JOB_WATCH_MAX_MS || 30 * 60_000);
  const timer = setInterval(async () => {
    try {
      const latest = await _toolHandlers.job_status({ jobId: target.jobId, kind: 'auto' });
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
  return dispatchRegisteredTool(_toolHandlers, name, args);
}

function asMcpContent(result: unknown): { content: Array<{ type: 'text'; text: string }>; isError?: boolean } {
  return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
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
      const policy = authorizeNeutralFacadeCall(
        name,
        args,
        neutralAudience,
        neutralApprovedOperations,
      );
      if (!policy.allowed) {
        return ok(id, {
          content: [{
            type: 'text',
            text: JSON.stringify({ blocked: true, reason: policy.reason }, null, 2),
          }],
          isError: true,
        });
      }
      try {
        await hooks.emit('pre_tool', { toolName: name, args, nousRoot: NOUS_ROOT });
      } catch (e) {
        if (!isHookVeto(e)) throw e;
        return ok(id, {
          content: [{ type: 'text', text: JSON.stringify({ blocked: true, reason: e.reason, by: 'pre_tool_hook' }, null, 2) }],
          isError: true,
        });
      }
      const result = await handleToolCall(name, args);
      const watchTarget = maybeJobTarget(result);
      if (watchTarget) setTimeout(() => watchJobProgress(watchTarget), 0).unref?.();
      await hooks.emit('post_tool', { toolName: name, result, nousRoot: NOUS_ROOT });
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
  process.stderr.write(`nous-mcp ready (project=${PROJECT_SLUG}, root=${NOUS_ROOT})\n`);
}

main().catch((e) => { process.stderr.write('nous-mcp fatal: ' + (e?.message ?? String(e)) + '\n'); process.exit(1); });
