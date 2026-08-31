import { join, resolve } from 'node:path';
import type { NeutralFacadeAudience } from './facades/catalog.js';
import { createMcpSurface } from './facades/surface.js';
import type { McpHandlerContext } from './handler-context.js';
import type { SubmitResultDependencies } from '../lib/orchestration/submit-result.js';
import type { KnowledgeDispatchDependencies } from './facades/knowledge-dispatch.js';
import {
  createArtifactRegistry,
  type ArtifactRegistry,
} from '../lib/persistence/artifact-registry.js';

export type McpProjectRuntime = {
  nousRoot: string;
  projectSlug: string;
  monorepoRoot: string;
  artifactRegistry: ArtifactRegistry;
  ctx: McpHandlerContext;
  surface: ReturnType<typeof createMcpSurface>;
  tools: ReturnType<typeof createMcpSurface>['tools'];
  registry: ReturnType<typeof createMcpSurface>['registry'];
};

export function buildProjectRuntime(input: {
  nousRoot: string;
  projectSlug: string;
  monorepoRoot?: string;
  neutralAudience?: NeutralFacadeAudience;
  submitDeps?: SubmitResultDependencies;
  knowledgeDispatchDeps?: KnowledgeDispatchDependencies;
}): McpProjectRuntime {
  const nousRoot = resolve(input.nousRoot);
  const projectSlug = input.projectSlug;
  const monorepoRoot = resolve(
    input.monorepoRoot ?? join(nousRoot, '..', projectSlug),
  );
  const artifactRegistry = createArtifactRegistry(nousRoot, monorepoRoot);
  const ctx: McpHandlerContext = {
    nousRoot,
    monorepoRoot,
    projectSlug,
    artifactRegistry,
  };
  const surface = createMcpSurface(
    ctx,
    input.submitDeps,
    input.neutralAudience,
    input.knowledgeDispatchDeps,
  );
  return {
    nousRoot,
    projectSlug,
    monorepoRoot,
    artifactRegistry,
    ctx,
    surface,
    tools: surface.tools,
    registry: surface.registry,
  };
}
