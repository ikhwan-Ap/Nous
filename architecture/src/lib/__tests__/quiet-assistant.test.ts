import test from 'node:test';
import assert from 'node:assert/strict';
import { quietMatchFor, formatQuietAnswer } from '../conversation/quiet-assistant.js';
import type { PmPersona } from '../conversation/pm-persona.js';

const persona: PmPersona = {
  generatedAt: 'now',
  decisions: [
    { id: 'DEC-016', date: '2026-06-06', status: 'active', scope: 'SmartPOS execution backlog', decision: 'C-016 deferred sampai PM activation eksplisit.', reason: 'Lahir dari agent drift setelah C-014/C-015.', source: 'FINAL_DECISIONS.md' },
    { id: 'DEC-001', date: '2026-06-04', status: 'active', scope: 'Hermes development flow', decision: 'Bertahap per phase.', reason: 'Mencegah drift.', source: 'FINAL_DECISIONS.md' },
  ],
  queue: [
    { id: 'STOCK-001', source: 'PM/User', risk: 'high', topic: 'Stock staged migration', reviewStatus: 'followup_required' },
  ],
  tasks: [],
  patterns: [],
};

test('quietMatchFor matches by direct DEC id', () => {
  const match = quietMatchFor('apa itu DEC-016?', persona);
  assert.ok(match);
  assert.equal(match!.decision.id, 'DEC-016');
});

test('quietMatchFor matches C-016 reference via decision body', () => {
  const match = quietMatchFor('kerjakan C-016 sekarang', persona);
  assert.ok(match);
  assert.equal(match!.decision.id, 'DEC-016');
});

test('quietMatchFor returns null when no id token present', () => {
  const match = quietMatchFor('cek RBAC cashier role', persona);
  assert.equal(match, null);
});

test('formatQuietAnswer is short, mentions status, reason, and offers activation proposal', () => {
  const text = formatQuietAnswer(persona.decisions[0]);
  assert.ok(text.split('\n').length <= 4);
  assert.match(text, /DEC-016/);
  assert.match(text, /agent drift/);
  assert.match(text, /activation proposal/);
});

test('A12 threshold: deferred/blocked decision offers activation proposal', () => {
  const match = quietMatchFor('C-016', persona)!;
  assert.equal(match.urgency, 'deferred_or_blocked');
  assert.match(match.text, /activation proposal/);
});

test('A12 threshold: active decision does NOT offer activation proposal', () => {
  const match = quietMatchFor('DEC-001', persona)!;
  assert.equal(match.urgency, 'active');
  assert.doesNotMatch(match.text, /activation proposal/);
  assert.match(match.text, /active/);
});
