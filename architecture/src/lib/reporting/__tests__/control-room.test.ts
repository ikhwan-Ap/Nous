import test from 'node:test';
import assert from 'node:assert/strict';
import { buildProjectImportFromPath, detectProjectStack, validateAuditEvent, validateProjectImport, validateProjectPathImport, writeAuditEvent, readAuditEvents, readAuditEventsResult, controlRoomHealth, backupStatus, migrateLegacyAuditLedger, writeProjectRuntimeProfile, projectRuntimeProfilePath } from '../control-room.js';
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
  const nousRoot = mkdtempSync(join(tmpdir(), 'nous-stack-'));
  const projectRoot = join(nousRoot, '..', 'demo-laravel');
  mkdirSync(join(projectRoot, 'app', 'Http'), { recursive: true });
  mkdirSync(join(projectRoot, 'routes'), { recursive: true });
  mkdirSync(join(projectRoot, 'Modules'), { recursive: true });
  writeFileSync(join(projectRoot, 'composer.json'), '{}');
  writeFileSync(join(projectRoot, 'artisan'), '');
  writeFileSync(join(projectRoot, 'routes', 'api.php'), '<?php');
  const info = detectProjectStack(nousRoot, 'demo-laravel');
  assert.equal(info.stack, 'laravel');
  assert.ok(info.languages.includes('php'));
  assert.ok(info.frameworks.includes('laravel'));
  assert.ok(info.markers.includes('composer.json'));
});

test('buildProjectImportFromPath creates bounded metadata from local path', () => {
  const nousRoot = mkdtempSync(join(tmpdir(), 'nous-import-'));
  const projectRoot = join(nousRoot, '..', 'demo-app');
  mkdirSync(projectRoot, { recursive: true });
  writeFileSync(join(projectRoot, 'package.json'), '{}');
  const input = validateProjectPathImport({ path: 'demo-app' });
  const output = buildProjectImportFromPath(nousRoot, input);
  assert.equal(output.slug, 'demo-app');
  assert.equal(output.name, 'demo-app');
  assert.equal(output.stack.stack, 'javascript');
  assert.ok(output.topics.some((topic) => topic.topic === 'project'));
  assert.throws(() => buildProjectImportFromPath(nousRoot, validateProjectPathImport({ path: nousRoot })), /Nous internal path/);
});

test('buildProjectImportFromPath accepts external read-only absolute roots and writes runtime profile', () => {
  const nousRoot = mkdtempSync(join(tmpdir(), 'nous-import-external-'));
  const externalRoot = mkdtempSync(join(tmpdir(), 'external-app-'));
  writeFileSync(join(externalRoot, 'package.json'), '{}');
  const output = buildProjectImportFromPath(nousRoot, validateProjectPathImport({ path: externalRoot, slug: 'external-app' }));
  assert.equal(output.root, externalRoot);
  const profile = writeProjectRuntimeProfile(nousRoot, output);
  assert.equal(profile, projectRuntimeProfilePath(nousRoot, 'external-app'));
  assert.match(readFileSync(profile, 'utf8'), /external-readonly/);
});

test('audit ledger append and read works locally', () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-audit-'));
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
  const root = mkdtempSync(join(tmpdir(), 'nous-audit-migrate-'));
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
  const root = mkdtempSync(join(tmpdir(), 'nous-health-'));
  const health = controlRoomHealth(root, 'test-project', 'postgresql://x:y@localhost:5432/db');
  assert.equal(health.activeProject, 'test-project');
  assert.equal(health.safe, true);
});

test('backupStatus tolerates missing backup directory', () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-backup-'));
  assert.deepEqual(backupStatus(root), { exists: false, count: 0, newest: null, newestAgeHours: null });
});

