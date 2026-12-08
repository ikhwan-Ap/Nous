/**
 * Active orchestration submission registration, atomic event append, and active
 * submission resolution.
 *
 * Authority validation/normalization lives in
 * `orchestration-authority-validation.ts`; coordinator leases live in
 * `coordinator-leases.ts`. All public symbols remain re-exported here with zero
 * public API changes.
 */
import type { OrchestrationPlan } from '../lifecycle/contracts.js';
import type { HostDispatchReceipt } from '../orchestration/host-dispatch-receipt.js';
import type { SubmitResultDependencies } from '../orchestration/submit-result.js';
import { emitTaskStartedEvents } from '../orchestration/task-started-emit.js';
import { appendNousEvent, withNousEventClient } from '../events/store.js';
import { deriveSubmissionMandatoryAttestations } from '../context/submission-mandatory-attestations.js';
import { ingestMandatoryContextAttestationsOnOpenTransaction } from '../context/mandatory-context-store.js';
import {
  ID_RE,
  POSTGRES_INTEGER_MAX,
  executionRows,
  normalizeSubmissionRow,
  sameExecutionRows,
  toSubmissionRecord,
  type StoredExecutionIdentity,
  type StoredOrchestrationSubmission,
} from './orchestration-authority-validation.js';
import {
  PROJECT_SUBMISSIONS_LOCK_SQL,
  normalizeLease,
  validLeaseInput,
  type QueryClient,
} from './coordinator-leases.js';

export {
  validateStoredExecutionIdentity,
  toSubmissionRecord,
  validateStoredOrchestrationAuthority,
  type SubmissionTaskRef,
  type StoredOrchestrationAuthority,
  type StoredOrchestrationSubmission,
  type StoredExecutionIdentity,
  type StoredAuthorityValidation,
} from './orchestration-authority-validation.js';

export {
  acquireCoordinatorLease,
  renewCoordinatorLease,
  releaseCoordinatorLease,
  type CoordinatorLeaseResult,
} from './coordinator-leases.js';

export type RegisterSubmissionResult =
  | {
      ok: true;
      status: 'registered' | 'deduped';
      runId: string;
      generation: number;
      leaseEpoch: number;
      leaseExpiresAt: string;
    }
  | { ok: false; error: string };

async function projectSubmissionFloor(
  record: StoredOrchestrationSubmission,
  createdAt: unknown,
  client: QueryClient,
): Promise<void> {
  // Registration identity is immutable. Both initial write and retry use the
  // same durable instant so an exact replay does not invent a new source event.
  const timestamp = createdAt instanceof Date ? createdAt.toISOString() : String(createdAt ?? '');
  const floor = deriveSubmissionMandatoryAttestations(record, { occurredAt: timestamp, receivedAt: timestamp });
  if (!floor.ok) throw new Error(floor.error);
  const ingested = await ingestMandatoryContextAttestationsOnOpenTransaction(floor.value, client);
  if (!ingested.ok) throw new Error(ingested.error);
}

