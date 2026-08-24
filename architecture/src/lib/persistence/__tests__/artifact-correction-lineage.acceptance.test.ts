/**
 * E1 correction acceptance: correction is NOT ordinary supersession.
 *
 * An ordinary changed-byte version uses supersedes_artifact_id only. A correction
 * is the narrower admission that declares the predecessor defective, preserves
 * it, and records a separate project-scoped corrects edge with a bounded reason.
 */

import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import {
  registerArtifactPointer,
  registerCorrectedArtifactPointer,
} from '../artifact-lifecycle.js';

const databaseUrl = process.env.NOUS_ACCEPTANCE_DATABASE_URL;
const skip = databaseUrl ? false : 'isolated acceptance database not configured';
const digestOf = (body: string): string => createHash('sha256').update(body, 'utf8').digest('hex');

type PointerRow = {
  id: string;
  project_id: string;
  path: string;
  digest: string;
  size_bytes: string | number;
  content_id: string | null;
  lifecycle_state: string;
  supersedes_artifact_id: string | null;
  corrects_artifact_id: string | null;
  correction_reason: string | null;
};

async function pointerRows(client: pg.Client, projectSlug: string): Promise<PointerRow[]> {
  const { rows } = await client.query(
    `SELECT id, project_id, path, digest, size_bytes, content_id, lifecycle_state,
            supersedes_artifact_id, corrects_artifact_id, correction_reason
       FROM artifact_registry
      WHERE project_slug = $1 AND artifact_type = 'canonical_pointer'
      ORDER BY created_at ASC, id ASC`,
    [projectSlug],
  );
  return rows as PointerRow[];
}

test('correction remains distinct from ordinary supersession, preserves its predecessor, and exact rerun is inert', {
  skip,
}, async () => {
  assert.ok(databaseUrl);
  const suffix = randomUUID().slice(0, 8);
  const projectId = randomUUID();
  const projectSlug = `e1-correct-${suffix}`;
  const pointer = `nous://project/${projectSlug}/runtime/${encodeURIComponent('evidence/report.md')}`;
  const v1 = `ordinary baseline ${suffix}\n`;
  const v2 = `ordinary revision ${suffix}\n`;
  const v3 = `corrected revision ${suffix}\n`;

  const observer = new pg.Client({ connectionString: databaseUrl });
  await observer.connect();
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 2 });
  try {
    await observer.query('INSERT INTO projects (id, slug, name) VALUES ($1, $2, $3)', [
      projectId, projectSlug, `E1 correction ${projectSlug}`,
    ]);
    const base = {
      projectSlug,
      pointer,
      artifactClass: 'canonical_report',
      freshness: 'current' as const,
    };

    const first = await registerArtifactPointer(
      { ...base, digest: digestOf(v1), byteSize: Buffer.byteLength(v1) }, pool,
    );
    assert.ok(first.ok, `v1 registration failed: ${JSON.stringify(first)}`);

    // Ordinary replacement: predecessor linkage exists, but it is NOT a correction.
    const ordinary = await registerArtifactPointer(
      { ...base, digest: digestOf(v2), byteSize: Buffer.byteLength(v2) }, pool,
    );
    assert.ok(ordinary.ok, `ordinary supersession failed: ${JSON.stringify(ordinary)}`);
    assert.notEqual(ordinary.artifactId, first.artifactId);

    const afterOrdinary = await pointerRows(observer, projectSlug);
    const ordinaryRow = afterOrdinary.find((row) => row.id === ordinary.artifactId);
    assert.ok(ordinaryRow);
    assert.equal(ordinaryRow.supersedes_artifact_id, first.artifactId);
    assert.equal(ordinaryRow.corrects_artifact_id, null, 'ordinary supersession must not create a correction edge');
    assert.equal(ordinaryRow.correction_reason, null, 'ordinary supersession must not create a correction reason');
    const predecessorIdentity = { ...ordinaryRow };

    // Correction: explicit distinct edge + bounded reason, constrained to the
    // current predecessor in this project and pointer lineage.
    const corrected = await registerCorrectedArtifactPointer({
      ...base,
      digest: digestOf(v3),
      byteSize: Buffer.byteLength(v3),
      correctsArtifactId: ordinary.artifactId,
      correctionReason: 'wrong_binding',
    }, pool);
    assert.ok(corrected.ok, `correction admission failed: ${JSON.stringify(corrected)}`);
    assert.notEqual(corrected.artifactId, ordinary.artifactId);

    const afterCorrection = await pointerRows(observer, projectSlug);
    assert.equal(afterCorrection.length, 3, 'correction must add one immutable successor');
    const predecessor = afterCorrection.find((row) => row.id === ordinary.artifactId);
    const correction = afterCorrection.find((row) => row.id === corrected.artifactId);
    assert.ok(predecessor && correction);

    // The predecessor remains the same historical artifact. Only lifecycle state
    // retires; it is never rewritten into the corrected bytes or identity.
    assert.deepEqual(
      { ...predecessor, lifecycle_state: predecessorIdentity.lifecycle_state },
      predecessorIdentity,
      'correction must preserve predecessor identity and ordinary lineage',
    );
    assert.equal(predecessor.lifecycle_state, 'superseded');

    // The correction has BOTH edges: all corrections supersede their predecessor,
    // but the extra corrects edge makes it distinguishable from ordinary churn.
    assert.equal(correction.lifecycle_state, 'promoted');
    assert.equal(correction.supersedes_artifact_id, ordinary.artifactId);
    assert.equal(correction.corrects_artifact_id, ordinary.artifactId);
    assert.equal(correction.correction_reason, 'wrong_binding');
    assert.equal(correction.project_id, projectId, 'the correction source remains project-scoped');
    assert.equal(predecessor.project_id, correction.project_id, 'corrects edge cannot cross project scope');

    // Exact correction rerun is inert: no new version, no extra correction edge,
    // and no identity or projected state mutation.
    const rerun = await registerCorrectedArtifactPointer({
      ...base,
      digest: digestOf(v3),
      byteSize: Buffer.byteLength(v3),
      correctsArtifactId: ordinary.artifactId,
      correctionReason: 'wrong_binding',
    }, pool);
    assert.ok(rerun.ok, `exact correction rerun failed: ${JSON.stringify(rerun)}`);
    assert.equal(rerun.status, 'deduped');
    assert.equal(rerun.artifactId, corrected.artifactId);
    assert.deepEqual(await pointerRows(observer, projectSlug), afterCorrection, 'exact correction rerun must be inert');
  } finally {
    await pool.end().catch(() => undefined);
    await observer.query(
      'DELETE FROM artifact_events WHERE artifact_id IN (SELECT id FROM artifact_registry WHERE project_slug = $1)',
      [projectSlug],
    ).catch(() => undefined);
    await observer.query(
      'UPDATE artifact_registry SET corrects_artifact_id = NULL, supersedes_artifact_id = NULL WHERE project_slug = $1',
      [projectSlug],
    ).catch(() => undefined);
    await observer.query('DELETE FROM artifact_registry WHERE project_slug = $1', [projectSlug]).catch(() => undefined);
    await observer.query('DELETE FROM artifact_content_identity WHERE project_id = $1', [projectId]).catch(() => undefined);
    await observer.query('DELETE FROM projects WHERE id = $1', [projectId]).catch(() => undefined);
    await observer.end().catch(() => undefined);
  }
});
