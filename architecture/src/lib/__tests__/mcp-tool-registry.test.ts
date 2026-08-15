import assert from 'node:assert/strict';
import test from 'node:test';
import type { McpHandlerContext } from '../../mcp/handler-context.js';
import { createToolHandlers } from '../../mcp/tool-handlers.js';
import {
  createToolRegistry,
  dispatchRegisteredTool,
} from '../../mcp/tool-registry.js';
import { TOOLS } from '../../mcp/tool-schemas.js';

function fakeContext(): McpHandlerContext {
  return {
    hermesRoot: '.',
    monorepoRoot: '.',
    projectSlug: 'hermes',
    llm: {
      chat: async () => null,
      modelFor: () => 'test-model',
      hasConfig: () => false,
    } as McpHandlerContext['llm'],
    llmRoles: [],
    artifactRegistry: {} as McpHandlerContext['artifactRegistry'],
    flowBriefs: {},
    flowFromText: () => null,
    flowAliases: {},
  };
}

test('registered MCP schemas and handlers have exact one-to-one coverage', () => {
  const handlers = createToolHandlers(fakeContext());
  const registry = createToolRegistry(TOOLS, handlers);
  const schemaNames = TOOLS.map((tool) => tool.name).sort();

  assert.equal(schemaNames.length, 74);
  assert.equal(new Set(schemaNames).size, schemaNames.length);
  assert.deepEqual(Object.keys(registry).sort(), schemaNames);
});

test('tool registry fails closed on missing or extra handlers', () => {
  const handler = () => ({ ok: true });

  assert.throws(
    () => createToolRegistry(
      [{ name: 'declared' }],
      {},
    ),
    /missing handlers: declared/,
  );
  assert.throws(
    () => createToolRegistry(
      [],
      { extra: handler },
    ),
    /extra handlers: extra/,
  );
  assert.throws(
    () => createToolRegistry(
      [{ name: 'duplicate' }, { name: 'duplicate' }],
      { duplicate: handler },
    ),
    /duplicate schemas: duplicate/,
  );
});

test('registered dispatch preserves unknown-tool behavior', async () => {
  const registry = createToolRegistry(
    [{ name: 'known' }],
    { known: (args) => args },
  );

  assert.deepEqual(
    await dispatchRegisteredTool(registry, 'known', { value: 1 }),
    { value: 1 },
  );
  await assert.rejects(
    dispatchRegisteredTool(registry, 'toString', {}),
    /unknown tool: toString/,
  );
});
