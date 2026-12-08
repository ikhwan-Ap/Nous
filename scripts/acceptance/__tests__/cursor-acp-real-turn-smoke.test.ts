// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  PROMPT_MARKER,
  acquireFrontendDist,
  classifyCursorAuthProbe,
  countPayloadLeaks,
  cursorAgentPids,
  isCursorAgentCommand,
  leakedPids,
  parseTurnMetrics,
  pickCheapestCursorModel,
  redactCargoTail,
  releaseFrontendDist,
  throwawayPgEnv,
  turnSucceeded,
} from '../cursor-acp-real-turn-smoke.js';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const fixturePath = join(repoRoot, 'src/integrations/cursor/__fixtures__/cursor-init-new.jsonl');

function advertisedModels(): string[] {
  const line = readFileSync(fixturePath, 'utf8')
    .split('\n')
    .find((row) => row.includes('"availableModels"') && row.includes('"configOptions"'));
  assert.ok(line, 'cursor-init-new.jsonl session/new result');
  const parsed = JSON.parse(line) as {
    result?: { models?: { availableModels?: Array<{ modelId?: string }> } };
  };
  const models = parsed.result?.models?.availableModels?.map((item) => item.modelId ?? '') ?? [];
  assert.ok(models.includes('composer-2.5[fast=true]'));
  assert.ok(models.includes('default[]'));
  return models.filter((model) => model.length > 0);
}

test('pickCheapestCursorModel keeps the exact bracketed composer slug from the wire fixture', () => {
  const chosen = pickCheapestCursorModel(advertisedModels());
  assert.equal(chosen, 'composer-2.5[fast=true]');
  assert.equal(chosen?.includes('['), true);
  assert.notEqual(chosen, 'composer-2.5');
});

test('pickCheapestCursorModel falls through preferred slugs without stripping brackets', () => {
  assert.equal(
    pickCheapestCursorModel([
      'grok-4.7[context=256k,reasoning_effort=high,fast=true]',
      'gemini-4-hydrogen[context=300k,reasoning_effort=high]',
      'default[]',
    ]),
    'gemini-4-hydrogen[context=300k,reasoning_effort=high]',
  );
  assert.equal(
    pickCheapestCursorModel([
      'default[]',
      'grok-4.6[effort=high,fast=true]',
      'gpt-5.3-codex[reasoning=medium,fast=false]',
    ]),
    'grok-4.6[effort=high,fast=true]',
  );
  assert.equal(pickCheapestCursorModel(['default[]']), 'default[]');
  assert.equal(pickCheapestCursorModel(['composer-2.5']), null);
  assert.equal(pickCheapestCursorModel([]), null);
});

test('the SQL raw-leak checker catches the prompt marker and passes bounded rows', () => {
  const clean = [
    { label: 'Session started', harness: 'cursor-agent', status: 'running', byteCount: 0 },
    { label: 'Agent reply', harness: 'cursor-agent', status: 'completed', outcome: 'succeeded', byteCount: 14 },
  ];
  assert.equal(countPayloadLeaks(clean, [PROMPT_MARKER, 'Reply with exactly']), 0);
  const leaked = [
    ...clean,
    { label: 'Agent reply', text: `Reply with exactly: ${PROMPT_MARKER}` },
  ];
  assert.equal(countPayloadLeaks(leaked, [PROMPT_MARKER]), 1);
  assert.equal(countPayloadLeaks([JSON.stringify({ note: PROMPT_MARKER })], [PROMPT_MARKER]), 1);
  assert.equal(countPayloadLeaks([{ nested: { assistant: PROMPT_MARKER } }], [PROMPT_MARKER]), 1);
});

