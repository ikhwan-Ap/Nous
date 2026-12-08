/**
 * Pure authority validation, canonical plan digesting, execution-row
 * normalization, and submission record construction.
 *
 * Extracted from architecture/src/lib/persistence/orchestration-submissions.ts (US-12a).
 */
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

export const ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;
export const POSTGRES_INTEGER_MAX = 2_147_483_647;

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

// ponytail: `expectedRunId` is a CONSISTENCY seam, not an authority seam.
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

export function normalizeSubmissionRow(row: Record<string, unknown>): StoredOrchestrationSubmission {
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

export function executionRows(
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

export function sameExecutionRows(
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
