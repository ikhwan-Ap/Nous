import { createHash } from 'node:crypto';
import {
  LIFECYCLE_CONTRACT_VERSION,
  validateOrchestrationPlan,
  type OrchestrationPlan,
} from '../lifecycle/contracts.js';
import {
  validateHostDispatchReceipt,
  type HostDispatchReceipt,
} from '../orchestration/host-dispatch-receipt.js';
import type { SubmitResultDependencies } from '../orchestration/submit-result.js';
import { emitTaskStartedEvents } from '../orchestration/task-started-emit.js';
import { appendNousEvent, withNousEventClient } from '../events/store.js';
import { deriveSubmissionMandatoryAttestations } from '../context/submission-mandatory-attestations.js';
import { ingestMandatoryContextAttestationsOnOpenTransaction } from '../context/mandatory-context-store.js';

const ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;
const POSTGRES_INTEGER_MAX = 2_147_483_647;
const PROJECT_SUBMISSIONS_LOCK_SQL =
  "SELECT pg_advisory_xact_lock(hashtext('nous:orchestration-submissions:v1'), hashtext($1))";

type QueryClient = {
  query(sql: string, params?: unknown[]): Promise<{ rows: any[] }>;
};

export type SubmissionTaskRef = {
  taskId: string;
  role: string;
  dependsOn: string[];
  capabilityRequirements: string[];
  outputSchemaVersion: string;
  promptDigest: string;
  promptByteCount: number;
};

export type StoredOrchestrationAuthority = {
  schemaVersion: string;
  projectId: string;
  planId: string;
  planVersion: string;
  planDigest: string;
  capabilityRequirements: string[];
  isolationMode: 'none' | 'worktree';
  reviewPolicy: OrchestrationPlan['reviewPolicy'];
  stopConditions: string[];
  tasks: SubmissionTaskRef[];
};

export type StoredOrchestrationSubmission = StoredOrchestrationAuthority & {
  runId: string;
  generation: number;
  leaseEpoch: number;
  status: 'active' | 'superseded' | 'terminal';
};

export type StoredExecutionIdentity = {
  executionId: string;
  parentExecutionId: string | null;
  state: 'dispatched';
  capsuleId: string;
  capsuleDigest: string;
  capsuleGeneration: number;
  dependencyDigest: string;
};

export type StoredAuthorityValidation =
  | { ok: true }
  | { ok: false; error: string };

// `orchestration_submissions` is migration-owned, unlike the code-owned
// `nous_events`. Its DDL lives in architecture/db/migrations/ alone
// (2026-08-15_orchestration_submissions.sql + 2026-08-16_coordinator_lease.sql).
// A duplicate SQL constant here had no runtime caller and could only drift out
// of sync with the migrations that actually build the table; the acceptance
// suite now reads the APPLIED schema back from PostgreSQL instead.

