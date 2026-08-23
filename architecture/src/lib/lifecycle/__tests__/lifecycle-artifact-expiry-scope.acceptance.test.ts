/**
 * E1-a acceptance: lifecycle artifact retention and project-scoped detail
 * against the disposable acceptance PostgreSQL.
 *
 * Two defects this suite pins, both invisible to mock-backed unit tests
 * because only a real server enforces CHECK constraints and only a real
 * two-project dataset can leak across a project boundary:
 *
 *  1. `chk_artifact_events_job_type` never learned `'lifecycle'`. The
 *     2026-08-18 migration widened `artifact_registry` only, so a registered
 *     lifecycle pointer expires into an artifact_events INSERT that violates
 *     the CHECK. Both worker lanes run that INSERT inside a transaction, so
 *     the failure is not per-row: it poisons the whole batch.
 *  2. `getArtifactDetail(id)` looked artifacts up by primary key alone. The
 *     evidence spec forbids cross-project evidence leakage, so an id from
 *     another project must resolve to null under the trusted slug.
 *  3. `superseded_pointer` retention was structurally INERT. Every promoted
 *     canonical pointer carries a permanent `artifact_run_receipts` row bound
 *     to its own artifact_id, and its successor permanently references it via
 *     `supersedes_artifact_id`. Treating both as live references meant a
 *     superseded predecessor was `skippedReferenced` on every run, forever —
 *     the class collected nothing while claiming to bound byte growth. A
 *     mock-backed test cannot see this: it asserts on generated SQL text, and
 *     the SQL is identical whether the branch protects a live artifact or
 *     blocks every pointer ever promoted. Only a real dataset with a real
 *     receipt and a real lineage edge exposes it.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import pg from 'pg';
import { createHash } from 'node:crypto';
import { projectPendingRetention } from '../retention-worker.js';
import { projectPendingPayloadDeletion } from '../payload-janitor.js';
import { getArtifactDetail } from '../../persistence/artifact-query.js';
import { registerArtifactPointer } from '../../persistence/artifact-lifecycle.js';
import { __setPoolForTesting } from '../../persistence/executor-persistence-internal.js';

const databaseUrl = process.env.NOUS_ACCEPTANCE_DATABASE_URL;
const skip = databaseUrl ? false : 'isolated acceptance database not configured';

/** Insert one project + executor job + registered lifecycle artifact pointer. */
async function seedLifecycleArtifact(client: pg.Client, opts: {
  projectId: string;
  projectSlug: string;
  jobId: string;
  artifactId: string;
  path: string;
  /** Already past its retention window when true. */
  expired: boolean;
}): Promise<void> {
  await client.query('INSERT INTO projects (id, slug, name) VALUES ($1, $2, $3)', [
    opts.projectId, opts.projectSlug, `E1-a ${opts.projectSlug}`,
  ]);
  await client.query(
    'INSERT INTO executor_jobs (id, project_id, project_slug, task, status) VALUES ($1, $2, $3, $4, $5)',
    [opts.jobId, opts.projectId, opts.projectSlug, 'e1a acceptance', 'finished'],
  );
  await client.query(
    `INSERT INTO artifact_registry
       (id, project_id, project_slug, job_id, job_type, artifact_type, lifecycle_state, path, retention_until)
     VALUES ($1, $2, $3, $4, 'lifecycle', 'evidence', 'generated', $5, $6)`,
    [
      opts.artifactId, opts.projectId, opts.projectSlug, opts.jobId, opts.path,
      opts.expired ? new Date(Date.now() - 86_400_000) : new Date(Date.now() + 86_400_000),
    ],
  );
}

async function dropProject(client: pg.Client, projectId: string, projectSlug: string): Promise<void> {
  await client.query(
    'DELETE FROM artifact_events WHERE artifact_id IN (SELECT id FROM artifact_registry WHERE project_slug = $1)',
    [projectSlug],
  ).catch(() => undefined);
  await client.query('DELETE FROM artifact_registry WHERE project_slug = $1', [projectSlug]).catch(() => undefined);
  await client.query('DELETE FROM executor_jobs WHERE project_slug = $1', [projectSlug]).catch(() => undefined);
  await client.query('DELETE FROM projects WHERE id = $1', [projectId]).catch(() => undefined);
}

