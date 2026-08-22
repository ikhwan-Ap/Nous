/**
 * E1-b acceptance: canonical-pointer version lineage on disposable PostgreSQL.
 *
 * The subject being versioned is the server-owned canonical pointer
 * (project + `nous://project/<slug>/...`), never a caller-invented claim or
 * criterion. Registration already derives a distinct artifact id per digest,
 * so changed bytes already produce a distinct row — but nothing recorded that
 * the two rows were versions of one pointer, and nothing retired the old one.
 *
 * The defect this suite pins is only observable on a real server with a real
 * two-version dataset:
 *
 *   Re-registering the same canonical pointer with changed bytes left BOTH
 *   rows at lifecycle_state='promoted'. Every "current pointer" reader
 *   (`uji-eko-1` recallPointers selects promoted rows by path) therefore saw
 *   one pointer twice, and a stale version was indistinguishable from the
 *   current one. There was no forward lineage edge to tell them apart.
 *
 * What must hold after the slice:
 *  - exact rerun (same bytes) creates no second row and no lineage edge;
 *  - changed bytes create a distinct version whose `supersedes_artifact_id`
 *    points at the exact prior identity (auditable forward lineage);
 *  - the prior row stays immutable in identity terms (id, path, digest,
 *    size_bytes, content_id unchanged) and only its projected lifecycle_state
 *    retires to 'superseded';
 *  - at most one current version per (project, pointer), enforced by the
 *    database rather than by application discipline alone.
 */

import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import { registerArtifactPointer } from '../artifact-lifecycle.js';

const databaseUrl = process.env.NOUS_ACCEPTANCE_DATABASE_URL;
const skip = databaseUrl ? false : 'isolated acceptance database not configured';

const digestOf = (body: string): string => createHash('sha256').update(body, 'utf8').digest('hex');

type IdentityRow = {
  id: string;
  path: string;
  digest: string;
  size_bytes: string | number;
  content_id: string | null;
  lifecycle_state: string;
  supersedes_artifact_id: string | null;
};

async function pointerRows(client: pg.Client, projectSlug: string): Promise<IdentityRow[]> {
  const { rows } = await client.query(
    `SELECT id, path, digest, size_bytes, content_id, lifecycle_state, supersedes_artifact_id
       FROM artifact_registry
      WHERE project_slug = $1 AND artifact_type = 'canonical_pointer'
      ORDER BY created_at ASC`,
    [projectSlug],
  );
  return rows as IdentityRow[];
}

