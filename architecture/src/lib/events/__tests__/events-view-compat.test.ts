import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { orderMigrations } from '../../../../../scripts/acceptance/run-acceptance.js';
import { ensureNousEventsTable, NOUS_EVENTS_SCHEMA_SQL } from '../store.js';

const REPO_ROOT = normalize(
  join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', '..'),
);
const MIGRATIONS_DIR = join(REPO_ROOT, 'architecture', 'db', 'migrations');
const BASE_SCHEMA_PATH = join(REPO_ROOT, 'architecture', 'db', 'schema.sql');
const SERVER_PATH = join(REPO_ROOT, 'architecture', 'src', 'server.ts');

function stripCommentsAndDollarBlocks(sql: string): string {
  const withoutComments = sql
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\r\n]*/g, ' ');
  return withoutComments.replace(/DO\s+(\$[a-zA-Z0-9_]*\$)[\s\S]*?\1(?:\s+LANGUAGE\s+[a-z_]+)?\s*;/gi, ' ');
}

test('NOUS_EVENTS_SCHEMA_SQL contains no unguarded top-level ALTER COLUMN TYPE statements', () => {
  const topLevelSql = stripCommentsAndDollarBlocks(NOUS_EVENTS_SCHEMA_SQL);
  assert.doesNotMatch(
    topLevelSql,
    /\bALTER\s+COLUMN\b[\s\S]*?\bTYPE\b/i,
    'every ALTER COLUMN TYPE on nous_events must be guarded inside a DO $$ block',
  );

  const doBlocks = [...NOUS_EVENTS_SCHEMA_SQL.matchAll(/DO\s+(\$[a-zA-Z0-9_]*\$)([\s\S]*?)\1/gi)];
  assert.ok(doBlocks.length >= 1, 'expected at least one DO $$ guard block in NOUS_EVENTS_SCHEMA_SQL');
  const combinedDoBody = doBlocks.map((match) => match[2]).join('\n');

  assert.match(combinedDoBody, /information_schema\.columns/i, 'DO $$ guard must inspect information_schema.columns');
  assert.match(combinedDoBody, /column_name\s*=\s*'task_id'[\s\S]*?data_type\s*<>\s*'text'/i);
  assert.match(combinedDoBody, /ALTER\s+TABLE\s+nous_events\s+ALTER\s+COLUMN\s+task_id\s+TYPE\s+TEXT\s+USING\s+task_id::text/i);
  assert.match(combinedDoBody, /column_name\s*=\s*'subject_id'[\s\S]*?character_maximum_length/i);
  assert.match(combinedDoBody, /ALTER\s+TABLE\s+nous_events\s+ALTER\s+COLUMN\s+subject_id\s+TYPE\s+VARCHAR\(160\)/i);
  assert.match(combinedDoBody, /column_name\s*=\s*'session_id'[\s\S]*?character_maximum_length/i);
  assert.match(combinedDoBody, /ALTER\s+TABLE\s+nous_events\s+ALTER\s+COLUMN\s+session_id\s+TYPE\s+VARCHAR\(160\)/i);

  // Must not drop or recreate lifecycle_events from this code path.
  assert.doesNotMatch(
    NOUS_EVENTS_SCHEMA_SQL,
    /\b(?:DROP|CREATE)\b[^;]*\blifecycle_events\b/i,
    'NOUS_EVENTS_SCHEMA_SQL must never drop or recreate lifecycle_events',
  );

  // Preserve fresh/legacy CREATE TABLE and ADD COLUMN IF NOT EXISTS bootstrap behavior.
  assert.match(NOUS_EVENTS_SCHEMA_SQL, /CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+nous_events\s*\(/i);
  assert.match(NOUS_EVENTS_SCHEMA_SQL, /ALTER\s+TABLE\s+nous_events[\s\S]*ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\s+idempotency_key/i);
});

test('migration 48 defines lifecycle_events view over nous_events', () => {
  const migration48 = readFileSync(
    join(MIGRATIONS_DIR, '2026-12-07_01_nous_events_alias_view.sql'),
    'utf8',
  );
  assert.match(
    migration48,
    /CREATE\s+OR\s+REPLACE\s+VIEW\s+lifecycle_events\s+AS\s+SELECT\s+\*\s+FROM\s+nous_events\s*;/i,
  );
});

test('server.ts logs ensureNousEventsTable failures unconditionally on one sanitized line', () => {
  const source = readFileSync(SERVER_PATH, 'utf8');
  const blockMatch = /ensureNousEventsTable\(env\.NOUS_DATABASE_URL\)\.then\(\(result\)\s*=>\s*\{([\s\S]*?)\}\);/.exec(source);
  assert.ok(blockMatch, 'expected ensureNousEventsTable startup block in architecture/src/server.ts');
  const block = blockMatch[1];

  assert.doesNotMatch(block, /NOUS_DEBUG/, 'ensureNousEventsTable failure logging must not be gated behind NOUS_DEBUG');
  assert.match(block, /console\.error\(/, 'ensureNousEventsTable failure must log via console.error');
  assert.match(block, /Nous events schema init failed/, 'expected recognizable startup error prefix');
  assert.match(block, /redactSecrets\(/, 'startup error message must redact secrets');
  assert.match(block, /\[REDACTED_URL\]/, 'startup error message must redact URLs');
});

const liveDatabaseUrl = process.env.NOUS_EVENTS_TEST_DATABASE_URL || process.env.NOUS_ACCEPTANCE_DATABASE_URL || '';
const pgSkip = liveDatabaseUrl
  ? false
  : 'set NOUS_EVENTS_TEST_DATABASE_URL or NOUS_ACCEPTANCE_DATABASE_URL to run live PostgreSQL view-compat checks';

async function withPgClient<T>(fn: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: liveDatabaseUrl });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end().catch(() => undefined);
  }
}

