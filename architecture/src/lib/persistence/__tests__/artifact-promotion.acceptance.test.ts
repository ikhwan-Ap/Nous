import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import pg from 'pg';
import {
  promoteVerifiedArtifact,
  type ArtifactPool,
  type PromotionInput,
} from '../artifact-lifecycle.js';
import { nousBus } from '../../events/bus.js';
import {
  constructAcceptedCheckpointReceipt,
  validateDiscoveryCheckpoint,
} from '../../knowledge/contracts.js';

const databaseUrl = process.env.NOUS_ACCEPTANCE_DATABASE_URL;

test('K0 promotes verified project evidence atomically on disposable PostgreSQL', {
  skip: databaseUrl ? false : 'isolated acceptance database not configured',
}, async () => {
  assert.ok(databaseUrl);

  const projectId = randomUUID();
  const suffix = projectId.slice(0, 8);
  const projectSlug = `k0-${suffix}`;
  const artifactId = `k0-artifact-${suffix}`;
  const conflictingArtifactId = `k0-conflict-${suffix}`;
  const eventId = `k0-promotion-${suffix}`;
  const rawSentinel = `K0_RAW_SENTINEL_${suffix}`;
  const nousRoot = join(tmpdir(), `nous-k0-${suffix}`);
  const relativePath = 'evidence/final-report.md';
  const absolutePath = join(nousRoot, 'projects', projectSlug, 'runtime', ...relativePath.split('/'));
  const bytes = Buffer.from(`verified report containing ${rawSentinel}\n`, 'utf8');
  mkdirSync(dirname(absolutePath), { recursive: true });
  writeFileSync(absolutePath, bytes);

  const baseInput: PromotionInput = {
    nousRoot,
    projectId,
    projectSlug,
    artifactId,
    eventId,
    pointer: `nous://project/${projectSlug}/runtime/${encodeURIComponent(relativePath)}`,
    digest: createHash('sha256').update(bytes).digest('hex'),
    byteSize: bytes.byteLength,
    artifactClass: 'canonical_report',
    freshness: 'current',
  };

  const pgPool = new pg.Pool({ connectionString: databaseUrl, max: 2 });
  const observer = new pg.Client({ connectionString: databaseUrl });
  await observer.connect();
  let connectCount = 0;
  const pool: ArtifactPool = {
    async connect() {
      connectCount += 1;
      return await pgPool.connect() as unknown as Awaited<ReturnType<ArtifactPool['connect']>>;
    },
  };
  let broadcasts = 0;
  let visibilityCheck: Promise<number> | null = null;
  const off = nousBus.onEvent('lifecycle:artifact:promoted', (event) => {
    if (event.correlationId !== eventId) return;
    broadcasts += 1;
    visibilityCheck = observer
      .query('SELECT COUNT(*)::int AS count FROM nous_events WHERE idempotency_key = $1', [eventId])
      .then(result => Number(result.rows[0]?.count ?? 0));
  });

  try {
    await observer.query(
      'INSERT INTO projects (id, slug, name) VALUES ($1, $2, $3)',
      [projectId, projectSlug, 'K0 promotion acceptance'],
    );

    const resolved = await observer.query('SELECT id, slug FROM projects WHERE slug = $1', [projectSlug]);
    assert.equal(String(resolved.rows[0]?.id), projectId);
    assert.equal(resolved.rows[0]?.slug, projectSlug);

    const first = await promoteVerifiedArtifact(baseInput, pool);
    assert.deepEqual(first, { ok: true, artifactId, eventId, inserted: true });
    assert.equal(connectCount, 1, 'one promotion must acquire one transaction client');
    assert.equal(broadcasts, 1);
    const observedAfterCommit = visibilityCheck;
    assert.ok(observedAfterCommit, 'broadcast observer must run');
    assert.equal(await observedAfterCommit, 1, 'event must be committed before broadcast');

    const pointer = await observer.query(
      `SELECT project_id, project_slug, job_id, job_type, artifact_type,
              lifecycle_state, path, digest, size_bytes, metadata
         FROM artifact_registry WHERE id = $1`,
      [artifactId],
    );
    const event = await observer.query(
      `SELECT id, idempotency_key, project_id, event_type, event_class, source,
              subject_type, subject_id, payload
         FROM nous_events WHERE idempotency_key = $1`,
      [eventId],
    );
    assert.equal(pointer.rows.length, 1);
    assert.equal(event.rows.length, 1);
    assert.equal(String(pointer.rows[0].project_id), projectId);
    assert.equal(pointer.rows[0].project_slug, projectSlug);
    assert.notEqual(String(pointer.rows[0].project_id), projectSlug);
    assert.equal(String(event.rows[0].project_id), projectId);
    assert.notEqual(String(event.rows[0].project_id), projectSlug);

    const retry = await promoteVerifiedArtifact(baseInput, pool);
    assert.deepEqual(retry, { ok: true, artifactId, eventId, inserted: false });
    assert.equal(connectCount, 2);
    assert.equal(broadcasts, 1, 'exact retry must not rebroadcast');
    const afterRetry = await observer.query(
      `SELECT
         (SELECT COUNT(*)::int FROM artifact_registry WHERE id = $1) AS artifacts,
         (SELECT COUNT(*)::int FROM nous_events WHERE idempotency_key = $2) AS events`,
      [artifactId, eventId],
    );
    assert.deepEqual(afterRetry.rows[0], { artifacts: 1, events: 1 });

    const conflictPath = 'evidence/conflicting-report.md';
    const conflictAbsolute = join(nousRoot, 'projects', projectSlug, 'runtime', ...conflictPath.split('/'));
    const conflictBytes = Buffer.from('different verified report\n', 'utf8');
    writeFileSync(conflictAbsolute, conflictBytes);
    const conflict = await promoteVerifiedArtifact({
      ...baseInput,
      artifactId: conflictingArtifactId,
      pointer: `nous://project/${projectSlug}/runtime/${encodeURIComponent(conflictPath)}`,
      digest: createHash('sha256').update(conflictBytes).digest('hex'),
      byteSize: conflictBytes.byteLength,
    }, pool);
    assert.deepEqual(conflict, { ok: false, error: 'artifact_identity_conflict' });
    assert.equal(connectCount, 3);
    assert.equal(broadcasts, 1);
    const conflictRows = await observer.query(
      'SELECT COUNT(*)::int AS count FROM artifact_registry WHERE id = $1',
      [conflictingArtifactId],
    );
    assert.equal(conflictRows.rows[0].count, 0, 'conflicting retry must leave no orphan pointer');

    const checkpoint = validateDiscoveryCheckpoint({
      schemaVersion: 1,
      checkpointId: `k0-checkpoint-${suffix}`,
      projectId,
      projectSlug,
      deltas: [{
        deltaId: `k0-delta-${suffix}`,
        recordId: `k0-record-${suffix}`,
        deltaClass: 'stated',
        domainKind: 'constraint',
        statement: 'Canonical evidence promotion is project-bound and deterministic.',
        sourcePointer: baseInput.pointer,
        sourceDigest: baseInput.digest,
        sourceClass: 'discovery_checkpoint',
        evidenceId: artifactId,
        evidenceDigest: baseInput.digest,
        dependencies: [],
        governingDecisionIds: [],
        state: 'candidate',
        producer: 'host',
      }],
    });
    assert.equal(checkpoint.ok, true);
    if (!checkpoint.ok) return;
    const receipt = constructAcceptedCheckpointReceipt(checkpoint.value, {
      classDispositions: { stated: 'accept' },
      itemDispositions: {},
    });
    assert.equal(receipt.ok, true);
    if (!receipt.ok) return;
    const receiptJson = JSON.stringify(receipt.value);
    assert.equal(receiptJson.includes('statement'), false);
    assert.equal(receiptJson.includes(checkpoint.value.deltas[0].statement), false);
    assert.ok(Buffer.byteLength(receiptJson, 'utf8') < 64 * 1024);

    const durableJson = JSON.stringify({
      artifactMetadata: pointer.rows[0].metadata,
      eventPayload: event.rows[0].payload,
    });
    assert.equal(durableJson.includes(rawSentinel), false, 'raw artifact body must not enter durable JSON');
  } finally {
    off();
    await observer.query('DELETE FROM nous_events WHERE idempotency_key = $1', [eventId]).catch(() => undefined);
    await observer.query('DELETE FROM artifact_registry WHERE id = ANY($1::text[])', [[artifactId, conflictingArtifactId]]).catch(() => undefined);
    await observer.query('DELETE FROM projects WHERE id = $1', [projectId]).catch(() => undefined);
    await observer.end().catch(() => undefined);
    await pgPool.end().catch(() => undefined);
    rmSync(nousRoot, { recursive: true, force: true });
  }
});
