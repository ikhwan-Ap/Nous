/**
 * Map one ACP desk observation into a lifecycle event.
 *
 * The desktop host owns the agent process and the live transcript. What reaches
 * PostgreSQL is a bounded fact: which execution, which kind of activity, a
 * short label, and a digest. Message text, prompts, and tool output stay in
 * the window. They are not fields on this envelope.
 */
import { createHash } from 'node:crypto';
import { containsBareSecret } from '../security/redaction.js';
import {
  ID_RE,
  LIFECYCLE_CONTRACT_VERSION,
  validateEventEnvelope,
  type LifecycleEventEnvelope,
} from '../lifecycle/contracts.js';

export const ACP_ACTIVITY_CONTRACT = 'acp_activity/v1' as const;

export const ACP_ACTIVITIES = [
  'session_started',
  'session_resumed',
  'tool_completed',
  'file_changed',
  'plan_updated',
  'turn_completed',
  'turn_cancelled',
  'permission_decided',
  'permission_policy_changed',
  'provider_fallback',
] as const;
export type AcpActivityKind = (typeof ACP_ACTIVITIES)[number];

export const ACP_HARNESSES = ['grok-build', 'cursor-agent', 'agy', 'claude-code'] as const;
export type AcpHarnessName = (typeof ACP_HARNESSES)[number];

export const ACP_ACTIVE_SOURCES = ['env', 'keychain', 'cli_login', 'none'] as const;
export type AcpActiveSource = (typeof ACP_ACTIVE_SOURCES)[number];

export const ACP_PERMISSION_DECISIONS = ['allowed', 'denied'] as const;
export type AcpPermissionDecision = (typeof ACP_PERMISSION_DECISIONS)[number];

export const ACP_TOOL_CATEGORIES = ['read', 'write', 'command', 'other'] as const;
export type AcpToolCategory = (typeof ACP_TOOL_CATEGORIES)[number];

export const ACP_TOOL_KINDS = ['read', 'write', 'command', 'edit', 'execute', 'other'] as const;
export type AcpToolKind = (typeof ACP_TOOL_KINDS)[number];

export const ACP_REASON_CODES = [
  'inside_workspace',
  'outside_workspace',
  'path_escape',
  'unresolved_target',
  'sensitive_file',
  'user_allowed',
  'user_denied',
  'permission_timeout',
  'thread_allow_granted',
  'thread_allow_used',
  'thread_allow_expired',
  'policy_updated',
  'workspace_auto_allow_changed',
  'ask_pathless_changed',
  'ask_all_writes_changed',
  'sensitive_file_policy_changed',
  'auto_fallback_changed',
  'rate_limit',
  'auth_required',
  'harness_unavailable',
  'turn_failed',
  'timeout',
  'grok_not_honoring_permissions',
  'fallback_target_uncalibrated',
  'consent_required',
] as const;
export type AcpReasonCode = (typeof ACP_REASON_CODES)[number];

const STATUSES = new Set(['pending', 'started', 'running', 'waiting', 'completed', 'done', 'cancelled', 'failed', 'active']);
const OUTCOMES = new Set(['succeeded', 'failed', 'cancelled', 'blocked']);
const ACTIVE_SOURCE_SET = new Set<string>(ACP_ACTIVE_SOURCES);
const DECISION_SET = new Set<string>(ACP_PERMISSION_DECISIONS);
const TOOL_CATEGORY_SET = new Set<string>(ACP_TOOL_CATEGORIES);
const TOOL_KIND_SET = new Set<string>(ACP_TOOL_KINDS);
const REASON_CODE_SET = new Set<string>(ACP_REASON_CODES);
const SHA40_RE = /^[0-9a-f]{40}$/i;
const KEYS = new Set([
  'executionId', 'activity', 'observationId', 'harness', 'label',
  'toolName', 'outcome', 'status', 'path', 'stepCount', 'byteCount',
  'decision', 'reasonCode', 'toolKind', 'fromHarness', 'toHarness',
  'activeSource', 'baseSha', 'headSha', 'filesChangedCount', 'toolCategory',
]);