export async function registerActiveSubmission(
  input: {
    projectId: string;
    runId: string;
    plan: OrchestrationPlan;
    receipt: HostDispatchReceipt;
    coordinatorHolderId: string;
    leaseTtlMs: number;
  },
  opts: {
    databaseUrl?: string;
    client?: QueryClient;
  } = {},
): Promise<RegisterSubmissionResult> {
  let record: StoredOrchestrationSubmission;
  let executions: Array<StoredExecutionIdentity & { taskId: string }>;
  try {
    // The caller's run identity, never the receipt's, seeds the lease identity;
    // toSubmissionRecord then holds the receipt to that same run.
    if (!validLeaseInput({
      projectId: input.projectId,
      planId: input.receipt?.planId,
      runId: input.runId,
      generation: 0,
      holderId: input.coordinatorHolderId,
      ttlMs: input.leaseTtlMs,
    })) throw new Error('invalid_lease_identity');
    record = toSubmissionRecord(input.projectId, input.plan, input.receipt, input.runId);
    executions = executionRows(record, input.receipt) ?? (() => {
      throw new Error('invalid_execution_parentage');
    })();
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : 'invalid_submission',
    };
  }

  const result = await withNousEventClient(async (client) => {
    await client.query('BEGIN');
    try {
      await client.query(
        PROJECT_SUBMISSIONS_LOCK_SQL,
        [record.projectId],
      );
      const existing = await client.query(
        `SELECT plan_version, plan_digest, generation, status, created_at,
                lease_holder_id, lease_epoch, lease_expires_at,
                lease_expires_at > clock_timestamp() AS lease_live
         FROM orchestration_submissions
         WHERE project_id = $1 AND plan_id = $2 AND run_id = $3
         FOR UPDATE`,
        [record.projectId, record.planId, record.runId],
      );
      const current = existing.rows[0];
      if (current) {
        const generation = Number(current.generation);
        const lease = normalizeLease(current);
        if (
          current.status !== 'active'
          || current.plan_version !== record.planVersion
          || current.plan_digest !== record.planDigest
          || current.lease_holder_id !== input.coordinatorHolderId
          || current.lease_live !== true
          || !lease
          || !Number.isSafeInteger(generation)
          || generation < 0
        ) throw new Error('submission_run_conflict');
        const existingExecutions = await client.query(
          `SELECT task_id, execution_id, parent_execution_id, state,
                  capsule_id, capsule_digest, capsule_generation, dependency_digest
             FROM orchestration_executions
            WHERE project_id = $1 AND plan_id = $2 AND run_id = $3
              AND generation = $4`,
          [record.projectId, record.planId, record.runId, generation],
        );
        if (!sameExecutionRows(existingExecutions.rows, executions)) {
          throw new Error('submission_run_conflict');
        }
        await projectSubmissionFloor({ ...record, generation, leaseEpoch: lease.leaseEpoch }, current.created_at, client);
        await client.query('COMMIT');
        return {
          status: 'deduped' as const,
          runId: record.runId,
          generation,
          leaseEpoch: lease.leaseEpoch,
          leaseExpiresAt: lease.expiresAt,
        };
      }

      const next = await client.query(
        `SELECT COALESCE(MAX(generation), 0) + 1 AS generation
         FROM orchestration_submissions
         WHERE project_id = $1 AND plan_id = $2`,
        [record.projectId, record.planId],
      );
      const generation = Number(next.rows[0]?.generation);
      if (!Number.isSafeInteger(generation) || generation < 1) {
        throw new Error('invalid_submission_generation');
      }
      await client.query(
        `UPDATE orchestration_submissions
         SET status = 'superseded', updated_at = NOW()
         WHERE project_id = $1 AND plan_id = $2 AND status = 'active'`,
        [record.projectId, record.planId],
      );
      const inserted = await client.query(
        `INSERT INTO orchestration_submissions (
           project_id, plan_id, plan_version, run_id, generation, status,
           schema_version, plan_digest, capability_requirements, isolation_mode,
           review_policy, stop_conditions, task_graph,
           lease_holder_id, lease_epoch, lease_expires_at
         ) VALUES (
           $1,$2,$3,$4,$5,'active',$6,$7,$8::jsonb,$9,$10::jsonb,$11::jsonb,$12::jsonb,
           $13,1,clock_timestamp() + ($14::integer * interval '1 millisecond')
         )
         RETURNING lease_epoch, lease_expires_at, created_at`,
        [
          record.projectId,
          record.planId,
          record.planVersion,
          record.runId,
          generation,
          record.schemaVersion,
          record.planDigest,
          JSON.stringify(record.capabilityRequirements),
          record.isolationMode,
          JSON.stringify(record.reviewPolicy),
          JSON.stringify(record.stopConditions),
          JSON.stringify(record.tasks),
          input.coordinatorHolderId,
          input.leaseTtlMs,
        ],
      );
      const lease = normalizeLease({
        lease_holder_id: input.coordinatorHolderId,
        ...inserted.rows[0],
      });
      if (!lease) throw new Error('invalid_initial_lease');
      await client.query(
        `INSERT INTO orchestration_executions (
           project_id, plan_id, generation,
           run_id, task_id, execution_id, parent_execution_id, state,
           capsule_id, capsule_digest, capsule_generation, dependency_digest
         )
         SELECT $1, $2, $3, $4, task_id, execution_id, parent_execution_id, state,
                capsule_id, capsule_digest, capsule_generation, dependency_digest
           FROM unnest(
             $5::text[], $6::text[], $7::text[], $8::text[], $9::text[], $10::text[],
             $11::integer[], $12::text[]
           ) AS t(
             task_id, execution_id, parent_execution_id, state, capsule_id,
             capsule_digest, capsule_generation, dependency_digest
           )`,
        [
          record.projectId,
          record.planId,
          generation,
          record.runId,
          executions.map((execution) => execution.taskId),
          executions.map((execution) => execution.executionId),
          executions.map((execution) => execution.parentExecutionId),
          executions.map((execution) => execution.state),
          executions.map((execution) => execution.capsuleId),
          executions.map((execution) => execution.capsuleDigest),
          executions.map((execution) => execution.capsuleGeneration),
          executions.map((execution) => execution.dependencyDigest),
        ],
      );
      await projectSubmissionFloor(
        { ...record, generation, leaseEpoch: lease.leaseEpoch }, inserted.rows[0]?.created_at, client,
      );

      const started = await emitTaskStartedEvents(
        executions.map((execution) => ({
          projectId: record.projectId,
          planId: record.planId,
          planVersion: record.planVersion,
          runId: record.runId,
          generation,
          taskId: execution.taskId,
          capsuleId: execution.capsuleId,
          capsuleDigest: execution.capsuleDigest,
          capsuleGeneration: execution.capsuleGeneration,
          dependencyDigest: execution.dependencyDigest,
          occurredAt: new Date().toISOString(),
        })),
        {
          append: (envelope) => appendNousEvent(envelope, {
            databaseUrl: opts.databaseUrl,
            client,
          }),
        },
      );
      if (!started.ok) throw new Error(started.error);
      await client.query('COMMIT');
      return {
        status: 'registered' as const,
        runId: record.runId,
        generation,
        leaseEpoch: lease.leaseEpoch,
        leaseExpiresAt: lease.expiresAt,
      };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    }
  }, opts.databaseUrl ?? '', opts.client);

  return result.ok
    ? { ok: true, ...result.value }
    : {
        ok: false,
        error: [
          'no_database_url',
          'submission_run_conflict',
          'invalid_submission_generation',
          'invalid_initial_lease',
        ].includes(result.error)
          ? result.error
          : 'submission_registration_failed',
      };
}

