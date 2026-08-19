import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { dashboardEvidencePayload, dashboardPlansPayload } from '../dashboard-payloads.js';

test('dashboardPlansPayload does not project removed product-era tags', () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-dashboard-plans-'));
  try {
    const plansDir = join(root, 'docs', 'plans');
    mkdirSync(plansDir, { recursive: true });
    writeFileSync(join(plansDir, 'history.md'), '# Historical plan\nComposer and advisor notes.\n', 'utf8');

    const payload = dashboardPlansPayload(root) as { plans: Array<{ tags: string[] }> };
    assert.deepEqual(payload.plans[0]?.tags, []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('dashboardEvidencePayload reads project runtime evidence, not legacy Nous evidence', () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-dashboard-evidence-'));
  try {
    const runtimeDir = join(root, 'projects', 'nous', 'runtime', 'evidence', 'tool-outputs');
    const legacyDir = join(root, 'Nous', 'evidence');
    mkdirSync(runtimeDir, { recursive: true });
    mkdirSync(legacyDir, { recursive: true });
    writeFileSync(join(runtimeDir, 'new.json'), '{"status":"runtime-evidence"}', 'utf8');
    writeFileSync(join(legacyDir, 'old.json'), '{"status":"legacy-evidence"}', 'utf8');

    const payload = dashboardEvidencePayload(root) as { count: number; items: Array<{ relativePath: string; preview: string }> };
    assert.equal(payload.count, 1);
    assert.equal(payload.items[0]?.relativePath, 'projects/nous/runtime/evidence/tool-outputs/new.json');
    assert.match(payload.items[0]?.preview || '', /runtime-evidence/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
