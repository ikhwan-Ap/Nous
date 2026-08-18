import test from 'node:test';
import assert from 'node:assert/strict';
import {
  linkSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { execFileSync, spawn } from 'child_process';
import { once } from 'node:events';
import { runExecutorPool } from '../persistence/executor-pool.js';
import {
  dispatchExecutorJob,
  getExecutorJobStatus,
  listExecutorJobs,
  writeExecutorJobStatus,
} from '../persistence/executor-dispatch.js';

function initGit(root: string): void {
  execFileSync('git', ['init'], { cwd: root, stdio: 'ignore' });
  execFileSync('git', ['add', '.'], { cwd: root, stdio: 'ignore' });
}

test('executor status publication replaces rather than mutates the prior JSON snapshot', () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-executor-status-'));
  const path = join(root, 'status.json');
  const priorPath = join(root, 'prior.json');
  const queued = JSON.stringify({ jobId: 'exec-1', status: 'queued' });
  writeFileSync(path, queued, 'utf8');
  linkSync(path, priorPath);

  writeExecutorJobStatus(path, { jobId: 'exec-1', status: 'finished' });

  assert.equal(readFileSync(priorPath, 'utf8'), queued);
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), {
    jobId: 'exec-1',
    status: 'finished',
  });
});

test('executor status publication retries a transient Windows sharing violation', async () => {
  if (process.platform !== 'win32') return;
  const root = mkdtempSync(join(tmpdir(), 'nous-executor-status-lock-'));
  const path = join(root, 'status.json');
  writeFileSync(path, '{"status":"queued"}', 'utf8');
  const child = spawn(process.execPath, [
    '-e',
    `const fs=require('fs');const fd=fs.openSync(${JSON.stringify(path)},'r');process.stdout.write('ready\\n');setTimeout(()=>{fs.closeSync(fd);process.exit(0)},25)`,
  ], { stdio: ['ignore', 'pipe', 'ignore'] });
  await once(child.stdout!, 'data');

  writeExecutorJobStatus(path, { status: 'finished' });

  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), { status: 'finished' });
  await once(child, 'exit');
});

test('executor pool: applies allowed direct patch and returns first-class workerJudge', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-executor-pool-'));
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'src', 'a.ts'), 'const value = 1;\n', 'utf8');
  initGit(root);

  const result = await runExecutorPool({
    patches: [{ path: 'src/a.ts', oldString: 'const value = 1;', newString: 'const value = 2;' }],
    allowedFiles: ['src/a.ts'],
    pmApproved: true,
    approvalScope: 'test direct patch',
    safeExecutor: false,
    repoRoot: root,
    projectSlug: 'nous',
  });

  assert.equal(result.status, 'executed');
  assert.equal(result.workerJudge?.verdict, 'clean');
  assert.equal(result.workerJudge?.appliedPatches.length, 1);
  assert.equal(readFileSync(join(root, 'src', 'a.ts'), 'utf8'), 'const value = 2;\n');
});

test('executor pool: rejected patch is surfaced in workerJudge', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-executor-pool-reject-'));
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'src', 'a.ts'), 'const value = 1;\n', 'utf8');
  initGit(root);

  const result = await runExecutorPool({
    patches: [{ path: 'src/b.ts', oldString: 'missing', newString: 'x' }],
    allowedFiles: ['src/a.ts'],
    pmApproved: true,
    approvalScope: 'test rejected patch',
    safeExecutor: false,
    repoRoot: root,
    projectSlug: 'nous',
  });

  assert.equal(result.status, 'error');
  assert.equal(result.workerJudge?.verdict, 'needs_pm_review');
  assert.equal(result.workerJudge?.rejectedPatches[0]?.reason, 'outside_allowed_files');
});

test('executor pool: validation-only safe command is executed', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-executor-pool-command-'));
  writeFileSync(join(root, 'ok.js'), 'const ok = true;\n', 'utf8');
  initGit(root);
  const result = await runExecutorPool({
    patches: [],
    allowedFiles: ['ok.js'],
    pmApproved: true,
    approvalScope: 'test validation command',
    safeExecutor: true,
    commands: ['node --check ok.js'],
    repoRoot: root,
    projectSlug: 'nous',
  });

  assert.equal(result.status, 'executed');
  assert.equal((result.commandsRun[0] as any).allowed, true);
  assert.equal((result.commandsRun[0] as any).exitCode, 0);
});

test('executor dispatch: returns queued immediately and finishes in detached runner', async () => {
  const nousRoot = mkdtempSync(join(tmpdir(), 'nous-executor-dispatch-'));
  const repoRoot = mkdtempSync(join(tmpdir(), 'nous-executor-dispatch-repo-'));
  mkdirSync(join(repoRoot, 'src'), { recursive: true });
  writeFileSync(join(repoRoot, 'src', 'a.ts'), 'const value = 1;\n', 'utf8');
  initGit(repoRoot);

  const started = Date.now();
  const dispatched = await dispatchExecutorJob({
    task: 'test detached dispatch',
    patches: [{ path: 'src/a.ts', oldString: 'const value = 1;', newString: 'const value = 2;' }],
    allowedFiles: ['src/a.ts'],
    pmApproved: true,
    approvalScope: 'test detached dispatch',
    safeExecutor: false,
    repoRoot,
    nousRoot,
    projectSlug: 'dispatch-test',
  });

  assert.equal(dispatched.status, 'queued');
  assert.equal(dispatched.statusTool, 'job_status');
  assert.equal(dispatched.task.status, 'working');
  assert.equal(dispatched.pollIntervalMs, 5000);
  assert.ok(Date.now() - started < 1000);

  let status = getExecutorJobStatus(dispatched.jobId, nousRoot) as any;
  for (let i = 0; i < 80 && status.status !== 'finished' && status.status !== 'failed'; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    status = getExecutorJobStatus(dispatched.jobId, nousRoot) as any;
  }

  assert.equal(status.status, 'finished');
  assert.equal(status.task.status, 'completed');
  assert.equal(status.progress.phase, 'completed');
  assert.equal(status.result.status, 'executed');
  assert.equal(readFileSync(join(repoRoot, 'src', 'a.ts'), 'utf8'), 'const value = 2;\n');
  assert.match(status.resultPath, /projects.*dispatch-test.*runtime.*evidence.*executor-jobs.*result\.json/);
  assert.equal(listExecutorJobs(nousRoot, 5)[0].jobId, dispatched.jobId);
});
