/**
 * R2B.0 — MCP handler context contract.
 *
 * Makes handler dependencies explicit before moving behavior out of
 * nous-mcp-server.ts. Avoids circular imports by importing only from
 * lib modules, not from nous-mcp-server.ts.
 *
 * R2B.4: Added typed LLM client + roles for context/memory/LLM handlers.
 */

import type { LlmClient, LlmRole } from '../lib/core/llm.js';
import type { ArtifactRegistry } from '../lib/persistence/artifact-registry.js';
import type { recallDecisionAuthority } from '../lib/lifecycle/decision-invalidation-worker.js';

export type McpToolArgs = Record<string, unknown>;
export type McpToolHandler = (args: McpToolArgs) => Promise<unknown> | unknown;

export type McpHandlerContext = {
  nousRoot: string;
  monorepoRoot: string;
  projectSlug: string;
  llm: LlmClient;
  llmRoles: LlmRole[];
  artifactRegistry: ArtifactRegistry;
  /** Injected only by tests; production reads the project-scoped authority store. */
  recallDecisionAuthority?: typeof recallDecisionAuthority;
};
