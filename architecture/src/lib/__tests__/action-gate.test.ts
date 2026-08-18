import test from 'node:test';
import assert from 'node:assert/strict';
import { cliGate } from '../tools/action-gate.js';

test('cliGate requires PM review for package mutation commands', () => {
  assert.equal(cliGate('npm install left-pad'), 'needs_pm_review');
  assert.equal(cliGate('pnpm add zod'), 'needs_pm_review');
  assert.equal(cliGate('yarn remove old-lib'), 'needs_pm_review');
});

test('cliGate still allows build and test commands', () => {
  assert.equal(cliGate('npm run typecheck'), 'allowed');
  assert.equal(cliGate('npx test'), 'allowed');
});
