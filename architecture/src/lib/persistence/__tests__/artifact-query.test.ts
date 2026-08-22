import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ARTIFACT_DETAIL_SQL,
  ARTIFACT_EVENT_SELECT_COLUMNS,
  ARTIFACT_LIST_SELECT_COLUMNS,
  buildArtifactListQuery,
  getArtifactDetail,
  mapArtifactDetail,
} from '../artifact-query.js';
import { __setPoolForTesting } from '../executor-persistence-internal.js';

/** Resolve from this file so tests pass whether cwd is repo root or architecture/. */
const MIGRATIONS_DIR = fileURLToPath(
  new URL('../../../../db/migrations', import.meta.url),
);

const CREATE_TABLE_RE = (table: string) =>
  new RegExp(`CREATE\\s+TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?${table}\\s*\\((.*?)\\);`, 'is');
const ADD_COLUMN_RE = (table: string) =>
  new RegExp(`ALTER\\s+TABLE\\s+${table}\\s+ADD\\s+COLUMN\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?([a-z_][a-z0-9_]*)`, 'gi');
const COLUMN_DEF_LEADING_IDENT_RE = /^\s*"?([a-z_][a-z0-9_]*)"?\s+/i;

/**
 * Split a SQL column-definition list on commas that are NOT inside
 * parentheses. This keeps `DEFAULT now()`, `CHECK (...)`, and function-call
 * types intact so their internal commas cannot be misread as column breaks.
 * The current migrations have no comma-bearing definitions, but the parser
 * must not silently break if one is ever added.
 */
