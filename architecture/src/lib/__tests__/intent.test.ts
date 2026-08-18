import test from 'node:test';
import assert from 'node:assert/strict';
import { classify, response, type IntentResponseDeps } from '../conversation/intent.js';

test('classifies next action', () => {
  assert.equal(classify('apa yang harus dilakukan sekarang'), 'next');
});

test('classifies readiness', () => {
  assert.equal(classify('cek skor readiness nous'), 'readiness');
});

test('classifies stock context when source terms exist', () => {
  assert.equal(classify('ambil konteks audit stock'), 'stock_context');
});

test('classifies stock generally', () => {
  assert.equal(classify('masalah stok'), 'stock');
});

test('classifies decisions', () => {
  assert.equal(classify('cek decision queue'), 'decisions');
});

test('classifies risk', () => {
  assert.equal(classify('apa risiko utama'), 'risk');
});

test('falls back to null for unrelated text so caller can route to nousV2', () => {
  assert.equal(classify('kalimat random tidak jelas'), null);
});

test('returns null for short greetings so they do not force an intent', () => {
  for (const greeting of ['hi', 'helo', 'halo', 'p', 'yo', 'oke', 'pagi', 'sip']) {
    assert.equal(classify(greeting), null, `"${greeting}" must not be forced into an intent`);
  }
});

test('explicit help keyword still resolves to help', () => {
  assert.equal(classify('help'), 'help');
  assert.equal(classify('bantuan'), 'help');
  assert.equal(classify('menu'), 'help');
});

test('status response derives mode from deterministic runtimeMode, not root NOUS_DASHBOARD.md', () => {
  const readMemoryCalledWith: string[] = [];
  const deps: IntentResponseDeps = {
    defaultModel: 'Nous-Fast',
    ragModel: 'Nous-Fast',
    auditModel: 'Nous-Fast',
    plannerModel: 'Nous-Fast',
    projectSlug: 'my-monorepo',
    runtimeMode: (enabled?: boolean) => (enabled ? 'analysis_with_policy' : 'analysis_only_read_only'),
    readMemory: (relativePath) => {
      readMemoryCalledWith.push(relativePath);
      if (relativePath === 'TASK_LEDGER.md') return '\n## Telegram Assistant Tasks\n| ID | Task | Status | Risk |\n|---|---|---|---|\n| TG-A-001 | Sample | verified | low |\n';
      return 'not found';
    },
    tableRows: (value: string) => value.split('\n').filter((line) => line.startsWith('|') && !line.includes('---')).map((line) => line.split('|').slice(1, -1).map((cell) => cell.trim())),
    taskRowsFrom: () => [],
    activeTasks: () => [],
    activeRisks: () => [],
  };
  const status = response('status', deps);
  assert.match(status, /Mode: analysis_only_read_only/);
  assert.ok(!readMemoryCalledWith.some((path) => path === 'NOUS_DASHBOARD.md'), `status response must not read NOUS_DASHBOARD.md; read: ${readMemoryCalledWith.join(', ')}`);
});

test('status response surfaces analysis_with_policy mode when runtime is enabled', () => {
  const deps: IntentResponseDeps = {
    defaultModel: 'Nous-Fast',
    ragModel: 'Nous-Fast',
    auditModel: 'Nous-Fast',
    plannerModel: 'Nous-Fast',
    projectSlug: 'my-monorepo',
    runtimeMode: () => 'analysis_with_policy',
    readMemory: () => 'not found',
    tableRows: () => [],
    taskRowsFrom: () => [],
    activeTasks: () => [],
    activeRisks: () => [],
  };
  assert.match(response('status', deps), /Mode: analysis_with_policy/);
});