test('changed pointer bytes create a superseding version with auditable lineage', {
  skip,
}, async () => {
  assert.ok(databaseUrl);
  const suffix = randomUUID().slice(0, 8);
  const projectId = randomUUID();
  const projectSlug = `e1b-ver-${suffix}`;
  const pointer = `nous://project/${projectSlug}/runtime/${encodeURIComponent('evidence/report.md')}`;

  const v1 = `e1b version one ${suffix}\n`;
  const v2 = `e1b version two ${suffix}\n`;

  const observer = new pg.Client({ connectionString: databaseUrl });
  await observer.connect();
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 2 });
  try {
    await observer.query('INSERT INTO projects (id, slug, name) VALUES ($1, $2, $3)', [
      projectId, projectSlug, `E1-b ${projectSlug}`,
    ]);

    const base = {
      projectSlug,
      pointer,
      artifactClass: 'canonical_report',
      freshness: 'current' as const,
    };

    // --- v1 registers as the current version, with no predecessor. ---
    const first = await registerArtifactPointer(
      { ...base, digest: digestOf(v1), byteSize: Buffer.byteLength(v1) },
      pool,
    );
    assert.equal(first.ok, true, `v1 registration failed: ${JSON.stringify(first)}`);
    assert.ok(first.ok);
    assert.equal(first.status, 'registered');

    const afterV1 = await pointerRows(observer, projectSlug);
    assert.equal(afterV1.length, 1);
    assert.equal(afterV1[0].lifecycle_state, 'promoted');
    assert.equal(afterV1[0].supersedes_artifact_id, null, 'a first version has no predecessor');
    const v1Identity = afterV1[0];

    // --- Exact rerun: same bytes, same pointer. No new identity, no edge. ---
    const rerun = await registerArtifactPointer(
      { ...base, digest: digestOf(v1), byteSize: Buffer.byteLength(v1) },
      pool,
    );
    assert.equal(rerun.ok, true, `exact rerun failed: ${JSON.stringify(rerun)}`);
    assert.ok(rerun.ok);
    assert.equal(rerun.status, 'deduped', 'an exact rerun must not register a new identity');
    assert.equal(rerun.artifactId, first.artifactId);

    const afterRerun = await pointerRows(observer, projectSlug);
    assert.equal(afterRerun.length, 1, 'exact rerun must not duplicate the registry row');
    assert.deepEqual(afterRerun[0], v1Identity, 'exact rerun must not mutate the identity or its state');

    const contentAfterRerun = await observer.query(
      'SELECT COUNT(*)::int AS count FROM artifact_content_identity WHERE project_id = $1',
      [projectId],
    );
    assert.equal(contentAfterRerun.rows[0].count, 1, 'exact rerun must not duplicate content identity');

    // --- v2: changed bytes at the same pointer. ---
    const second = await registerArtifactPointer(
      { ...base, digest: digestOf(v2), byteSize: Buffer.byteLength(v2) },
      pool,
    );
    assert.equal(second.ok, true, `v2 registration failed: ${JSON.stringify(second)}`);
    assert.ok(second.ok);
    assert.equal(second.status, 'registered');
    assert.notEqual(second.artifactId, first.artifactId, 'changed bytes must create a distinct identity');

    const afterV2 = await pointerRows(observer, projectSlug);
    assert.equal(afterV2.length, 2, 'changed bytes create a new version alongside the immutable prior one');

    const prior = afterV2.find((row) => row.id === first.artifactId);
    const current = afterV2.find((row) => row.id === second.artifactId);
    assert.ok(prior && current);

    // Prior identity is immutable: only the projected state retires.
    assert.equal(prior.path, v1Identity.path);
    assert.equal(prior.digest, v1Identity.digest);
    assert.equal(String(prior.size_bytes), String(v1Identity.size_bytes));
    assert.equal(prior.content_id, v1Identity.content_id);
    assert.equal(prior.supersedes_artifact_id, null, 'the predecessor keeps its own (absent) lineage');
    assert.equal(prior.lifecycle_state, 'superseded', 'the prior version must retire, not stay current');

    // Forward lineage is explicit and points at the exact prior identity.
    assert.equal(current.lifecycle_state, 'promoted');
    assert.equal(
      current.supersedes_artifact_id,
      first.artifactId,
      'the new version must record auditable forward lineage to its predecessor',
    );
    assert.equal(current.digest, digestOf(v2));

    // Exactly one current version per pointer — the reader-visible invariant.
    const currentRows = await observer.query(
      `SELECT COUNT(*)::int AS count FROM artifact_registry
        WHERE project_slug = $1 AND artifact_type = 'canonical_pointer'
          AND lifecycle_state = 'promoted' AND path = $2`,
      [projectSlug, pointer],
    );
    assert.equal(currentRows.rows[0].count, 1, 'a pointer must expose exactly one current version');

    // Both immutable bodies keep their own content identity.
    const contents = await observer.query(
      'SELECT COUNT(*)::int AS count FROM artifact_content_identity WHERE project_id = $1',
      [projectId],
    );
    assert.equal(contents.rows[0].count, 2, 'each distinct byte sequence keeps its own content identity');

    // --- The database, not application discipline, enforces one current. ---
    await assert.rejects(
      () => observer.query(
        `UPDATE artifact_registry SET lifecycle_state = 'promoted' WHERE id = $1`,
        [first.artifactId],
      ),
      /unique|duplicate key/i,
      'a second concurrently-current version for one pointer must be rejected by the database',
    );
  } finally {
    await pool.end().catch(() => undefined);
    await observer.query(
      'DELETE FROM artifact_events WHERE artifact_id IN (SELECT id FROM artifact_registry WHERE project_slug = $1)',
      [projectSlug],
    ).catch(() => undefined);
    await observer.query(
      'UPDATE artifact_registry SET supersedes_artifact_id = NULL WHERE project_slug = $1',
      [projectSlug],
    ).catch(() => undefined);
    await observer.query('DELETE FROM artifact_registry WHERE project_slug = $1', [projectSlug]).catch(() => undefined);
    await observer.query('DELETE FROM artifact_content_identity WHERE project_id = $1', [projectId]).catch(() => undefined);
    await observer.query('DELETE FROM projects WHERE id = $1', [projectId]).catch(() => undefined);
    await observer.end().catch(() => undefined);
  }
});