export function validateStoredExecutionIdentity(
  execution: unknown,
): StoredAuthorityValidation {
  const value = execution && typeof execution === 'object' && !Array.isArray(execution)
    ? execution as Record<string, unknown>
    : null;
  if (
    !value
    || Object.keys(value).some((key) => ![
      'executionId', 'parentExecutionId', 'state', 'capsuleId', 'capsuleDigest',
      'capsuleGeneration', 'dependencyDigest',
    ].includes(key))
    || typeof value.executionId !== 'string'
    || !ID_RE.test(value.executionId)
    || (value.parentExecutionId !== null && (
      typeof value.parentExecutionId !== 'string'
      || !ID_RE.test(value.parentExecutionId)
      || value.parentExecutionId === value.executionId
    ))
    || value.state !== 'dispatched'
    || typeof value.capsuleId !== 'string'
    || !ID_RE.test(value.capsuleId)
    || typeof value.capsuleDigest !== 'string'
    || !/^[a-f0-9]{64}$/.test(value.capsuleDigest)
    || !Number.isSafeInteger(value.capsuleGeneration)
    || Number(value.capsuleGeneration) < 1
    || Number(value.capsuleGeneration) > POSTGRES_INTEGER_MAX
    || typeof value.dependencyDigest !== 'string'
    || !/^[a-f0-9]{64}$/.test(value.dependencyDigest)
  ) return { ok: false, error: 'corrupt_orchestration_execution' };
  return { ok: true };
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, nested]) => `${JSON.stringify(key)}:${canonicalJson(nested)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function digestablePlan(record: Pick<
  StoredOrchestrationAuthority,
  | 'schemaVersion'
  | 'planId'
  | 'planVersion'
  | 'capabilityRequirements'
  | 'isolationMode'
  | 'reviewPolicy'
  | 'stopConditions'
  | 'tasks'
>): Record<string, unknown> {
  return {
    schemaVersion: record.schemaVersion,
    planId: record.planId,
    planVersion: record.planVersion,
    capabilityRequirements: record.capabilityRequirements,
    isolation: { owner: 'host', mode: record.isolationMode },
    reviewPolicy: record.reviewPolicy,
    stopConditions: record.stopConditions,
    tasks: record.tasks,
  };
}

// ponytail: `expectedRunId` is a CONSISTENCY seam, not an authority seam. It is
// supplied by the same caller and crosses the same trust boundary as `receipt`,
// so it proves only that the dispatch envelope and the host-produced receipt
// agree on one run — it does not make either side authoritative, and it does not
// close D3. Its value is that a run can no longer be read out of the receipt it
// is supposed to check. When a canonical run/admission record exists, it becomes
// the source of `expectedRunId`; this call site and its equality check stay as
// written. Ceiling: caller-asserted intent. Upgrade when that record lands.
export function toSubmissionRecord(
  projectId: string,
  plan: OrchestrationPlan,
  receipt: HostDispatchReceipt,
  expectedRunId: string,
): StoredOrchestrationSubmission {
  const planValidation = validateOrchestrationPlan(plan);
  if (!planValidation.ok) {
    throw new Error(planValidation.errors.map((item) => item.code).join(','));
  }
  if (!ID_RE.test(projectId)) throw new Error('invalid_project_id');
  const receiptValidation = validateHostDispatchReceipt(receipt, plan, expectedRunId);
  if (!receiptValidation.ok) {
    throw new Error(receiptValidation.errors.map((item) => item.code).join(','));
  }

  const record: StoredOrchestrationSubmission = {
    schemaVersion: plan.schemaVersion,
    projectId,
    planId: plan.planId,
    planVersion: plan.planVersion,
    // Stored only after validateHostDispatchReceipt proved receipt.runId === expectedRunId.
    runId: expectedRunId,
    generation: 0,
    leaseEpoch: 0,
    status: 'active',
    planDigest: '',
    capabilityRequirements: structuredClone(plan.capabilityRequirements),
    isolationMode: plan.isolation.mode,
    reviewPolicy: structuredClone(plan.reviewPolicy),
    stopConditions: structuredClone(plan.stopConditions),
    tasks: plan.tasks.map((task) => ({
      taskId: task.taskId,
      role: task.role,
      dependsOn: structuredClone(task.dependsOn),
      capabilityRequirements: structuredClone(task.capabilityRequirements),
      outputSchemaVersion: task.outputSchemaVersion,
      promptDigest: sha256(task.prompt),
      promptByteCount: Buffer.byteLength(task.prompt, 'utf8'),
    })),
  };
  record.planDigest = sha256(canonicalJson(digestablePlan(record)));
  return record;
}

export function validateStoredOrchestrationAuthority(
  authority: unknown,
): StoredAuthorityValidation {
  const value = authority && typeof authority === 'object' && !Array.isArray(authority)
    ? authority as Record<string, unknown>
    : null;
  if (!value) return { ok: false, error: 'corrupt_orchestration_submission' };
  if (value.schemaVersion !== LIFECYCLE_CONTRACT_VERSION) return { ok: false, error: 'corrupt_orchestration_submission' };
  for (const field of ['projectId', 'planId', 'planVersion'] as const) {
    if (typeof value[field] !== 'string' || !ID_RE.test(value[field])) {
      return { ok: false, error: 'corrupt_orchestration_submission' };
    }
  }
  if (typeof value.planDigest !== 'string' || !/^[a-f0-9]{64}$/.test(value.planDigest)) {
    return { ok: false, error: 'corrupt_orchestration_submission' };
  }
  if (!Array.isArray(value.capabilityRequirements)
    || value.capabilityRequirements.some((item) => typeof item !== 'string' || !item.trim())) {
    return { ok: false, error: 'corrupt_orchestration_submission' };
  }
  if (!['none', 'worktree'].includes(String(value.isolationMode))) {
    return { ok: false, error: 'corrupt_orchestration_submission' };
  }
  const policy = value.reviewPolicy as Record<string, unknown> | null;
  if (!policy || typeof policy !== 'object'
    || typeof policy.requireReview !== 'boolean'
    || !['heuristic', 'llm', 'hybrid'].includes(String(policy.judgeMode))) {
    return { ok: false, error: 'corrupt_orchestration_submission' };
  }
  if (!Array.isArray(value.stopConditions) || value.stopConditions.length === 0
    || value.stopConditions.some((item) => typeof item !== 'string' || !item.trim())) {
    return { ok: false, error: 'corrupt_orchestration_submission' };
  }
  if (!Array.isArray(value.tasks) || value.tasks.length === 0 || value.tasks.length > 100) {
    return { ok: false, error: 'corrupt_orchestration_submission' };
  }
  const planCapabilities = new Set(value.capabilityRequirements as string[]);
  const ids = new Set<string>();
  const graph = new Map<string, string[]>();
  for (const task of value.tasks) {
    const item = task && typeof task === 'object' && !Array.isArray(task)
      ? task as Record<string, unknown>
      : null;
    if (!item || Object.prototype.hasOwnProperty.call(item, 'prompt')) {
      return { ok: false, error: 'legacy_raw_prompt_row' };
    }
    if (!['taskId', 'role', 'dependsOn', 'capabilityRequirements', 'outputSchemaVersion', 'promptDigest', 'promptByteCount']
      .every((key) => Object.prototype.hasOwnProperty.call(item, key))
      || Object.keys(item).some((key) => !['taskId', 'role', 'dependsOn', 'capabilityRequirements', 'outputSchemaVersion', 'promptDigest', 'promptByteCount'].includes(key))) {
      return { ok: false, error: 'legacy_raw_prompt_row' };
    }
    if (typeof item.taskId !== 'string' || !ID_RE.test(item.taskId) || ids.has(item.taskId)
      || typeof item.role !== 'string' || !item.role.trim()
      || typeof item.outputSchemaVersion !== 'string' || !item.outputSchemaVersion.trim()
      || typeof item.promptDigest !== 'string' || !/^[a-f0-9]{64}$/.test(item.promptDigest)
      || !Number.isSafeInteger(item.promptByteCount) || Number(item.promptByteCount) < 1
      || !Array.isArray(item.dependsOn) || item.dependsOn.some((dep) => typeof dep !== 'string' || !ID_RE.test(dep))
      || !Array.isArray(item.capabilityRequirements)
      || item.capabilityRequirements.some((capability) => typeof capability !== 'string' || !capability.trim())) {
      return { ok: false, error: 'corrupt_orchestration_submission' };
    }
    const taskCapabilities = item.capabilityRequirements as string[];
    if (taskCapabilities.some((capability) => !planCapabilities.has(capability))) {
      return { ok: false, error: 'corrupt_orchestration_submission' };
    }
    ids.add(item.taskId);
    graph.set(item.taskId, item.dependsOn as string[]);
  }
  for (const dependencies of graph.values()) {
    if (dependencies.some((dependency) => !ids.has(dependency))) {
      return { ok: false, error: 'corrupt_orchestration_submission' };
    }
  }
  const active = new Set<string>();
  const done = new Set<string>();
  const visit = (id: string): boolean => {
    if (active.has(id)) return true;
    if (done.has(id)) return false;
    active.add(id);
    for (const dependency of graph.get(id) ?? []) if (visit(dependency)) return true;
    active.delete(id);
    done.add(id);
    return false;
  };
  if ([...ids].some(visit)) return { ok: false, error: 'corrupt_orchestration_submission' };
  const digest = sha256(canonicalJson(digestablePlan(value as StoredOrchestrationAuthority)));
  return digest === value.planDigest
    ? { ok: true }
    : { ok: false, error: 'corrupt_orchestration_submission' };
}

function normalizeRow(row: Record<string, unknown>): StoredOrchestrationSubmission {
  const record: StoredOrchestrationSubmission = {
    schemaVersion: String(row.schema_version ?? ''),
    projectId: String(row.project_id ?? ''),
    planId: String(row.plan_id ?? ''),
    planVersion: String(row.plan_version ?? ''),
    runId: String(row.run_id ?? ''),
    generation: Number(row.generation),
    leaseEpoch: Number(row.lease_epoch),
    status: String(row.status ?? '') as StoredOrchestrationSubmission['status'],
    planDigest: String(row.plan_digest ?? ''),
    capabilityRequirements: row.capability_requirements as string[],
    isolationMode: String(row.isolation_mode ?? '') as StoredOrchestrationSubmission['isolationMode'],
    reviewPolicy: row.review_policy as OrchestrationPlan['reviewPolicy'],
    stopConditions: row.stop_conditions as string[],
    tasks: row.task_graph as SubmissionTaskRef[],
  };
  const validation = validateStoredOrchestrationAuthority(record);
  if (
    !validation.ok
    || !ID_RE.test(record.runId)
    || !Number.isSafeInteger(record.generation)
    || record.generation < 0
    || !Number.isSafeInteger(record.leaseEpoch)
    || record.leaseEpoch < 1
    || row.lease_live !== true
    || record.status !== 'active'
  ) throw new Error(validation.ok ? 'corrupt_orchestration_submission' : validation.error);
  return record;
}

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

type CoordinatorLeaseIdentity = {
  projectId: string;
  planId: string;
  runId: string;
  generation: number;
};

type CoordinatorLeaseGrant = {
  holderId: string;
  leaseEpoch: number;
  expiresAt: string;
};

export type CoordinatorLeaseResult =
  | {
      ok: true;
      status: 'acquired' | 'renewed' | 'released' | 'deduped';
      lease: CoordinatorLeaseGrant;
    }
  | { ok: false; error: string };

const MAX_LEASE_TTL_MS = 3_600_000;

function validLeaseInput(
  input: CoordinatorLeaseIdentity & {
    holderId: string;
    leaseEpoch?: number;
    ttlMs?: number;
  },
): boolean {
  // typeof precedes ID_RE because RegExp.test stringifies: a missing runId would
  // otherwise be coerced to "undefined", which this character class accepts.
  return typeof input.projectId === 'string'
    && ID_RE.test(input.projectId)
    && typeof input.planId === 'string'
    && ID_RE.test(input.planId)
    && typeof input.runId === 'string'
    && ID_RE.test(input.runId)
    && typeof input.holderId === 'string'
    && ID_RE.test(input.holderId)
    && Number.isSafeInteger(input.generation)
    && input.generation >= 0
    && (input.leaseEpoch === undefined
      || (Number.isSafeInteger(input.leaseEpoch) && input.leaseEpoch >= 0))
    && (input.ttlMs === undefined
      || (Number.isSafeInteger(input.ttlMs)
        && input.ttlMs > 0
        && input.ttlMs <= MAX_LEASE_TTL_MS));
}

function normalizeLease(row: Record<string, unknown>): CoordinatorLeaseGrant | null {
  const leaseEpoch = Number(row.lease_epoch);
  const expiresAt = row.lease_expires_at instanceof Date
    ? row.lease_expires_at.toISOString()
    : String(row.lease_expires_at ?? '');
  if (
    !ID_RE.test(String(row.lease_holder_id ?? ''))
    || !Number.isSafeInteger(leaseEpoch)
    || leaseEpoch < 1
    || !Number.isFinite(Date.parse(expiresAt))
  ) return null;
  return {
    holderId: String(row.lease_holder_id),
    leaseEpoch,
    expiresAt,
  };
}

function executionRows(
  record: StoredOrchestrationSubmission,
  receipt: HostDispatchReceipt,
): Array<StoredExecutionIdentity & { taskId: string }> | null {
  const rows = receipt.tasks.map((task) => ({
    taskId: task.taskId,
    executionId: task.executionId,
    parentExecutionId: task.parentExecutionId ?? null,
    state: 'dispatched' as const,
    capsuleId: task.capsuleId!,
    capsuleDigest: task.capsuleDigest!,
    capsuleGeneration: task.capsuleGeneration!,
    dependencyDigest: task.dependencyDigest!,
  }));
  const byExecutionId = new Map(rows.map((row) => [row.executionId, row]));
  if (
    byExecutionId.size !== rows.length
    || rows.some((row) => !record.tasks.some((task) => task.taskId === row.taskId)
      || !validateStoredExecutionIdentity({
        executionId: row.executionId,
        parentExecutionId: row.parentExecutionId,
        state: row.state,
        capsuleId: row.capsuleId,
        capsuleDigest: row.capsuleDigest,
        capsuleGeneration: row.capsuleGeneration,
        dependencyDigest: row.dependencyDigest,
      }).ok)
  ) return null;
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const ordered: typeof rows = [];
  const visit = (row: typeof rows[number]): boolean => {
    if (visiting.has(row.executionId)) return false;
    if (visited.has(row.executionId)) return true;
    visiting.add(row.executionId);
    if (row.parentExecutionId) {
      const parent = byExecutionId.get(row.parentExecutionId);
      if (!parent || !visit(parent)) return false;
    }
    visiting.delete(row.executionId);
    visited.add(row.executionId);
    ordered.push(row);
    return true;
  };
  return rows.every(visit) ? ordered : null;
}

function sameExecutionRows(
  stored: Array<Record<string, unknown>>,
  expected: Array<StoredExecutionIdentity & { taskId: string }>,
): boolean {
  const normalize = (row: Record<string, unknown>) => JSON.stringify([
    row.task_id ?? row.taskId,
    row.execution_id ?? row.executionId,
    row.parent_execution_id ?? row.parentExecutionId,
    row.state,
    row.capsule_id ?? row.capsuleId,
    row.capsule_digest ?? row.capsuleDigest,
    row.capsule_generation ?? row.capsuleGeneration,
    row.dependency_digest ?? row.dependencyDigest,
  ]);
  return stored.length === expected.length
    && stored.map(normalize).sort().join('\n') === expected.map((row) => normalize({
      taskId: row.taskId,
      executionId: row.executionId,
      parentExecutionId: row.parentExecutionId,
      state: row.state,
      capsuleId: row.capsuleId,
      capsuleDigest: row.capsuleDigest,
      capsuleGeneration: row.capsuleGeneration,
      dependencyDigest: row.dependencyDigest,
    })).sort().join('\n');
}

async function withCoordinatorLease(
  identity: CoordinatorLeaseIdentity,
  opts: { databaseUrl?: string; client?: QueryClient },
  action: (client: QueryClient, current: Record<string, unknown>) => Promise<CoordinatorLeaseResult>,
): Promise<CoordinatorLeaseResult> {
  const result = await withNousEventClient(async (client) => {
    await client.query('BEGIN');
    try {
      await client.query(
        PROJECT_SUBMISSIONS_LOCK_SQL,
        [identity.projectId],
      );
      const selected = await client.query(
        `SELECT project_id, plan_id, run_id, generation, status,
                lease_holder_id, lease_epoch, lease_expires_at,
                lease_expires_at > clock_timestamp() AS lease_live
         FROM orchestration_submissions
         WHERE project_id = $1 AND plan_id = $2 AND status = 'active'
         FOR UPDATE`,
        [identity.projectId, identity.planId],
      );
      const current = selected.rows[0];
      if (
        !current
        || current.project_id !== identity.projectId
        || current.plan_id !== identity.planId
        || current.run_id !== identity.runId
        || Number(current.generation) !== identity.generation
      ) throw new Error('lease_not_found');
      const value = await action(client, current);
      await client.query('COMMIT');
      return value;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    }
  }, opts.databaseUrl ?? '', opts.client);
  return result.ok
    ? result.value
    : {
        ok: false,
        error: ['no_database_url', 'lease_not_found'].includes(result.error)
          ? result.error
          : 'lease_operation_failed',
      };
}

export async function acquireCoordinatorLease(
  input: CoordinatorLeaseIdentity & { holderId: string; ttlMs: number },
  opts: { databaseUrl?: string; client?: QueryClient } = {},
): Promise<CoordinatorLeaseResult> {
  if (!validLeaseInput(input)) return { ok: false, error: 'invalid_lease_identity' };
  return withCoordinatorLease(input, opts, async (client, current) => {
    const currentLease = normalizeLease(current);
    if (current.lease_live === true) {
      if (currentLease?.holderId === input.holderId) {
        return { ok: true, status: 'deduped', lease: currentLease };
      }
      return { ok: false, error: 'lease_held' };
    }
    const updated = await client.query(
      `UPDATE orchestration_submissions
       SET lease_holder_id = $1,
           lease_epoch = lease_epoch + 1,
           lease_expires_at = clock_timestamp() + ($2::integer * interval '1 millisecond'),
           updated_at = clock_timestamp()
       WHERE project_id = $3 AND plan_id = $4 AND run_id = $5
         AND generation = $6 AND status = 'active'
         AND (lease_holder_id IS NULL OR lease_expires_at <= clock_timestamp())
       RETURNING lease_holder_id, lease_epoch, lease_expires_at`,
      [input.holderId, input.ttlMs, input.projectId, input.planId, input.runId, input.generation],
    );
    const lease = updated.rows[0] && normalizeLease(updated.rows[0]);
    return lease
      ? { ok: true, status: 'acquired', lease }
      : { ok: false, error: 'lease_held' };
  });
}

export async function renewCoordinatorLease(
  input: CoordinatorLeaseIdentity & {
    holderId: string;
    leaseEpoch: number;
    ttlMs: number;
  },
  opts: { databaseUrl?: string; client?: QueryClient } = {},
): Promise<CoordinatorLeaseResult> {
  if (!validLeaseInput(input)) return { ok: false, error: 'invalid_lease_identity' };
  return withCoordinatorLease(input, opts, async (client, current) => {
    if (
      current.lease_live !== true
      || current.lease_holder_id !== input.holderId
      || Number(current.lease_epoch) !== input.leaseEpoch
    ) return { ok: false, error: 'lease_stale' };
    const updated = await client.query(
      `UPDATE orchestration_submissions
       SET lease_expires_at = clock_timestamp() + ($1::integer * interval '1 millisecond'),
           updated_at = clock_timestamp()
       WHERE project_id = $2 AND plan_id = $3 AND run_id = $4
         AND generation = $5 AND status = 'active'
         AND lease_holder_id = $6 AND lease_epoch = $7
         AND lease_expires_at > clock_timestamp()
       RETURNING lease_holder_id, lease_epoch, lease_expires_at`,
      [input.ttlMs, input.projectId, input.planId, input.runId, input.generation, input.holderId, input.leaseEpoch],
    );
    const lease = updated.rows[0] && normalizeLease(updated.rows[0]);
    return lease
      ? { ok: true, status: 'renewed', lease }
      : { ok: false, error: 'lease_stale' };
  });
}

export async function releaseCoordinatorLease(
  input: CoordinatorLeaseIdentity & { holderId: string; leaseEpoch: number },
  opts: { databaseUrl?: string; client?: QueryClient } = {},
): Promise<CoordinatorLeaseResult> {
  if (!validLeaseInput(input)) return { ok: false, error: 'invalid_lease_identity' };
  return withCoordinatorLease(input, opts, async (client, current) => {
    if (
      current.lease_live !== true
      || current.lease_holder_id !== input.holderId
      || Number(current.lease_epoch) !== input.leaseEpoch
    ) return { ok: false, error: 'lease_stale' };
    const previous = normalizeLease(current);
    if (!previous) return { ok: false, error: 'lease_stale' };
    const updated = await client.query(
      `UPDATE orchestration_submissions
       SET lease_holder_id = NULL, lease_expires_at = NULL,
           updated_at = clock_timestamp()
       WHERE project_id = $1 AND plan_id = $2 AND run_id = $3
         AND generation = $4 AND status = 'active'
         AND lease_holder_id = $5 AND lease_epoch = $6
         AND lease_expires_at > clock_timestamp()
       RETURNING lease_epoch`,
      [input.projectId, input.planId, input.runId, input.generation, input.holderId, input.leaseEpoch],
    );
    return updated.rows[0]
      ? { ok: true, status: 'released', lease: previous }
      : { ok: false, error: 'lease_stale' };
  });
}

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
      // One bounded statement instead of up to 100 sequential round trips while
      // the project advisory lock is held. `executions` is already parent-before
      // -child ordered, which the self-FK needs; unnest preserves array order.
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
      // No dispatch may commit without its task-scoped floor; failure rolls
      // back the submission, executions and all floor events on this transaction.
      await projectSubmissionFloor(
        { ...record, generation, leaseEpoch: lease.leaseEpoch }, inserted.rows[0]?.created_at, client,
      );

      // Announce the dispatch on the SAME open transaction as the executions
      // insert. Until this, `orchestration_executions` held the only record
      // that a task had gone live, so `lifecycle:task:updated` was only ever
      // written with a terminal status by `submitOrchestrationResult` — five
      // consumers read `started` off the projection and nothing produced it.
      // Appended after COMMIT, a crash between the two would leave dispatched
      // work no consumer ever sees as running, so an append failure aborts the
      // registration rather than being swallowed.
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
    // ponytail: runId is validated as caller identity only. The stored active row
    // stays the sole authority, so binding the supplied runId to the returned one
    // remains submit-result's `run_not_current` check, not a WHERE clause here.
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
      const record = normalizeRow(selected.rows[0]);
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
