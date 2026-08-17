import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { applyWorkerPatches, restorePatchBackups } from '../integrations/worker-contract.js';

// Synthetic only — never a real credential.
const SECRET = 'sk-ant-SYNTHETIC0000TESTONLY000000';
const ORIGINAL = `const cfg = {\n  apiKey: '${SECRET}',\n};\nconst value = 1;\n`;

test('patch results carry a backup pointer, never the pre-edit file body', () => {
  const root = mkdtempSync(join(tmpdir(), 'hermes-patch-backup-'));
  try {
    mkdirSync(join(root, 'src'), { recursive: true });
    writeFileSync(join(root, 'src', 'a.ts'), ORIGINAL, 'utf8');

    const results = applyWorkerPatches(
      [{ path: 'src/a.ts', oldString: 'const value = 1;', newString: 'const value = 2;' }],
      root,
      ['src/a.ts'],
      true,
      'run1',
      'my-monorepo',
    );
    assert.equal(results[0]?.applied, true);

    // Exactly what reaches durable storage:
    //   executor-job-persistence.ts:83  UPDATE executor_jobs SET result=$2::jsonb
    //   executor-runner.ts:127/138      {jobId}.result.json + StoredJob.result
    const persisted = JSON.stringify(results);
    assert.ok(!persisted.includes(SECRET), 'persisted result leaks the synthetic secret');
    assert.ok(!persisted.includes('apiKey'), 'persisted result leaks pre-edit file body');
    assert.match(results[0]?.backupDigest ?? '', /^[a-f0-9]{64}$/, 'no digest recorded');

    // Rollback capability must survive the redaction.
    const restored = restorePatchBackups(results, root);
    assert.equal(restored[0]?.applied, true);
    assert.equal(readFileSync(join(root, 'src', 'a.ts'), 'utf8'), ORIGINAL);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
