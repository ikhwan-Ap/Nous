import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { parseWorkerContract, needsJudgeFromContracts, writeWorkerArtifact, applyWorkerPatches, restorePatchBackups, runSafeExecutorCommands, isSafeExecutorCommand } from '../worker-contract.js';

test('worker contract: parses fenced JSON and normalizes fields', () => {
  const parsed = parseWorkerContract('```json\n{"role":"executor","verdict":"pass","confidence":0.9,"files":["a.ts"],"patchIntent":["fix"],"commands":["git:diff-name-only"],"blockers":[],"needsJudge":false}\n```', 'executor');
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.equal(parsed.contract.verdict, 'PASS');
  assert.equal(parsed.contract.confidence, 0.9);
  assert.deepEqual(parsed.contract.files, ['a.ts']);
});

test('worker contract: invalid output triggers parse error', () => {
  const parsed = parseWorkerContract('not json', 'reviewer');
  assert.equal(parsed.ok, false);
});

test('worker contract: hard judge triggers on conflicts and low confidence', () => {
  assert.equal(needsJudgeFromContracts([
    { role: 'executor', verdict: 'PASS', confidence: 0.9, files: [], patchIntent: [], commands: [], patches: [], blockers: [], needsJudge: false },
    { role: 'reviewer', verdict: 'NEEDS_REVIEW', confidence: 0.9, files: [], patchIntent: [], commands: [], patches: [], blockers: ['x'], needsJudge: true },
  ], 0), true);
  assert.equal(needsJudgeFromContracts([
    { role: 'executor', verdict: 'PASS', confidence: 0.9, files: [], patchIntent: [], commands: [], patches: [], blockers: [], needsJudge: false },
  ], 0), false);
});

test('worker contract: writes artifacts to project-scoped worker scratch', () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-worker-contract-'));
  const path = writeWorkerArtifact(root, 'run/1', 'executor', 0, { ok: true }, 'test-project');
  assert.equal(existsSync(path), true);
  assert.match(path, /test-project/);
  assert.match(path, /worker-runs/);
  assert.doesNotMatch(path, /advisor-runs/);
});

test('worker contract: applies patch only inside allowed files', () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-worker-patch-'));
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'src', 'a.ts'), 'const value = 1;\n', 'utf8');
  const results = applyWorkerPatches([
    { path: 'src/a.ts', oldString: 'const value = 1;', newString: 'const value = 2;' },
    { path: 'src/b.ts', oldString: 'x', newString: 'y' },
  ], root, ['src/a.ts'], true);
  assert.deepEqual(results.map((r) => r.applied), [true, false]);
  assert.equal(readFileSync(join(root, 'src', 'a.ts'), 'utf8'), 'const value = 2;\n');
});

test('worker contract: restores patch backup on verifier failure', () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-worker-restore-'));
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'src', 'a.ts'), 'const value = 1;\n', 'utf8');
  const results = applyWorkerPatches([
    { path: 'src/a.ts', oldString: 'const value = 1;', newString: 'const value = 2;' },
  ], root, ['src/a.ts'], true, 'run1', 'test-project');
  assert.equal(readFileSync(join(root, 'src', 'a.ts'), 'utf8'), 'const value = 2;\n');
  assert.match(results[0]?.backupPath ?? '', /worker-runs/);
  assert.doesNotMatch(results[0]?.backupPath ?? '', /advisor-runs/);
  const restored = restorePatchBackups(results, root);
  assert.equal(restored[0]?.applied, true);
  assert.equal(readFileSync(join(root, 'src', 'a.ts'), 'utf8'), 'const value = 1;\n');
});

test('worker contract: blocks project-scoped command on wrong project', () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-worker-command-'));
  const result = runSafeExecutorCommands(['admin:type-check'], root, true, 'nous');
  assert.equal(result[0]?.stderrTail, 'command_not_allowed_for_project:nous');
});

test('worker contract: allows npm type-check scripts', () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-worker-command-'));
  const direct = runSafeExecutorCommands(['npm run type-check'], root, true, 'test-project');
  const scoped = runSafeExecutorCommands(['npm --prefix apps/admin run type-check'], root, true, 'test-project');
  assert.equal(direct[0]?.allowed, true);
  assert.equal(scoped[0]?.allowed, true);
});

