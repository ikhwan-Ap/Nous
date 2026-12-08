// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { mapAcpActivity } from '../../architecture/src/lib/integrations/acp-activity';

const FIXTURE_PATH = join(
  process.cwd(),
  'src',
  'lib',
  '__fixtures__',
  'acp-wire',
  'git-sha-activity.json',
);

test('git-sha-activity.json fixture is accepted by mapAcpActivity with bounded SHA metadata', () => {
  const raw = readFileSync(FIXTURE_PATH, 'utf8');
  const fixture = JSON.parse(raw) as Record<string, unknown>;

  const result = mapAcpActivity(fixture, {
    projectId: 'nous',
    sessionId: 'sess-gitsha-01',
    receivedAt: '2026-12-07T00:00:00.000Z',
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;

  assert.equal(result.envelope.type, 'host:tool:completed');
  assert.equal(result.envelope.source, 'acp-host');
  assert.equal(result.envelope.subject.id, 'desktop.exec.gitsha01');

  const payload = result.envelope.payload;
  assert.equal(payload.label, 'Git snapshot');
  assert.equal(payload.toolName, 'git');
  assert.equal(payload.toolCategory, 'write');
  assert.equal(payload.baseSha, '1111111111111111111111111111111111111111');
  assert.equal(payload.headSha, '2222222222222222222222222222222222222222');
  assert.equal(payload.filesChangedCount, 2);
  assert.equal('path' in payload, false);
  assert.equal('diff' in payload, false);
  assert.equal('branch' in payload, false);
  assert.equal('subject' in payload, false);
});

test('mapAcpActivity rejects git snapshot payloads smuggling diff hunks or branch names', () => {
  const fixture = JSON.parse(readFileSync(FIXTURE_PATH, 'utf8')) as Record<string, unknown>;
  const scope = {
    projectId: 'nous',
    sessionId: 'sess-gitsha-01',
    receivedAt: '2026-12-07T00:00:00.000Z',
  };

  assert.deepEqual(
    mapAcpActivity({ ...fixture, diff: '+secret line' }, scope),
    { ok: false, reason: 'invalid_activity' },
  );
  assert.deepEqual(
    mapAcpActivity({ ...fixture, branch: 'feature/private' }, scope),
    { ok: false, reason: 'invalid_activity' },
  );
  assert.deepEqual(
    mapAcpActivity({ ...fixture, headSha: 'not-a-sha40' }, scope),
    { ok: false, reason: 'invalid_activity' },
  );
});
