import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { runExecutorPool } from '../persistence/executor-pool.js';

test('executor pool: applies allowed direct patch and returns first-class workerJudge', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hermes-executor-pool-'));
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'src', 'a.ts'), 'const value = 1;\n', 'utf8');

  const result = await runExecutorPool({
    patches: [{ path: 'src/a.ts', oldString: 'const value = 1;', newString: 'const value = 2;' }],
    allowedFiles: ['src/a.ts'],
    pmApproved: true,
    approvalScope: 'test direct patch',
    safeExecutor: false,
    repoRoot: root,
    projectSlug: 'hermes',
  });

  assert.equal(result.status, 'executed');
  assert.equal(result.workerJudge?.verdict, 'clean');
  assert.equal(result.workerJudge?.appliedPatches.length, 1);
  assert.equal(readFileSync(join(root, 'src', 'a.ts'), 'utf8'), 'const value = 2;\n');
});

test('executor pool: rejected patch is surfaced in workerJudge', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hermes-executor-pool-reject-'));
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'src', 'a.ts'), 'const value = 1;\n', 'utf8');

  const result = await runExecutorPool({
    patches: [{ path: 'src/b.ts', oldString: 'missing', newString: 'x' }],
    allowedFiles: ['src/a.ts'],
    pmApproved: true,
    approvalScope: 'test rejected patch',
    safeExecutor: false,
    repoRoot: root,
    projectSlug: 'hermes',
  });

  assert.equal(result.status, 'error');
  assert.equal(result.workerJudge?.verdict, 'needs_pm_review');
  assert.equal(result.workerJudge?.rejectedPatches[0]?.reason, 'outside_allowed_files');
});

test('executor pool: validation-only safe command is executed', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hermes-executor-pool-command-'));
  writeFileSync(join(root, 'ok.js'), 'const ok = true;\n', 'utf8');
  const result = await runExecutorPool({
    patches: [],
    allowedFiles: ['ok.js'],
    pmApproved: true,
    approvalScope: 'test validation command',
    safeExecutor: true,
    commands: ['node --check ok.js'],
    repoRoot: root,
    projectSlug: 'hermes',
  });

  assert.equal(result.status, 'executed');
  assert.equal((result.commandsRun[0] as any).allowed, true);
  assert.equal((result.commandsRun[0] as any).exitCode, 0);
});
