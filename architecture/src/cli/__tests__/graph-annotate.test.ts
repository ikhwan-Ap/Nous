/**
 * Gap 2 — the annotation producer.
 *
 * `upsertAnnotations` had no production caller, so `graph_lifecycle_annotations`
 * was empty everywhere and `buildGraphifyCapsuleHints` — its only reader —
 * returned nothing regardless of what Graphify published. A suite that only
 * checked this CLI's own return value could pass over a producer whose rows the
 * hint reader silently drops, which is the exact failure being closed.
 *
 * So the write path is driven end to end against an in-memory table and then
 * READ BACK through the real `buildGraphifyCapsuleHints`. The digest, the node
 * ids, and the source path all come from a real Graphify-shaped `graph.json`
 * whose sha256 is computed here rather than asserted.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { buildGraphifyCapsuleHints } from '../../lib/lifecycle/graphify-capsule-hints.js';
import { runGraphAnnotateCli } from '../graph-annotate.js';

const DB = 'postgres://stub';
const PROJECT = 'nous';
const NODE_ID = 'cli_audit_event_write';
const SOURCE_FILE = 'architecture/src/cli/audit-event-write.ts';
const TASK_ID = 'gap-2-annotation-producer-live';

/** Graphify 0.15 `toJson` shape, reduced to the fields both readers use. */
const GRAPH_BYTES = Buffer.from(
  JSON.stringify({
    directed: true,
    nodes: [
      { id: NODE_ID, label: 'audit-event-write.ts', source_file: SOURCE_FILE },
      { id: 'lib_no_path', label: 'no path' },
    ],
    links: [],
  }),
  'utf8',
);
const DIGEST = createHash('sha256').update(GRAPH_BYTES).digest('hex');

type Row = Record<string, unknown>;

/**
 * The narrow slice of PostgreSQL these two modules actually use: build state,
 * the lifecycle projection the task resolver reads, and an annotations table
 * with the ratified unique key. `RETURNING id` semantics are reproduced because
 * both the store's replay-is-inert claim and this CLI's UNCHANGED status are
 * derived from the returned row count.
 */
function fakeDb(options: { published?: string; taskStatus?: string } = {}) {
  const annotations: Row[] = [];
  const statements: string[] = [];
  const published = options.published === undefined ? DIGEST : options.published;
  const taskStatus = options.taskStatus ?? 'started';
  let nextId = 1;

  const client = {
    async query(sql: string, params: unknown[] = []) {
      statements.push(sql.trim().split('\n')[0]!.trim());
      if (sql.startsWith('BEGIN') || sql.startsWith('COMMIT') || sql.startsWith('ROLLBACK')) {
        return { rows: [] };
      }
      // The hint reader's snapshot join is matched FIRST: it also selects from
      // `graphify_build_state`, so the CLI's plain lookup would otherwise
      // swallow it and the reader would see a state row with no annotations.
      if (sql.includes('FROM graphify_build_state s')) {
        if (!published) return { rows: [] };
        const [projectId, kinds, refs] = params as [string, string[], string[]];
        const matched = annotations.filter((row) =>
          row.project_id === projectId
          && row.graph_digest === published
          && row.status === 'active'
          && kinds.includes(String(row.authority_kind))
          && refs.includes(String(row.authority_ref)));
        if (matched.length === 0) return { rows: [{ last_published_digest: published }] };
        return {
          rows: matched.map((row) => ({
            last_published_digest: published,
            node_id: row.node_id,
            authority_ref: row.authority_ref,
            authority_kind: row.authority_kind,
            graph_digest: row.graph_digest,
            status: row.status,
            source_file: JSON.parse(String(row.metadata)).source_file,
          })),
        };
      }
      if (sql.includes('FROM graphify_build_state')) {
        return published
          ? { rows: [{ last_published_digest: published, project_id: params[0] }] }
          : { rows: [] };
      }
      if (sql.includes('FROM lifecycle_projection_state')) {
        return { rows: [{ state: { tasks: { [TASK_ID]: { status: taskStatus } } } }] };
      }
      if (sql.includes('INSERT INTO graph_lifecycle_annotations')) {
        const [projectId, graphDigest, nodeId, tagType, authorityRef, authorityKind, metadata, status] =
          params as string[];
        const key = `${projectId}|${graphDigest}|${nodeId}|${tagType}|${authorityRef}`;
        const existing = annotations.find((row) => row.key === key);
        if (existing) {
          // `IS DISTINCT FROM` — an identical replay updates nothing and
          // returns no row, which is what makes UNCHANGED honest.
          if (
            existing.authority_kind === authorityKind
            && existing.metadata === metadata
            && existing.status === status
          ) return { rows: [] };
          Object.assign(existing, { authority_kind: authorityKind, metadata, status });
          return { rows: [{ id: existing.id }] };
        }
        const id = String(nextId++);
        annotations.push({
          id, key, project_id: projectId, graph_digest: graphDigest, node_id: nodeId,
          tag_type: tagType, authority_ref: authorityRef, authority_kind: authorityKind,
          metadata, status,
        });
        return { rows: [{ id }] };
      }
      return { rows: [] };
    },
  };

  return {
    annotations,
    statements,
    client,
    withClient: async (fn: (c: typeof client) => Promise<unknown>) => {
      try {
        return { ok: true as const, value: await fn(client) };
      } catch (error) {
        return { ok: false as const, error: String(error) };
      }
    },
  };
}

