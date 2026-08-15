import {
  LIFECYCLE_CONTRACT_VERSION,
  validateOrchestrationPlan,
  type ContractError,
  type ContractResult,
  type OrchestrationPlan,
} from '../lifecycle/contracts.js';

const ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;

export type HostDispatchReceipt = {
  schemaVersion: string;
  planId: string;
  planVersion: string;
  runId: string;
  tasks: Array<{
    taskId: string;
    hostAgentId: string;
  }>;
};

export function validateHostDispatchReceipt(
  receipt: HostDispatchReceipt,
  plan: OrchestrationPlan,
  runId: string,
): ContractResult {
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
    if (receipt.schemaVersion !== LIFECYCLE_CONTRACT_VERSION) {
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
