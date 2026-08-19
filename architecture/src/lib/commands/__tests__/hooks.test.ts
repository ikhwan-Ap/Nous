import test from 'node:test';
import assert from 'node:assert/strict';
import { createHookRegistry } from '../hooks.js';

test('hooks: emit calls handlers and continues after handler error', async () => {
  const registry = createHookRegistry();
  const seen: string[] = [];
  registry.register('pre_tool', () => { seen.push('first'); throw new Error('boom'); });
  registry.register('pre_tool', (payload: any) => { seen.push(payload.name); });
  await registry.emit('pre_tool', { name: 'second' });
  assert.deepEqual(seen, ['first', 'second']);
});