test('retention expires a lifecycle-owned artifact and records its history event', {
  skip,
}, async () => {
  assert.ok(databaseUrl);
  const suffix = randomUUID().slice(0, 8);
  const projectId = randomUUID();
  const projectSlug = `e1a-ret-${suffix}`;
  const artifactId = `e1a-art-${suffix}`;
  const nousRoot = join(tmpdir(), `nous-e1a-${suffix}`);
  const relativePath = join('projects', projectSlug, 'runtime', 'evidence', 'report.md');
  const absolutePath = join(nousRoot, relativePath);
  mkdirSync(dirname(absolutePath), { recursive: true });
  writeFileSync(absolutePath, `e1a payload ${suffix}\n`, 'utf8');

  const observer = new pg.Client({ connectionString: databaseUrl });
  await observer.connect();
  try {
    await seedLifecycleArtifact(observer, {
      projectId, projectSlug, jobId: `e1a-job-${suffix}`, artifactId,
      path: absolutePath, expired: true,
    });

    // Defect 1: the artifact_events CHECK still excludes 'lifecycle', so this
    // batch aborts its transaction instead of expiring the pointer.
    //
    // Retention is two-scan (2026-08-27): the first scan only MARKS. This is
    // the assertion that would catch a regression back to single-scan delete,
    // and only a real server proves the mark SQL and its CHECK constraints are
    // valid — a mock cannot reject `retention_grace_until` without a mark.
    const firstScan = await projectPendingRetention({
      projectId: projectSlug,
      databaseUrl,
      limit: 10,
    });
    assert.equal(firstScan.ok, true, `retention lane failed: ${JSON.stringify(firstScan)}`);
    assert.ok(firstScan.ok);
    assert.deepEqual(firstScan.errors, [], 'retention must mark lifecycle artifacts without error codes');
    assert.equal(firstScan.marked, 1, 'first scan marks a cleanup candidate');
    assert.equal(firstScan.expiredRegistry, 0, 'first scan must not expire');
    assert.equal(firstScan.payloadsPendingDeletion, 0, 'nothing reaches the janitor yet');

    const marked = await observer.query(
      `SELECT retention_class, retention_marked_at IS NOT NULL AS is_marked,
              retention_grace_until > now() AS in_grace
         FROM artifact_registry WHERE id = $1`,
      [artifactId],
    );
    assert.equal(marked.rows[0]?.is_marked, true);
    assert.equal(marked.rows[0]?.retention_class, 'expired_intermediate');
    assert.equal(marked.rows[0]?.in_grace, true, 'a fresh mark starts inside its grace window');

    // Inside grace the janitor must see nothing: the row is not yet expired.
    const earlyJanitor = await projectPendingPayloadDeletion({
      projectId: projectSlug, nousRoot, databaseUrl, limit: 10,
    });
    assert.ok(earlyJanitor.ok);
    assert.equal(earlyJanitor.payloadsDeleted, 0, 'grace period protects the bytes');
    assert.equal(existsSync(absolutePath), true, 'payload survives its grace window');

    // Expire the grace boundary the way time would, then run the second scan.
    await observer.query(
      "UPDATE artifact_registry SET retention_grace_until = now() - INTERVAL '1 hour' WHERE id = $1",
      [artifactId],
    );
    const retention = await projectPendingRetention({
      projectId: projectSlug,
      databaseUrl,
      limit: 10,
    });
    assert.equal(retention.ok, true, `retention lane failed: ${JSON.stringify(retention)}`);
    assert.ok(retention.ok);
    assert.deepEqual(retention.errors, [], 'retention must expire lifecycle artifacts without error codes');
    assert.equal(retention.expiredRegistry, 1);
    assert.equal(retention.payloadsPendingDeletion, 1);

    const state = await observer.query('SELECT lifecycle_state FROM artifact_registry WHERE id = $1', [artifactId]);
    assert.equal(state.rows[0]?.lifecycle_state, 'expired');

    const events = await observer.query(
      `SELECT job_type, event_type, metadata->>'payload_status' AS payload_status
         FROM artifact_events WHERE artifact_id = $1`,
      [artifactId],
    );
    assert.equal(events.rows.length, 1, 'exactly one deterministic expiry event');
    assert.equal(events.rows[0].job_type, 'lifecycle', 'the lifecycle job_type must survive the CHECK');
    assert.equal(events.rows[0].event_type, 'expired');
    assert.equal(events.rows[0].payload_status, 'pending_deletion');

    // The janitor consumes the same lifecycle job_type on its terminal event.
    const janitor = await projectPendingPayloadDeletion({
      projectId: projectSlug,
      nousRoot,
      databaseUrl,
      limit: 10,
    });
    assert.equal(janitor.ok, true, `janitor lane failed: ${JSON.stringify(janitor)}`);
    assert.ok(janitor.ok);
    assert.deepEqual(janitor.errors, [], 'janitor must delete lifecycle payloads without error codes');
    assert.equal(janitor.payloadsDeleted, 1);
    assert.equal(existsSync(absolutePath), false, 'payload bytes are unlinked');

    const terminal = await observer.query(
      `SELECT job_type FROM artifact_events WHERE artifact_id = $1 AND event_type = 'payload_deleted'`,
      [artifactId],
    );
    assert.equal(terminal.rows.length, 1);
    assert.equal(terminal.rows[0].job_type, 'lifecycle');

    // Registry row and history stay durable after payload deletion, and the
    // row now carries a bounded tombstone. Only a real server proves the
    // reason code satisfies chk_artifact_registry_payload_deleted_reason and
    // that the paired-columns CHECK accepts the write.
    const durable = await observer.query(
      `SELECT id, path, digest, payload_deleted_reason,
              payload_deleted_at IS NOT NULL AS tombstoned
         FROM artifact_registry WHERE id = $1`,
      [artifactId],
    );
    assert.equal(durable.rows.length, 1, 'registry row is never deleted by the janitor');
    assert.equal(durable.rows[0].tombstoned, true, 'collected payload leaves a tombstone');
    assert.equal(durable.rows[0].payload_deleted_reason, 'retention_payload_janitor');
    assert.ok(durable.rows[0].path, 'canonical pointer identity outlives the bytes');

    // Replay: a tombstoned row leaves the janitor's candidate set entirely.
    const replay = await projectPendingPayloadDeletion({
      projectId: projectSlug, nousRoot, databaseUrl, limit: 10,
    });
    assert.ok(replay.ok);
    assert.equal(replay.scanned, 0, 'a tombstoned row is not rescanned forever');
  } finally {
    await dropProject(observer, projectId, projectSlug);
    await observer.end().catch(() => undefined);
    rmSync(nousRoot, { recursive: true, force: true });
  }
});

