import test from 'node:test';
import assert from 'node:assert/strict';
import { buildProjectImportFromPath, detectProjectStack, validateAuditEvent, validateProjectImport, validateProjectPathImport, writeAuditEvent, readAuditEvents, controlRoomHealth, backupStatus, ingestAuditEventToMemory, learningLoopStatus, migrateLegacyAuditLedger, writeProjectRuntimeProfile, projectRuntimeProfilePath } from '../reporting/control-room.js';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

test('validateProjectImport accepts bounded metadata-only payload', () => {
  const input = validateProjectImport({
    slug: 'demo-project',
    name: 'Demo Project',
    topics: [{ topic: 'rbac', label: 'RBAC', authority: ['schema'], conflicts: [], nextAction: 'review', bootAllowlist: ['docs/rbac.md'] }],
  });
  assert.equal(input.slug, 'demo-project');
  assert.equal(input.topics[0].topic, 'rbac');
});

test('validateProjectImport rejects raw or invalid slug payloads', () => {
  assert.throws(() => validateProjectImport({ slug: '../bad', name: 'Bad', topics: [{ topic: 'x' }] }), /slug/);
  assert.throws(() => validateProjectImport({ slug: 'ok', name: 'Bad', topics: [] }), /topics/);
});

test('validateAuditEvent redacts session token and enforces severity', () => {
  const event = validateAuditEvent({ source: 'n8n', eventType: 'blocked', severity: 'high', summary: 'Blocked write', sessionToken: 'session-token-1234567890' });
  assert.equal(event.sessionToken, 'sess...7890');
  assert.throws(() => validateAuditEvent({ source: 'n8n', eventType: 'x', severity: 'bad', summary: 'x' }), /severity/);
});

test('detectProjectStack detects Laravel/PHP markers', () => {
  const hermesRoot = mkdtempSync(join(tmpdir(), 'hermes-stack-'));
  const projectRoot = join(hermesRoot, '..', 'demo-laravel');
  mkdirSync(join(projectRoot, 'app', 'Http'), { recursive: true });
  mkdirSync(join(projectRoot, 'routes'), { recursive: true });
  mkdirSync(join(projectRoot, 'Modules'), { recursive: true });
  writeFileSync(join(projectRoot, 'composer.json'), '{}');
  writeFileSync(join(projectRoot, 'artisan'), '');
  writeFileSync(join(projectRoot, 'routes', 'api.php'), '<?php');
  const info = detectProjectStack(hermesRoot, 'demo-laravel');
  assert.equal(info.stack, 'laravel');
  assert.ok(info.languages.includes('php'));
  assert.ok(info.frameworks.includes('laravel'));
  assert.ok(info.markers.includes('composer.json'));
});

test('buildProjectImportFromPath creates bounded metadata from local path', () => {
  const hermesRoot = mkdtempSync(join(tmpdir(), 'hermes-import-'));
  const projectRoot = join(hermesRoot, '..', 'demo-app');
  mkdirSync(projectRoot, { recursive: true });
  writeFileSync(join(projectRoot, 'package.json'), '{}');
  const input = validateProjectPathImport({ path: 'demo-app' });
  const output = buildProjectImportFromPath(hermesRoot, input);
  assert.equal(output.slug, 'demo-app');
  assert.equal(output.name, 'demo-app');
  assert.equal(output.stack.stack, 'javascript');
  assert.ok(output.topics.some((topic) => topic.topic === 'project'));
  assert.throws(() => buildProjectImportFromPath(hermesRoot, validateProjectPathImport({ path: hermesRoot })), /Hermes internal path/);
});

test('buildProjectImportFromPath accepts external read-only absolute roots and writes runtime profile', () => {
  const hermesRoot = mkdtempSync(join(tmpdir(), 'hermes-import-external-'));
  const externalRoot = mkdtempSync(join(tmpdir(), 'external-app-'));
  writeFileSync(join(externalRoot, 'package.json'), '{}');
  const output = buildProjectImportFromPath(hermesRoot, validateProjectPathImport({ path: externalRoot, slug: 'external-app' }));
  assert.equal(output.root, externalRoot);
  const profile = writeProjectRuntimeProfile(hermesRoot, output);
  assert.equal(profile, projectRuntimeProfilePath(hermesRoot, 'external-app'));
  assert.match(readFileSync(profile, 'utf8'), /external-readonly/);
});

test('audit ledger append and read works locally', () => {
  const root = mkdtempSync(join(tmpdir(), 'hermes-audit-'));
  const written = writeAuditEvent(root, { source: 'test', eventType: 'health', projectSlug: 'demo', severity: 'low', summary: 'ok', payload: { ok: true } });
  assert.equal(written.path, join(root, 'projects', 'demo', 'runtime', 'audit', 'ledger.jsonl'));
  assert.equal(written.aggregatePath, join(root, 'audit', 'ledger.jsonl'));
  const events = readAuditEvents(root, 1);
  const projectEvents = readAuditEvents(root, 1, 'demo');
  assert.equal(events.length, 1);
  assert.equal(projectEvents.length, 1);
  assert.equal(events[0].eventType, 'health');
  assert.equal(projectEvents[0].projectSlug, 'demo');
});

