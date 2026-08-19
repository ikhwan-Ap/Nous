import type {
  McpHandlerContext,
  McpToolHandler,
} from '../handler-context.js';
import { critique } from '../../lib/search/critic.js';
import {
  aggregateConfidence,
  searchSources,
  searchSourcesForTopic,
} from '../../lib/search/search.js';
import {
  classifyProjectContext,
  projectContextRetrievalFailureMessage,
  type SubjectProject,
} from '../../lib/tools/project-context-router.js';

export const ANSWER_GUARD_TOOL = {
  name: 'answer_guard',
  description:
    'Anti-hallucination gate: critique an answer or return a retrieval-failure message.',
  inputSchema: {
    type: 'object',
    properties: {
      mode: {
        type: 'string',
        enum: ['critique', 'retrieval_failure'],
      },
      question: { type: 'string' },
      answer: { type: 'string' },
      iterations: { type: 'number' },
      manualOverride: { type: 'string' },
    },
    required: ['mode', 'question'],
  },
} as const;

export function createAnswerGuardHandler(
  ctx: McpHandlerContext,
): McpToolHandler {
  return (args) => {
    if (args.mode === 'critique') {
      return (async () => {
        const question = String(args.question ?? '').trim();
        const answer = String(args.answer ?? '').trim();
        if (!question || !answer) throw new Error('question and answer are required');
        const iterations = Math.max(0, Math.min(5, Number(args.iterations ?? 1)));
        const sources = searchSourcesForTopic({
          nousRoot: ctx.nousRoot,
          monorepoRoot: ctx.monorepoRoot,
          projectSlug: ctx.projectSlug,
        }, 'project');
        const hits = searchSources(question, sources, 10);
        const baseConfidence = aggregateConfidence(hits);
        const report = critique({ question, answer, hits, iterations, baseConfidence });
        return { ...report, baseConfidence, hitCount: hits.length };
      })();
    }
    if (args.mode === 'retrieval_failure') {
      const question = String(args.question ?? '').trim();
      const manualOverride = args.manualOverride as SubjectProject | undefined;
      const context = classifyProjectContext({
        question,
        manualOverride: manualOverride ?? null,
      });
      return {
        message: projectContextRetrievalFailureMessage(context),
        context,
      };
    }
    throw new Error(
      'mode must be one of critique, retrieval_failure',
    );
  };
}
