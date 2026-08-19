import test from 'node:test';
import assert from 'node:assert/strict';
import { cliGate } from '../action-gate.js';

test('cliGate requires PM review for package mutation commands', () => {
  assert.equal(cliGate('npm install left-pad'), 'needs_pm_review');
  assert.equal(cliGate('pnpm add zod'), 'needs_pm_review');
  assert.equal(cliGate('yarn remove old-lib'), 'needs_pm_review');
});

test('cliGate still allows build and test commands', () => {
  assert.equal(cliGate('npm run typecheck'), 'allowed');
  assert.equal(cliGate('npx test'), 'allowed');
});

test('cliGate allows explicit read-only requests', () => {
  assert.equal(cliGate('review repository'), 'allowed');
  assert.equal(cliGate('list authorization guards'), 'allowed');
  assert.equal(cliGate('cek status'), 'allowed');
});

test('cliGate does not allow mutations or shell expressions as read-only requests', () => {
  assert.equal(cliGate('bagaimana cara ubah credential production?'), 'needs_pm_review');
  assert.equal(cliGate('review repository; rm -rf .'), 'blocked');
  for (const command of [
    'git commit -m "review"',
    'git rm review.sql',
    'rm status.sql',
    'pip uninstall review',
    'docker stop review',
    'git branch -D review',
    'python -c "review"',
    'sh review.sh',
    'helm uninstall review',
    'terraform apply review',
    'ansible-playbook review.yml',
    'del review.txt',
  ]) {
    assert.notEqual(cliGate(command), 'allowed', command);
  }
});
