import type {
  McpHandlerContext,
  McpToolHandler,
} from '../handler-context.js';
import { runtimeStateSummary } from '../../lib/core/runtime-state.js';
import { cliGate } from '../../lib/tools/action-gate.js';
import { classifyMission } from '../../lib/tools/mission-classifier.js';

export const AUTHORIZE_ACTION_TOOL = {
  name: 'authorize_action',
  description: 'Evaluate an action, mission boundary, or runtime state.',
  inputSchema: {
    type: 'object',
    properties: {
      mode: {
        type: 'string',
        enum: ['action', 'mission', 'runtime'],
      },
      action: { type: 'string' },
      question: { type: 'string' },
    },
    required: ['mode'],
  },
} as const;

export function createAuthorizeActionHandler(
  ctx: McpHandlerContext,
): McpToolHandler {
  return (args) => {
    if (args.mode === 'action') {
      const action = String(args.action ?? '').trim();
      if (!action) throw new Error('action is required');
      return { verdict: cliGate(action), input: action };
    }
    if (args.mode === 'mission') {
      const question = String(args.question ?? '').trim();
      if (!question) throw new Error('question is required');
      return classifyMission(question, {
        projectSlug: ctx.projectSlug,
      });
    }
    if (args.mode === 'runtime') return runtimeStateSummary();
    throw new Error('mode must be one of action, mission, runtime');
  };
}