function cli(db: ReturnType<typeof fakeDb>, extra: string[] = []) {
  return runGraphAnnotateCli(
    [
      `--project=${PROJECT}`, '--slug=nous', `--node=${NODE_ID}`,
      '--tag=task_link', '--kind=task', `--authority=${TASK_ID}`,
      ...extra,
    ],
    {
      databaseUrl: DB,
      withClient: db.withClient as never,
      readGraph: () => GRAPH_BYTES,
      closePool: async () => undefined,
    },
  );
}

// --- the annotation reaches the consumer that reads it ----------------------

test('an annotation written by the CLI is returned as a capsule hint', async () => {
  const db = fakeDb();
  const result = await cli(db);
  assert.equal(result.exitCode, 0, result.stderr);
  const reported = JSON.parse(result.stdout);
  assert.equal(reported.status, 'ANNOTATION_UPSERTED');
  assert.equal(reported.graphDigest, DIGEST);
  assert.equal(reported.path, SOURCE_FILE);

  // The point of the whole slice: the real reader now finds something.
  const hints = await buildGraphifyCapsuleHints({
    client: db.client as never,
    lifecycleProjectId: PROJECT,
    authorityIds: [TASK_ID],
    readScope: ['architecture/src'],
  });
  assert.ok(hints.ok, `hints failed: ${hints.ok ? '' : hints.error}`);
  assert.deepEqual(hints.graphHints, [{ graphDigest: DIGEST, nodeId: NODE_ID, path: SOURCE_FILE }]);
  assert.deepEqual(hints.fingerprint, { kind: 'graphify', ref: PROJECT, digest: DIGEST });
});

test('a replay changes nothing and says so', async () => {
  const db = fakeDb();
  assert.equal((await cli(db)).exitCode, 0);
  const replay = await cli(db);
  assert.equal(replay.exitCode, 0, replay.stderr);
  assert.equal(JSON.parse(replay.stdout).status, 'ANNOTATION_UNCHANGED');
  assert.equal(db.annotations.length, 1);
});

test('the write is transactional', async () => {
  const db = fakeDb();
  await cli(db);
  const begin = db.statements.indexOf('BEGIN');
  const insert = db.statements.findIndex((sql) => sql.startsWith('INSERT INTO graph_lifecycle_annotations'));
  const commit = db.statements.indexOf('COMMIT');
  assert.ok(begin >= 0 && insert > begin && commit > insert, db.statements.join(' | '));
});

// --- the digest and node set are read, never accepted -----------------------

test('a digest the canonical bytes do not produce is refused', async () => {
  const db = fakeDb({ published: 'f'.repeat(64) });
  const result = await cli(db);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /canonical_digest_mismatch/);
  assert.equal(db.annotations.length, 0);
});

test('nothing published means nothing to annotate', async () => {
  const db = fakeDb({ published: '' });
  const result = await cli(db);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /no_publication/);
  assert.equal(db.annotations.length, 0);
});

