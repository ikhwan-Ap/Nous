import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createToolRegistry,
  dispatchRegisteredTool,
} from '../tool-registry.js';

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