test('readAuditEventsResult reports absent, ready, and unreadable ledger states distinctly', () => {
  const absentRoot = mkdtempSync(join(tmpdir(), 'nous-ledger-absent-'));
  assert.deepEqual(readAuditEventsResult(absentRoot, 5), { state: 'absent', events: [] });

  const readyRoot = mkdtempSync(join(tmpdir(), 'nous-ledger-ready-'));
  writeAuditEvent(readyRoot, { source: 'test', eventType: 'health', projectSlug: 'demo', severity: 'low', summary: 'ok' });
  const ready = readAuditEventsResult(readyRoot, 5);
  assert.equal(ready.state, 'ready');
  assert.equal(ready.events.length, 1);

  const brokenRoot = mkdtempSync(join(tmpdir(), 'nous-ledger-broken-'));
  mkdirSync(join(brokenRoot, 'audit', 'ledger.jsonl'), { recursive: true });
  assert.deepEqual(readAuditEventsResult(brokenRoot, 5), { state: 'unreadable', events: [] });

  // A broken parent is unreadable, never a legitimately absent ledger.
  const brokenParent = mkdtempSync(join(tmpdir(), 'nous-ledger-parent-'));
  writeFileSync(join(brokenParent, 'audit'), 'not a directory');
  assert.equal(readAuditEventsResult(brokenParent, 5).state, 'unreadable');
});

test('readAuditEventsResult treats a non-directory nousRoot as unreadable, never absent', () => {
  // Absent is only legitimate under a real root; missing/file/invalid roots are unreadable.
  const parent = mkdtempSync(join(tmpdir(), 'nous-ledger-root-'));

  assert.equal(readAuditEventsResult(join(parent, 'no-such-root'), 5).state, 'unreadable');

  const fileRoot = join(parent, 'root-is-a-file');
  writeFileSync(fileRoot, 'not a directory');
  assert.equal(readAuditEventsResult(fileRoot, 5).state, 'unreadable');

  assert.equal(readAuditEventsResult('', 5).state, 'unreadable');

  // A real empty root still reports a legitimately absent ledger.
  assert.deepEqual(readAuditEventsResult(mkdtempSync(join(tmpdir(), 'nous-ledger-realroot-')), 5), { state: 'absent', events: [] });
});

test('ledger entries written by older versions never retain their legacy raw body', () => {
  // Older versions persisted `raw` on malformed lines; reading must strip it everywhere.
  const root = mkdtempSync(join(tmpdir(), 'nous-ledger-legacyraw-'));
  mkdirSync(join(root, 'projects', 'demo', 'runtime', 'audit'), { recursive: true });
  writeFileSync(join(root, 'projects', 'demo', 'runtime', 'audit', 'ledger.jsonl'),
    `${JSON.stringify({ malformed: true, raw: '{"secretToken":"sk-live-legacy-leak"' })}\n`
    + `${JSON.stringify({ ts: '2026-01-01T00:00:00.000Z', source: 'test', eventType: 'a', severity: 'low', summary: 'kept' })}\n`);

  const events = readAuditEvents(root, 5, 'demo');
  assert.equal(events.length, 2);
  assert.ok(events.every((event) => event.raw === undefined));
  assert.doesNotMatch(JSON.stringify(events), /sk-live-legacy-leak/);
  // Unrelated fields stay intact and unmutated.
  assert.equal(events.find((event) => event.summary === 'kept')?.eventType, 'a');
  assert.equal(events.find((event) => event.malformed === true)?.malformed, true);

  // The aggregate rewrite must not carry the legacy field back to disk either.
  writeAuditEvent(root, { source: 'test', eventType: 'health', projectSlug: 'demo', severity: 'low', summary: 'ok' });
  const aggregate = readFileSync(join(root, 'audit', 'ledger.jsonl'), 'utf8');
  assert.doesNotMatch(aggregate, /sk-live-legacy-leak/);
  assert.doesNotMatch(aggregate, /"raw"/);
});

test('readAuditEvents marks malformed lines without echoing the raw body', () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-ledger-malformed-'));
  mkdirSync(join(root, 'audit'), { recursive: true });
  writeFileSync(join(root, 'audit', 'ledger.jsonl'), '{"secretToken":"sk-live-leak"\n');
  const events = readAuditEvents(root, 5);
  assert.equal(events.length, 1);
  assert.equal(events[0].malformed, true);
  assert.equal(events[0].raw, undefined);
  assert.doesNotMatch(JSON.stringify(events), /sk-live-leak/);
});

test('controlRoomHealth labels the database as unprobed rather than healthy', () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-health-db-'));
  const configured = controlRoomHealth(root, 'demo', 'postgresql://x:y@localhost:5432/db');
  assert.deepEqual(configured.database, { configured: true, state: 'unprobed' });
  assert.equal(configured.local.databaseConfigured, true);

  const unconfigured = controlRoomHealth(root, 'demo', '');
  assert.deepEqual(unconfigured.database, { configured: false, state: 'unconfigured' });
  assert.equal(unconfigured.local.databaseConfigured, false);
});
