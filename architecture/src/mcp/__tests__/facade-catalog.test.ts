import assert from 'node:assert/strict';
import test from 'node:test';
import { FACADE_NAMES } from '../../lib/lifecycle/contracts.js';
import type { SubmitResultDependencies } from '../../lib/orchestration/submit-result.js';
import type { KnowledgeDispatchDependencies } from '../facades/knowledge-dispatch.js';
import {
  NEUTRAL_FACADE_TOOLS,
  NEUTRAL_FACADE_AUDIENCE,
  createNeutralFacadeHandlers,
  filterNeutralFacadeToolsByAudience,
  parseNeutralFacadeAudience,
} from '../facades/catalog.js';
import type { McpHandlerContext } from '../handler-context.js';
import { createToolRegistry } from '../tool-registry.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

function fakeContext(): McpHandlerContext {
  return {
    nousRoot: '.', monorepoRoot: '.', projectSlug: 'nous',
    artifactRegistry: {} as McpHandlerContext['artifactRegistry'],
  };
}

const submitDeps: SubmitResultDependencies = {
  resolveActiveSubmission: async () => null,
  appendEventsAtomically: async () => ({
    ok: false,
    status: 'failed',
    error: 'not_configured',
  }),
};

const knowledgeDispatchDeps: KnowledgeDispatchDependencies = {
  claim: async () => ({ status: 'empty' }),
  submit: async () => ({ status: 'accepted', admitted: [] }),
};

test('neutral facade implementation does not depend on legacy handlers or direct LLM clients', () => {
  for (const path of [
    'architecture/src/mcp/handler-context.ts',
    'architecture/src/mcp/mcp-runtime.ts',
    'architecture/src/mcp/facades/answer-guard.ts',
    'architecture/src/mcp/facades/authorize-action.ts',
    'architecture/src/mcp/facades/catalog.ts',
    'architecture/src/mcp/facades/read-facades.ts',
    'architecture/src/mcp/facades/route-request.ts',
    'architecture/src/mcp/facades/surface.ts',
  ]) {
    const source = readFileSync(join(process.cwd(), path), 'utf8');
    assert.doesNotMatch(source, /tool-handlers|core\/llm/, path);
  }
});

test('neutral facade catalog has exact 13-schema handler coverage', () => {
  const handlers = createNeutralFacadeHandlers(
    fakeContext(),
    submitDeps,
    knowledgeDispatchDeps,
  );
  const registry = createToolRegistry(NEUTRAL_FACADE_TOOLS, handlers);
  const names = NEUTRAL_FACADE_TOOLS.map((tool) => tool.name);

  assert.deepEqual(names, [...FACADE_NAMES]);
  assert.deepEqual(Object.keys(registry), names);
  assert.equal(names.length, 13);
  assert.equal(new Set(names).size, 13);
});

test('neutral facade audiences derive exact 11 plus diagnostic and host catalogs', () => {
  assert.deepEqual(NEUTRAL_FACADE_AUDIENCE, {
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
  });
  assert.deepEqual(
    filterNeutralFacadeToolsByAudience('default_agent').map((tool) => tool.name),
    [
      'authorize_action', 'workspace', 'authority', 'answer_guard', 'repo',
      'graph', 'evidence', 'memory', 'orchestrate', 'job_status',
      'knowledge_dispatch',
    ],
  );
  assert.deepEqual(
    filterNeutralFacadeToolsByAudience('diagnostic').map((tool) => tool.name),
    ['route_request'],
  );
  assert.deepEqual(
    filterNeutralFacadeToolsByAudience('host_adapter').map((tool) => tool.name),
    ['submit_result'],
  );
  assert.equal(Object.keys(NEUTRAL_FACADE_AUDIENCE).length, 13);
  assert.equal(parseNeutralFacadeAudience(undefined), 'default_agent');
  assert.equal(parseNeutralFacadeAudience(''), 'default_agent');
  assert.equal(parseNeutralFacadeAudience('diagnostic'), 'diagnostic');
  assert.equal(parseNeutralFacadeAudience('host_adapter'), 'host_adapter');
  assert.equal(parseNeutralFacadeAudience('host_native'), 'default_agent');
});

test('neutral mutation schemas do not advertise caller-controlled approval', () => {
  for (const [name, mode] of [
    ['workspace', 'ensure'],
    ['evidence', 'promote'],
    ['memory', 'checkpoint'],
    ['job_status', 'cancel'],
  ] as const) {
    const tool = NEUTRAL_FACADE_TOOLS.find((entry) => entry.name === name);
    assert.ok(tool);
    const properties = tool.inputSchema.properties as Record<string, unknown>;
    assert.equal('pmApproved' in properties, false, `${name}.${mode}`);
  }
});

test('neutral job_status schema is executor-only', () => {
  const jobStatus = NEUTRAL_FACADE_TOOLS.find(
    (tool) => tool.name === 'job_status',
  );
  assert.ok(jobStatus);
  assert.deepEqual(
    Object.keys(jobStatus.inputSchema.properties),
    ['jobId', 'mode', 'limit', 'includeNotifications'],
  );
});
