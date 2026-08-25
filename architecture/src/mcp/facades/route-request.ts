import type {
  McpHandlerContext,
  McpToolHandler,
} from '../handler-context.js';
import { missionKnowledgeAdvisoryFor } from './mission-knowledge.js';
import { classifyMission } from '../../lib/tools/mission-classifier.js';
import { classifyProjectContext, type SubjectProject } from '../../lib/tools/project-context-router.js';
import { reconcileHighRisk } from '../../lib/tools/reconcile.js';
import { detectSignal } from '../../lib/tools/signal-detector.js';
import { searchSources, searchSourcesForTopic, type SearchHit } from '../../lib/search/search.js';

export const ROUTE_REQUEST_TOOL = {
  name: 'route_request',
  description: 'Classify, route, or reconcile a request.',
  inputSchema: {
    type: 'object',
    properties: {
      mode: {
        type: 'string',
        enum: ['detect', 'classify', 'reconcile'],
      },
      question: { type: 'string' },
      task: { type: 'string' },
      manualOverride: { type: 'string' },
      evidenceHits: { type: 'array', items: { type: 'object' } },
    },
    required: ['mode', 'question'],
  },
} as const;

export function createRouteRequestHandler(
  ctx: McpHandlerContext,
): McpToolHandler {
  return (args) => {
    if (!['detect', 'classify', 'reconcile'].includes(String(args.mode))) {
      throw new Error('mode must be one of detect, classify, reconcile');
    }
    const question = String(args.question ?? '').trim();
    if (!question) throw new Error('question is required');
    if (args.mode === 'detect') {
      // Advisory only, and default-off. Detect is the only route mode that
      // classifies a mission, so it is the only one that consults knowledge.
      const mission = classifyMission(question, {
        projectSlug: ctx.projectSlug,
        knowledge: missionKnowledgeAdvisoryFor(ctx),
      });
      return detectSignal({
        question,
        inputSize: question.length,
        mission,
        projectSlug: ctx.projectSlug,
        sessionToken: 'mcp',
      });
    }
    if (args.mode === 'classify') {
      return classifyProjectContext({
        question,
        manualOverride: (args.manualOverride as SubjectProject | undefined) ?? null,
      });
    }
    if (args.mode === 'reconcile') {
      const provided = Array.isArray(args.evidenceHits)
        ? args.evidenceHits as Array<Partial<SearchHit>>
        : [];
      let hits = provided.map((hit) => ({
        path: String(hit.path ?? ''),
        trust: (hit.trust ?? 'reference') as SearchHit['trust'],
        score: Number(hit.score ?? 0),
        size: Number(hit.size ?? 0),
        snippet: String(hit.snippet ?? ''),
      })).filter((hit) => hit.path);
      if (!hits.length) {
        hits = searchSources(question, searchSourcesForTopic({
          nousRoot: ctx.nousRoot,
          monorepoRoot: ctx.monorepoRoot,
          projectSlug: ctx.projectSlug,
        }, 'project'), 12);
      }
      return reconcileHighRisk({
        question,
        hits,
        monorepoRoot: ctx.monorepoRoot,
      });
    }
    throw new Error('mode must be one of detect, classify, reconcile');
  };
}