test('artifact detail resolves only within the trusted project scope', {
  skip,
}, async () => {
  assert.ok(databaseUrl);
  const suffix = randomUUID().slice(0, 8);
  const ownId = randomUUID();
  const otherId = randomUUID();
  const ownSlug = `e1a-own-${suffix}`;
  const otherSlug = `e1a-other-${suffix}`;
  const ownArtifact = `e1a-own-art-${suffix}`;
  const otherArtifact = `e1a-other-art-${suffix}`;

  const observer = new pg.Client({ connectionString: databaseUrl });
  await observer.connect();
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 2 });
  __setPoolForTesting(pool as unknown as Parameters<typeof __setPoolForTesting>[0]);
  try {
    await seedLifecycleArtifact(observer, {
      projectId: ownId, projectSlug: ownSlug, jobId: `e1a-own-job-${suffix}`,
      artifactId: ownArtifact, path: 'evidence/own.md', expired: false,
    });
    await seedLifecycleArtifact(observer, {
      projectId: otherId, projectSlug: otherSlug, jobId: `e1a-other-job-${suffix}`,
      artifactId: otherArtifact, path: 'evidence/other.md', expired: false,
    });

    const own = await getArtifactDetail(ownArtifact, ownSlug);
    assert.ok(own, 'an in-scope artifact still resolves');
    assert.equal(own.id, ownArtifact);
    assert.equal(own.projectSlug, ownSlug);

    // Defect 2: keying on the primary key alone leaks another project's
    // evidence metadata to whoever can guess or replay an id.
    const leaked = await getArtifactDetail(otherArtifact, ownSlug);
    assert.equal(leaked, null, 'another project’s artifact must not resolve under the trusted slug');

    // The same id remains readable under its own trusted scope.
    const other = await getArtifactDetail(otherArtifact, otherSlug);
    assert.ok(other);
    assert.equal(other.projectSlug, otherSlug);
  } finally {
    __setPoolForTesting(null);
    await pool.end().catch(() => undefined);
    await dropProject(observer, ownId, ownSlug);
    await dropProject(observer, otherId, otherSlug);
    await observer.end().catch(() => undefined);
  }
});

