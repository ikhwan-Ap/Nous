/**
 * Shared helpers for orchestration submission acceptance suites.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { LifecycleEventEnvelope, OrchestrationPlan } from '../../lifecycle/contracts.js';
import type { HostDispatchReceipt } from '../host-dispatch-receipt.js';
import pg from 'pg';
import { validateAcceptanceDatabaseUrl } from '../../../../../scripts/acceptance/guard.js';

/** Generic explicit fixture identity — never a real project/provider/domain. */
export function ids(label: string) {
  const suffix = randomUUID().slice(0, 8);
  return {
    projectId: `acc-${label}-project-${suffix}`,
    planId: `acc-${label}-plan-${suffix}`,
    runId: `acc-${label}-run-${suffix}`,
    taskId: `acc-${label}-task-${suffix}`,
    holderA: `acc-${label}-coordinator-a-${suffix}`,
    holderB: `acc-${label}-coordinator-b-${suffix}`,
  };
}

export function plan(planId: string, taskId: string, prompt: string): OrchestrationPlan {
  return {
    schemaVersion: '1',
    planId,
    planVersion: 'v1',
    capabilityRequirements: ['read', 'test'],
    tasks: [{
      taskId,
      role: 'implementer',
      prompt,
      dependsOn: [],
      capabilityRequirements: ['read', 'test'],
      outputSchemaVersion: 'result-v1',
    }],
    isolation: { owner: 'host', mode: 'worktree' },
    reviewPolicy: { requireReview: true, judgeMode: 'heuristic' },
    stopConditions: ['blocked'],
  };
}

export function receipt(planId: string, runId: string, taskId: string): HostDispatchReceipt {
  return {
    schemaVersion: '2',
    planId,
    planVersion: 'v1',
    runId,
    tasks: [{
      taskId,
      hostAgentId: `acc-agent-${taskId}`,
      executionId: `acc-execution-${taskId}`,
      ...capsule(taskId),
    }],
  };
}

/**
 * Host-supplied task-context identity. Bounded identifiers and digests only —
 * the capsule body, its prompt, and everything the host used to build it stay
 * host-owned and never reach this fixture, let alone PostgreSQL.
 */
export function capsule(taskId: string, digest = 'a', dependency = 'b') {
  return {
    capsuleId: `acc-capsule-${taskId}`,
    capsuleDigest: digest.repeat(64),
    capsuleGeneration: 1,
    dependencyDigest: dependency.repeat(64),
  };
}

/** The same identity, in the shape the durable appender fences against. */
export function contextFor(taskId: string, digest = 'a', dependency = 'b') {
  return { taskId, ...capsule(taskId, digest, dependency) };
}

export function envelope(
  projectId: string,
  planId: string,
  runId: string,
  taskId: string,
  generation: number,
  payload: Record<string, unknown> = { planId, planVersion: 'v1', status: 'completed' },
): LifecycleEventEnvelope {
  const key = `acc-append-${taskId}`;
  return {
    schemaVersion: '1',
    idempotencyKey: key,
    projectId,
    sessionId: `acc-session-${runId}`,
    taskId,
    runId,
    hostEventId: key,
    eventClass: 'ACTION_EVENT',
    source: 'nous-mcp',
    type: 'lifecycle:task:updated',
    subject: { type: 'lifecycle_task', id: taskId },
    generation,
    trustLevel: 'high',
    causationId: null,
    correlationId: runId,
    occurredAt: '2026-08-21T08:00:00.000Z',
    receivedAt: '2026-08-21T08:00:00.000Z',
    payload,
  };
}

export async function observerFor(databaseUrl: string | undefined, projectIds: string[]): Promise<{
  client: pg.Client;
  close: () => Promise<void>;
}> {
  const target = validateAcceptanceDatabaseUrl({ acceptanceUrl: databaseUrl });
  assert.equal(target.ok, true, 'refuse anything except the disposable acceptance target');
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  return {
    client,
    // Cleanup failures are surfaced, never swallowed: a silent failure here
    // leaves rows that could make a later run pass for the wrong reason. The
    // connection is always closed, then any errors are rethrown together.
    close: async () => {
      const errors: unknown[] = [];
      for (const sql of [
        'DELETE FROM task_mandatory_context_heads WHERE project_id = ANY($1::text[])',
        'DELETE FROM task_mandatory_context_events WHERE project_id = ANY($1::text[])',
        'DELETE FROM mandatory_context_heads WHERE project_id = ANY($1::text[])',
        'DELETE FROM mandatory_context_events WHERE project_id = ANY($1::text[])',
        'DELETE FROM mandatory_context_project_locks WHERE project_id = ANY($1::text[])',
        'DELETE FROM nous_events WHERE project_id = ANY($1::text[])',
        'DELETE FROM orchestration_executions WHERE project_id = ANY($1::text[])',
        'DELETE FROM orchestration_submissions WHERE project_id = ANY($1::text[])',
      ]) {
        await client.query(sql, [projectIds]).catch((err) => errors.push(err));
      }
      await client.end().catch((err) => errors.push(err));
      if (errors.length > 0) {
        throw new AggregateError(errors, 'acceptance cleanup failed; rows may be left behind');
      }
    },
  };
}
