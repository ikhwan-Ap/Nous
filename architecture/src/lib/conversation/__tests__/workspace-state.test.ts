import test from 'node:test';
import assert from 'node:assert/strict';
import { closeWorkspaceStatePool, generateSessionToken } from '../workspace-state.js';

test('generateSessionToken uses a long unpredictable hex suffix', () => {
  const a = generateSessionToken('cli', 'user@example.com');
  const b = generateSessionToken('cli', 'user@example.com');
  assert.notEqual(a, b);
  assert.match(a, /^cli-userexamplecom-[a-z0-9]+-[a-f0-9]{32}$/);
});

test('closeWorkspaceStatePool is safe without an active pool', async () => {
  await closeWorkspaceStatePool();
});
