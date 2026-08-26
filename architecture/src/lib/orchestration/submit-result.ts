import { createHash } from 'node:crypto';
import {
  enforcePayloadCap,
  redactPayload,
} from '../events/redact.js';
import {
  LIFECYCLE_CONTRACT_VERSION,
  PAYLOAD_CYCLE,
  PAYLOAD_TOO_DEEP,
  findForbiddenPayloadKey,
  validateEventEnvelope,
  validateOrchestrationPlan,
  validateOrchestrationResult,
  type LifecycleEventEnvelope,
  type OrchestrationPlan,
  type OrchestrationResult,
} from '../lifecycle/contracts.js';
import {
  validateStoredOrchestrationAuthority,
  type StoredOrchestrationAuthority,
} from '../persistence/orchestration-submissions.js';

export type SubmitResultInput = {
  projectId: string;
  sessionId: string;
  receivedAt: string;
  result: OrchestrationResult;
};

type TaskContextIdentity = {
  taskId: string;
  capsuleId: string;
  capsuleDigest: string;
  capsuleGeneration: number;
  dependencyDigest: string;
};

type SubmissionAuthorityPlan = OrchestrationPlan | StoredOrchestrationAuthority;

function isStoredAuthority(plan: SubmissionAuthorityPlan): plan is StoredOrchestrationAuthority {
  return Boolean(plan && typeof plan === 'object' && 'planDigest' in plan && 'isolationMode' in plan);
}

export type AppendSubmissionEventsInput = {
  projectId: string;
  planId: string;
  planVersion: string;
  runId: string;
  generation: number;
  leaseEpoch: number;
  taskContexts: TaskContextIdentity[];
  events: LifecycleEventEnvelope[];
};

export type AppendSubmissionEventsResult =
  | { ok: true; status: 'success' | 'deduped'; eventIds: string[] }
  | {
      ok: false;
      status: 'failed' | 'degraded';
      error: string;
      failedTaskId?: string;
    };

export type SubmitResultDependencies = {
  resolveActiveSubmission: (identity: {
    projectId: string;
    planId: string;
    runId: string;
  }) => Promise<{
    plan: SubmissionAuthorityPlan;
    runId: string;
    generation: number;
    leaseEpoch: number;
    tasks: TaskContextIdentity[];
  } | null>;
  appendEventsAtomically: (
    input: AppendSubmissionEventsInput,
  ) => Promise<AppendSubmissionEventsResult>;
};

export type SubmitResultResponse = AppendSubmissionEventsResult;

function digest(parts: string[]): string {
  return createHash('sha256').update(parts.join('\0')).digest('hex');
}

function validateResultAgainstStoredAuthority(
  result: OrchestrationResult,
  authority: StoredOrchestrationAuthority,
): string | null {
  if (result.planId !== authority.planId) return 'LCE_RESULT_PLAN_MISMATCH';
  if (result.planVersion !== authority.planVersion) return 'LCE_RESULT_PLAN_VERSION_MISMATCH';
  const tasks = new Set(authority.tasks.map((task) => task.taskId));
  return result.results.some((taskResult) => !tasks.has(taskResult.taskId))
    ? 'LCE_RESULT_TASK_UNKNOWN'
    : null;
}

function storedAuthorityError(
  authority: StoredOrchestrationAuthority,
  result: OrchestrationResult,
): string | null {
  const validation = validateStoredOrchestrationAuthority(authority);
  if (!validation.ok) return validation.error;
  return validateResultAgainstStoredAuthority(result, authority);
}

function hostPlanError(
  authority: OrchestrationPlan,
  result: OrchestrationResult,
): string | null {
  const planValidation = validateOrchestrationPlan(authority);
  if (!planValidation.ok) return planValidation.errors.map((item) => item.code).join(',');
  const resultValidation = validateOrchestrationResult(result, authority);
  return resultValidation.ok ? null : resultValidation.errors.map((item) => item.code).join(',');
}

function eventFor(
  input: SubmitResultInput,
  taskResult: OrchestrationResult['results'][number],
  generation: number,
): LifecycleEventEnvelope {
  const idempotencyKey = digest([
    'submit-result',
    input.projectId,
    input.result.planId,
    input.result.planVersion,
    input.result.runId,
    taskResult.taskId,
    String(input.result.generation),
    taskResult.capsuleId!,
    taskResult.capsuleDigest!,
    String(taskResult.capsuleGeneration),
    taskResult.dependencyDigest!,
  ]);
  const status = taskResult.status === 'succeeded'
    ? 'completed'
    : taskResult.status;
  const event: LifecycleEventEnvelope = {
    schemaVersion: LIFECYCLE_CONTRACT_VERSION,
    idempotencyKey,
    projectId: input.projectId,
    sessionId: input.sessionId,
    taskId: taskResult.taskId,
    runId: input.result.runId,
    hostEventId: idempotencyKey,
    eventClass: 'ACTION_EVENT',
    source: 'nous-mcp',
    type: 'lifecycle:task:updated',
    subject: { type: 'lifecycle_task', id: taskResult.taskId },
    generation,
    trustLevel: 'high',
    causationId: null,
    correlationId: input.result.runId,
    occurredAt: input.receivedAt,
    receivedAt: input.receivedAt,
    payload: {
      planId: input.result.planId,
      planVersion: input.result.planVersion,
      status,
      resultStatus: taskResult.status,
      output: taskResult.output,
      evidence: taskResult.evidence,
    },
  };
  const validation = validateEventEnvelope(event);
  if (!validation.ok) throw new Error(validation.errors.map((item) => item.code).join(','));
  const redacted = redactPayload(event.payload);
  const capped = enforcePayloadCap(redacted);
  if (!capped.ok) throw new Error('LCE_PAYLOAD_TOO_LARGE');
  return { ...event, payload: capped.payload };
}

