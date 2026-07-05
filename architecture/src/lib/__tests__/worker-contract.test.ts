import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { parseWorkerContract, needsJudgeFromContracts, writeWorkerArtifact, applyWorkerPatches, restorePatchBackups, runSafeExecutorCommands } from '../integrations/worker-contract.js';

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

test('worker contract: writes artifact file under project slug evidence advisor-runs', () => {
  const root = mkdtempSync(join(tmpdir(), 'hermes-worker-contract-'));
  const path = writeWorkerArtifact(root, 'run/1', 'executor', 0, { ok: true }, 'my-monorepo');
  assert.equal(existsSync(path), true);
  assert.match(path, /my-monorepo/);
  assert.match(path, /advisor-runs/);
});

test('worker contract: applies patch only inside allowed files', () => {
  const root = mkdtempSync(join(tmpdir(), 'hermes-worker-patch-'));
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
  const root = mkdtempSync(join(tmpdir(), 'hermes-worker-restore-'));
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'src', 'a.ts'), 'const value = 1;\n', 'utf8');
  const results = applyWorkerPatches([
    { path: 'src/a.ts', oldString: 'const value = 1;', newString: 'const value = 2;' },
  ], root, ['src/a.ts'], true, 'run1', 'my-monorepo');
  assert.equal(readFileSync(join(root, 'src', 'a.ts'), 'utf8'), 'const value = 2;\n');
  const restored = restorePatchBackups(results, root);
  assert.equal(restored[0]?.applied, true);
  assert.equal(readFileSync(join(root, 'src', 'a.ts'), 'utf8'), 'const value = 1;\n');
});

test('worker contract: blocks project-scoped command on wrong project', () => {
  const root = mkdtempSync(join(tmpdir(), 'hermes-worker-command-'));
  const result = runSafeExecutorCommands(['admin:type-check'], root, true, 'hermes');
  assert.equal(result[0]?.stderrTail, 'command_not_allowed_for_project:hermes');
});

test('worker contract: allows npm type-check scripts', () => {
  const root = mkdtempSync(join(tmpdir(), 'hermes-worker-command-'));
  const direct = runSafeExecutorCommands(['npm run type-check'], root, true, 'my-monorepo');
  const scoped = runSafeExecutorCommands(['npm --prefix apps/admin run type-check'], root, true, 'my-monorepo');
  assert.equal(direct[0]?.allowed, true);
  assert.equal(scoped[0]?.allowed, true);
});
