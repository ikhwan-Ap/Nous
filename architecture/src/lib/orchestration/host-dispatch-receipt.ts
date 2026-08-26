import {
  validateOrchestrationPlan,
  type ContractError,
  type ContractResult,
  type OrchestrationPlan,
} from '../lifecycle/contracts.js';

const ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;
const POSTGRES_INTEGER_MAX = 2_147_483_647;

export const HOST_DISPATCH_RECEIPT_CONTRACT_VERSION = '2' as const;

export type HostDispatchReceipt = {
  schemaVersion: typeof HOST_DISPATCH_RECEIPT_CONTRACT_VERSION;
  planId: string;
  planVersion: string;
  runId: string;
  tasks: Array<{
    taskId: string;
    hostAgentId: string;
    executionId: string;
    parentExecutionId?: string;
    // Opaque host attestations. Nous validates bounds, persists them, and later
    // requires exact equality; it does not derive or independently recompute them.
    capsuleId: string;
    capsuleDigest: string;
    capsuleGeneration: number;
    dependencyDigest: string;
  }>;
};

function executionIdError(
  task: HostDispatchReceipt['tasks'][number],
  runId: string,
): 'LCE_DISPATCH_EXECUTION_INVALID' | 'LCE_DISPATCH_PARENT_INVALID' | null {
  if (
    typeof task.executionId !== 'string'
    || !ID_RE.test(task.executionId)
    || task.executionId === task.taskId
    || task.executionId === runId
    || task.executionId === task.hostAgentId
  ) return 'LCE_DISPATCH_EXECUTION_INVALID';
  if (
    task.parentExecutionId !== undefined
    && (
      typeof task.parentExecutionId !== 'string'
      || !ID_RE.test(task.parentExecutionId)
      || task.parentExecutionId === task.executionId
    )
  ) return 'LCE_DISPATCH_PARENT_INVALID';
  return null;
}