function splitTopLevelCommas(sql: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < sql.length; i += 1) {
    const ch = sql[i];
    if (ch === '(') depth += 1;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    else if (ch === ',' && depth === 0) {
      parts.push(sql.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(sql.slice(start));
  return parts;
}

/**
 * Collect the effective `artifact_registry` column set across the migration
 * files: the CREATE TABLE body plus every ALTER TABLE ... ADD COLUMN.
 * Defensive SQL only — no real connection, no env mutation.
 */
function collectTableColumns(migrationsDir: string, table: string): Set<string> {
  const columns = new Set<string>();
  const files = readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  for (const file of files) {
    const sql = readFileSync(join(migrationsDir, file), 'utf8');

    const create = sql.match(CREATE_TABLE_RE(table));
    if (create) {
      // Strip `--` comments (full-line and inline), then split only on
      // top-level commas so parenthesised defaults/checks stay intact.
      const body = create[1].replace(/--[^\r\n]*/g, '');
      for (const part of splitTopLevelCommas(body)) {
        const m = part.match(COLUMN_DEF_LEADING_IDENT_RE);
        if (m) columns.add(m[1]);
      }
    }

    for (const m of sql.matchAll(ADD_COLUMN_RE(table))) {
      columns.add(m[1]);
    }
  }

  return columns;
}

test('artifact list SELECT references only columns the migrations define', () => {
  const ddlColumns = collectTableColumns(MIGRATIONS_DIR, 'artifact_registry');
  assert.ok(
    ddlColumns.has('id') && ddlColumns.has('lifecycle_state'),
    'expected artifact_registry DDL columns to be parsed from migrations',
  );

  const phantom = [...ARTIFACT_LIST_SELECT_COLUMNS].filter(
    (column) => !ddlColumns.has(column),
  );

  assert.deepEqual(phantom, []);
});

test('artifact event SELECT references only columns the migrations define', () => {
  const ddlColumns = collectTableColumns(MIGRATIONS_DIR, 'artifact_events');
  const phantom = [...ARTIFACT_EVENT_SELECT_COLUMNS].filter(
    (column) => !ddlColumns.has(column),
  );
  assert.deepEqual(phantom, []);
});

test('artifact list SQL is generated from the stable column surface', () => {
  const sql = buildArtifactListQuery('', '$1');
  for (const column of ARTIFACT_LIST_SELECT_COLUMNS) {
    assert.match(sql, new RegExp(`\\b${column}\\b`));
  }
  assert.match(sql, /FROM\s+artifact_registry/);
  assert.match(sql, /LIMIT\s+\$1/);
  // job_type is selected so the mapper can expose jobType rather than
  // silently dropping the polymorphic job table.
  assert.match(sql, /\bjob_type\b/);
  // The phantom columns must never re-enter the SELECT.
  assert.doesNotMatch(sql, /\burl\b/);
  assert.doesNotMatch(sql, /\bpromoted_at\b/);
  assert.doesNotMatch(sql, /\bexpired_at\b/);
});

test('artifact detail mapper preserves frontend API keys without phantom columns', () => {
  const detail = mapArtifactDetail(
    {
      id: 'art_1',
      project_slug: 'nous',
      job_id: 'job_1',
      job_type: 'executor_jobs',
      artifact_type: 'executor',
      lifecycle_state: 'promoted',
      path: 'projects/nous/runtime/evidence/a.json',
      digest: 'a'.repeat(64),
      size_bytes: 42,
      retention_until: null,
      metadata: {
        source_commit: 'deadbeef',
        source_branch: 'fix/workspace-regressions',
        generated_by: 'executor_pool',
      },
      created_at: '2026-08-17T00:00:00.000Z',
      updated_at: '2026-08-17T00:01:00.000Z',
    },
    [
      {
        id: 'artevt_1',
        event_type: 'promoted',
        metadata: {
          from_state: 'generated',
          to_state: 'promoted',
          actor: 'PM',
          reason: 'accepted',
        },
        created_at: '2026-08-17T00:01:00.000Z',
      },
    ],
  );

  assert.equal(detail.url, null);
  assert.equal(detail.promotedAt, null);
  assert.equal(detail.sourceCommit, 'deadbeef');
  assert.equal(detail.sourceBranch, 'fix/workspace-regressions');
  assert.equal(detail.generatedBy, 'executor_pool');
  assert.deepEqual(detail.events, [
    {
      id: 'artevt_1',
      eventType: 'promoted',
      fromState: 'generated',
      toState: 'promoted',
      actor: 'PM',
      reason: 'accepted',
      metadata: {
        from_state: 'generated',
        to_state: 'promoted',
        actor: 'PM',
        reason: 'accepted',
      },
      createdAt: '2026-08-17T00:01:00.000Z',
    },
  ]);
});

test('artifact detail mapper returns stable nulls for absent optional metadata', () => {
  const detail = mapArtifactDetail(
    {
      id: 'art_2',
      project_slug: 'nous',
      job_id: null,
      job_type: null,
      artifact_type: 'manual',
      lifecycle_state: 'generated',
      path: null,
      digest: null,
      size_bytes: null,
      retention_until: null,
      metadata: null,
      created_at: '2026-08-17T00:00:00.000Z',
      updated_at: '2026-08-17T00:00:00.000Z',
    },
    [{ id: 'artevt_2', event_type: 'generated', metadata: null, created_at: '2026-08-17T00:00:00.000Z' }],
  );

  assert.equal(detail.sourceCommit, null);
  assert.equal(detail.sourceBranch, null);
  assert.equal(detail.generatedBy, null);
  assert.deepEqual(detail.events[0], {
    id: 'artevt_2',
    eventType: 'generated',
    fromState: null,
    toState: null,
    actor: null,
    reason: null,
    metadata: {},
    createdAt: '2026-08-17T00:00:00.000Z',
  });
});

test('getArtifactDetail left joins content identity through artifact_registry.content_id', async () => {
  const queries: string[] = [];
  __setPoolForTesting({
    connect: async () => ({
      query: async (sql: string) => {
        queries.push(sql.replace(/\s+/g, ' ').trim());
        return sql.includes('artifact_registry') ? { rows: [] } : { rows: [] };
      },
      release() {},
    }),
  } as any);
  try {
    assert.equal(await getArtifactDetail('art_1', 'nous'), null);
    assert.match(
      ARTIFACT_DETAIL_SQL.replace(/\s+/g, ' '),
      /FROM artifact_registry ar LEFT JOIN artifact_content_identity aci ON aci\.id = ar\.content_id AND aci\.project_id = ar\.project_id/i,
    );
    assert.match(
      queries[0],
      /FROM artifact_registry ar LEFT JOIN artifact_content_identity aci ON aci\.id = ar\.content_id AND aci\.project_id = ar\.project_id/i,
    );
  } finally {
    __setPoolForTesting(null);
  }
});

test('getArtifactDetail scopes the lookup to the trusted project slug', async () => {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  __setPoolForTesting({
    connect: async () => ({
      query: async (sql: string, params: unknown[] = []) => {
        calls.push({ sql: sql.replace(/\s+/g, ' ').trim(), params });
        return { rows: [] };
      },
      release() {},
    }),
  } as any);
  try {
    await getArtifactDetail('art_1', 'nous');
    // Both the id AND the trusted slug must reach the server: an id-only WHERE
    // would return another project's evidence to whoever can guess an id.
    assert.match(calls[0].sql, /WHERE ar\.id = \$1 AND ar\.project_slug = \$2/i);
    assert.deepEqual(calls[0].params, ['art_1', 'nous']);

    // An empty scope resolves to null without querying at all — fail closed.
    calls.length = 0;
    assert.equal(await getArtifactDetail('art_1', ''), null);
    assert.equal(calls.length, 0, 'a missing trusted scope must never reach the database');
  } finally {
    __setPoolForTesting(null);
  }
});

test('content-backed detail maps authoritative joined digest, size, and algorithm', () => {
  const contentDigest = 'b'.repeat(64);
  const detail = mapArtifactDetail({
    id: 'art_1',
    project_slug: 'nous',
    job_id: 'job_1',
    job_type: 'lifecycle',
    artifact_type: 'canonical_pointer',
    lifecycle_state: 'promoted',
    path: 'nous://project/nous/runtime/evidence%2Freport.md',
    content_id: 'cnt_1',
    digest: 'a'.repeat(64),
    size_bytes: 1,
    content_digest: contentDigest,
    content_size_bytes: 42,
    content_digest_algorithm: 'sha256',
    content_digest_algorithm_version: '1',
    retention_until: null,
    metadata: {},
    created_at: '2026-08-17T00:00:00.000Z',
    updated_at: '2026-08-17T00:00:00.000Z',
  }, []);
  const inspectRow = detail as typeof detail & {
    contentId: string | null;
    digestAlgorithm: string | null;
    digestAlgorithmVersion: string | null;
  };
  assert.equal(detail.digest, contentDigest);
  assert.equal(detail.sizeBytes, 42);
  assert.equal(inspectRow.contentId, 'cnt_1');
  assert.equal(inspectRow.digestAlgorithm, 'sha256');
  assert.equal(inspectRow.digestAlgorithmVersion, '1');
});

test('true legacy null content_id keeps registry digest and makes no identity claim', () => {
  const detail = mapArtifactDetail({
    id: 'art_legacy', project_slug: 'nous', job_id: null, job_type: null,
    artifact_type: 'manual', lifecycle_state: 'promoted', path: 'nous://project/nous/runtime/evidence%2Flegacy.md',
    content_id: null, digest: 'a'.repeat(64), size_bytes: 42,
    retention_until: null, metadata: {}, created_at: '2026-08-17T00:00:00.000Z', updated_at: '2026-08-17T00:00:00.000Z',
  }, []);
  const inspectRow = detail as typeof detail & {
    contentId: string | null;
    digestAlgorithm: string | null;
    digestAlgorithmVersion: string | null;
  };
  assert.equal(detail.digest, 'a'.repeat(64));
  assert.equal(detail.sizeBytes, 42);
  assert.equal(inspectRow.contentId, null);
  assert.equal(inspectRow.digestAlgorithm, null);
  assert.equal(inspectRow.digestAlgorithmVersion, null);
});

test('content-backed detail with missing joined identity never falls back to registry digest', () => {
  const detail = mapArtifactDetail({
    id: 'art_dangling', project_slug: 'nous', job_id: null, job_type: null,
    artifact_type: 'canonical_pointer', lifecycle_state: 'promoted', path: 'nous://project/nous/runtime/evidence%2Fdangling.md',
    content_id: 'cnt_missing', digest: 'a'.repeat(64), size_bytes: 42,
    content_digest: null, content_size_bytes: null,
    content_digest_algorithm: null, content_digest_algorithm_version: null,
    retention_until: null, metadata: {}, created_at: '2026-08-17T00:00:00.000Z', updated_at: '2026-08-17T00:00:00.000Z',
  }, []);
  const inspectRow = detail as typeof detail & {
    contentId: string | null;
    digestAlgorithm: string | null;
    digestAlgorithmVersion: string | null;
  };
  assert.equal(inspectRow.contentId, 'cnt_missing');
  assert.equal(detail.digest, null);
  assert.equal(detail.sizeBytes, null);
  assert.equal(inspectRow.digestAlgorithm, null);
  assert.equal(inspectRow.digestAlgorithmVersion, null);
});
