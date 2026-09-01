/**
 * The dispatch-side emit hook for `lifecycle:task:updated` with status
 * `started` — the producer this status never had.
 *
 * WHAT WAS MISSING. `host-event-projector.ts` accepts six task statuses
 * (`pending`, `started`, `blocked`, `completed`, `failed`, `cancelled`) and
 * five modules read `started` off the projection: `main-resume-worker.ts`
 * picks the active task by it, `orientation-content.ts` names the active task
 * by it, `overview.ts` counts it as an open task, `milestone-worker.ts`
 * classifies it as a `started` transition (and upgrades it to `resumed` after
 * a block), and `recent-work.ts` reports it. Nothing produced it.
 * `submitOrchestrationResult` only accepts the four TERMINAL result statuses,
 * and `registerActiveSubmission` recorded dispatch into
 * `orchestration_executions` without touching the ledger at all.
 *
 * The measured consequence on this project: `orchestration_executions` held two
 * rows in state `dispatched`, `nous_events` held exactly one
 * `lifecycle:task:updated` with status `completed`, and no `started` event had
 * ever existed. A task was only ever unborn or finished — never running. That
 * is also why `graph-authority-resolver.ts` could not resolve task authority:
 * it deliberately refuses terminal statuses, because authority belongs to live
 * work, so a task that goes straight to `completed` is never an authority for
 * anything.
 *
 * WHY DISPATCH IS THE RIGHT SOURCE. Registration already establishes the fact.
 * It writes one `orchestration_executions` row per task in state `dispatched`,
 * under the submission's advisory lock, having already validated the plan, the
 * host receipt, and the parentage. That table is the orchestration lane's own
 * record; nothing outside it learns a task went live. This hook announces a
 * fact the product was already establishing — it dispatches nothing itself and
 * invents no state.
 *
 * ATOMICITY. `append` runs on the registrar's OPEN transaction client, so the
 * events commit with the submission and its executions or not at all. Appended
 * after commit, a crash between the two would leave dispatched work that no
 * consumer ever sees as running; appended before the executions insert, the
 * ledger could announce a task that was never dispatched. An append failure is
 * therefore propagated, never swallowed.
 *
 * DEDUPE IS THE DISPATCH. Identity covers the run, generation, task, and the
 * capsule identity the host reported. A re-registration that dedupes to the
 * same generation is inert; a genuine re-dispatch under a new generation or a
 * changed capsule is a different start and gets its own event.
 *
 * NOTHING SEMANTIC CROSSES. The payload carries plan identity, the status, and
 * the capsule/dependency digests the registrar already persists. The task
 * prompt, the capsule body, and everything the host used to build it stay
 * host-owned and are never parameters.
 *
 * STARTED IS NOT PROGRESS. `started` means dispatched and live, nothing more.
 * Only `submitOrchestrationResult` may move a task to a terminal status, and
 * the projector's generation guard keeps a late-delivered start from
 * overwriting a result that already landed.
 */

import { createHash } from 'node:crypto';
import {
  ID_RE,
  LIFECYCLE_CONTRACT_VERSION,
  validateEventEnvelope,
  type LifecycleEventEnvelope,
} from '../lifecycle/contracts.js';
import type { EventPersistResult } from '../events/types.js';

/** The event type and status this module produces. */
export const TASK_UPDATED_EVENT_TYPE = 'lifecycle:task:updated';
export const TASK_STARTED_STATUS = 'started';

const DIGEST_RE = /^[0-9a-f]{64}$/;

/**
 * Bounded facts the registrar holds at the moment a task is dispatched.
 * Anything not listed is not accepted-then-redacted — it is never a parameter.
 */
export type TaskStartedDispatch = {
  projectId: string;
  planId: string;
  planVersion: string;
  runId: string;
  /** The submission generation this dispatch belongs to. */
  generation: number;
  taskId: string;
  /** Host-reported capsule identity, as persisted to `orchestration_executions`. */
  capsuleId: string;
  capsuleDigest: string;
  capsuleGeneration: number;
  dependencyDigest: string;
  occurredAt: string;
};

