import { ID_RE, type CanonicalHostExecution } from '../lifecycle/contracts.js';
import type {
  CanonicalExecutionResolution,
  HostControlIdentity,
  HostControlServiceOptions,
  HostStartExecution,
} from './host-control-adapter.js';

export type StartAdmissionOptions = Pick<HostControlServiceOptions, 'resolveCanonicalExecution' | 'composeTaskContext'>;
export type ExecutionResolutionReason = 'invalid_identity' | 'unknown_execution' | 'project_mismatch'
  | 'session_mismatch' | 'execution_not_admitted' | 'authority_unavailable';
export type ResolvedHostExecution =
  | { ok: true; execution: CanonicalHostExecution }
  | { ok: false; reason: ExecutionResolutionReason };
export type StartAdmissionResult =
  | { ok: true; execution: HostStartExecution }
  | { ok: false; reason: ExecutionResolutionReason | 'context_incomplete' | 'context_unavailable' };

function validId(value: unknown): value is string {
  return typeof value === 'string' && ID_RE.test(value);
}

function isCanonicalExecution(value: unknown): value is CanonicalHostExecution {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const execution = value as Record<string, unknown>;
  return validId(execution.projectId)
    && validId(execution.sessionId)
    && validId(execution.executionId)
    && validId(execution.taskId)
    && (execution.state === 'admitted' || execution.state === 'running' || execution.state === 'terminal');
}

// Authority lookup is shared with the existing controls. An outage is kept
// distinct here; each caller owns its closed wire-level refusal vocabulary.
export async function resolveHostExecution(
  identity: HostControlIdentity,
  resolveCanonicalExecution: StartAdmissionOptions['resolveCanonicalExecution'],
): Promise<ResolvedHostExecution> {
  if (!validId(identity?.projectId) || !validId(identity?.sessionId) || !validId(identity?.executionId)) {
    return { ok: false, reason: 'invalid_identity' };
  }
  let resolution: CanonicalExecutionResolution;
  try {
    resolution = await resolveCanonicalExecution(identity.projectId, identity.executionId);
  } catch {
    return { ok: false, reason: 'authority_unavailable' };
  }
  if (!resolution || resolution.found === false) {
    return { ok: false, reason: resolution?.reason === 'cross_project' ? 'project_mismatch' : 'unknown_execution' };
  }
  if (!isCanonicalExecution(resolution.execution)) return { ok: false, reason: 'unknown_execution' };
  const execution = resolution.execution;
  if (execution.projectId !== identity.projectId || execution.executionId !== identity.executionId) {
    return { ok: false, reason: 'project_mismatch' };
  }
  if (execution.sessionId !== identity.sessionId) return { ok: false, reason: 'session_mismatch' };
  return { ok: true, execution };
}

// Preparation neither launches nor advertises a host. Terminal/running states
// retain the existing resolver semantics: the downstream adapter still decides
// its idempotent outcome. This is not an executable launch grant; validated
// native handoff must additionally use the existing start-intent gate.
export async function resolveAdmittedStartExecution(
  identity: HostControlIdentity,
  options: StartAdmissionOptions,
): Promise<StartAdmissionResult> {
  const resolved = await resolveHostExecution(identity, options.resolveCanonicalExecution);
  if (!resolved.ok) return resolved;
  if (!options.composeTaskContext) return resolved;
  let taskContext;
  try {
    taskContext = await options.composeTaskContext(resolved.execution);
  } catch {
    return { ok: false, reason: 'context_unavailable' };
  }
  if (taskContext === false) return { ok: false, reason: 'context_incomplete' };
  if (taskContext === null) return resolved;
  return { ok: true, execution: { ...resolved.execution, taskContext } };
}
