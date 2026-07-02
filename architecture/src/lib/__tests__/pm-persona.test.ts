import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { buildPmPersona, pmPersonaContextBlock } from '../conversation/pm-persona.js';

function fakeRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'hermes-pm-persona-'));
  const finalDecisions = [
    '# Final Decisions',
    '',
    '### DEC-001 — Hermes dikembangkan bertahap sesuai phase',
    '',
    '```txt',
    'Date: 2026-06-04',
    'Decider: PM/User',
    'Status: active',
    'Scope: Hermes development flow',
    'Decision: Hermes wajib dikembangkan berurutan dari Phase 0, lalu Phase 1, lalu Phase 2.',
    'Reason: Mencegah agent berkembang tidak sesuai architecture pack.',
    'Constraints: Action Brain dan auto-patch tidak boleh dianggap aktif sebelum gate Phase 0-2 lulus.',
    'Review trigger: Phase 0 gate lulus.',
    '```',
    '',
    '### DEC-016 — Defer C-016 backlog SmartPOS',
    '',
    '```txt',
    'Date: 2026-06-06',
    'Decider: PM',
    'Status: active',
    'Scope: SmartPOS execution backlog',
    'Decision: C-016 deferred sampai PM activation eksplisit; jangan mulai dari label backlog.',
    'Reason: Lahir dari agent drift setelah C-014/C-015. Backward-compat default off.',
    '```',
    '',
  ].join('\n');
  writeFileSync(join(root, 'FINAL_DECISIONS.md'), finalDecisions);
  writeFileSync(join(root, 'HERMES_MISSION_BOUNDARY.md'), 'Anti-drift: jangan mulai eksekusi backlog tanpa aktivasi PM.\n');
  return root;
}

test('buildPmPersona parses DEC-001 and DEC-016 from FINAL_DECISIONS.md', () => {
  const root = fakeRoot();
  const persona = buildPmPersona(root);
  const ids = persona.decisions.map((d) => d.id).sort();
  assert.deepEqual(ids, ['DEC-001', 'DEC-016']);
  const dec016 = persona.decisions.find((d) => d.id === 'DEC-016')!;
  assert.match(dec016.reason || '', /agent drift/);
});

test('buildPmPersona derives expected PM patterns from corpus', () => {
  const root = fakeRoot();
  const persona = buildPmPersona(root);
  const joined = persona.patterns.map((p) => p.pattern).join(' | ');
  assert.match(joined, /bertahap|phase/i);
  assert.match(joined, /defer/i);
  assert.match(joined, /aktivasi PM|drift/i);
});

test('pmPersonaContextBlock returns short multi-line block', () => {
  const root = fakeRoot();
  const persona = buildPmPersona(root);
  const text = pmPersonaContextBlock(persona);
  assert.match(text, /Pola keputusan PM/);
  assert.ok(text.split('\n').length >= 2);
});

test('pmPersonaContextBlock empty when no patterns', () => {
  const text = pmPersonaContextBlock({ generatedAt: 'now', decisions: [], queue: [], tasks: [], patterns: [] });
  assert.equal(text, '');
});

test('buildPmPersona reads PM_DECISION_QUEUE entries', () => {
  const root = fakeRoot();
  const queue = [
    '# PM Decision Queue',
    '| Time | Source | Decision ID | Risk | Topic | Review Status |',
    '|---|---|---|---|---|---|',
    '| 2026-06-05 | PM/User | STOCK-001 | high | Stock staged migration | followup_required |',
    '| 2026-06-05 | PM/User | TG-001 | medium | Telegram config | followup_required |',
    '',
  ].join('\n');
  writeFileSync(join(root, 'PM_DECISION_QUEUE.md'), queue);
  const persona = buildPmPersona(root, { noCache: true });
  const ids = persona.queue.map((q) => q.id).sort();
  assert.deepEqual(ids, ['STOCK-001', 'TG-001']);
});

test('buildPmPersona reads TASK_LEDGER entries', () => {
  const root = fakeRoot();
  const ledger = [
    '# Task Ledger',
    '| ID | Title | Status | Risk |',
    '|---|---|---|---|',
    '| T-001 | Audit RBAC cashier | done | low |',
    '| TG-TASK-20260605 | Sync Telegram config | needs_approval | medium |',
    '',
  ].join('\n');
  writeFileSync(join(root, 'TASK_LEDGER.md'), ledger);
  const persona = buildPmPersona(root, { noCache: true });
  assert.ok(persona.tasks.some((t) => t.id === 'T-001'));
  assert.ok(persona.tasks.some((t) => t.id === 'TG-TASK-20260605'));
});

test('buildPmPersona caches identical signature', () => {
  const root = fakeRoot();
  const a = buildPmPersona(root);
  const b = buildPmPersona(root);
  assert.equal(a, b, 'should return cached instance when files unchanged');
});