export type TaskStartedEmitDeps = {
  /** Appends on the caller's OPEN transaction client. */
  append: (envelope: LifecycleEventEnvelope) => Promise<EventPersistResult>;
};

export type TaskStartedBuild =
  | { ok: true; envelope: LifecycleEventEnvelope }
  | { ok: false; error: string };

export type TaskStartedEmitResult =
  | { ok: true; status: 'emitted' | 'deduped'; eventIds: string[] }
  | { ok: false; error: string };

/**
 * Deterministic identity over the DISPATCH fact.
 *
 * Length-prefixed for the same reason as the ratification and verification
 * identities: the ids are adjacent in the pre-image, so without framing
 * `('run-a','b')` and `('run-ab','')` would collide and one task's start would
 * vanish as a duplicate of another's.
 */
function deriveStartedIdentity(input: {
  projectId: string;
  planId: string;
  planVersion: string;
  runId: string;
  generation: number;
  taskId: string;
  capsuleId: string;
  capsuleDigest: string;
  capsuleGeneration: number;
  dependencyDigest: string;
}): string {
  const part = (value: string): string => `${value.length}:${value}`;
  const key = [
    part(LIFECYCLE_CONTRACT_VERSION),
    part(TASK_STARTED_STATUS),
    part(input.projectId),
    part(input.planId),
    part(input.planVersion),
    part(input.runId),
    part(String(input.generation)),
    part(input.taskId),
    part(input.capsuleId),
    part(input.capsuleDigest),
    part(String(input.capsuleGeneration)),
    part(input.dependencyDigest),
  ].join('|');
  return `tst_${createHash('sha256').update(key).digest('hex').slice(0, 32)}`;
}

/**
 * Build the bounded envelope for one dispatched task.
 *
 * Exported so the shape can be pinned without a database, and so a caller can
 * see the refusal reason rather than only that nothing was emitted.
 */
