import { type OrchestrationPlan, type LifecycleEventEnvelope } from '../../lifecycle/contracts.js';
import {
  type HostDispatchReceipt,
} from '../host-dispatch-receipt.js';
import {
  registerActiveSubmission as registerSubmission,
} from '../../persistence/orchestration-submissions.js';

// SQL fixture for the floor tables shared by registration tests. The production
// registration function still derives, validates and writes every attestation.
export async function registerActiveSubmission(
  input: Parameters<typeof registerSubmission>[0],
  opts: Parameters<typeof registerSubmission>[1] = {},
) {
  if (!opts?.client) return registerSubmission(input, opts);
  const inner = opts.client;
  let sequence = 0;
  return registerSubmission(input, { ...opts, client: {
    async query(sql: string, params: unknown[] = []) {
      if (sql.includes('mandatory_context_project_locks')) {
        return { rows: sql.startsWith('SELECT') ? [{ project_id: params[0] }] : [] };
      }
      if (sql.includes('task_mandatory_context_')) {
        return { rows: sql.includes('RETURNING event_sequence') ? [{ event_sequence: String(++sequence) }] : [] };
      }
      const result = await inner.query(sql, params);
      if (sql.includes('FROM orchestration_submissions') || sql.includes('INSERT INTO orchestration_submissions')) {
        return { ...result, rows: result.rows.map((row) => ({
          ...row, created_at: row.created_at ?? '2026-08-16T12:00:00.000Z',
        })) };
      }
      return result;
    },
  } });
}

export function plan(prompt = 'Implement the bounded task.'): OrchestrationPlan {
  return {
    schemaVersion: '1',
    planId: 'plan-1',
    planVersion: 'v1',
    capabilityRequirements: ['read', 'test'],
    tasks: [{
      taskId: 'task-1',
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

export function receipt(runId = 'run-1'): HostDispatchReceipt {
  return {
    schemaVersion: '2',
    planId: 'plan-1',
    planVersion: 'v1',
    runId,
    tasks: [{
      taskId: 'task-1', hostAgentId: 'agent-1', executionId: 'execution-1',
      capsuleId: 'capsule-task-1', capsuleDigest: 'a'.repeat(64),
      capsuleGeneration: 1, dependencyDigest: 'b'.repeat(64),
    }],
  };
}

export function taskContext(taskId: string) {
  return {
    taskId,
    capsuleId: taskId === 'task-1' ? 'capsule-task-1' : `capsule-${taskId}`,
    capsuleDigest: 'a'.repeat(64),
    capsuleGeneration: 1,
    dependencyDigest: 'b'.repeat(64),
  };
}

export function lifecycleEvent(
  taskId: string,
  generation = 1,
): LifecycleEventEnvelope {
  return {
    schemaVersion: '1',
    idempotencyKey: `submit-result:${taskId}`,
    projectId: 'nous',
    sessionId: 'session-1',
    taskId,
    runId: 'run-1',
    hostEventId: `submit-result:${taskId}`,
    eventClass: 'ACTION_EVENT',
    source: 'nous-mcp',
    type: 'lifecycle:task:updated',
    subject: { type: 'lifecycle_task', id: taskId },
    generation,
    trustLevel: 'high',
    causationId: null,
    correlationId: 'run-1',
    occurredAt: '2026-08-15T08:00:00.000Z',
    receivedAt: '2026-08-15T08:00:00.000Z',
    payload: { planId: 'plan-1', planVersion: 'v1', status: 'completed' },
  };
}

export function leaseIdentity() {
  return {
    projectId: 'nous',
    planId: 'plan-1',
    runId: 'run-1',
    generation: 1,
  };
}