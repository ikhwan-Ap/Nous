import type { McpToolHandler } from '../handler-context.js';
import { ISOLATION_MODES } from '../../lib/lifecycle/contracts.js';
import {
  orchestratePlan,
  type OrchestratePlanInput,
} from '../../lib/orchestration/plan-provider.js';
import {
  submitOrchestrationResult,
  type SubmitResultDependencies,
  type SubmitResultInput,
} from '../../lib/orchestration/submit-result.js';

export const ORCHESTRATE_TOOL = {
  name: 'orchestrate',
  description: 'Validate and return a host-owned neutral orchestration plan.',
  inputSchema: {
    type: 'object',
    properties: {
      planId: { type: 'string' },
      planVersion: { type: 'string' },
      capabilityRequirements: {
        type: 'array',
        items: { type: 'string' },
      },
      tasks: { type: 'array', items: { type: 'object' } },
      isolationMode: {
        type: 'string',
        enum: ISOLATION_MODES,
      },
      reviewPolicy: { type: 'object' },
      stopConditions: { type: 'array', items: { type: 'string' } },
    },
    required: [
      'planId', 'planVersion', 'capabilityRequirements', 'tasks',
      'isolationMode', 'reviewPolicy', 'stopConditions',
    ],
  },
} as const;

export const SUBMIT_RESULT_TOOL = {
  name: 'submit_result',
  description: 'Submit bounded structured host results through trusted lifecycle dependencies.',
  inputSchema: {
    type: 'object',
    properties: {
      projectId: { type: 'string' },
      sessionId: { type: 'string' },
      receivedAt: { type: 'string' },
      result: { type: 'object' },
    },
    required: ['projectId', 'sessionId', 'receivedAt', 'result'],
  },
} as const;

export function createOrchestrateHandler(): McpToolHandler {
  return (args) => orchestratePlan(args as OrchestratePlanInput);
}

export function createSubmitResultHandler(
  deps: SubmitResultDependencies,
): McpToolHandler {
  return (args) => submitOrchestrationResult(
    args as SubmitResultInput,
    deps,
  );
}