test('a node absent from the published graph is rejected by the validator', async () => {
  const db = fakeDb();
  const result = await runGraphAnnotateCli(
    [`--project=${PROJECT}`, '--slug=nous', '--node=not_in_this_graph',
      '--tag=task_link', '--kind=task', `--authority=${TASK_ID}`],
    { databaseUrl: DB, withClient: db.withClient as never, readGraph: () => GRAPH_BYTES, closePool: async () => undefined },
  );
  assert.equal(result.exitCode, 1);
  // Refused before the store, because a node with no `source_file` could never
  // become a hint even if the validator let it through.
  assert.match(result.stderr, /node_has_no_source_file/);
  assert.equal(db.annotations.length, 0);
});

test('a node with no source_file is refused rather than written invisible', async () => {
  const db = fakeDb();
  const result = await runGraphAnnotateCli(
    [`--project=${PROJECT}`, '--slug=nous', '--node=lib_no_path',
      '--tag=task_link', '--kind=task', `--authority=${TASK_ID}`],
    { databaseUrl: DB, withClient: db.withClient as never, readGraph: () => GRAPH_BYTES, closePool: async () => undefined },
  );
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /node_has_no_source_file/);
  assert.equal(db.annotations.length, 0);
});

// --- authority is resolved, not asserted ------------------------------------

test('a completed task is authority for nothing', async () => {
  const db = fakeDb({ taskStatus: 'completed' });
  const result = await cli(db);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /annotation_rejected:GRA_AUTHORITY_UNRESOLVED/);
  assert.equal(db.annotations.length, 0);
});

// --- argv contract ----------------------------------------------------------

test('identities and vocabularies are required, with no environment fallback', async () => {
  const db = fakeDb();
  const base = [`--project=${PROJECT}`, '--slug=nous', `--node=${NODE_ID}`,
    '--tag=task_link', '--kind=task', `--authority=${TASK_ID}`];
  for (const [drop, expected] of [
    ['--project=', /missing_project/],
    ['--slug=', /missing_or_invalid_slug/],
    ['--node=', /missing_node/],
    ['--authority=', /missing_authority/],
    ['--kind=', /invalid_kind/],
    ['--tag=', /invalid_tag/],
  ] as Array<[string, RegExp]>) {
    const argv = base.map((item) => (item.startsWith(drop) ? drop : item));
    const result = await runGraphAnnotateCli(argv, {
      databaseUrl: DB, withClient: db.withClient as never,
      readGraph: () => GRAPH_BYTES, closePool: async () => undefined,
    });
    assert.equal(result.exitCode, 1, `${drop} must be required`);
    assert.match(result.stderr, expected);
  }
  assert.equal(db.annotations.length, 0);
});

test('an unknown authority kind or tag is refused before any query', async () => {
  const db = fakeDb();
  for (const [bad, expected] of [
    ['--kind=structure', /invalid_kind/],
    ['--tag=note', /invalid_tag/],
  ] as Array<[string, RegExp]>) {
    const prefix = `${bad.split('=')[0]}=`;
    const result = await runGraphAnnotateCli(
      [`--project=${PROJECT}`, '--slug=nous', `--node=${NODE_ID}`,
        '--tag=task_link', '--kind=task', `--authority=${TASK_ID}`]
        .map((item) => (item.startsWith(prefix) ? bad : item)),
      { databaseUrl: DB, withClient: db.withClient as never, readGraph: () => GRAPH_BYTES, closePool: async () => undefined },
    );
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, expected);
  }
  assert.equal(db.statements.length, 0, 'a rejected vocabulary must not reach the database');
});

test('a connection failure never echoes the driver message', async () => {
  const result = await runGraphAnnotateCli(
    [`--project=${PROJECT}`, '--slug=nous', `--node=${NODE_ID}`,
      '--tag=task_link', '--kind=task', `--authority=${TASK_ID}`],
    {
      databaseUrl: DB,
      withClient: async () => ({ ok: false as const, error: 'postgres://user:secret@host refused' }),
      readGraph: () => GRAPH_BYTES,
      closePool: async () => undefined,
    },
  );
  assert.equal(result.exitCode, 1);
  assert.equal(result.stderr, 'graph_annotate_failed:client_failed\n');
  assert.equal(/secret|postgres:\/\//.test(result.stderr), false);
});

test('no database url is refused before anything else', async () => {
  const result = await runGraphAnnotateCli([`--project=${PROJECT}`], {
    databaseUrl: '', closePool: async () => undefined,
  });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /no_database_url/);
});