test('real PostgreSQL: applying all 49 migrations (with lifecycle_events view) then ensureNousEventsTable twice succeeds without recreating the view', {
  skip: pgSkip,
}, async () => {
  await withPgClient(async (client) => {
    const existing = await client.query<{
      projects_present: boolean;
      view_present: boolean;
    }>(
      "SELECT to_regclass('public.projects') IS NOT NULL AS projects_present, to_regclass('public.lifecycle_events') IS NOT NULL AS view_present",
    );

    if (!existing.rows[0]?.view_present) {
      if (!existing.rows[0]?.projects_present) {
        await client.query(readFileSync(BASE_SCHEMA_PATH, 'utf8'));
      }
      await client.query('CREATE EXTENSION IF NOT EXISTS "uuid-ossp"');

      // Fresh boot before migrations must succeed.
      const freshEnsure = await ensureNousEventsTable('', client);
      assert.deepEqual(freshEnsure, { ok: true });

      const ordered = orderMigrations(
        readdirSync(MIGRATIONS_DIR).filter((file) => file.endsWith('.sql')),
      );
      assert.ok(ordered.length >= 49, `expected at least 49 migrations, got ${ordered.length}`);

      for (const file of ordered) {
        const sql = readFileSync(join(MIGRATIONS_DIR, file), 'utf8');
        await client.query('BEGIN');
        try {
          await client.query(sql);
          await client.query('COMMIT');
        } catch (err) {
          await client.query('ROLLBACK').catch(() => undefined);
          throw new Error(`migration ${file} failed: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }

    const beforeView = await client.query<{ oid: string | null }>(
      "SELECT to_regclass('public.lifecycle_events')::oid::text AS oid",
    );
    assert.ok(beforeView.rows[0]?.oid, 'lifecycle_events view must exist after migration 48');

    const firstReboot = await ensureNousEventsTable('', client);
    assert.deepEqual(firstReboot, { ok: true }, 'first ensureNousEventsTable after migration 48 must succeed');

    const secondReboot = await ensureNousEventsTable('', client);
    assert.deepEqual(secondReboot, { ok: true }, 'second ensureNousEventsTable after migration 48 must succeed');

    const afterView = await client.query<{ oid: string | null }>(
      "SELECT to_regclass('public.lifecycle_events')::oid::text AS oid",
    );
    assert.equal(
      afterView.rows[0]?.oid,
      beforeView.rows[0]?.oid,
      'lifecycle_events view OID must remain unchanged (not dropped/recreated)',
    );

    const viewRead = await client.query<{ cnt: number }>('SELECT count(*)::int AS cnt FROM public.lifecycle_events');
    assert.equal(typeof viewRead.rows[0]?.cnt, 'number');
  });
});

test('real PostgreSQL: legacy nous_events table upgrades column types and adds columns, then survives post-view re-ensure', {
  skip: pgSkip,
}, async () => {
  await withPgClient(async (client) => {
    const schemaName = `us15_legacy_${randomUUID().slice(0, 8)}`;
    await client.query(`CREATE SCHEMA "${schemaName}"`);
    try {
      await client.query(`SET search_path TO "${schemaName}"`);

      // Simulate an older pre-migration nous_events table (UUID task_id, shorter varchars, missing new columns).
      await client.query(`
        CREATE TABLE nous_events (
          id BIGSERIAL PRIMARY KEY,
          event_type VARCHAR(80) NOT NULL,
          source VARCHAR(80) NOT NULL,
          subject_type VARCHAR(40),
          subject_id VARCHAR(80),
          task_id UUID,
          session_id VARCHAR(80),
          payload JSONB NOT NULL,
          created_at TIMESTAMPTZ DEFAULT NOW(),
          consumed_at TIMESTAMPTZ
        )
      `);
      const sampleTaskUuid = '00000000-0000-4000-8000-000000000042';
      await client.query(
        `INSERT INTO nous_events (event_type, source, subject_type, subject_id, task_id, session_id, payload)
         VALUES ('agent:activity', 'agent', 'task', 'sub-1', $1::uuid, 'sess-1', '{}'::jsonb)`,
        [sampleTaskUuid],
      );

      // Legacy upgrade must succeed, alter column types, and add missing columns.
      const upgraded = await ensureNousEventsTable('', client);
      assert.deepEqual(upgraded, { ok: true });

      const cols = await client.query<{
        column_name: string;
        data_type: string;
        character_maximum_length: number | null;
      }>(
        `SELECT column_name, data_type, character_maximum_length
         FROM information_schema.columns
         WHERE table_schema = $1 AND table_name = 'nous_events'`,
        [schemaName],
      );
      const byName = new Map(cols.rows.map((row) => [row.column_name, row]));
      assert.equal(byName.get('task_id')?.data_type, 'text');
      assert.equal(byName.get('subject_id')?.data_type, 'character varying');
      assert.equal(byName.get('subject_id')?.character_maximum_length, 160);
      assert.equal(byName.get('session_id')?.data_type, 'character varying');
      assert.equal(byName.get('session_id')?.character_maximum_length, 160);
      assert.ok(byName.has('idempotency_key'), 'ADD COLUMN IF NOT EXISTS must add idempotency_key');
      assert.ok(byName.has('project_id'), 'ADD COLUMN IF NOT EXISTS must add project_id');

      // Attach migration-48 view and ensure twice more.
      await client.query('CREATE OR REPLACE VIEW lifecycle_events AS SELECT * FROM nous_events');
      const viewBefore = await client.query<{ oid: string }>("SELECT to_regclass('lifecycle_events')::oid::text AS oid");

      assert.deepEqual(await ensureNousEventsTable('', client), { ok: true });
      assert.deepEqual(await ensureNousEventsTable('', client), { ok: true });

      const viewAfter = await client.query<{ oid: string }>("SELECT to_regclass('lifecycle_events')::oid::text AS oid");
      assert.equal(viewAfter.rows[0]?.oid, viewBefore.rows[0]?.oid);

      const rowRes = await client.query<{ task_id: string }>('SELECT task_id FROM lifecycle_events');
      assert.deepEqual(rowRes.rows, [{ task_id: sampleTaskUuid }]);
    } finally {
      await client.query('SET search_path TO public').catch(() => undefined);
      await client.query(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`).catch(() => undefined);
    }
  });
});
