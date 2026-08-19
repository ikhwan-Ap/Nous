import type { SubmitResultDependencies } from '../../lib/orchestration/submit-result.js';
import type { McpHandlerContext } from '../handler-context.js';
import { createToolRegistry } from '../tool-registry.js';
import {
  NEUTRAL_FACADE_TOOLS,
  createNeutralFacadeHandlers,
  filterNeutralFacadeToolsByAudience,
  type NeutralFacadeAudience,
} from './catalog.js';

const NEUTRAL_FACADE_NAMES = new Set<string>(
  NEUTRAL_FACADE_TOOLS.map((tool) => tool.name),
);

export function isNeutralFacadeTool(name: string): boolean {
  return NEUTRAL_FACADE_NAMES.has(name);
}

export function createMcpSurface(
  ctx: McpHandlerContext,
  submitDeps?: SubmitResultDependencies,
  audience: NeutralFacadeAudience = 'default_agent',
) {
  if (audience === 'host_adapter' && !submitDeps) {
    throw new Error('host_adapter_submit_result_unavailable');
  }
  const tools = filterNeutralFacadeToolsByAudience(audience);
  const handlers = createNeutralFacadeHandlers(ctx, submitDeps);
  return {
    tools,
    registry: createToolRegistry(
      tools,
      Object.fromEntries(
        tools.map((tool) => [tool.name, handlers[tool.name]]),
      ),
    ),
  };
}
