import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import pg from 'pg';
import { projectPendingOrientation } from '../../lifecycle/orientation-projection-worker.js';
import { type OrientationManifest } from '../session-start-orientation.js';

const databaseUrl = process.env.NOUS_ACCEPTANCE_DATABASE_URL;
const lifecycleProjectId = 'orient-acc-proj-1';
const registeredProjectSlug = 'orientation-acceptance';
const CHECKPOINT_SHA = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2';

function sha256Prefix(buf: Buffer | string): string {
  return 'sha256:' + createHash('sha256').update(buf).digest('hex');
}

/**
 * Guard inclusion. These run without a database: they prove this suite can only
 * reach PostgreSQL through the guarded harness. Run standalone with no
 * acceptance URL it skips (never falling back to a developer database), and the
 * harness refuses any URL that is not the disposable acceptance target before
 * opening a connection.
 */
test('this suite is registered as a guarded PostgreSQL acceptance suite', async () => {
  const { POSTGRES_SUITES, classifySuite } = await import('../../../../../scripts/acceptance/run-acceptance.js');
  const name = 'architecture/src/lib/integrations/__tests__/orientation-projection.acceptance.test.ts';
  assert.ok(POSTGRES_SUITES.includes(name), 'orientation acceptance must be a PostgreSQL suite');
  assert.equal(classifySuite(name), 'postgres');
});

test('the harness refuses to run this suite against a non-acceptance database before connecting', async () => {
  const { runAcceptance } = await import('../../../../../scripts/acceptance/run-acceptance.js');
  const name = 'architecture/src/lib/integrations/__tests__/orientation-projection.acceptance.test.ts';

  // No URL at all: fail closed, no connection, no suite spawned.
  const missing = await runAcceptance({}, ['--suites', name]);
  assert.equal(missing.exitCode, 1);
  assert.match(missing.stderr, /missing_acceptance_url/);
  assert.equal(missing.stdout, '');

  // A URL that is not the disposable target is refused on shape alone. This is
  // a synthetic non-existent host: no developer or production database is named
  // or contacted anywhere in this test.
  const wrongTarget = await runAcceptance(
    { NOUS_ACCEPTANCE_DATABASE_URL: 'postgresql://u:p@127.0.0.1:5432/not_the_acceptance_db' },
    ['--suites', name],
  );
  assert.equal(wrongTarget.exitCode, 1);
  assert.match(wrongTarget.stderr, /port_mismatch|database_mismatch/);
  assert.equal(wrongTarget.stdout, '');
});

test('the suite skips rather than falling back to any other database when run standalone', () => {
  // Standalone `node --test` on this file with no acceptance URL must skip. The
  // suite reads NOUS_ACCEPTANCE_DATABASE_URL and nothing else — no developer or
  // worker URL is ever consulted.
  const source = readFileSync(fileURLToPath(import.meta.url), 'utf8');
  assert.doesNotMatch(source, /process\.env\.NOUS_DATABASE_URL/);
  assert.doesNotMatch(source, /process\.env\.NOUS_WORKER_DATABASE_URL/);
  assert.match(source, /skip: databaseUrl \? false :/);
});