export function buildTaskStartedEvent(dispatch: TaskStartedDispatch): TaskStartedBuild {
  if (!dispatch || typeof dispatch !== 'object') return { ok: false, error: 'input_invalid' };

  const projectId = typeof dispatch.projectId === 'string' ? dispatch.projectId.trim() : '';
  if (!ID_RE.test(projectId)) return { ok: false, error: 'invalid_project_id' };
  const planId = typeof dispatch.planId === 'string' ? dispatch.planId.trim() : '';
  if (!ID_RE.test(planId)) return { ok: false, error: 'invalid_plan_id' };
  const planVersion = typeof dispatch.planVersion === 'string' ? dispatch.planVersion.trim() : '';
  if (!ID_RE.test(planVersion)) return { ok: false, error: 'invalid_plan_version' };
  const runId = typeof dispatch.runId === 'string' ? dispatch.runId.trim() : '';
  if (!ID_RE.test(runId)) return { ok: false, error: 'invalid_run_id' };
  const taskId = typeof dispatch.taskId === 'string' ? dispatch.taskId.trim() : '';
  if (!ID_RE.test(taskId)) return { ok: false, error: 'invalid_task_id' };
  const capsuleId = typeof dispatch.capsuleId === 'string' ? dispatch.capsuleId.trim() : '';
  if (!ID_RE.test(capsuleId)) return { ok: false, error: 'invalid_capsule_id' };

  // Digests are checked against their own shape rather than the id grammar: a
  // free-form string here would let a start announce a capsule identity that
  // could never match what `orchestration_executions` holds, and the fence in
  // `createAppendSubmissionEventsAtomically` compares these values exactly.
  if (typeof dispatch.capsuleDigest !== 'string' || !DIGEST_RE.test(dispatch.capsuleDigest)) {
    return { ok: false, error: 'invalid_capsule_digest' };
  }
  if (typeof dispatch.dependencyDigest !== 'string' || !DIGEST_RE.test(dispatch.dependencyDigest)) {
    return { ok: false, error: 'invalid_dependency_digest' };
  }
  if (!Number.isSafeInteger(dispatch.generation) || dispatch.generation < 1) {
    return { ok: false, error: 'invalid_generation' };
  }
  if (!Number.isSafeInteger(dispatch.capsuleGeneration) || dispatch.capsuleGeneration < 0) {
    return { ok: false, error: 'invalid_capsule_generation' };
  }
  if (typeof dispatch.occurredAt !== 'string' || !Number.isFinite(Date.parse(dispatch.occurredAt))) {
    return { ok: false, error: 'invalid_occurred_at' };
  }
  const occurredAt = new Date(dispatch.occurredAt).toISOString();

  const idempotencyKey = deriveStartedIdentity({
    projectId, planId, planVersion, runId,
    generation: dispatch.generation,
    taskId, capsuleId,
    capsuleDigest: dispatch.capsuleDigest,
    capsuleGeneration: dispatch.capsuleGeneration,
    dependencyDigest: dispatch.dependencyDigest,
  });

  const envelope: LifecycleEventEnvelope = {
    schemaVersion: LIFECYCLE_CONTRACT_VERSION,
    idempotencyKey,
    projectId,
    // Registration happens in the coordinator's transaction, not a host
    // session. The session id is derived from the event identity so it invents
    // no host session and stays stable across a repeated delivery.
    sessionId: `task-started:${idempotencyKey}`,
    taskId,
    runId,
    hostEventId: idempotencyKey,
    eventClass: 'ACTION_EVENT',
    // Nous registered this dispatch; the host reported the capsule identity but
    // did not write the ledger. Attributing it to the host would overstate what
    // the host did.
    source: 'nous-mcp',
    type: TASK_UPDATED_EVENT_TYPE,
    subject: { type: 'lifecycle_task', id: taskId },
    // The submission generation, so the projector's `event.generation <
    // current.lastGeneration` guard orders a start against a result correctly.
    generation: dispatch.generation,
    trustLevel: 'high',
    causationId: null,
    correlationId: runId,
    occurredAt,
    receivedAt: occurredAt,
    payload: {
      planId,
      planVersion,
      // The projector reads `payload.status`; the milestone worker classifies
      // this exact value as a `started` transition.
      status: TASK_STARTED_STATUS,
      capsuleId,
      capsuleDigest: dispatch.capsuleDigest,
      capsuleGeneration: dispatch.capsuleGeneration,
      dependencyDigest: dispatch.dependencyDigest,
    },
  };

  if (!validateEventEnvelope(envelope).ok) return { ok: false, error: 'envelope_invalid' };
  return { ok: true, envelope };
}

/**
 * Emit one `started` event per dispatched task on the registrar's open
 * transaction.
 *
 * An empty dispatch list is not an error — it simply announces nothing. A
 * malformed dispatch IS an error: the registrar has already validated the
 * receipt and is about to write these exact rows, so a build failure means the
 * announcement disagrees with what is being persisted, and silently dropping it
 * would leave the ledger disagreeing with `orchestration_executions` with
 * nothing able to detect it.
 */
export async function emitTaskStartedEvents(
  dispatches: readonly TaskStartedDispatch[],
  deps: TaskStartedEmitDeps,
): Promise<TaskStartedEmitResult> {
  if (!Array.isArray(dispatches)) return { ok: false, error: 'task_started_invalid:input_invalid' };
  if (dispatches.length === 0) return { ok: true, status: 'emitted', eventIds: [] };

  const eventIds: string[] = [];
  let deduped = false;
  for (const dispatch of dispatches) {
    const built = buildTaskStartedEvent(dispatch);
    if (!built.ok) return { ok: false, error: `task_started_invalid:${built.error}` };
    const appended = await deps.append(built.envelope);
    if (!appended.ok) return { ok: false, error: 'task_started_emit_failed' };
    eventIds.push(appended.eventId);
    deduped ||= appended.status === 'deduped';
  }
  return { ok: true, status: deduped ? 'deduped' : 'emitted', eventIds };
}
