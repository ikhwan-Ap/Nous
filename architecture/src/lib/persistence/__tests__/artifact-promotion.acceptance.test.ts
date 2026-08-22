import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import pg from 'pg';
import {
  promoteVerifiedArtifact,
  registerArtifactPointer,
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
  const reusedArtifactId = `k0-reuse-${suffix}`;
  const reusedEventId = `k0-reuse-event-${suffix}`;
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
              lifecycle_state, path, digest, size_bytes, metadata, content_id
         FROM artifact_registry WHERE id = $1`,
      [artifactId],
    );
    const content = await observer.query(
      `SELECT id, project_id, digest_algorithm, digest_algorithm_version, digest, size_bytes
         FROM artifact_content_identity WHERE project_id = $1 AND digest = $2`,
      [projectId, baseInput.digest],
    );
    assert.equal(content.rows.length, 1);
    assert.equal(content.rows[0].digest_algorithm, 'sha256');
    assert.equal(content.rows[0].digest_algorithm_version, '1');
    assert.equal(Number(content.rows[0].size_bytes), baseInput.byteSize);
    assert.equal(String(pointer.rows[0].content_id), String(content.rows[0].id));
    assert.notEqual(String(content.rows[0].id), artifactId);
    assert.notEqual(String(content.rows[0].id), eventId);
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

    const reusedPath = 'evidence/copy.md';
    const reusedAbsolute = join(nousRoot, 'projects', projectSlug, 'runtime', ...reusedPath.split('/'));
    writeFileSync(reusedAbsolute, bytes);
    const reused = await promoteVerifiedArtifact({
      ...baseInput,
      artifactId: reusedArtifactId,
      eventId: reusedEventId,
      pointer: `nous://project/${projectSlug}/runtime/${encodeURIComponent(reusedPath)}`,
    }, pool);
    assert.deepEqual(reused, { ok: true, artifactId: reusedArtifactId, eventId: reusedEventId, inserted: true });
    const reusedRows = await observer.query(
      `SELECT
         (SELECT COUNT(*)::int FROM artifact_content_identity WHERE project_id = $1 AND digest = $2) AS contents,
         (SELECT COUNT(*)::int FROM artifact_registry WHERE id = ANY($3::text[])) AS artifacts,
         (SELECT COUNT(DISTINCT content_id)::int FROM artifact_registry WHERE id = ANY($3::text[])) AS content_links
       `,
      [projectId, baseInput.digest, [artifactId, reusedArtifactId]],
    );
    assert.deepEqual(reusedRows.rows[0], { contents: 1, artifacts: 2, content_links: 1 });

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
    assert.equal(connectCount, 4);
    assert.equal(broadcasts, 1, 'original eventId observer must not count a distinct reused run');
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

    const uniqueCols = await observer.query(
      `SELECT kcu.column_name
         FROM information_schema.table_constraints tc
         JOIN information_schema.key_column_usage kcu
           ON tc.constraint_name = kcu.constraint_name
          AND tc.table_schema = kcu.table_schema
        WHERE tc.table_schema = 'public'
          AND tc.table_name = 'artifact_content_identity'
          AND tc.constraint_type = 'UNIQUE'
        ORDER BY kcu.ordinal_position`,
    );
    assert.deepEqual(uniqueCols.rows.map((row: { column_name: string }) => row.column_name), [
      'project_id',
      'digest_algorithm',
      'digest_algorithm_version',
      'digest',
      'size_bytes',
    ]);
    const mismatchInsert = await observer.query(
      `INSERT INTO artifact_content_identity (
         id, project_id, digest_algorithm, digest_algorithm_version, digest, size_bytes
       ) VALUES ($1,$2,'sha256','1',$3,$4)`,
      [`cnt-mismatch-${suffix}`, projectId, baseInput.digest, baseInput.byteSize + 1],
    ).then(() => ({ ok: true as const }), (error: unknown) => ({ ok: false as const, error }));
    assert.equal(mismatchInsert.ok, true, 'same digest with different size_bytes must be a distinct unique key');
    const duplicateInsert = await observer.query(
      `INSERT INTO artifact_content_identity (
         id, project_id, digest_algorithm, digest_algorithm_version, digest, size_bytes
       ) VALUES ($1,$2,'sha256','1',$3,$4)`,
      [`cnt-dup-${suffix}`, projectId, baseInput.digest, baseInput.byteSize],
    ).then(() => ({ ok: true as const }), (error: unknown) => ({
      ok: false as const,
      code: error && typeof error === 'object' && 'code' in error ? String((error as { code?: unknown }).code) : '',
    }));
    assert.equal(duplicateInsert.ok, false);
    if (!duplicateInsert.ok) assert.equal(duplicateInsert.code, '23505');
  } finally {
    off();
    await observer.query('DELETE FROM nous_events WHERE idempotency_key = ANY($1::text[])', [[eventId, reusedEventId]]).catch(() => undefined);
    await observer.query('DELETE FROM artifact_registry WHERE id = ANY($1::text[])', [[artifactId, reusedArtifactId, conflictingArtifactId]]).catch(() => undefined);
    await observer.query('DELETE FROM artifact_content_identity WHERE project_id = $1', [projectId]).catch(() => undefined);
    await observer.query('DELETE FROM projects WHERE id = $1', [projectId]).catch(() => undefined);
    await observer.end().catch(() => undefined);
    await pgPool.end().catch(() => undefined);
    rmSync(nousRoot, { recursive: true, force: true });
  }
});