test('production orientation projection derives from live PostgreSQL authority, persists digest-bound views, and dedupes replays', {
  skip: databaseUrl ? false : 'isolated acceptance database not configured',
}, async () => {
  assert.ok(databaseUrl);

  const nousRoot = join(tmpdir(), `nous-orientation-acceptance-${Date.now()}`);
  mkdirSync(nousRoot, { recursive: true });

  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();

  try {
    // 1. Clean isolated fixture state (disposable acceptance database only).
    await client.query('DELETE FROM orientation_projection_receipts WHERE project_id = $1', [lifecycleProjectId]);
    await client.query('DELETE FROM decision_authority_store WHERE project_id = $1', [lifecycleProjectId]);
    await client.query('DELETE FROM memory_records WHERE project_slug = $1', [registeredProjectSlug]);
    await client.query('DELETE FROM lifecycle_projection_state WHERE project_id = $1', [lifecycleProjectId]);

    // 2. Seed authoritative PostgreSQL state.
    const sampleState = {
      schemaVersion: '1',
      projectId: lifecycleProjectId,
      lastEventId: '100',
      plans: {
        'plan-acc-1@v1': {
          plan: {
            schemaVersion: '1',
            planId: 'plan-acc-1',
            planVersion: 'v1',
            state: 'active',
            requirements: [],
            acceptanceCriteria: [],
          },
          lastEventId: '90',
          lastGeneration: 1,
        },
      },
      tasks: {
        'task-acc-1': {
          planId: 'plan-acc-1',
          planVersion: 'v1',
          status: 'started',
          lastEventId: '95',
          lastGeneration: 2,
        },
      },
      hostSessions: {},
    };

    await client.query(
      `INSERT INTO lifecycle_projection_state (project_id, schema_version, state, last_event_id, updated_at)
       VALUES ($1, '1', $2, 100, NOW())`,
      [lifecycleProjectId, JSON.stringify(sampleState)],
    );

    await client.query(
      `INSERT INTO decision_authority_store (
         project_id, decision_id, event_id, idempotency_key, state, rationale, created_at, updated_at
       ) VALUES ($1, $2, 101, $3, 'active', 'Orientation Acceptance Rationale', NOW(), NOW())`,
      [lifecycleProjectId, 'dec-orient-01', `key-dec-${lifecycleProjectId}-1`],
    );

    // The checkpoint SHA lives in the evidence pointer, which is where the
    // schema CHECK requires a resolvable pointer for kind='checkpoint'.
    await client.query(
      `INSERT INTO memory_records (
         id, project_slug, kind, content, evidence_ref, metadata, created_at, updated_at
       ) VALUES ($1, $2, 'checkpoint', 'Orientation Checkpoint', $3, $4, NOW(), NOW())`,
      [
        'mem-rec-01',
        registeredProjectSlug,
        JSON.stringify({ gitRevision: CHECKPOINT_SHA }),
        JSON.stringify({ source: 'orientation_acceptance' }),
      ],
    );

    // 3. Run the production worker against live PostgreSQL.
    const workerResult = await projectPendingOrientation({
      projectId: lifecycleProjectId,
      registeredProjectSlug,
      nousRoot,
      databaseUrl,
    });
    assert.equal(workerResult.ok, true, `worker failed: ${JSON.stringify(workerResult)}`);
    if (!workerResult.ok) return;
    assert.equal(workerResult.status, 'published');
    assert.equal(workerResult.workUnits, 1);

    // 4. The receipt is metadata-only: identity, generation, digests, timestamp.
    const receiptRes = await client.query(
      `SELECT project_id, project_slug, authority_generation, input_digest, markdown_digest
       FROM orientation_projection_receipts WHERE project_id = $1`,
      [lifecycleProjectId],
    );
    assert.equal(receiptRes.rowCount, 1);
    assert.equal(receiptRes.rows[0].input_digest, workerResult.inputDigest);
    assert.equal(receiptRes.rows[0].markdown_digest, workerResult.markdownDigest);

    const columnsRes = await client.query(
      `SELECT column_name FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'orientation_projection_receipts'
       ORDER BY ordinal_position`,
    );
    assert.deepEqual(columnsRes.rows.map((r) => r.column_name), [
      'project_id',
      'project_slug',
      'authority_generation',
      'input_digest',
      'markdown_digest',
      'published_at',
    ]);

    // 5. The published bytes match the worker's declared digests.
    const viewsDir = join(nousRoot, 'projects', registeredProjectSlug, 'views', 'orientation');
    const jsonPath = join(viewsDir, 'current.json');
    const mdPath = join(viewsDir, 'current.md');
    assert.ok(existsSync(jsonPath));
    assert.ok(existsSync(mdPath));

    const mdRaw = readFileSync(mdPath);
    assert.equal(sha256Prefix(mdRaw), workerResult.markdownDigest);

    const manifest = JSON.parse(readFileSync(jsonPath, 'utf8')) as OrientationManifest;
    assert.equal(manifest.schemaVersion, 'nous-orientation/v1');
    assert.equal(manifest.owner, 'nous:orientation-projection-worker');
    assert.equal(manifest.projectId, lifecycleProjectId);
    assert.equal(manifest.projectSlug, registeredProjectSlug);
    assert.equal(manifest.markdownDigest, workerResult.markdownDigest);
    assert.equal(manifest.inputDigest, workerResult.inputDigest);
    // The checkpoint SHA read from live PostgreSQL evidence reaches the manifest.
    assert.equal(manifest.checkpointSha, CHECKPOINT_SHA);

    // 6. Replay dedupes without rewriting.
    const dedupeResult = await projectPendingOrientation({
      projectId: lifecycleProjectId,
      registeredProjectSlug,
      nousRoot,
      databaseUrl,
    });
    assert.equal(dedupeResult.ok, true);
    if (dedupeResult.ok) {
      assert.equal(dedupeResult.status, 'deduped');
      assert.equal(dedupeResult.workUnits, 0);
    }
  } finally {
    await client.end().catch(() => {});
    // Best-effort: the host process can still hold a handle on its cwd for a
    // moment after exit (EBUSY on Windows). This is disposable temp state, so a
    // failed unlink must not mask the acceptance verdict.
    try {
      rmSync(nousRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch { /* disposable temp fixture */ }
  }
});
