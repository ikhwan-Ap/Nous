import {
  LIFECYCLE_CONTRACT_VERSION,
  validateOrchestrationPlan,
  type ContractError,
  type OrchestrationPlan,
  type OrchestrationTask,
} from '../lifecycle/contracts.js';

export type OrchestratePlanInput = {
  planId: string;
  planVersion: string;
  capabilityRequirements: string[];
  tasks: OrchestrationTask[];
  isolationMode: OrchestrationPlan['isolation']['mode'];
  reviewPolicy: OrchestrationPlan['reviewPolicy'];
  stopConditions: string[];
};

export type OrchestratePlanResponse =
  | { ok: true; plan: OrchestrationPlan }
  | { ok: false; status: 'failed'; errors: ContractError[] };

export function orchestratePlan(
  input: OrchestratePlanInput,
): OrchestratePlanResponse {
  const invalidInput: OrchestratePlanResponse = {
    ok: false,
    status: 'failed',
    errors: [{
      code: 'LCE_PLAN_INPUT_INVALID',
      message: 'orchestration input must be an object',
    }],
  };
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return invalidInput;
  }

  try {
    const candidate: OrchestrationPlan = {
      schemaVersion: LIFECYCLE_CONTRACT_VERSION,
      planId: input.planId,
      planVersion: input.planVersion,
      capabilityRequirements: input.capabilityRequirements,
      tasks: input.tasks,
      isolation: {
        owner: 'host',
        mode: input.isolationMode,
      },
      reviewPolicy: input.reviewPolicy,
      stopConditions: input.stopConditions,
    };
    const validation = validateOrchestrationPlan(candidate);
    if (!validation.ok) {
      return {
        ok: false,
        status: 'failed',
        errors: validation.errors,
      };
    }

    const plan: OrchestrationPlan = {
      ...candidate,
      capabilityRequirements: [...candidate.capabilityRequirements],
      tasks: candidate.tasks.map((task) => ({
        taskId: task.taskId,
        role: task.role,
        prompt: task.prompt,
        dependsOn: [...task.dependsOn],
        capabilityRequirements: [...task.capabilityRequirements],
        outputSchemaVersion: task.outputSchemaVersion,
      })),
      isolation: { ...candidate.isolation },
      reviewPolicy: {
        requireReview:
          candidate.reviewPolicy.requireReview,
        judgeMode:
          candidate.reviewPolicy.judgeMode,
      },
      stopConditions: [...candidate.stopConditions],
    };
    const copiedValidation = validateOrchestrationPlan(plan);
    return copiedValidation.ok
      ? { ok: true, plan }
      : {
          ok: false,
          status: 'failed',
          errors: copiedValidation.errors,
        };
  } catch {
    return invalidInput;
  }
}
