/**
 * Selective post_tool memory auto-hook (fail-closed).
 *
 * Env: HERMES_MEMORY_AUTO_HOOK=true (default OFF).
 * Whitelist terminal successes only → short continuity retain
 * or checkpoint when an evidence pointer is present.
 *
 * Anti-halu: never retain browser_*, raw large JSON, secrets,
 * or full composer role dumps. Memory = continuity only.
 */

import {
  classifyMemoryRecordClass,
  memoryCheckpoint,
  memoryRetain,
  summarizeMemoryContent,
  type MemoryHybridDeps,
  type MemoryRecordClass,
} from '../persistence/memory-hybrid.js';

export const MEMORY_AUTO_HOOK_ENV = 'HERMES_MEMORY_AUTO_HOOK' as const;
/** Cap for auto-hook content (short continuity, not dumps). */
export const MEMORY_HOOK_CONTENT_MAX = 500;

/** Tools eligible for optional auto retain/checkpoint. */
export const MEMORY_HOOK_WHITELIST = new Set([
  'promote_to_evidence',
  'project_ensure',
  'job_status',
  'parallel_composer_status',
  'executor_status',
]);

export type MemoryHookPlan =
  | { action: 'skip'; reason: string }
  | {
      action: 'retain';
      content: string;
      recordClass: MemoryRecordClass;
      title: string;
      metadata: Record<string, unknown>;
    }
  | {
      action: 'checkpoint';
      content: string;
      recordClass: MemoryRecordClass;
      title: string;
      path?: string;
      caseId?: string;
      artifactId?: string;
      metadata: Record<string, unknown>;
    };

export type MemoryHookPostToolPayload = {
  toolName: string;
  result: unknown;
  hermesRoot?: string;
  projectSlug?: string;
  sessionId?: string;
};

export type MemoryHookDeps = {
  hermesRoot: string;
  defaultProjectSlug: string;
  env?: NodeJS.ProcessEnv;
  /** Inject for tests — overrides env flag */
  enabled?: boolean;
  sessionId?: string;
  memoryRetain?: typeof memoryRetain;
  memoryCheckpoint?: typeof memoryCheckpoint;
  log?: (msg: string) => void;
  now?: () => Date;
};

const SECRET_RE =
  /(?:api[_-]?key|password|passwd|secret|token|bearer|authorization|private[_-]?key)\s*[:=]\s*\S+/i;
const CONN_RE = /(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?):\/\/[^\s]+/i;
const SK_RE = /\bsk-[a-zA-Z0-9]{16,}\b/;

export function isMemoryAutoHookEnabled(
  env: NodeJS.ProcessEnv = process.env,
  override?: boolean,
): boolean {
  if (typeof override === 'boolean') return override;
  const raw = (env[MEMORY_AUTO_HOOK_ENV] || '').trim().toLowerCase();
  return raw === '1' || raw === 'true' || raw === 'yes' || raw === 'on';
}