test('worker contract: command allowlist rejects shell and flag injection without executing it', () => {
  assert.equal(isSafeExecutorCommand('npm test; node attacker.js'), false);
  assert.equal(isSafeExecutorCommand('npm run lint && node attacker.js'), false);
  assert.equal(isSafeExecutorCommand('git status | node attacker.js'), false);
  assert.equal(isSafeExecutorCommand('node --check ok.js > stolen.txt'), false);
  assert.equal(isSafeExecutorCommand('npm test\nnode attacker.js'), false);
  assert.equal(isSafeExecutorCommand('npm test $(node attacker.js)'), false);
  assert.equal(isSafeExecutorCommand('node --check %USERPROFILE%/attacker.js'), false);
  assert.equal(isSafeExecutorCommand('npm run build --prefix /other/package'), false);
  assert.equal(isSafeExecutorCommand('npm run lint --script-shell=/other/shell'), false);
  assert.equal(isSafeExecutorCommand('git diff --stat --output=/other/file HEAD'), false);
  assert.equal(isSafeExecutorCommand('npx tsc -p ../outside/tsconfig.json'), false);
  assert.equal(isSafeExecutorCommand('node --check ../outside.js'), false);
});

test('worker contract: scoped npm prefix must stay relative and bounded', () => {
  assert.equal(isSafeExecutorCommand('npm --prefix apps/admin run type-check'), true);
  assert.equal(isSafeExecutorCommand('npm --prefix ../outside run type-check'), false);
  assert.equal(isSafeExecutorCommand('npm --prefix /outside run type-check'), false);
  assert.equal(isSafeExecutorCommand('npm --prefix C:/outside run type-check'), false);
});

test('worker contract: runtime rejects a relative prefix symlink escaping repo root', () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-worker-prefix-'));
  const repo = join(root, 'repo');
  const outside = join(root, 'outside');
  try {
    mkdirSync(repo);
    mkdirSync(outside);
    writeFileSync(join(outside, 'package.json'), '{"scripts":{}}', 'utf8');
    symlinkSync(outside, join(repo, 'linked-outside'), 'junction');

    const [result] = runSafeExecutorCommands(
      ['npm --prefix linked-outside run type-check'],
      repo,
      true,
      'test-project',
    );
    assert.equal(result.allowed, false);
    assert.equal(result.exitCode, -1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('worker contract: applyWorkerPatches rejects sibling-prefix path traversal bypassing string startsWith', () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-worker-sibling-'));
  try {
    const container = join(root, 'container');
    const repoDir = join(container, 'root');
    const evilDir = join(container, 'root-evil');
    mkdirSync(repoDir, { recursive: true });
    mkdirSync(join(evilDir, 'src'), { recursive: true });
    writeFileSync(join(evilDir, 'src', 'a.ts'), 'old content', 'utf8');

    const results = applyWorkerPatches(
      [{ path: '../root-evil/src/a.ts', oldString: 'old content', newString: 'new content' }],
      repoDir,
      ['../root-evil/src/a.ts'],
      true,
    );
    assert.equal(results[0]?.applied, false);
    assert.match(results[0]?.reason ?? '', /traversal|containment|escape/i);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('worker contract: command allowlist keeps exact supported forms', () => {
  assert.equal(isSafeExecutorCommand('npm test'), true);
  assert.equal(isSafeExecutorCommand('npm run typecheck'), true);
  assert.equal(isSafeExecutorCommand('npm --prefix apps/admin run type-check'), true);
  assert.equal(isSafeExecutorCommand('npx tsc --noEmit'), true);
  assert.equal(isSafeExecutorCommand('npx tsc -p tsconfig.json'), true);
  assert.equal(isSafeExecutorCommand('node --check ok.js'), true);
  assert.equal(isSafeExecutorCommand('git status --short'), true);
  assert.equal(isSafeExecutorCommand('git diff --stat HEAD'), true);
  assert.equal(isSafeExecutorCommand('git diff --name-only HEAD~1'), true);
});