export function createAppendSubmissionEventsAtomically(
  opts: { databaseUrl?: string; client?: QueryClient } = {},
): SubmitResultDependencies['appendEventsAtomically'] {
  return async (input) => {
    if (
      !ID_RE.test(input.projectId)
      || !ID_RE.test(input.planId)
      || !ID_RE.test(input.planVersion)
      || !ID_RE.test(input.runId)
      || !Number.isSafeInteger(input.generation)
      || input.generation < 0
      || !Number.isSafeInteger(input.leaseEpoch)
      || input.leaseEpoch < 1
      || !Array.isArray(input.events)
      || input.events.length === 0
    ) return { ok: false, status: 'failed', error: 'invalid_submission_batch' };

    const result = await withNousEventClient(async (client) => {
      await client.query('BEGIN');
      try {
        await client.query(
          PROJECT_SUBMISSIONS_LOCK_SQL,
          [input.projectId],
        );
        const selected = await client.query(
          `SELECT project_id, plan_id, plan_version, run_id, generation,
                  lease_epoch,
                  lease_expires_at > clock_timestamp() AS lease_live
           FROM orchestration_submissions
           WHERE project_id = $1 AND plan_id = $2 AND status = 'active'
           FOR UPDATE`,
          [input.projectId, input.planId],
        );
        const current = selected.rows[0];
        if (
          !current
          || current.project_id !== input.projectId
          || current.plan_id !== input.planId
          || current.plan_version !== input.planVersion
          || current.run_id !== input.runId
          || Number(current.generation) !== input.generation
          || Number(current.lease_epoch) !== input.leaseEpoch
          || current.lease_live !== true
        ) throw new Error('submission_authority_changed');
        if (!Array.isArray(input.taskContexts) || input.taskContexts.length !== input.events.length) {
          throw new Error('task_context_changed');
        }
        const taskIds = input.taskContexts.map((task) => task.taskId);
        if (new Set(taskIds).size !== taskIds.length) throw new Error('task_context_changed');
        const eventTaskIds = input.events.map((event) => event.taskId);
        if (
          eventTaskIds.some((taskId) => typeof taskId !== 'string')
          || new Set(eventTaskIds).size !== eventTaskIds.length
          || eventTaskIds.some((taskId) => typeof taskId !== 'string' || !taskIds.includes(taskId))
        ) throw new Error('task_context_changed');
        const contexts = await client.query(
          `SELECT task_id, capsule_id, capsule_digest, capsule_generation, dependency_digest
             FROM orchestration_executions
            WHERE project_id = $1 AND plan_id = $2 AND run_id = $3
              AND generation = $4 AND task_id = ANY($5::text[])
            FOR UPDATE`,
          [input.projectId, input.planId, input.runId, input.generation, taskIds],
        );
        const stored = new Map(contexts.rows.map((row) => [String(row.task_id), row]));
        for (const context of input.taskContexts) {
          const row = stored.get(context.taskId);
          if (
            !row
            || row.capsule_id !== context.capsuleId
            || row.capsule_digest !== context.capsuleDigest
            || Number(row.capsule_generation) !== context.capsuleGeneration
            || row.dependency_digest !== context.dependencyDigest
          ) throw new Error('task_context_changed');
        }

        const eventIds: string[] = [];
        let deduped = false;
        for (const event of input.events) {
          const appended = await appendNousEvent(event, {
            databaseUrl: opts.databaseUrl,
            client,
          });
          if (!appended.ok) {
            const failure = new Error('event_append_failed') as Error & {
              status?: 'failed';
              taskId?: string;
            };
            failure.status = 'failed';
            failure.taskId = event.taskId ?? undefined;
            throw failure;
          }
          eventIds.push(appended.eventId);
          deduped ||= appended.status === 'deduped';
        }
        await client.query('COMMIT');
        return {
          ok: true as const,
          status: deduped ? 'deduped' as const : 'success' as const,
          eventIds,
        };
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        if (error instanceof Error && ['submission_authority_changed', 'task_context_changed'].includes(error.message)) {
          return {
            ok: false as const,
            status: 'failed' as const,
            error: error.message,
          };
        }
        const failure = error as Error & {
          status?: 'failed' | 'degraded';
          taskId?: string;
        };
        return {
          ok: false as const,
          status: failure.status ?? 'failed',
          error: failure.status ? failure.message : 'event_append_failed',
          ...(failure.taskId ? { failedTaskId: failure.taskId } : {}),
        };
      }
    }, opts.databaseUrl ?? '', opts.client);
    return result.ok
      ? result.value
      : { ok: false, status: 'failed', error: 'event_append_failed' };
  };
}

