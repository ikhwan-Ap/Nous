import type { McpToolHandler } from '../handler-context.js';

export type KnowledgeDispatchSubmitInput = {
  capsuleId: string;
  capsuleDigest: string;
  result: unknown;
};

export type KnowledgeDispatchClaimOutcome =
  | { status: 'empty' }
  | { status: 'claimed'; dispatch: unknown }
  | { status: 'rejected'; reason: string };

export type KnowledgeDispatchSubmitOutcome =
  | { status: 'accepted'; admitted: unknown[] }
  | { status: 'rejected'; reason: string };

export type KnowledgeDispatchDependencies = {
  claim: (projectSlug: string) => Promise<KnowledgeDispatchClaimOutcome>;
  submit: (
    projectSlug: string,
    input: KnowledgeDispatchSubmitInput,
  ) => Promise<KnowledgeDispatchSubmitOutcome>;
};

export const KNOWLEDGE_DISPATCH_TOOL = {
  name: 'knowledge_dispatch',
  description:
    'Claim one bounded K1 knowledge capsule for execution by this already-running host, or submit its bounded structured result.',
  inputSchema: {
    type: 'object',
    properties: {
      mode: { type: 'string', enum: ['claim', 'submit'] },
      capsuleId: { type: 'string' },
      capsuleDigest: { type: 'string' },
      result: { type: 'object' },
    },
    required: ['mode'],
  },
} as const;

export function createKnowledgeDispatchHandler(
  projectSlug: string,
  deps: KnowledgeDispatchDependencies,
): McpToolHandler {
  return async (args) => {
    if (args.mode === 'claim') return deps.claim(projectSlug);
    if (args.mode === 'submit') {
      return deps.submit(projectSlug, {
        capsuleId: typeof args.capsuleId === 'string' ? args.capsuleId : '',
        capsuleDigest: typeof args.capsuleDigest === 'string' ? args.capsuleDigest : '',
        result: args.result,
      });
    }
    throw new Error('mode must be one of claim, submit');
  };
}
