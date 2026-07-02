import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, existsSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { syncDecisionRationale, loadRationaleStore, rationaleFor } from '../reporting/decision-rationale.js';

function writeDecisions(root: string, reason: string): void {
  const md = [
    '# Final Decisions',
    '',
    '### DEC-016 — Defer C-016',
    '',
    '```txt',
    'Date: 2026-06-06',
    'Status: active',
    'Scope: SmartPOS execution backlog',
    'Decision: C-016 deferred sampai PM activation.',
    `Reason: ${reason}`,
    '```',
    '',
  ].join('\n');
  writeFileSync(join(root, 'FINAL_DECISIONS.md'), md);
}

test('syncDecisionRationale adds new records on first run', () => {
  const root = mkdtempSync(join(tmpdir(), 'hermes-rationale-'));
  writeDecisions(root, 'Lahir dari agent drift setelah C-014/C-015.');
  const { store, result } = syncDecisionRationale(root, { write: true });
  assert.equal(result.added, 1);
  assert.equal(result.revised, 0);
  const rec = rationaleFor(store, 'DEC-016');
  assert.ok(rec);
  assert.equal(rec!.current.version, 1);
  assert.ok(existsSync(join(root, 'data', 'decision_rationale.json')));
});

test('syncDecisionRationale is idempotent when reason unchanged', () => {
  const root = mkdtempSync(join(tmpdir(), 'hermes-rationale-'));
  writeDecisions(root, 'Alasan tetap.');
  syncDecisionRationale(root, { write: true });
  const { result } = syncDecisionRationale(root, { write: true });
  assert.equal(result.added, 0);
  assert.equal(result.unchanged, 1);
});

test('syncDecisionRationale versions a revised decision (keeps history)', () => {
  const root = mkdtempSync(join(tmpdir(), 'hermes-rationale-'));
  writeDecisions(root, 'Alasan versi 1.');
  syncDecisionRationale(root, { write: true });
  writeDecisions(root, 'Alasan versi 2 setelah revisi PM.');
  const { store, result } = syncDecisionRationale(root, { write: true });
  assert.equal(result.revised, 1);
  const rec = rationaleFor(store, 'DEC-016')!;
  assert.equal(rec.current.version, 2);
  assert.equal(rec.history.length, 1);
  assert.match(rec.current.reason || '', /versi 2/);
  assert.match(rec.history[0].reason || '', /versi 1/);
});

test('loadRationaleStore returns empty when no file', () => {
  const root = mkdtempSync(join(tmpdir(), 'hermes-rationale-empty-'));
  const store = loadRationaleStore(root);
  assert.deepEqual(store.records, {});
});
