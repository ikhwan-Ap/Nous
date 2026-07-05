import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { execFileSync } from 'child_process';
import { reviewPendingDiff } from '../security/repo-security.js';

test('repo security blocks secret-like pending diff', () => {
  const root = mkdtempSync(join(tmpdir(), 'repo-security-'));
  execFileSync('git', ['init'], { cwd: root, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: root });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: root });
  writeFileSync(join(root, 'safe.txt'), 'safe\n');
  execFileSync('git', ['add', '.'], { cwd: root });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: root, stdio: 'ignore' });
  const fixtureSecret = 'sk-' + '1234567890abcdefghijklmnop';
  writeFileSync(join(root, 'safe.txt'), `API_KEY=${fixtureSecret}\n`);
  const review = reviewPendingDiff(root, ['safe.txt']);
  assert.equal(review.ok, false);
  assert.ok(review.findings.some((finding) => finding.type === 'secret_pattern'));
});

test('repo security warns (not blocks) pending diff outside allowed files', () => {
  const root = mkdtempSync(join(tmpdir(), 'repo-security-'));
  execFileSync('git', ['init'], { cwd: root, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: root });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: root });
  writeFileSync(join(root, 'a.txt'), 'a\n');
  writeFileSync(join(root, 'b.txt'), 'b\n');
  execFileSync('git', ['add', '.'], { cwd: root });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: root, stdio: 'ignore' });
  writeFileSync(join(root, 'b.txt'), 'changed\n');
  const review = reviewPendingDiff(root, ['a.txt']);
  assert.equal(review.ok, true);
  assert.ok(review.findings.some((finding) => finding.type === 'scope_violation' && finding.severity === 'warn'));
});
