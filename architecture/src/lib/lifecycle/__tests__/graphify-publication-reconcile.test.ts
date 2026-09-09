import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import pg from 'pg';
import { publishPreparedGraphify } from '../graphify-publication-worker.js';
import { buildGraphifyCapsuleHints } from '../graphify-capsule-hints.js';
import { closeNousEventPool } from '../../events/store.js';

const databaseUrl = process.env.NOUS_ACCEPTANCE_DATABASE_URL;
const lifecycleProjectId = 'graphify-g3g4-acceptance';
const registeredProjectSlug = 'g3g4-acceptance';

const graph1 = {
  nodes: [
    { id: 'src_a', source_file: 'src/a.ts' },
    { id: 'src_b', source_file: 'src/b.ts' },
  ],
  links: [],
};
const graph2 = {
  nodes: [
    { id: 'src_a', source_file: 'src/a.ts' },
    { id: 'src_c', source_file: 'src/c.ts' },
  ],
  links: [],
};
const g1Bytes = Buffer.from(JSON.stringify(graph1));
const g2Bytes = Buffer.from(JSON.stringify(graph2));
const g1Digest = createHash('sha256').update(g1Bytes).digest('hex');
const g2Digest = createHash('sha256').update(g2Bytes).digest('hex');
const fp1 = '1' + '1'.repeat(63);
const fp2 = '2' + '2'.repeat(63);
const oldDigest = 'b'.repeat(64);
const evDigest = createHash('sha256').update('acceptance-ev').digest('hex');

function nousEventColumns(): string {
  // Minimal columns for the nous_events table; omit nullable columns.
  // full list includes source, created_at; everything else nullable.
  return '(project_id, event_type, source, payload, created_at)';
}

function nousEventValues(index: number, path: string) {
  const payloadDigest = index === 1 ? evDigest : createHash('sha256').update(`ev${index}`).digest('hex');
  return `('${lifecycleProjectId}', 'host:file:changed', 'acceptance', '${JSON.stringify({ path, digest: payloadDigest }).replace(/'/g, "''")}'::jsonb, NOW())`;
}

/**
 * Every table this fixture writes to, deleted by its own project id only.
 * Scoped deliberately: `lifecycleProjectId` is a fixture-only identity that no
 * real project uses, so this can never reach another suite's or a developer's
 * data. Ordered children-first so foreign keys cannot block the cleanup.
 */
const FIXTURE_TABLES = [
  'graph_lifecycle_annotations',
  'lifecycle_projection_state',
  'graphify_build_state',
  'nous_events',
] as const;

async function clearFixtureRows(client: pg.Client): Promise<void> {
  for (const table of FIXTURE_TABLES) {
    // A table missing on an older schema must not mask the real assertion.
    await client.query(`DELETE FROM ${table} WHERE project_id = $1`, [lifecycleProjectId])
      .catch(() => undefined);
  }
}