export type AcpActivityScope = {
  projectId: string;
  sessionId: string;
  receivedAt: string;
};

export type AcpActivityMapResult =
  | { ok: true; envelope: LifecycleEventEnvelope }
  | { ok: false; reason: 'invalid_activity' };

function digest(parts: string[]): string {
  return createHash('sha256').update(parts.join('\0')).digest('hex');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function shortToken(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max || /[\r\n]/.test(trimmed)) return null;
  return trimmed;
}

function relativePath(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const path = value.replace(/\\/g, '/').trim();
  if (!path || path.length > 240 || path.startsWith('/') || /^[A-Za-z]:\//.test(path)) return null;
  if (path.split('/').includes('..') || path.split('/').includes('')) return null;
  return path;
}

function sha40(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!SHA40_RE.test(trimmed)) return null;
  return trimmed.toLowerCase();
}

function eventType(activity: AcpActivityKind): string {
  switch (activity) {
    case 'session_started': return 'host:session:started';
    case 'session_resumed': return 'host:session:resumed';
    case 'tool_completed': return 'host:tool:completed';
    case 'file_changed': return 'host:file:changed';
    case 'plan_updated': return 'host:plan:updated';
    case 'turn_completed': return 'host:turn:completed';
    case 'turn_cancelled': return 'host:turn:cancelled';
    case 'permission_decided': return 'host:permission:decided';
    case 'permission_policy_changed': return 'host:permission:policy_changed';
    case 'provider_fallback': return 'host:provider:fallback';
  }
}

/**
 * Fail closed. An unknown field is a refusal, not something to drop, so the
 * host cannot believe a transcript key was stored when it was discarded.
 */