test('PID reap assertions count cursor-agent and ignore the smoke script', () => {
  const rows = [
    { pid: 10, command: '/usr/local/bin/cursor-agent acp' },
    { pid: 11, command: 'node scripts/acceptance/cursor-acp-real-turn-smoke.ts --confirm-real-cursor-turn' },
    { pid: 12, command: '/tmp/nous-acp-mock/bin/cursor-agent acp' },
  ];
  assert.equal(isCursorAgentCommand(rows[0].command), true);
  assert.equal(isCursorAgentCommand(rows[1].command), false);
  assert.deepEqual(cursorAgentPids(rows), [10, 12]);
  assert.deepEqual(leakedPids([10], [10, 12]), [12]);
  assert.deepEqual(leakedPids([10, 12], [10]), []);
  assert.deepEqual(leakedPids([], []), []);
});

test('turn metrics parse the sanitized line and ignore surrounding cargo output', () => {
  const output = [
    'running 1 test',
    'NOUS_ACP_TURN_METRICS {"executionId":"desktop.exec.1","model":"composer-2.5[fast=true]","status":"waiting","outcome":"succeeded","bytes":14}',
    'test result: ok',
  ].join('\n');
  assert.deepEqual(parseTurnMetrics(output), {
    executionId: 'desktop.exec.1',
    model: 'composer-2.5[fast=true]',
    status: 'waiting',
    outcome: 'succeeded',
    bytes: 14,
  });
  assert.equal(parseTurnMetrics('no metrics'), null);
});

test('a succeeded turn requires assistant bytes', () => {
  const metrics = {
    executionId: 'desktop.exec.1',
    model: 'composer-2.5[fast=true]',
    status: 'waiting',
    outcome: 'succeeded',
    bytes: 14,
  };
  assert.equal(turnSucceeded(metrics), true);
  assert.equal(turnSucceeded({ ...metrics, bytes: 0 }), false);
  assert.equal(turnSucceeded({ ...metrics, outcome: 'failed' }), false);
});

test('the smoke runner creates a temporary dist and does not remove one it did not create', () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-dist-lease-'));
  try {
    const created = acquireFrontendDist(root);
    assert.equal(created.created, true);
    assert.equal(existsSync(created.path), true);
    releaseFrontendDist(created);
    assert.equal(existsSync(created.path), false);

    mkdirSync(join(root, 'dist'));
    writeFileSync(join(root, 'dist', 'index.html'), '<!doctype html>');
    const existing = acquireFrontendDist(root);
    assert.equal(existing.created, false);
    releaseFrontendDist(existing);
    assert.equal(existsSync(join(root, 'dist', 'index.html')), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('throwaway pg env keeps an explicit NOUS_PG_BIN and leaves discovery unset', () => {
  const kept = throwawayPgEnv({ NOUS_PG_BIN: '/usr/lib/postgresql/17/bin', PATH: '/bin' }, '/tmp/pg');
  assert.equal(kept.NOUS_PG_BIN, '/usr/lib/postgresql/17/bin');
  assert.equal(kept.NOUS_PG_DATA_DIR, '/tmp/pg');
  const discovered = throwawayPgEnv({ PATH: '/bin' }, '/tmp/pg');
  assert.equal(Object.hasOwn(discovered, 'NOUS_PG_BIN'), false);
  assert.equal(discovered.NOUS_PG_DATA_DIR, '/tmp/pg');
});

test('cargo failure tails drop database URLs and stay bounded', () => {
  const url = 'postgresql://nous_acceptance:nous_acceptance_password@127.0.0.1:55433/nous_acceptance';
  const tail = redactCargoTail(`${'x'.repeat(900)}\n${url}\nfrontendDist missing`);
  assert.equal(tail.includes(url), false);
  assert.equal(tail.includes('[redacted-url]'), true);
  assert.ok(tail.length <= 800);
  assert.equal(tail.endsWith('frontendDist missing'), true);
});

test('auth probe classification treats negative login phrases before positive ones', () => {
  assert.equal(classifyCursorAuthProbe('You are not logged in'), 'auth_required');
  assert.equal(classifyCursorAuthProbe('login required'), 'auth_required');
  assert.equal(classifyCursorAuthProbe('auth_required'), 'auth_required');
  assert.equal(classifyCursorAuthProbe('Logged in as owner'), 'signed_in');
  assert.equal(classifyCursorAuthProbe(''), 'unknown');
});