test('audit ledger migration backfills legacy aggregate idempotently', () => {
  const root = mkdtempSync(join(tmpdir(), 'hermes-audit-migrate-'));
  mkdirSync(join(root, 'audit'), { recursive: true });
  const legacy = [
    { ts: '2026-01-01T00:00:00.000Z', source: 'test', eventType: 'a', projectSlug: 'demo', severity: 'low', summary: 'one' },
    { ts: '2026-01-01T00:00:01.000Z', source: 'test', eventType: 'b', severity: 'low', summary: 'two' },
  ];
  writeFileSync(join(root, 'audit', 'ledger.jsonl'), legacy.map((event) => JSON.stringify(event)).join('\n') + '\n');
  const first = migrateLegacyAuditLedger(root, 'fallback');
  const second = migrateLegacyAuditLedger(root, 'fallback');
  assert.equal(first.read, 2);
  assert.equal(first.written, 2);
  assert.equal(second.written, 0);
  assert.equal(readAuditEvents(root, 10, 'demo').length, 1);
  assert.equal(readAuditEvents(root, 10, 'fallback').length, 1);
  assert.equal(readAuditEvents(root, 10).length, 2);
});

test('controlRoomHealth keeps read-only safety posture visible', () => {
  const root = mkdtempSync(join(tmpdir(), 'hermes-health-'));
  const health = controlRoomHealth(root, 'my-monorepo', 'postgresql://x:y@localhost:5432/db');
  assert.equal(health.activeProject, 'my-monorepo');
  assert.equal(health.safe, true);
});

test('backupStatus tolerates missing backup directory', () => {
  const root = mkdtempSync(join(tmpdir(), 'hermes-backup-'));
  assert.deepEqual(backupStatus(root), { exists: false, count: 0, newest: null, newestAgeHours: null });
});

test('ingestAuditEventToMemory is a safe no-op without databaseUrl', async () => {
  const outcome = await ingestAuditEventToMemory('', 'my-monorepo', { source: 'n8n', eventType: 'metrics', severity: 'low', summary: 'token metrics normal', payload: { totalCalls: 10 } });
  assert.equal(outcome.feedbackInserted, 0);
  assert.equal(outcome.knowledgeInserted, 0);
  assert.ok(outcome.skipped.includes('no_database_url'));
});

test('ingestAuditEventToMemory respects HERMES_LEARNING_LOOP_ENABLED=false', async () => {
  const prev = process.env.HERMES_LEARNING_LOOP_ENABLED;
  process.env.HERMES_LEARNING_LOOP_ENABLED = 'false';
  try {
    const outcome = await ingestAuditEventToMemory('postgresql://x:y@localhost:5432/db', 'my-monorepo', { source: 'n8n', eventType: 'blocked', severity: 'high', summary: 'blocked write' });
    assert.equal(outcome.enabled, false);
    assert.ok(outcome.skipped.includes('flag_disabled'));
  } finally {
    if (prev === undefined) delete process.env.HERMES_LEARNING_LOOP_ENABLED;
    else process.env.HERMES_LEARNING_LOOP_ENABLED = prev;
  }
});

test('learningLoopStatus reports disabled when flag off', async () => {
  const prev = process.env.HERMES_LEARNING_LOOP_ENABLED;
  process.env.HERMES_LEARNING_LOOP_ENABLED = 'false';
  const root = mkdtempSync(join(tmpdir(), 'hermes-loop-'));
  try {
    const status = await learningLoopStatus('', root, 'my-monorepo');
    assert.equal(status.enabled, false);
    assert.equal(status.status, 'disabled');
  } finally {
    if (prev === undefined) delete process.env.HERMES_LEARNING_LOOP_ENABLED;
    else process.env.HERMES_LEARNING_LOOP_ENABLED = prev;
  }
});

test('learningLoopStatus reports db_disconnected when enabled without databaseUrl', async () => {
  const prev = process.env.HERMES_LEARNING_LOOP_ENABLED;
  delete process.env.HERMES_LEARNING_LOOP_ENABLED;
  const root = mkdtempSync(join(tmpdir(), 'hermes-loop2-'));
  writeAuditEvent(root, { source: 'n8n', eventType: 'metrics', severity: 'low', summary: 'ok', payload: {} });
  try {
    const status = await learningLoopStatus('', root, 'my-monorepo');
    assert.equal(status.enabled, true);
    assert.equal(status.status, 'db_disconnected');
    assert.ok(status.auditEventsLast24h >= 1);
  } finally {
    if (prev !== undefined) process.env.HERMES_LEARNING_LOOP_ENABLED = prev;
  }
});
