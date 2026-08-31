import type {
  McpHandlerContext,
  McpToolHandler,
} from '../handler-context.js';
import type { SubmitResultDependencies } from '../../lib/orchestration/submit-result.js';
import {
  ANSWER_GUARD_TOOL,
  createAnswerGuardHandler,
} from './answer-guard.js';
import {
  AUTHORIZE_ACTION_TOOL,
  createAuthorizeActionHandler,
} from './authorize-action.js';
import {
  JOB_STATUS_TOOL,
  createJobStatusHandler,
} from './job-status.js';
import {
  KNOWLEDGE_DISPATCH_TOOL,
  createKnowledgeDispatchHandler,
  type KnowledgeDispatchDependencies,
} from './knowledge-dispatch.js';
import {
  ORCHESTRATE_TOOL,
  SUBMIT_RESULT_TOOL,
  createOrchestrateHandler,
  createSubmitResultHandler,
} from './orchestration-facades.js';
import {
  AUTHORITY_TOOL,
  EVIDENCE_TOOL,
  GRAPH_TOOL,
  MEMORY_TOOL,
  REPO_TOOL,
  WORKSPACE_TOOL,
  createAuthorityHandler,
  createEvidenceHandler,
  createGraphHandler,
  createMemoryHandler,
  createRepoHandler,
  createWorkspaceHandler,
} from './read-facades.js';
import {
  ROUTE_REQUEST_TOOL,
  createRouteRequestHandler,
} from './route-request.js';

export const NEUTRAL_FACADE_TOOLS = [
  ROUTE_REQUEST_TOOL,
  AUTHORIZE_ACTION_TOOL,
  WORKSPACE_TOOL,
  AUTHORITY_TOOL,
  ANSWER_GUARD_TOOL,
  REPO_TOOL,
  GRAPH_TOOL,
  EVIDENCE_TOOL,
  MEMORY_TOOL,
  ORCHESTRATE_TOOL,
  SUBMIT_RESULT_TOOL,
  JOB_STATUS_TOOL,
  KNOWLEDGE_DISPATCH_TOOL,
] as const;

export type NeutralFacadeAudience =
  | 'default_agent'
  | 'diagnostic'
  | 'host_adapter';

export function parseNeutralFacadeAudience(
  value: string | undefined,
): NeutralFacadeAudience {
  return value === 'diagnostic' || value === 'host_adapter'
    ? value
    : 'default_agent';
}

export const NEUTRAL_FACADE_AUDIENCE = {
  route_request: 'diagnostic',
  authorize_action: 'default_agent',
  workspace: 'default_agent',
  authority: 'default_agent',
  answer_guard: 'default_agent',
  repo: 'default_agent',
  graph: 'default_agent',
  evidence: 'default_agent',
  memory: 'default_agent',
  orchestrate: 'default_agent',
  submit_result: 'host_adapter',
  job_status: 'default_agent',
  knowledge_dispatch: 'default_agent',
} as const satisfies Record<
  (typeof NEUTRAL_FACADE_TOOLS)[number]['name'],
  NeutralFacadeAudience
>;

export function filterNeutralFacadeToolsByAudience(
  audience: NeutralFacadeAudience,
): Array<(typeof NEUTRAL_FACADE_TOOLS)[number]> {
  const audiences: Readonly<Record<string, NeutralFacadeAudience>> =
    NEUTRAL_FACADE_AUDIENCE;
  return NEUTRAL_FACADE_TOOLS.filter(
    (tool) => audiences[tool.name] === audience,
  );
}

export function createNeutralFacadeHandlers(
  ctx: McpHandlerContext,
  submitDeps?: SubmitResultDependencies,
  knowledgeDispatchDeps?: KnowledgeDispatchDependencies,
): Readonly<Record<string, McpToolHandler>> {
  return {
    route_request: createRouteRequestHandler(ctx),
    authorize_action: createAuthorizeActionHandler(ctx),
    workspace: createWorkspaceHandler(ctx),
    authority: createAuthorityHandler(ctx),
    answer_guard: createAnswerGuardHandler(ctx),
    repo: createRepoHandler(ctx),
    graph: createGraphHandler(ctx),
    evidence: createEvidenceHandler(ctx),
    memory: createMemoryHandler(ctx),
    orchestrate: createOrchestrateHandler(),
    ...(submitDeps
      ? { submit_result: createSubmitResultHandler(submitDeps) }
      : {}),
    job_status: createJobStatusHandler(ctx),
    ...(knowledgeDispatchDeps
      ? {
          knowledge_dispatch: createKnowledgeDispatchHandler(
            ctx.projectSlug,
            knowledgeDispatchDeps,
          ),
        }
      : {}),
  };
}
