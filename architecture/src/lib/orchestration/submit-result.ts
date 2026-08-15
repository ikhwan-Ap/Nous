import { createHash } from 'node:crypto';
import {
  enforcePayloadCap,
  redactPayload,
} from '../events/redact.js';
import type { EventPersistResult } from '../events/types.js';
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

export type SubmitResultInput = {
  projectId: string;
  sessionId: string;
  receivedAt: string;
  result: OrchestrationResult;
};

export type SubmitResultDependencies = {
  resolveActiveSubmission: (identity: {
    projectId: string;
    planId: string;
    runId: string;
  }) => Promise<{
    plan: OrchestrationPlan;
    runId: string;
    generation: number;
  } | null>;
  appendEvent: (event: LifecycleEventEnvelope) => Promise<EventPersistResult>;
};

export type SubmitResultResponse =
  | { ok: true; status: 'success' | 'deduped'; eventIds: string[] }
  | {
      ok: false;
      status: 'failed' | 'degraded';
      error: string;
      failedTaskId?: string;
      eventIds?: string[];
    };

function digest(parts: string[]): string {
  return createHash('sha256').update(parts.join('\0')).digest('hex');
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
    source: 'nous-worker',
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
  if (!Number.isSafeInteger(authority.generation) || authority.generation < 0) {
    return { ok: false, status: 'failed', error: 'invalid_run_generation' };
  }
  const planValidation = validateOrchestrationPlan(authority.plan);
  if (!planValidation.ok) {
    return {
      ok: false,
      status: 'failed',
      error: planValidation.errors.map((item) => item.code).join(','),
    };
  }
  const validation = validateOrchestrationResult(result, authority.plan);
  if (!validation.ok) {
    return {
      ok: false,
      status: 'failed',
      error: validation.errors.map((item) => item.code).join(','),
    };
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

  const eventIds: string[] = [];
  let deduped = false;
  for (const event of events) {
    let appended: EventPersistResult;
    try {
      appended = await deps.appendEvent(event);
    } catch {
      return {
        ok: false,
        status: 'failed',
        error: 'event_append_failed',
        failedTaskId: event.taskId ?? undefined,
        ...(eventIds.length ? { eventIds } : {}),
      };
    }
    if (!appended.ok) {
      return {
        ok: false,
        status: appended.status,
        error: appended.error,
        failedTaskId: event.taskId ?? undefined,
        ...(eventIds.length ? { eventIds } : {}),
      };
    }
    eventIds.push(appended.eventId);
    deduped ||= appended.status === 'deduped';
  }
  return {
    ok: true,
    status: deduped ? 'deduped' : 'success',
    eventIds,
  };
}