export function validateHostDispatchReceipt(
  input: unknown,
  plan: OrchestrationPlan,
  runId: string,
): ContractResult {
  const receipt = input as HostDispatchReceipt;
  const invalid = (): ContractResult => ({
    ok: false,
    errors: [{
      code: 'LCE_DISPATCH_RECEIPT_INVALID',
      message: 'host dispatch receipt must be an object',
    }],
  });
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) {
    return invalid();
  }

  try {
    const errors: ContractError[] = [];
    const planValidation = validateOrchestrationPlan(plan);
    if (!planValidation.ok) errors.push(...planValidation.errors);
    if (receipt.schemaVersion !== HOST_DISPATCH_RECEIPT_CONTRACT_VERSION) {
      errors.push({
        code: 'LCE_SCHEMA_VERSION_UNKNOWN',
        field: 'schemaVersion',
        message: 'unsupported dispatch receipt schema version',
      });
    }
    if (receipt.planId !== plan.planId) {
      errors.push({
        code: 'LCE_DISPATCH_PLAN_MISMATCH',
        field: 'planId',
        message: 'dispatch receipt belongs to a different plan',
      });
    }
    if (receipt.planVersion !== plan.planVersion) {
      errors.push({
        code: 'LCE_DISPATCH_PLAN_VERSION_MISMATCH',
        field: 'planVersion',
        message: 'dispatch receipt belongs to a different plan version',
      });
    }
    if (
      typeof runId !== 'string'
      || typeof receipt.runId !== 'string'
      || !ID_RE.test(runId)
      || receipt.runId !== runId
    ) {
      errors.push({
        code: 'LCE_DISPATCH_RUN_MISMATCH',
        field: 'runId',
        message: 'dispatch receipt belongs to a different run',
      });
    }
    if (!Array.isArray(receipt.tasks)) {
      errors.push({
        code: 'LCE_DISPATCH_TASKS_INVALID',
        field: 'tasks',
        message: 'dispatch receipt tasks must be an array',
      });
      return { ok: false, errors };
    }

    const expected = new Set(plan.tasks.map((task) => task.taskId));
    const taskIds = new Set<string>();
    const agentIds = new Set<string>();
    const executionIds = new Set<string>();
    for (const task of receipt.tasks) {
      if (!task || typeof task !== 'object' || Array.isArray(task)) {
        errors.push({
          code: 'LCE_DISPATCH_TASK_INVALID',
          field: 'tasks',
          message: 'dispatch receipt task must be an object',
        });
        continue;
      }
      if (!ID_RE.test(task.taskId) || !expected.has(task.taskId)) {
        errors.push({
          code: 'LCE_DISPATCH_TASK_UNKNOWN',
          field: 'taskId',
          message: 'dispatch receipt task is not in the plan',
        });
      }
      if (taskIds.has(task.taskId)) {
        errors.push({
          code: 'LCE_DISPATCH_TASK_DUPLICATE',
          field: task.taskId,
          message: 'dispatch receipt contains a duplicate task',
        });
      }
      taskIds.add(task.taskId);
      if (
        typeof task.hostAgentId !== 'string'
        || !ID_RE.test(task.hostAgentId)
      ) {
        errors.push({
          code: 'LCE_DISPATCH_AGENT_INVALID',
          field: task.taskId,
          message: 'dispatch receipt host agent id is invalid',
        });
      } else if (agentIds.has(task.hostAgentId)) {
        errors.push({
          code: 'LCE_DISPATCH_AGENT_DUPLICATE',
          field: task.taskId,
          message: 'host agent id must be unique per dispatched task',
        });
      } else {
        agentIds.add(task.hostAgentId);
      }
      if (
        typeof task.capsuleId !== 'string'
        || !ID_RE.test(task.capsuleId)
        || typeof task.capsuleDigest !== 'string'
        || !/^[a-f0-9]{64}$/.test(task.capsuleDigest)
        || !Number.isSafeInteger(task.capsuleGeneration)
        || Number(task.capsuleGeneration) < 1
        || Number(task.capsuleGeneration) > POSTGRES_INTEGER_MAX
        || typeof task.dependencyDigest !== 'string'
        || !/^[a-f0-9]{64}$/.test(task.dependencyDigest)
      ) {
        errors.push({
          code: 'LCE_DISPATCH_CAPSULE_INVALID',
          field: task.taskId,
          message: 'dispatch receipt task capsule identity is invalid',
        });
      }
      const executionError = executionIdError(task, runId);
      if (executionError) {
        errors.push({
          code: executionError,
          field: task.taskId,
          message: executionError === 'LCE_DISPATCH_EXECUTION_INVALID'
            ? 'dispatch receipt execution id must be canonical and distinct from native ids'
            : 'dispatch receipt parent execution id must be an explicit distinct host fact',
        });
      } else if (executionIds.has(task.executionId)) {
        errors.push({
          code: 'LCE_DISPATCH_EXECUTION_DUPLICATE',
          field: task.taskId,
          message: 'execution id must be unique per dispatched task',
        });
      } else {
        executionIds.add(task.executionId);
      }
      if (typeof task.executionId === 'string' && agentIds.has(task.executionId)) {
        errors.push({
          code: 'LCE_DISPATCH_EXECUTION_NATIVE_ALIAS',
          field: task.taskId,
          message: 'execution id must not alias a host agent id',
        });
      }
      if (typeof task.hostAgentId === 'string' && executionIds.has(task.hostAgentId)) {
        errors.push({
          code: 'LCE_DISPATCH_EXECUTION_NATIVE_ALIAS',
          field: task.taskId,
          message: 'host agent id must not alias an execution id',
        });
      }
    }
    for (const taskId of expected) {
      if (!taskIds.has(taskId)) {
        errors.push({
          code: 'LCE_DISPATCH_TASK_MISSING',
          field: taskId,
          message: 'dispatch receipt is missing a planned task',
        });
      }
    }
    return errors.length ? { ok: false, errors } : { ok: true };
  } catch {
    return invalid();
  }
}
