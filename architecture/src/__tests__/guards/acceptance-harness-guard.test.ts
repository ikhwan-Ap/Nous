import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  ACCEPTANCE_TARGET,
  ACCEPTANCE_URL_EXAMPLE,
  validateAcceptanceDatabaseUrl,
} from '../../../../scripts/acceptance/guard.js';
import {
  cleanAcceptanceSchema,
  orderMigrations,
} from '../../../../scripts/acceptance/run-acceptance.js';
import { childStdio } from '../../../../scripts/acceptance/local-pg.js';

test('acceptance harness is local-only and has no Docker dependency', () => {
  const guard = readFileSync(new URL('../../../../scripts/acceptance/guard.ts', import.meta.url), 'utf8');
  const runner = readFileSync(new URL('../../../../scripts/acceptance/run-acceptance.ts', import.meta.url), 'utf8');
  const readme = readFileSync(new URL('../../../../scripts/acceptance/README.md', import.meta.url), 'utf8');
  assert.doesNotMatch(`${guard}\n${runner}\n${readme}`, /docker|compose/i);
});

test('local PostgreSQL start detaches stdio so the launcher exits on Windows', () => {
  assert.deepEqual(childStdio('pg_ctl', ['-D', 'tmp', '-w', 'start']), ['ignore', 'ignore', 'ignore']);
  assert.equal(childStdio('createdb', ['nous_acceptance']), 'pipe');
});

test('acceptance harness resets the disposable public schema before bootstrap', async () => {
  const calls: string[] = [];
  await cleanAcceptanceSchema({
    query: async (sql: string) => {
      calls.push(sql);
      return { rows: [] };
    },
  });
  assert.deepEqual(calls, [
    'DROP SCHEMA public CASCADE',
    'CREATE SCHEMA public',
  ]);
});

test('acceptance harness includes the browser-task concurrency suite', () => {
  const runner = readFileSync(
    new URL('../../../../scripts/acceptance/run-acceptance.ts', import.meta.url),
    'utf8',
  );
  assert.match(runner, /browser-tasks-concurrency\.test\.ts/);
});

test('browser task migration is safe before its code-owned table exists', () => {
  const sql = readFileSync(
    new URL('../../../../architecture/db/migrations/2026-08-18_browser_tasks_project_id.sql', import.meta.url),
    'utf8',
  );
  assert.match(sql, /to_regclass\('public\.browser_tasks'\) IS NOT NULL/);
});

test('migration order places artifact_registry CREATE before its same-day ALTERs', () => {
  // Filename sort alone is wrong: batch_a_polish/fk_fix ALTER artifact_registry,
  // which 2026-06-25_executor_artifact_persistence.sql CREATEs, yet they sort first.
  const files = [
    '2026-06-25_advisor_job_persistence.sql',
    '2026-06-25_artifact_registry_batch_a_polish.sql',
    '2026-06-25_artifact_registry_fk_fix.sql',
    '2026-06-25_executor_artifact_persistence.sql',
    '2026-07-02_decision_candidates.sql',
  ];
  const ordered = orderMigrations(files);
  const idx = (name: string) => ordered.indexOf(name);
  assert.equal(ordered.length, files.length);
  assert.ok(idx('2026-06-25_executor_artifact_persistence.sql') < idx('2026-06-25_artifact_registry_batch_a_polish.sql'));
  assert.ok(idx('2026-06-25_executor_artifact_persistence.sql') < idx('2026-06-25_artifact_registry_fk_fix.sql'));
  // fk_fix ADDs the job_type column that batch_a_polish's CHECK constraint needs.
  assert.ok(idx('2026-06-25_artifact_registry_fk_fix.sql') < idx('2026-06-25_artifact_registry_batch_a_polish.sql'));
  // Everything else keeps plain filename order.
  assert.equal(ordered[0], '2026-06-25_advisor_job_persistence.sql');
  assert.equal(ordered[ordered.length - 1], '2026-07-02_decision_candidates.sql');
});