export async function submitOrchestrationResult(
  input: SubmitResultInput,
  deps: SubmitResultDependencies,
): Promise<SubmitResultResponse> {
  const result = input.result;
  const shape = validateOrchestrationResult(result);
  if (!shape.ok) {
    return {
      ok: false,
      status: 'failed',
      error: shape.errors.map((item) => item.code).join(','),
    };
  }

  let authority: Awaited<ReturnType<SubmitResultDependencies['resolveActiveSubmission']>>;
  try {
    authority = await deps.resolveActiveSubmission({
      projectId: input.projectId,
      planId: result.planId,
      runId: result.runId,
    });
  } catch {
    return { ok: false, status: 'failed', error: 'submission_resolution_failed' };
  }
  if (!authority) return { ok: false, status: 'failed', error: 'submission_not_found' };
  if (authority.runId !== result.runId) {
    return { ok: false, status: 'failed', error: 'run_not_current' };
  }
  if (!Number.isSafeInteger(authority.generation) || authority.generation < 1) {
    return { ok: false, status: 'failed', error: 'invalid_run_generation' };
  }
  if (!Number.isSafeInteger(authority.leaseEpoch) || authority.leaseEpoch < 1) {
    return { ok: false, status: 'failed', error: 'invalid_lease_epoch' };
  }
  if (
    result.generation !== authority.generation
    || (result.leaseEpoch !== undefined && result.leaseEpoch !== authority.leaseEpoch)
  ) {
    return { ok: false, status: 'failed', error: 'submission_authority_changed' };
  }
  if (!Array.isArray(authority.tasks)) {
    return { ok: false, status: 'failed', error: 'task_context_not_found' };
  }
  const current = new Map(authority.tasks.map((task) => [task.taskId, task]));
  for (const task of result.results) {
    const admitted = current.get(task.taskId);
    if (!admitted) return { ok: false, status: 'failed', error: 'task_context_not_found' };
    if (
      task.capsuleId !== admitted.capsuleId
      || task.capsuleDigest !== admitted.capsuleDigest
      || task.capsuleGeneration !== admitted.capsuleGeneration
      || task.dependencyDigest !== admitted.dependencyDigest
    ) return { ok: false, status: 'failed', error: 'task_context_changed' };
  }
  const authorityError = isStoredAuthority(authority.plan)
    ? storedAuthorityError(authority.plan, result)
    : hostPlanError(authority.plan, result);
  if (authorityError) {
    return { ok: false, status: 'failed', error: authorityError };
  }
  for (const taskResult of result.results) {
    for (const value of [taskResult.output, taskResult.evidence]) {
      const forbidden = findForbiddenPayloadKey(value);
      if (forbidden === PAYLOAD_TOO_DEEP) {
        return { ok: false, status: 'failed', error: 'LCE_PAYLOAD_TOO_DEEP' };
      }
      if (forbidden === PAYLOAD_CYCLE) {
        return { ok: false, status: 'failed', error: 'LCE_PAYLOAD_CIRCULAR' };
      }
      if (forbidden) {
        return { ok: false, status: 'failed', error: 'forbidden_result_payload' };
      }
    }
  }

  const events: LifecycleEventEnvelope[] = [];
  try {
    for (const taskResult of result.results) {
      events.push(eventFor(input, taskResult, authority.generation));
    }
  } catch (error) {
    return {
      ok: false,
      status: 'failed',
      error: error instanceof Error ? error.message : String(error),
    };
  }

  try {
    return await deps.appendEventsAtomically({
      projectId: input.projectId,
      planId: result.planId,
      planVersion: result.planVersion,
      runId: result.runId,
      generation: authority.generation,
      leaseEpoch: authority.leaseEpoch,
      taskContexts: result.results.map((task) => ({
        taskId: task.taskId,
        capsuleId: task.capsuleId!,
        capsuleDigest: task.capsuleDigest!,
        capsuleGeneration: task.capsuleGeneration!,
        dependencyDigest: task.dependencyDigest!,
      })),
      events,
    });
  } catch {
    return {
      ok: false,
      status: 'failed',
      error: 'event_append_failed',
    };
  }
}