test('G3 prepared bundle publication, old-to-new reconcile, G4 stale exclusion', {
  skip: databaseUrl ? false : 'isolated acceptance database not configured',
}, async () => {
  assert.ok(databaseUrl);

  const nousRoot = join(tmpdir(), `nous-graphify-g3g4-${Date.now()}`);
  const graphifyDir = join(nousRoot, 'projects', registeredProjectSlug, 'runtime', 'graphify');
  const bundleDir1 = join(graphifyDir, 'bundles', fp1);
  const bundleDir2 = join(graphifyDir, 'bundles', fp2);
  try {
    mkdirSync(bundleDir1, { recursive: true });
    mkdirSync(bundleDir2, { recursive: true });
    writeFileSync(join(bundleDir1, 'graph.json'), g1Bytes);
    writeFileSync(join(bundleDir2, 'graph.json'), g2Bytes);
  } catch (err) {
    // Cleanup before asserting
    try { rmSync(nousRoot, { recursive: true, force: true }); } catch { /* ignore */ }
    throw err;
  }

  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();

  // This suite seeds a FIXED project id, so a row surviving any earlier run
  // makes the seeding INSERT fail with a duplicate key and the suite becomes
  // pass-once-per-database. Clear this fixture's own rows up front so a crashed
  // or killed prior run cannot poison every later one.
  await clearFixtureRows(client);

  try {
    // --- Setup: seed graphify_build_state with prepared receipt ---
    await client.query(`INSERT INTO graphify_build_state (
      project_id, pending_build_at, source_fingerprint, prepared_fingerprint,
      prepared_digest, last_published_digest, last_published_at, in_flight,
      cursor_last_event_id, stale_queued, attempts, last_error, updated_at
    ) VALUES ($1, $2, NULL, $3, $4, NULL, NULL, FALSE, '0', 0, 1, NULL, NOW())`, [
      lifecycleProjectId,
      new Date().toISOString(),
      fp1,
      g1Digest,
    ]);

    // --- Setup: seed events ---
    // Insert two file-changed events for pub1. Need valid nous_events rows.
    // Use full column list to avoid NOT NULL constraint issues.
    const events1 = await client.query<{ id: string }>(
      `INSERT INTO nous_events ${nousEventColumns()} VALUES ${nousEventValues(1, 'src/a.ts')}, ${nousEventValues(2, 'src/b.ts')} RETURNING id::text`,
    );
    // Model G2's prepared range. G3 must consume only events covered by it;
    // this fixture does not prove G2's transaction-settlement protocol.
    const watermark1 = events1.rows.reduce((max, row) => BigInt(row.id) > max ? BigInt(row.id) : max, 0n).toString();
    await client.query('UPDATE graphify_build_state SET watermark_event_id = $2 WHERE project_id = $1', [lifecycleProjectId, watermark1]);

    // --- G3: First publication (no prior digest, no reconcile) ---
    const pub1 = await publishPreparedGraphify({
      lifecycleProjectId,
      registeredProjectSlug,
      nousRoot,
      databaseUrl,
      limit: 10,
    });

    assert.equal(pub1.ok, true, `pub1 failed: ${JSON.stringify(pub1)}`);
    if (!pub1.ok) return;
    assert.equal(pub1.status, 'published');
    assert.equal(pub1.digest, g1Digest);
    assert.equal(pub1.workUnits, 2);

    // Verify: last_published_digest set, prepared fields cleared, cursor advanced
    const state1 = await client.query(
      `SELECT last_published_digest, prepared_fingerprint, prepared_digest,
              last_published_at, cursor_last_event_id
         FROM graphify_build_state WHERE project_id = $1`,
      [lifecycleProjectId],
    );
    assert.equal(state1.rows[0].last_published_digest, g1Digest);
    assert.strictEqual(state1.rows[0].prepared_fingerprint, null);
    assert.strictEqual(state1.rows[0].prepared_digest, null);
    assert.ok(state1.rows[0].last_published_at);
    const cursorAfterPub1 = String(state1.rows[0].cursor_last_event_id);
    assert.equal(cursorAfterPub1, watermark1);

    // Verify canonical graph.json written to disk
    const canonical = readFileSync(join(graphifyDir, 'graph.json'));
    assert.equal(createHash('sha256').update(canonical).digest('hex'), g1Digest);

    // --- Setup: mark first pub as "old", seed annotations on old digest ---
    await client.query(
      `UPDATE graphify_build_state
          SET last_published_digest = $1,
              prepared_fingerprint = $2,
              prepared_digest = $3
        WHERE project_id = $4`,
      [oldDigest, fp2, g2Digest, lifecycleProjectId],
    );

    // Insert annotations on old digest
    await client.query(`INSERT INTO graph_lifecycle_annotations (
      project_id, graph_digest, node_id, tag_type, authority_ref,
      authority_kind, metadata, status, created_at, updated_at
    ) VALUES
      ($1, $2, 'src_a', 'task_link', 'task-a', 'task', '{"source_file":"src/a.ts"}'::jsonb, 'active', NOW(), NOW()),
      ($1, $2, 'src_b', 'task_link', 'task-b', 'task', '{"source_file":"src/b.ts"}'::jsonb, 'active', NOW(), NOW())`,
      [lifecycleProjectId, oldDigest],
    );

    // Seed lifecycle_projection_state so authority resolver finds active tasks.
    // Must match the full LifecycleProjectionState shape: schemaVersion,
    // projectId, lastEventId, plans, tasks, hostSessions.
    const projectionState = JSON.stringify({
      schemaVersion: '1',
      projectId: lifecycleProjectId,
      lastEventId: '0',
      plans: {},
      tasks: { 'task-a': { status: 'pending' }, 'task-b': { status: 'pending' } },
      hostSessions: {},
    });
    await client.query(
      `INSERT INTO lifecycle_projection_state (project_id, schema_version, last_event_id, state, updated_at)
       VALUES ($1, '1', 0, $2::jsonb, NOW())
       ON CONFLICT (project_id) DO UPDATE SET
         schema_version = EXCLUDED.schema_version,
         last_event_id = EXCLUDED.last_event_id,
         state = EXCLUDED.state,
         updated_at = EXCLUDED.updated_at`,
      [lifecycleProjectId, projectionState],
    );

    // --- Setup: new events for pub2 (ids > cursorAfterPub1) ---
    const events2 = await client.query<{ id: string }>(
      `INSERT INTO nous_events ${nousEventColumns()} VALUES ${nousEventValues(3, 'src/c.ts')} RETURNING id::text`,
    );
    const watermark2 = events2.rows[0].id;
    assert.ok(BigInt(watermark2) > BigInt(cursorAfterPub1));
    await client.query('UPDATE graphify_build_state SET watermark_event_id = $2 WHERE project_id = $1', [lifecycleProjectId, watermark2]);

    // --- G3: Second publication — reconcile old→new ---
    const pub2 = await publishPreparedGraphify({
      lifecycleProjectId,
      registeredProjectSlug,
      nousRoot,
      databaseUrl,
      limit: 10,
    });

    assert.equal(pub2.ok, true, `pub2 failed: ${JSON.stringify(pub2)}`);
    if (!pub2.ok) return;
    assert.equal(pub2.status, 'published');
    assert.equal(pub2.digest, g2Digest);
    assert.equal(pub2.workUnits, 1);

    // Verify state advanced
    const state2 = await client.query(
      `SELECT last_published_digest, last_published_at, prepared_fingerprint, prepared_digest,
              cursor_last_event_id
         FROM graphify_build_state WHERE project_id = $1`,
      [lifecycleProjectId],
    );
    assert.equal(state2.rows[0].last_published_digest, g2Digest);
    assert.strictEqual(state2.rows[0].prepared_fingerprint, null);
    assert.strictEqual(state2.rows[0].prepared_digest, null);
    const cursorAfterPub2 = String(state2.rows[0].cursor_last_event_id);
    assert.equal(cursorAfterPub2, watermark2);

    // Verify reconciliation: src_a copied to new digest, src_b staled
    const annotations = await client.query(
      `SELECT graph_digest, node_id, status
         FROM graph_lifecycle_annotations
        WHERE project_id = $1
        ORDER BY node_id, graph_digest`,
      [lifecycleProjectId],
    );

    // src_a on new digest (g2Digest) should be active (copied over)
    const aNew = annotations.rows.find(
      (r: any) => r.node_id === 'src_a' && r.graph_digest === g2Digest,
    );
    assert.ok(aNew, 'src_a should exist on new digest');
    assert.equal(aNew.status, 'active');

    // src_b on old digest should be stale_requires_revalidation (removed from graph)
    const bOld = annotations.rows.find(
      (r: any) => r.node_id === 'src_b' && r.graph_digest === oldDigest,
    );
    assert.ok(bOld, 'src_b should still exist on old digest');
    assert.equal(bOld.status, 'stale_requires_revalidation');

    // --- G4: Stale annotations excluded from capsule hints ---
    // Also insert a stale row on the current digest to prove G4 excludes by digest.
    await client.query(`INSERT INTO graph_lifecycle_annotations (
      project_id, graph_digest, node_id, tag_type, authority_ref,
      authority_kind, metadata, status, created_at, updated_at
    ) VALUES ($1, $2, 'src_stale', 'task_link', 'task-a', 'task', '{"source_file":"src/stale.ts"}'::jsonb, 'stale_requires_revalidation', NOW(), NOW())`,
      [lifecycleProjectId, g2Digest],
    );

    const hints = await buildGraphifyCapsuleHints({
      client,
      lifecycleProjectId,
      authorityIds: ['task-a'],
      readScope: ['src'],
    });

    assert.equal(hints.ok, true, `G4 hints failed: ${JSON.stringify(hints)}`);
    if (!hints.ok) return;

    const hintNodeIds = hints.graphHints.map((h) => h.nodeId);
    const hintPaths = hints.graphHints.map((h) => h.path);

    // src_a should be present (active on current digest), scoped by source_file
    assert.ok(
      hintNodeIds.includes('src_a'),
      `src_a should be in hints, got: ${JSON.stringify(hints.graphHints)}`,
    );
    assert.ok(
      hintPaths.includes('src/a.ts'),
      `src/a.ts path should be in hints, got: ${JSON.stringify(hintPaths)}`,
    );

    // src_b must not appear (stale on old digest, not on current digest)
    assert.ok(
      !hintNodeIds.includes('src_b'),
      `stale src_b must not appear in hints, got: ${JSON.stringify(hintNodeIds)}`,
    );

    // src_stale must not appear (stale row even on current digest)
    assert.ok(
      !hintNodeIds.includes('src_stale'),
      'stale src_stale must not appear in hints',
    );

    // G4 fingerprint must reference the current published digest
    assert.equal(hints.fingerprint?.kind, 'graphify');
    assert.equal(hints.fingerprint?.digest, g2Digest);
    assert.equal(hints.fingerprint?.ref, lifecycleProjectId);

    // G3 replay with a freshly prepared receipt for the current digest is inert.
    await client.query(
      `UPDATE graphify_build_state
          SET prepared_fingerprint = $1,
              prepared_digest = $2
        WHERE project_id = $3`,
      [fp2, g2Digest, lifecycleProjectId],
    );
    const replay = await publishPreparedGraphify({
      lifecycleProjectId,
      registeredProjectSlug,
      nousRoot,
      databaseUrl,
      limit: 10,
    });

    assert.equal(replay.ok, true);
    if (replay.ok) {
      assert.equal(replay.status, 'already_published');
      assert.equal(replay.workUnits, 0);
    }
    const stateAfterReplay = await client.query(
      `SELECT prepared_fingerprint, prepared_digest, cursor_last_event_id
         FROM graphify_build_state WHERE project_id = $1`,
      [lifecycleProjectId],
    );
    // The replayed receipt is consumed (cleared) so G2 cannot durable-noop it.
    assert.strictEqual(stateAfterReplay.rows[0].prepared_fingerprint, null);
    assert.strictEqual(stateAfterReplay.rows[0].prepared_digest, null);
    assert.equal(String(stateAfterReplay.rows[0].cursor_last_event_id), cursorAfterPub2);
  } finally {
    // Leave the database as it was found: the filesystem cleanup below was
    // never enough on its own, because the seeded row outlives the temp dir.
    await clearFixtureRows(client).catch(() => undefined);
    await client.end().catch(() => undefined);
    try { rmSync(nousRoot, { recursive: true, force: true }); } catch { /* ignore */ }
    await closeNousEventPool().catch(() => undefined);
  }
});