const DEV_URL = 'postgresql://postgres:password@localhost:5432/adsad';
const WORKER_URL = 'postgresql://postgres:password@localhost:5433/adsad_worker';

test('guard rejects a missing acceptance URL (fail closed)', () => {
  const result = validateAcceptanceDatabaseUrl({ acceptanceUrl: undefined });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.error, 'missing_acceptance_url');
    assert.match(result.message, /NOUS_ACCEPTANCE_DATABASE_URL/);
  }
});

test('guard rejects an empty acceptance URL (fail closed)', () => {
  const result = validateAcceptanceDatabaseUrl({ acceptanceUrl: '' });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error, 'missing_acceptance_url');
});

test('guard rejects the developer database URL (raw equality)', () => {
  const result = validateAcceptanceDatabaseUrl({
    acceptanceUrl: DEV_URL,
    developerUrl: DEV_URL,
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error, 'matches_developer_url');
});

test('guard rejects the developer database even with different credentials (normalized equality)', () => {
  const result = validateAcceptanceDatabaseUrl({
    acceptanceUrl: 'postgresql://nous_acceptance:nous_acceptance_password@localhost:5432/adsad',
    developerUrl: DEV_URL,
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error, 'matches_developer_url');
});

test('guard rejects the worker database URL', () => {
  const result = validateAcceptanceDatabaseUrl({
    acceptanceUrl: WORKER_URL,
    workerUrl: WORKER_URL,
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error, 'matches_worker_url');
});

test('guard rejects a non-acceptance host', () => {
  const result = validateAcceptanceDatabaseUrl({
    acceptanceUrl: 'postgresql://nous_acceptance:nous_acceptance_password@db.internal:55433/nous_acceptance',
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error, 'host_mismatch');
});

test('guard rejects a non-acceptance port', () => {
  const result = validateAcceptanceDatabaseUrl({
    acceptanceUrl: 'postgresql://nous_acceptance:nous_acceptance_password@127.0.0.1:5432/nous_acceptance',
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error, 'port_mismatch');
});

test('guard rejects a non-acceptance database name', () => {
  const result = validateAcceptanceDatabaseUrl({
    acceptanceUrl: 'postgresql://nous_acceptance:nous_acceptance_password@127.0.0.1:55433/nous_dev',
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error, 'database_mismatch');
});

test('guard rejects a non-postgres scheme', () => {
  const result = validateAcceptanceDatabaseUrl({
    acceptanceUrl: 'mysql://nous_acceptance:nous_acceptance_password@127.0.0.1:55433/nous_acceptance',
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error, 'unsupported_scheme');
});

test('guard rejects an unparseable URL', () => {
  const result = validateAcceptanceDatabaseUrl({ acceptanceUrl: 'not a url' });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error, 'invalid_url');
});

test('guard accepts the exact acceptance URL', () => {
  const result = validateAcceptanceDatabaseUrl({ acceptanceUrl: ACCEPTANCE_URL_EXAMPLE });
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.url, ACCEPTANCE_URL_EXAMPLE);
    assert.deepEqual(result.target, ACCEPTANCE_TARGET);
  }
});

test('guard accepts localhost and postgres:// variants of the exact target', () => {
  const cases = [
    { url: 'postgresql://nous_acceptance:nous_acceptance_password@localhost:55433/nous_acceptance', host: 'localhost' },
    { url: 'postgres://nous_acceptance:nous_acceptance_password@127.0.0.1:55433/nous_acceptance', host: '127.0.0.1' },
  ];
  for (const { url, host } of cases) {
    const result = validateAcceptanceDatabaseUrl({ acceptanceUrl: url });
    assert.equal(result.ok, true, url);
    if (result.ok) {
      assert.equal(result.target.port, ACCEPTANCE_TARGET.port);
      assert.equal(result.target.database, ACCEPTANCE_TARGET.database);
      assert.equal(result.target.host, host);
    }
  }
});
