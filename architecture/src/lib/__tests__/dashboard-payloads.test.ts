import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { dashboardEvidencePayload } from '../reporting/dashboard-payloads.js';

test('dashboardEvidencePayload reads project runtime evidence, not legacy Hermes evidence', () => {
  const root = mkdtempSync(join(tmpdir(), 'hermes-dashboard-evidence-'));
  try {
    const runtimeDir = join(root, 'projects', 'hermes', 'runtime', 'evidence', 'tool-outputs');
    const legacyDir = join(root, 'Hermes', 'evidence');
    mkdirSync(runtimeDir, { recursive: true });
    mkdirSync(legacyDir, { recursive: true });
    writeFileSync(join(runtimeDir, 'new.json'), '{"status":"runtime-evidence"}', 'utf8');
    writeFileSync(join(legacyDir, 'old.json'), '{"status":"legacy-evidence"}', 'utf8');

    const payload = dashboardEvidencePayload(root) as { count: number; items: Array<{ relativePath: string; preview: string }> };
    assert.equal(payload.count, 1);
    assert.equal(payload.items[0]?.relativePath, 'projects/hermes/runtime/evidence/tool-outputs/new.json');
    assert.match(payload.items[0]?.preview || '', /runtime-evidence/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