/**
 * Same-pointer supersession, driven through the PRODUCTION registration API.
 *
 * Nothing here hand-seeds artifact_registry. Earlier revisions of this suite
 * did, and every one encoded a shape production never produces — first an
 * absolute filesystem path where production stores a nous:// URI, then two
 * DISTINCT files (report-v1.md / report-v2.md) where production writes ONE.
 * That second fiction hid a data-loss defect: registerArtifactPointer derives
 * the artifact id from (slug, pointer, digest), so changed bytes at one
 * pointer produce a new ROW whose path column is byte-identical to its
 * predecessor's. Both versions name one file, v2's bytes overwrote v1's in
 * place, and collecting "v1's payload" unlinked the CURRENT verified body.
 *
 * Driving registerArtifactPointer directly is what stops that recurring: the
 * invariant cannot drift from production because it IS production.
 */
const digestOf = (body: string): string => createHash('sha256').update(body, 'utf8').digest('hex');

test('same-pointer supersession never unlinks the current version bytes', {
  skip,
}, async () => {
  assert.ok(databaseUrl);
  const suffix = randomUUID().slice(0, 8);
  const projectId = randomUUID();
  const projectSlug = `e1-occ-${suffix}`;
  const pointer = `nous://project/${projectSlug}/runtime/${encodeURIComponent('evidence/report.md')}`;
  const nousRoot = join(tmpdir(), `nous-e1-occ-${suffix}`);
  // ONE file: the canonical mapping of that ONE pointer.
  const shared = join(nousRoot, 'projects', projectSlug, 'runtime', 'evidence', 'report.md');
  mkdirSync(dirname(shared), { recursive: true });

  const observer = new pg.Client({ connectionString: databaseUrl });
  await observer.connect();
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 2 });
  try {
    await observer.query('INSERT INTO projects (id, slug, name) VALUES ($1, $2, $3)', [
      projectId, projectSlug, `E1 occupancy ${projectSlug}`,
    ]);
    const base = {
      projectSlug,
      pointer,
      artifactClass: 'canonical_report',
      freshness: 'current' as const,
    };

    const v1Body = `occupancy v1 ${suffix}\n`;
    writeFileSync(shared, v1Body, 'utf8');
    const first = await registerArtifactPointer(
      { ...base, digest: digestOf(v1Body), byteSize: Buffer.byteLength(v1Body) }, pool);
    assert.equal(first.ok, true, `v1 registration failed: ${JSON.stringify(first)}`);

    // v2: same pointer, changed bytes — production overwrites the same file.
    const v2Body = `occupancy v2 ${suffix}\n`;
    writeFileSync(shared, v2Body, 'utf8');
    const second = await registerArtifactPointer(
      { ...base, digest: digestOf(v2Body), byteSize: Buffer.byteLength(v2Body) }, pool);
    assert.equal(second.ok, true, `v2 registration failed: ${JSON.stringify(second)}`);
    assert.ok(first.ok && second.ok);
    assert.notEqual(first.artifactId, second.artifactId, 'changed bytes are a distinct identity');

    // The invariant that makes this dangerous, asserted rather than assumed.
    const paths = await observer.query(
      `SELECT id, path, lifecycle_state FROM artifact_registry
        WHERE project_slug = $1 AND artifact_type = 'canonical_pointer'
        ORDER BY created_at ASC`, [projectSlug]);
    assert.equal(paths.rows.length, 2);
    assert.equal(paths.rows[0].path, paths.rows[1].path, 'both versions name ONE file');
    assert.equal(paths.rows[0].lifecycle_state, 'superseded');
    assert.equal(paths.rows[1].lifecycle_state, 'promoted');

    // Age the retired row past the candidacy gate and run the full loop.
    await observer.query(
      `UPDATE artifact_registry SET superseded_at = now() - INTERVAL '90 days'
        WHERE project_slug = $1 AND lifecycle_state = 'superseded'`, [projectSlug]);

    const scan1 = await projectPendingRetention({ projectId: projectSlug, databaseUrl, limit: 10 });
    assert.ok(scan1.ok, `retention failed: ${JSON.stringify(scan1)}`);
    assert.deepEqual(scan1.errors, []);
    // Truthful accounting: the file is occupied by the CURRENT version, so the
    // retired row is honestly referenced — not marked, not silently ignored.
    assert.equal(scan1.skippedReferenced, 1, 'live occupancy must be reported as a reference');
    assert.equal(scan1.marked, 0, 'a row whose file is live must not become a cleanup candidate');

    // Even if a boundary somehow elapsed, the janitor must never take the file.
    await observer.query(
      `UPDATE artifact_registry SET retention_grace_until = now() - INTERVAL '1 hour'
        WHERE project_slug = $1 AND retention_marked_at IS NOT NULL`, [projectSlug]);
    const scan2 = await projectPendingRetention({ projectId: projectSlug, databaseUrl, limit: 10 });
    assert.ok(scan2.ok);
    const janitor = await projectPendingPayloadDeletion({
      projectId: projectSlug, nousRoot, databaseUrl, limit: 10 });
    assert.ok(janitor.ok, `janitor failed: ${JSON.stringify(janitor)}`);
    assert.deepEqual(janitor.errors, []);
    assert.equal(janitor.payloadsDeleted, 0, 'the shared current file must never be unlinked');

    // THE assertion this whole suite exists for.
    assert.equal(existsSync(shared), true, 'current verified evidence body must survive');
    assert.equal(readFileSync(shared, 'utf8'), v2Body, 'and must still be v2 exact bytes');

    // No false tombstone: bytes are live, so nothing may claim they are gone.
    const tomb = await observer.query(
      `SELECT payload_deleted_at, payload_deleted_reason FROM artifact_registry
        WHERE id = $1`, [first.artifactId]);
    assert.equal(tomb.rows[0]?.payload_deleted_at, null, 'must not tombstone live bytes');
    assert.equal(tomb.rows[0]?.payload_deleted_reason, null);

    // Lineage metadata is preserved regardless.
    const lineage = await observer.query(
      'SELECT supersedes_artifact_id FROM artifact_registry WHERE id = $1', [second.artifactId]);
    assert.equal(lineage.rows[0]?.supersedes_artifact_id, first.artifactId, 'lineage edge intact');
  } finally {
    await pool.end().catch(() => undefined);
    await observer.query(
      'UPDATE artifact_registry SET supersedes_artifact_id = NULL WHERE project_slug = $1',
      [projectSlug]).catch(() => undefined);
    await observer.query('DELETE FROM artifact_run_receipts WHERE project_id = $1', [projectId]).catch(() => undefined);
    await dropProject(observer, projectId, projectSlug);
    await observer.query('DELETE FROM artifact_content_identity WHERE project_id = $1', [projectId]).catch(() => undefined);
    await observer.end().catch(() => undefined);
    rmSync(nousRoot, { recursive: true, force: true });
  }
});