export function createResolveActiveSubmission(
  opts: { databaseUrl?: string; client?: QueryClient } = {},
): SubmitResultDependencies['resolveActiveSubmission'] {
  return async ({ projectId, planId, runId }) => {
    if (!ID_RE.test(projectId) || !ID_RE.test(planId)
      || typeof runId !== 'string' || !ID_RE.test(runId)) {
      throw new Error('invalid_submission_identity');
    }
    const result = await withNousEventClient(async (client) => {
      const selected = await client.query(
        `SELECT project_id, plan_id, plan_version, run_id, generation, status,
                lease_epoch,
                lease_expires_at > clock_timestamp() AS lease_live,
                schema_version, plan_digest, capability_requirements,
                isolation_mode, review_policy, stop_conditions, task_graph
         FROM orchestration_submissions
         WHERE project_id = $1 AND plan_id = $2 AND status = 'active'
         LIMIT 1`,
        [projectId, planId],
      );
      if (!selected.rows[0]) return null;
      const record = normalizeSubmissionRow(selected.rows[0]);
      const contexts = await client.query(
        `SELECT task_id, capsule_id, capsule_digest, capsule_generation, dependency_digest
           FROM orchestration_executions
          WHERE project_id = $1 AND plan_id = $2 AND run_id = $3 AND generation = $4`,
        [record.projectId, record.planId, record.runId, record.generation],
      );
      if (contexts.rows.length !== record.tasks.length) throw new Error('corrupt_task_context_identity');
      const tasks = contexts.rows.map((row) => ({
        taskId: String(row.task_id ?? ''),
        capsuleId: String(row.capsule_id ?? ''),
        capsuleDigest: String(row.capsule_digest ?? ''),
        capsuleGeneration: Number(row.capsule_generation),
        dependencyDigest: String(row.dependency_digest ?? ''),
      }));
      if (tasks.some((task) => !record.tasks.some((item) => item.taskId === task.taskId)
        || !ID_RE.test(task.capsuleId)
        || !/^[a-f0-9]{64}$/.test(task.capsuleDigest)
        || !Number.isSafeInteger(task.capsuleGeneration)
        || task.capsuleGeneration < 1
        || task.capsuleGeneration > POSTGRES_INTEGER_MAX
        || !/^[a-f0-9]{64}$/.test(task.dependencyDigest))) {
        throw new Error('corrupt_task_context_identity');
      }
      return {
        plan: record,
        runId: record.runId,
        generation: record.generation,
        leaseEpoch: record.leaseEpoch,
        tasks,
      };
    }, opts.databaseUrl ?? '', opts.client);
    if (!result.ok) throw new Error('submission_resolution_failed');
    return result.value;
  };
}