test('a superseded version replays as deduped without disturbing the current one', {
  skip,
}, async () => {
  assert.ok(databaseUrl);
  const suffix = randomUUID().slice(0, 8);
  const projectId = randomUUID();
  const projectSlug = `e1b-replay-${suffix}`;
  const pointer = `nous://project/${projectSlug}/runtime/${encodeURIComponent('evidence/report.md')}`;
  const v1 = `e1b replay one ${suffix}\n`;
  const v2 = `e1b replay two ${suffix}\n`;

  const observer = new pg.Client({ connectionString: databaseUrl });
  await observer.connect();
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 2 });
  try {
    await observer.query('INSERT INTO projects (id, slug, name) VALUES ($1, $2, $3)', [
      projectId, projectSlug, `E1-b ${projectSlug}`,
    ]);
    const base = { projectSlug, pointer, artifactClass: 'canonical_report', freshness: 'current' as const };

    const first = await registerArtifactPointer(
      { ...base, digest: digestOf(v1), byteSize: Buffer.byteLength(v1) }, pool,
    );
    assert.ok(first.ok);
    const second = await registerArtifactPointer(
      { ...base, digest: digestOf(v2), byteSize: Buffer.byteLength(v2) }, pool,
    );
    assert.ok(second.ok);

    // An out-of-order replay of the OLD version must not resurrect it as
    // current, must not create a row, and must not retire the current one.
    const replay = await registerArtifactPointer(
      { ...base, digest: digestOf(v1), byteSize: Buffer.byteLength(v1) }, pool,
    );
    assert.equal(replay.ok, true, `superseded replay failed: ${JSON.stringify(replay)}`);
    assert.ok(replay.ok);
    assert.equal(replay.status, 'deduped', 'replaying a superseded version creates nothing new');
    assert.equal(replay.artifactId, first.artifactId);

    const rows = await pointerRows(observer, projectSlug);
    assert.equal(rows.length, 2, 'a replay must not add a third row');
    const prior = rows.find((row) => row.id === first.artifactId);
    const current = rows.find((row) => row.id === second.artifactId);
    assert.ok(prior && current);
    assert.equal(prior.lifecycle_state, 'superseded', 'a superseded version is not resurrected');
    assert.equal(current.lifecycle_state, 'promoted', 'the current version is undisturbed');
    assert.equal(current.supersedes_artifact_id, first.artifactId);
  } finally {
    await pool.end().catch(() => undefined);
    await observer.query(
      'DELETE FROM artifact_events WHERE artifact_id IN (SELECT id FROM artifact_registry WHERE project_slug = $1)',
      [projectSlug],
    ).catch(() => undefined);
    await observer.query(
      'UPDATE artifact_registry SET supersedes_artifact_id = NULL WHERE project_slug = $1',
      [projectSlug],
    ).catch(() => undefined);
    await observer.query('DELETE FROM artifact_registry WHERE project_slug = $1', [projectSlug]).catch(() => undefined);
    await observer.query('DELETE FROM artifact_content_identity WHERE project_id = $1', [projectId]).catch(() => undefined);
    await observer.query('DELETE FROM projects WHERE id = $1', [projectId]).catch(() => undefined);
    await observer.end().catch(() => undefined);
  }
});