export function looksLikeSecretContent(text: string): boolean {
  const t = String(text || '');
  return SECRET_RE.test(t) || CONN_RE.test(t) || SK_RE.test(t);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function strField(obj: Record<string, unknown> | null, key: string): string | undefined {
  if (!obj) return undefined;
  const v = obj[key];
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

function extractPointer(result: Record<string, unknown>): {
  path?: string;
  caseId?: string;
  artifactId?: string;
} {
  const nested =
    asRecord(result.resultSummary) ||
    asRecord(result.task) ||
    asRecord(result.result) ||
    null;
  const path =
    strField(result, 'evidencePath') ||
    strField(result, 'artifactPath') ||
    strField(result, 'path') ||
    strField(nested, 'evidencePath') ||
    strField(nested, 'artifactPath') ||
    strField(nested, 'path');
  const caseId =
    strField(result, 'caseId') ||
    strField(nested, 'caseId');
  const artifactId =
    strField(result, 'artifactId') ||
    strField(nested, 'artifactId');
  return { path, caseId, artifactId };
}

function isTerminalSuccess(result: Record<string, unknown>): boolean {
  const status = String(result.status ?? '').toLowerCase();
  if (status === 'succeeded' || status === 'finished') return true;
  // Some executor enrichments use finished + ok
  if (result.ok === true && (result.terminal === true || status === 'succeeded')) return true;
  return false;
}

function clampContent(content: string, max = MEMORY_HOOK_CONTENT_MAX): string {
  const clean = String(content || '').replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

function baseMeta(toolName: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    source: 'hook_post_tool',
    toolName,
    trustTier: 'continuity',
    mayTreatAsPassProof: false,
    ...extra,
  };
}

/**
 * Pure planner: decide retain / checkpoint / skip from tool + result.
 * Never plans dumps of raw result JSON.
 */
export function planMemoryHookAction(toolName: string, result: unknown): MemoryHookPlan {
  const name = String(toolName || '').trim();
  if (!name) return { action: 'skip', reason: 'empty_tool' };
  if (name.startsWith('browser_')) return { action: 'skip', reason: 'browser_blocked' };
  if (name.startsWith('memory_')) return { action: 'skip', reason: 'memory_tool_blocked' };
  if (!MEMORY_HOOK_WHITELIST.has(name)) return { action: 'skip', reason: 'not_whitelisted' };

  const r = asRecord(result);
  if (!r) return { action: 'skip', reason: 'non_object_result' };

  if (name === 'promote_to_evidence') {
    if (r.promoted !== true && r.ok !== true) {
      return { action: 'skip', reason: 'promote_not_success' };
    }
    const caseId = strField(r, 'caseId');
    const path = strField(r, 'evidencePath') || strField(r, 'path');
    const content = clampContent(
      `Promoted evidence caseId=${caseId || 'unknown'}${path ? ` path=${path}` : ''}. Continuity only — revalidate with evidence_inspect + repo_*.`,
    );
    if (looksLikeSecretContent(content)) return { action: 'skip', reason: 'secret_like' };
    const { recordClass } = classifyMemoryRecordClass(content, 'continuity');
    if (caseId || path) {
      return {
        action: 'checkpoint',
        content,
        recordClass,
        title: 'promote_to_evidence',
        path,
        caseId,
        metadata: baseMeta(name, { promoted: true }),
      };
    }
    return {
      action: 'retain',
      content,
      recordClass,
      title: 'promote_to_evidence',
      metadata: baseMeta(name, { promoted: true }),
    };
  }

  if (name === 'project_ensure') {
    if (r.ok !== true) return { action: 'skip', reason: 'project_ensure_not_ok' };
    const slug = strField(r, 'slug') || 'unknown';
    const created = r.created === true;
    const content = clampContent(
      `project_ensure slug=${slug} created=${created}. Continuity handoff — not live PASS.`,
    );
    if (looksLikeSecretContent(content)) return { action: 'skip', reason: 'secret_like' };
    const { recordClass } = classifyMemoryRecordClass(content, 'briefing');
    return {
      action: 'retain',
      content,
      recordClass,
      title: `project_ensure:${slug}`,
      metadata: baseMeta(name, { slug, created }),
    };
  }

  // job_status / parallel_composer_status / executor_status
  if (Array.isArray(r.jobs) || r.mode === 'list') {
    return { action: 'skip', reason: 'list_mode' };
  }
  if (!isTerminalSuccess(r)) {
    return { action: 'skip', reason: 'not_terminal_success' };
  }

  const jobId = strField(r, 'jobId') || 'unknown';
  const lane = strField(r, 'lane') || (name === 'executor_status' ? 'executor' : 'composer');
  const pointer = extractPointer(r);
  const content = clampContent(
    `${name} succeeded jobId=${jobId} lane=${lane}` +
      (pointer.caseId ? ` caseId=${pointer.caseId}` : '') +
      (pointer.path ? ` path=${pointer.path}` : '') +
      '. Continuity only — not PASS proof; evidence_inspect before citing.',
  );
  if (looksLikeSecretContent(content)) return { action: 'skip', reason: 'secret_like' };
  const { recordClass } = classifyMemoryRecordClass(content, 'continuity');

  if (pointer.path || pointer.caseId || pointer.artifactId) {
    return {
      action: 'checkpoint',
      content,
      recordClass,
      title: `${name}:succeeded`,
      path: pointer.path,
      caseId: pointer.caseId,
      artifactId: pointer.artifactId,
      metadata: baseMeta(name, { jobId, lane, status: 'succeeded' }),
    };
  }

  return {
    action: 'retain',
    content,
    recordClass,
    title: `${name}:succeeded`,
    metadata: baseMeta(name, { jobId, lane, status: 'succeeded' }),
  };
}

/**
 * post_tool handler body. Fail-closed; never throws to caller.
 * DB down / checkpoint reject → silent skip + log.
 */
export async function handleMemoryPostTool(
  payload: MemoryHookPostToolPayload,
  deps: MemoryHookDeps,
): Promise<{ ran: boolean; plan: MemoryHookPlan; outcome?: string }> {
  const log = deps.log ?? ((msg: string) => console.log(msg));
  const env = deps.env ?? process.env;

  if (!isMemoryAutoHookEnabled(env, deps.enabled)) {
    return { ran: false, plan: { action: 'skip', reason: 'env_disabled' } };
  }

  const plan = planMemoryHookAction(payload.toolName, payload.result);
  if (plan.action === 'skip') {
    return { ran: false, plan };
  }

  const projectSlug = (payload.projectSlug || deps.defaultProjectSlug || 'hermes').slice(0, 80);
  const sessionId = payload.sessionId || deps.sessionId;
  const hybridDeps: MemoryHybridDeps = {
    hermesRoot: deps.hermesRoot || payload.hermesRoot || '',
    defaultProjectSlug: projectSlug,
    now: deps.now,
  };

  const retainFn = deps.memoryRetain ?? memoryRetain;
  const checkpointFn = deps.memoryCheckpoint ?? memoryCheckpoint;

  try {
    if (plan.action === 'checkpoint') {
      const content = summarizeMemoryContent(plan.content, plan.title, MEMORY_HOOK_CONTENT_MAX);
      const cp = await checkpointFn(
        {
          content,
          projectSlug,
          sessionId,
          path: plan.path,
          caseId: plan.caseId,
          artifactId: plan.artifactId,
          recordClass: plan.recordClass,
          title: plan.title,
          metadata: plan.metadata,
        },
        hybridDeps,
      );
      if (cp.ok) {
        log(`[Hook] memory_auto: checkpoint ok tool=${payload.toolName} id=${cp.record.id}`);
        return { ran: true, plan, outcome: 'checkpoint_ok' };
      }
      // Fall back to retain — pointer may not resolve yet; never break MCP
      log(`[Hook] memory_auto: checkpoint skipped (${cp.error}); falling back to retain`);
      const fb = await retainFn(
        {
          content,
          projectSlug,
          sessionId,
          recordClass: plan.recordClass,
          title: plan.title,
          metadata: { ...plan.metadata, checkpointFallback: true, checkpointError: cp.error },
        },
        hybridDeps,
      );
      if (fb.ok) {
        log(`[Hook] memory_auto: retain ok (checkpoint fallback) tool=${payload.toolName}`);
        return { ran: true, plan, outcome: 'retain_fallback_ok' };
      }
      log(`[Hook] memory_auto: silent skip db tool=${payload.toolName} err=${fb.error}`);
      return { ran: false, plan, outcome: 'db_skip' };
    }

    const content = summarizeMemoryContent(plan.content, plan.title, MEMORY_HOOK_CONTENT_MAX);
    const ret = await retainFn(
      {
        content,
        projectSlug,
        sessionId,
        recordClass: plan.recordClass,
        title: plan.title,
        metadata: plan.metadata,
      },
      hybridDeps,
    );
    if (ret.ok) {
      log(`[Hook] memory_auto: retain ok tool=${payload.toolName} id=${ret.record.id}`);
      return { ran: true, plan, outcome: 'retain_ok' };
    }
    log(`[Hook] memory_auto: silent skip db tool=${payload.toolName} err=${ret.error}`);
    return { ran: false, plan, outcome: 'db_skip' };
  } catch (err) {
    log(`[Hook] memory_auto: silent skip error tool=${payload.toolName} ${String(err)}`);
    return { ran: false, plan, outcome: 'error_skip' };
  }
}

/** Register-friendly wrapper used by hook-builtins. */
export function createMemoryPostToolHandler(deps: Omit<MemoryHookDeps, 'hermesRoot'> & { hermesRoot?: string }) {
  return async (payload: MemoryHookPostToolPayload) => {
    const hermesRoot = payload.hermesRoot || deps.hermesRoot || process.env.HERMES_ROOT || '';
    const defaultProjectSlug =
      deps.defaultProjectSlug || process.env.HERMES_PROJECT_SLUG || 'hermes';
    await handleMemoryPostTool(payload, { ...deps, hermesRoot, defaultProjectSlug });
  };
}
