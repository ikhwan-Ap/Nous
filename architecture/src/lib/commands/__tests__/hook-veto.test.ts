import test from 'node:test';
import assert from 'node:assert/strict';
import { createHookRegistry, HookVeto, isHookVeto } from '../hooks.js';

/**
 * Mirrors the mcp-server.ts tools/call sequence (pre_tool -> handleToolCall -> post_tool)
 * so the veto channel is proven at the shape of the real call site.
 */
async function callTool(
  registry: ReturnType<typeof createHookRegistry>,
  name: string,
  run: () => unknown,
): Promise<{ blocked: boolean; reason?: string; result?: unknown }> {
  try {
    await registry.emit('pre_tool', { toolName: name, args: {} });
  } catch (e) {
    if (isHookVeto(e)) return { blocked: true, reason: e.reason };
    throw e;
  }
  const result = run();
  await registry.emit('post_tool', { toolName: name, result });
  return { blocked: false, result };
}

test('pre_tool veto prevents the tool call', async () => {
  const registry = createHookRegistry();
  let executed = false;
  registry.register('pre_tool', () => { throw new HookVeto('policy: writes are frozen'); });

  const outcome = await callTool(registry, 'repo_write', () => { executed = true; return 'wrote'; });

  assert.equal(executed, false, 'tool must not execute after a veto');
  assert.equal(outcome.blocked, true);
  assert.equal(outcome.reason, 'policy: writes are frozen');
});

test('pre_tool ordinary handler error stays observer-safe and the tool still runs', async () => {
  const registry = createHookRegistry();
  let executed = false;
  registry.register('pre_tool', () => { throw new Error('buggy metrics observer'); });
  let ranAfter = false;
  registry.register('pre_tool', () => { ranAfter = true; });

  const outcome = await callTool(registry, 'repo_read', () => { executed = true; return 'read'; });

  assert.equal(executed, true, 'a broken observer must not block the tool');
  assert.equal(ranAfter, true, 'later handlers still run after an ordinary error');
  assert.equal(outcome.blocked, false);
  assert.equal(outcome.result, 'read');
});

test('post_tool handler errors are swallowed and never affect the result', async () => {
  const registry = createHookRegistry();
  registry.register('post_tool', () => { throw new Error('boom'); });
  registry.register('post_tool', () => { throw new HookVeto('too late to veto'); });

  const outcome = await callTool(registry, 'task_index', () => 'the-result');

  assert.equal(outcome.blocked, false);
  assert.equal(outcome.result, 'the-result');
});