export function mapAcpActivity(input: unknown, scope: AcpActivityScope): AcpActivityMapResult {
  if (!isRecord(input)) return { ok: false, reason: 'invalid_activity' };
  if (!ID_RE.test(scope.projectId) || !ID_RE.test(scope.sessionId)) return { ok: false, reason: 'invalid_activity' };
  const keys = Object.keys(input);
  if (keys.some((key) => !KEYS.has(key))) return { ok: false, reason: 'invalid_activity' };

  const executionId = input.executionId;
  const observationId = input.observationId;
  const activity = input.activity;
  const harness = input.harness;
  if (typeof executionId !== 'string' || !ID_RE.test(executionId)) return { ok: false, reason: 'invalid_activity' };
  if (typeof observationId !== 'string' || !ID_RE.test(observationId)) return { ok: false, reason: 'invalid_activity' };
  if (typeof activity !== 'string' || !(ACP_ACTIVITIES as readonly string[]).includes(activity)) {
    return { ok: false, reason: 'invalid_activity' };
  }
  if (typeof harness !== 'string' || !(ACP_HARNESSES as readonly string[]).includes(harness)) {
    return { ok: false, reason: 'invalid_activity' };
  }
  const kind = activity as AcpActivityKind;

  const defaultLabel =
    kind === 'permission_decided' ? 'Permission decided'
      : kind === 'permission_policy_changed' ? 'Permission policy changed'
        : kind === 'provider_fallback' ? 'Provider fallback'
          : null;
  const label = input.label === undefined && defaultLabel ? defaultLabel : shortToken(input.label, 60);
  if (!label) return { ok: false, reason: 'invalid_activity' };
  if (
    (kind === 'permission_decided' || kind === 'permission_policy_changed' || kind === 'provider_fallback')
    && /[\\/]/.test(label)
  ) {
    return { ok: false, reason: 'invalid_activity' };
  }

  const toolName = input.toolName === undefined ? undefined : shortToken(input.toolName, 40);
  if (input.toolName !== undefined && !toolName) return { ok: false, reason: 'invalid_activity' };
  if (kind === 'tool_completed' && !toolName) return { ok: false, reason: 'invalid_activity' };

  const path = input.path === undefined ? undefined : relativePath(input.path);
  if (input.path !== undefined && !path) return { ok: false, reason: 'invalid_activity' };
  if (kind === 'file_changed' && !path) return { ok: false, reason: 'invalid_activity' };

  const status = input.status === undefined ? undefined : shortToken(input.status, 20)?.toLowerCase();
  if (input.status !== undefined && (!status || !STATUSES.has(status))) return { ok: false, reason: 'invalid_activity' };
  const outcome = input.outcome === undefined ? undefined : shortToken(input.outcome, 20)?.toLowerCase();
  if (input.outcome !== undefined && (!outcome || !OUTCOMES.has(outcome))) return { ok: false, reason: 'invalid_activity' };

  const stepCount = input.stepCount;
  if (stepCount !== undefined && (!Number.isSafeInteger(stepCount) || Number(stepCount) < 0 || Number(stepCount) > 64)) {
    return { ok: false, reason: 'invalid_activity' };
  }
  const byteCount = input.byteCount;
  if (byteCount !== undefined && (!Number.isSafeInteger(byteCount) || Number(byteCount) < 0 || Number(byteCount) > 1_000_000)) {
    return { ok: false, reason: 'invalid_activity' };
  }

  const decision = input.decision === undefined ? undefined : shortToken(input.decision, 20)?.toLowerCase();
  if (input.decision !== undefined && (!decision || !DECISION_SET.has(decision))) {
    return { ok: false, reason: 'invalid_activity' };
  }
  const reasonCode = input.reasonCode === undefined ? undefined : shortToken(input.reasonCode, 48)?.toLowerCase();
  if (input.reasonCode !== undefined && (!reasonCode || !REASON_CODE_SET.has(reasonCode))) {
    return { ok: false, reason: 'invalid_activity' };
  }
  const toolKind = input.toolKind === undefined ? undefined : shortToken(input.toolKind, 20)?.toLowerCase();
  if (input.toolKind !== undefined && (!toolKind || !TOOL_KIND_SET.has(toolKind))) {
    return { ok: false, reason: 'invalid_activity' };
  }
  const toolCategory = input.toolCategory === undefined ? undefined : shortToken(input.toolCategory, 20)?.toLowerCase();
  if (input.toolCategory !== undefined && (!toolCategory || !TOOL_CATEGORY_SET.has(toolCategory))) {
    return { ok: false, reason: 'invalid_activity' };
  }

  const fromHarness = input.fromHarness;
  if (fromHarness !== undefined && (typeof fromHarness !== 'string' || !(ACP_HARNESSES as readonly string[]).includes(fromHarness))) {
    return { ok: false, reason: 'invalid_activity' };
  }
  const toHarness = input.toHarness;
  if (toHarness !== undefined && (typeof toHarness !== 'string' || !(ACP_HARNESSES as readonly string[]).includes(toHarness))) {
    return { ok: false, reason: 'invalid_activity' };
  }

  const activeSource = input.activeSource === undefined ? undefined : shortToken(input.activeSource, 20)?.toLowerCase();
  if (input.activeSource !== undefined && (!activeSource || !ACTIVE_SOURCE_SET.has(activeSource))) {
    return { ok: false, reason: 'invalid_activity' };
  }
  const allowsActiveSource = kind === 'session_started' || kind === 'session_resumed' || kind === 'provider_fallback';
  if (activeSource !== undefined && !allowsActiveSource) {
    return { ok: false, reason: 'invalid_activity' };
  }

  const baseSha = input.baseSha === undefined ? undefined : sha40(input.baseSha);
  if (input.baseSha !== undefined && !baseSha) return { ok: false, reason: 'invalid_activity' };
  const headSha = input.headSha === undefined ? undefined : sha40(input.headSha);
  if (input.headSha !== undefined && !headSha) return { ok: false, reason: 'invalid_activity' };

  const filesChangedCount = input.filesChangedCount;
  if (
    filesChangedCount !== undefined
    && (!Number.isSafeInteger(filesChangedCount) || Number(filesChangedCount) < 0 || Number(filesChangedCount) > 10_000)
  ) {
    return { ok: false, reason: 'invalid_activity' };
  }

  if (kind === 'permission_decided') {
    if (!decision || !reasonCode || !toolKind) return { ok: false, reason: 'invalid_activity' };
    if (
      path !== undefined || toolName !== undefined || fromHarness !== undefined || toHarness !== undefined
      || baseSha !== undefined || headSha !== undefined || filesChangedCount !== undefined
      || stepCount !== undefined || byteCount !== undefined
    ) {
      return { ok: false, reason: 'invalid_activity' };
    }
  }
  if (kind === 'permission_policy_changed') {
    if (!reasonCode) return { ok: false, reason: 'invalid_activity' };
    if (
      path !== undefined || toolKind !== undefined || toolName !== undefined || fromHarness !== undefined
      || toHarness !== undefined || baseSha !== undefined || headSha !== undefined
      || filesChangedCount !== undefined || stepCount !== undefined || byteCount !== undefined
    ) {
      return { ok: false, reason: 'invalid_activity' };
    }
  }
  if (kind === 'provider_fallback') {
    if (!fromHarness || !toHarness || fromHarness === toHarness || !reasonCode || !activeSource) {
      return { ok: false, reason: 'invalid_activity' };
    }
    if (
      path !== undefined || decision !== undefined || toolKind !== undefined || toolName !== undefined
      || baseSha !== undefined || headSha !== undefined || filesChangedCount !== undefined
    ) {
      return { ok: false, reason: 'invalid_activity' };
    }
  }

  const digestParts = [observationId, kind, path ?? ''];
  if (
    decision !== undefined || reasonCode !== undefined || toolKind !== undefined || toolCategory !== undefined
    || fromHarness !== undefined || toHarness !== undefined || activeSource !== undefined
    || baseSha !== undefined || headSha !== undefined || filesChangedCount !== undefined
  ) {
    digestParts.push(
      decision ?? '',
      reasonCode ?? '',
      toolKind ?? '',
      toolCategory ?? '',
      typeof fromHarness === 'string' ? fromHarness : '',
      typeof toHarness === 'string' ? toHarness : '',
      activeSource ?? '',
      baseSha ?? '',
      headSha ?? '',
      filesChangedCount !== undefined ? String(filesChangedCount) : '',
    );
  }
  const observationDigest = digest(digestParts);
  const payload: Record<string, unknown> = {
    label,
    harness,
    digest: observationDigest,
    ...(status ? { status } : {}),
    ...(outcome ? { outcome } : {}),
    ...(toolName ? { toolName } : {}),
    ...(toolCategory ? { toolCategory } : {}),
    ...(toolKind ? { toolKind } : {}),
    ...(decision ? { decision } : {}),
    ...(reasonCode ? { reasonCode } : {}),
    ...(fromHarness ? { fromHarness } : {}),
    ...(toHarness ? { toHarness } : {}),
    ...(activeSource ? { activeSource } : {}),
    ...(baseSha ? { baseSha } : {}),
    ...(headSha ? { headSha } : {}),
    ...(path ? { path } : {}),
    ...(filesChangedCount !== undefined ? { filesChangedCount } : {}),
    ...(stepCount !== undefined ? { stepCount } : {}),
    ...(byteCount !== undefined ? { byteCount } : {}),
  };
  if (containsBareSecret(JSON.stringify(payload))) return { ok: false, reason: 'invalid_activity' };

  const hostEventId = digest([scope.projectId, kind, observationId]);
  const envelope: LifecycleEventEnvelope = {
    schemaVersion: LIFECYCLE_CONTRACT_VERSION,
    idempotencyKey: hostEventId,
    projectId: scope.projectId,
    sessionId: scope.sessionId,
    taskId: null,
    runId: null,
    hostEventId,
    eventClass: 'RAW_EVENT',
    source: 'acp-host',
    type: eventType(kind),
    subject: { type: 'host_execution', id: executionId },
    generation: 0,
    trustLevel: 'medium',
    causationId: null,
    correlationId: executionId,
    occurredAt: scope.receivedAt,
    receivedAt: scope.receivedAt,
    payload,
  };
  if (!validateEventEnvelope(envelope).ok) return { ok: false, reason: 'invalid_activity' };
  return { ok: true, envelope };
}
