import assert from 'node:assert/strict';
import test from 'node:test';
import type { SubmitResultDependencies } from '../../lib/orchestration/submit-result.js';
import type { KnowledgeDispatchDependencies } from '../facades/knowledge-dispatch.js';
import {
  createMcpSurface,
  isNeutralFacadeTool,
} from '../facades/surface.js';
import type { McpHandlerContext } from '../handler-context.js';
import { SERVER_INFO } from '../server-info.js';

function fakeContext(): McpHandlerContext {
  return {
    nousRoot: '.',
    monorepoRoot: '.',
    projectSlug: 'nous',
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

test('MCP handshake identifies the project-local server as Nous', () => {
  assert.deepEqual(SERVER_INFO, { name: 'nous', version: '0.1.0' });
});

test('MCP surface defaults to exact default-agent catalog', () => {
  const surface = createMcpSurface(fakeContext());
  assert.deepEqual(surface.tools.map((tool) => tool.name), [
    'authorize_action', 'workspace', 'authority', 'answer_guard', 'repo',
    'graph', 'evidence', 'memory', 'orchestrate', 'job_status',
  ]);
  assert.equal(Object.keys(surface.registry).length, 10);
});

test('configured knowledge dispatch joins the default-agent surface only', () => {
  const surface = createMcpSurface(
    fakeContext(),
    undefined,
    'default_agent',
    knowledgeDispatchDeps,
  );
  assert.deepEqual(surface.tools.map((tool) => tool.name), [
    'authorize_action', 'workspace', 'authority', 'answer_guard', 'repo',
    'graph', 'evidence', 'memory', 'orchestrate', 'job_status',
    'knowledge_dispatch',
  ]);
  assert.equal(typeof surface.registry.knowledge_dispatch, 'function');
});

test('trusted startup audiences remain isolated', () => {
  const diagnostic = createMcpSurface(fakeContext(), undefined, 'diagnostic');
  assert.deepEqual(diagnostic.tools.map((tool) => tool.name), ['route_request']);

  assert.throws(
    () => createMcpSurface(fakeContext(), undefined, 'host_adapter'),
    /host_adapter_submit_result_unavailable/,
  );

  const host = createMcpSurface(fakeContext(), submitDeps, 'host_adapter');
  assert.deepEqual(host.tools.map((tool) => tool.name), ['submit_result']);
  assert.deepEqual(Object.keys(host.registry), ['submit_result']);

  for (const tool of [
    ...createMcpSurface(fakeContext()).tools,
    ...diagnostic.tools,
    ...host.tools,
  ]) {
    assert.equal(isNeutralFacadeTool(tool.name), true);
  }
  assert.equal(isNeutralFacadeTool('detect_signal'), false);
});
