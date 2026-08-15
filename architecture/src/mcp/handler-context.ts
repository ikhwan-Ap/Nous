/**
 * R2B.0 — MCP handler context contract.
 *
 * Makes handler dependencies explicit before moving behavior out of
 * hermes-mcp-server.ts. Avoids circular imports by importing only from
 * lib modules, not from hermes-mcp-server.ts.
 *
 * R2B.4: Added typed LLM client + roles for context/memory/LLM handlers.
 */

import type { ActionGateFlowConfig } from '../lib/tools/action-gate.js';
import type { LlmClient, LlmRole } from '../lib/core/llm.js';
import type { ArtifactRegistry } from '../lib/persistence/artifact-registry.js';
import type { recallDecisionAuthority } from '../lib/lifecycle/decision-invalidation-worker.js';

export type McpToolArgs = Record<string, unknown>;
export type McpToolHandler = (args: McpToolArgs) => Promise<unknown> | unknown;

export type McpFlowAliases = Record<string, RegExp>;

export type McpHandlerContext = {
  hermesRoot: string;
  monorepoRoot: string;
  projectSlug: string;
  llm: LlmClient;
  llmRoles: LlmRole[];
  artifactRegistry: ArtifactRegistry;
  flowBriefs: ActionGateFlowConfig;
  flowFromText: (text: string) => string | null;
  flowAliases: McpFlowAliases;
  /** Injected only by tests; production reads the project-scoped authority store. */
  recallDecisionAuthority?: typeof recallDecisionAuthority;
};
