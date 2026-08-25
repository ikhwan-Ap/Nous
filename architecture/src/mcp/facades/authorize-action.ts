import type {
  McpHandlerContext,
  McpToolHandler,
} from '../handler-context.js';
import { runtimeStateSummary } from '../../lib/core/runtime-state.js';
import { missionKnowledgeAdvisoryFor } from './mission-knowledge.js';
import { cliGate } from '../../lib/tools/action-gate.js';
import { classifyMission } from '../../lib/tools/mission-classifier.js';

/**
 * Stable, non-negotiable framing for every classifying verdict this facade
 * returns. Nous classification is advisory: it is not the enforcement point and
 * not the approval authority. The host permission system decides what actually
 * runs, and PM remains the approval authority. Emitting this in-band stops a
 * bare `verdict` string from reading as an enforcement decision.
 *
 * Metadata only — it never participates in computing a verdict.
 *
 * Frozen because this exact object is shared by reference with every
 * classifying response. Without that, one consumer mutating the advisory it was
 * handed would rewrite the enforcement and approval framing of every later
 * verdict this facade returns.
 */
export const AUTHORIZE_ACTION_ADVISORY = Object.freeze({
  /** Never authoritative: a verdict here cannot close or bypass a gate. */
  authoritative: false,
  /** Nous does not enforce this verdict on host tool execution. */
  enforced: false,
  /** The host permission system is the enforcement point. */
  enforcementAuthority: 'host_permission_system',
  /** PM remains the approval authority for anything gated. */
  approvalAuthority: 'pm',
} as const);

export const AUTHORIZE_ACTION_TOOL = {
  name: 'authorize_action',
  description:
    'Advisory classification of an action or mission boundary, or a runtime state report. '
    + 'Verdicts are advisory only and are not enforced by Nous; the host permission '
    + 'system enforces and PM approves.',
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
      // Verdict is computed exactly as before; advisory is additive metadata.
      return {
        verdict: cliGate(action),
        input: action,
        advisory: AUTHORIZE_ACTION_ADVISORY,
      };
    }
    if (args.mode === 'mission') {
      const question = String(args.question ?? '').trim();
      if (!question) throw new Error('question is required');
      // Advisory only, and default-off: `knowledge` is undefined unless the
      // orientation manifest flag is explicitly set, in which case the
      // classifier's proven ratchet may raise the floor to activation and
      // nothing more. It can never lower a verdict or clear an activation.
      return {
        ...classifyMission(question, {
          projectSlug: ctx.projectSlug,
          knowledge: missionKnowledgeAdvisoryFor(ctx),
        }),
        advisory: AUTHORIZE_ACTION_ADVISORY,
      };
    }
    if (args.mode === 'runtime') return runtimeStateSummary();
    throw new Error('mode must be one of action, mission, runtime');
  };
}
