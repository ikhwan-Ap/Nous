import type { resolveMissionKnowledgeAdvisory } from '../lib/knowledge/orientation-advisory.js';
import type { recallDecisionAuthority } from '../lib/lifecycle/decision-invalidation-worker.js';
import type { resolveLifecycleProjectId } from '../lib/lifecycle/overview.js';
import type { ArtifactRegistry } from '../lib/persistence/artifact-registry.js';

export type McpToolArgs = Record<string, unknown>;
export type McpToolHandler = (args: McpToolArgs) => Promise<unknown> | unknown;

export type McpHandlerContext = {
  nousRoot: string;
  monorepoRoot: string;
  projectSlug: string;
  artifactRegistry: Pick<ArtifactRegistry, 'getCase' | 'promoteToEvidence'>;
  /** Injected only by tests; production reads the project-scoped authority store. */
  recallDecisionAuthority?: typeof recallDecisionAuthority;
  /** Injected only by tests; production resolves the explicit slug/lifecycle-id pair. */
  resolveLifecycleProjectId?: typeof resolveLifecycleProjectId;
  /**
   * Overridden only by tests; production reads the published orientation
   * manifest. Default-off: without its env flag the resolver reads nothing and
   * returns undefined, which is the value both classifying consumers pass today.
   */
  resolveMissionKnowledgeAdvisory?: typeof resolveMissionKnowledgeAdvisory;
};