test('concurrent same-digest different-size admissions serialize to one identity', {
  skip: databaseUrl ? false : 'isolated acceptance database not configured',
}, async () => {
  assert.ok(databaseUrl);
  const projectId = randomUUID();
  const suffix = projectId.slice(0, 8);
  const projectSlug = `k0-race-${suffix}`;
  const digest = 'c'.repeat(64);
  const triggerName = `e1_content_race_${suffix}`;
  const triggerFunction = `e1_content_race_fn_${suffix}`;
  const pgPool = new pg.Pool({ connectionString: databaseUrl, max: 4 });
  const observer = new pg.Client({ connectionString: databaseUrl });
  await observer.connect();
  const pool: ArtifactPool = {
    async connect() {
      return await pgPool.connect() as unknown as Awaited<ReturnType<ArtifactPool['connect']>>;
    },
  };
  try {
    await observer.query(
      'INSERT INTO projects (id, slug, name) VALUES ($1, $2, $3)',
      [projectId, projectSlug, 'K0 concurrent content identity'],
    );
    await observer.query(
      `CREATE FUNCTION ${triggerFunction}() RETURNS trigger LANGUAGE plpgsql AS $$
         BEGIN
           PERFORM pg_sleep(0.15);
           RETURN NEW;
         END;
       $$`,
    );
    await observer.query(
      `CREATE TRIGGER ${triggerName}
         BEFORE INSERT ON artifact_content_identity
         FOR EACH ROW EXECUTE FUNCTION ${triggerFunction}()`,
    );
    const [first, second] = await Promise.all([
      registerArtifactPointer({
        projectSlug,
        pointer: `nous://project/${projectSlug}/runtime/evidence%2Fa.md`,
        digest,
        byteSize: 42,
        artifactClass: 'canonical_report',
        freshness: 'current',
      }, pool),
      registerArtifactPointer({
        projectSlug,
        pointer: `nous://project/${projectSlug}/runtime/evidence%2Fb.md`,
        digest,
        byteSize: 43,
        artifactClass: 'canonical_report',
        freshness: 'current',
      }, pool),
    ]);
    const outcomes = [first, second];
    assert.equal(outcomes.filter((row) => row.ok).length, 1);
    assert.equal(outcomes.filter((row) => !row.ok && row.error === 'artifact_identity_conflict').length, 1);
    const contents = await observer.query(
      'SELECT digest, size_bytes FROM artifact_content_identity WHERE project_id = $1 AND digest = $2 ORDER BY size_bytes',
      [projectId, digest],
    );
    assert.equal(contents.rows.length, 1);
    const winner = outcomes.find((row) => row.ok);
    assert.ok(winner && winner.ok);
    const pointer = await observer.query(
      'SELECT size_bytes FROM artifact_registry WHERE id = $1',
      [winner.artifactId],
    );
    assert.equal(contents.rows[0].digest, digest);
    assert.equal(Number(contents.rows[0].size_bytes), Number(pointer.rows[0].size_bytes));
    assert.ok([42, 43].includes(Number(contents.rows[0].size_bytes)));
  } finally {
    await observer.query(`DROP TRIGGER IF EXISTS ${triggerName} ON artifact_content_identity`).catch(() => undefined);
    await observer.query(`DROP FUNCTION IF EXISTS ${triggerFunction}()`).catch(() => undefined);
    await observer.query('DELETE FROM artifact_registry WHERE project_id = $1', [projectId]).catch(() => undefined);
    await observer.query('DELETE FROM artifact_content_identity WHERE project_id = $1', [projectId]).catch(() => undefined);
    await observer.query('DELETE FROM projects WHERE id = $1', [projectId]).catch(() => undefined);
    await observer.end().catch(() => undefined);
    await pgPool.end().catch(() => undefined);
  }
});
