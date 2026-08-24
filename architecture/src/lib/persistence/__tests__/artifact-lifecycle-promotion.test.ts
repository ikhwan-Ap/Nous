import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { nousBus } from '../../events/index.js';
import {
  promoteVerifiedArtifact,
  type PromotionInput,
} from '../artifact-lifecycle.js';

type RegistryRow = Record<string, unknown>;
type EventRow = { id: string; params: unknown[] };
type Snapshot = {
  registry: Map<string, RegistryRow>;
  events: Map<string, EventRow>;
  content: Map<string, RegistryRow>;
  receipts: Map<string, RegistryRow>;
};

type FakeOptions = {
  projectId?: string;
  eventError?: string;
  commitError?: string;
};

function createFakePool(options: FakeOptions = {}) {
  const committed: Snapshot = { registry: new Map(), events: new Map(), content: new Map(), receipts: new Map() };
  let pending: Snapshot | null = null;
  let sequence = 1;
  let connectCount = 0;
  let releaseCount = 0;
  const calls: string[] = [];
  const queryParams: unknown[][] = [];
  const pool = {
    calls,
    queryParams,
    get connectCount() { return connectCount; },
    get releaseCount() { return releaseCount; },
    snapshot: () => committed,
    async connect() {
      connectCount += 1;
      return {
        async query(sql: string, params: unknown[] = []) {
          const normalized = sql.replace(/\s+/g, ' ').trim();
          calls.push(normalized);
          queryParams.push(params);
          const active = () => pending ?? committed;
          if (/pg_advisory_xact_lock/.test(normalized)) return { rows: [] };
          if (normalized === 'BEGIN') {
            pending = {
              registry: new Map(committed.registry),
              events: new Map(committed.events),
              content: new Map(committed.content),
              receipts: new Map(committed.receipts),
            };
            return { rows: [] };
          }
          if (normalized === 'COMMIT') {
            if (options.commitError) throw new Error(options.commitError);
            if (!pending) throw new Error('commit_without_begin');
            committed.registry = pending.registry;
            committed.events = pending.events;
            committed.content = pending.content;
            committed.receipts = pending.receipts;
            pending = null;
            return { rows: [] };
          }
          if (normalized === 'ROLLBACK') {
            pending = null;
            return { rows: [] };
          }
          if (normalized.startsWith('SELECT id FROM projects WHERE slug')) {
            return options.projectId ? { rows: [{ id: options.projectId }] } : { rows: [] };
          }
          if (normalized.startsWith('INSERT INTO projects')) {
            throw new Error('project_insert_forbidden');
          }
          if (normalized.startsWith('INSERT INTO artifact_content_identity')) {
            const digest = String(params[4]);
            const existing = [...active().content.values()].find(
              (row) => row.project_id === params[1] && row.digest_algorithm === params[2]
                && row.digest_algorithm_version === params[3] && row.digest === digest
                && Number(row.size_bytes) === Number(params[5]),
            );
            if (existing) return { rows: [] };
            const row = {
              id: String(params[0]),
              project_id: params[1],
              digest_algorithm: params[2],
              digest_algorithm_version: params[3],
              digest,
              size_bytes: params[5],
            };
            active().content.set(row.id, row);
            return { rows: [{ id: row.id }] };
          }
          if (normalized.startsWith('SELECT') && normalized.includes('FROM artifact_content_identity')) {
            const rows = [...active().content.values()].filter(
              (item) => item.project_id === params[0] && item.digest_algorithm === params[1]
                && item.digest_algorithm_version === params[2] && item.digest === params[3],
            );
            return { rows };
          }
          if (normalized.startsWith('SELECT id FROM artifact_registry WHERE id')) {
            const row = active().registry.get(String(params[0]));
            return { rows: row ? [{ id: row.id }] : [] };
          }
          if (normalized.startsWith("UPDATE artifact_registry SET lifecycle_state = 'superseded'")) {
            const retired = [...active().registry.values()].filter(
              (row) => row.project_id === params[0] && row.path === params[1]
                && row.artifact_type === 'canonical_pointer'
                && row.lifecycle_state === 'promoted'
                && row.id !== params[2],
            );
            for (const row of retired) row.lifecycle_state = 'superseded';
            return { rows: retired.map((row) => ({ id: row.id })) };
          }
          if (normalized.startsWith('INSERT INTO artifact_registry')) {
            const id = String(params[0]);
            if (active().registry.has(id)) return { rows: [] };
            active().registry.set(id, {
              id,
              project_id: params[1],
              project_slug: params[2],
              job_id: id,
              job_type: 'lifecycle',
              artifact_type: 'canonical_pointer',
              lifecycle_state: 'promoted',
              path: params[3],
              digest: params[4],
              size_bytes: params[5],
              retention_until: null,
              metadata: params[6],
              content_id: params[7],
            });
            return { rows: [{ id }] };
          }
          if (normalized.startsWith('SELECT project_slug, job_id, job_type, artifact_type')) {
            const row = active().registry.get(String(params[0]));
            return { rows: row ? [row] : [] };
          }
          if (normalized.startsWith('UPDATE artifact_registry SET content_id')) {
            const row = active().registry.get(String(params[0]));
            if (!row || row.content_id != null) return { rows: [] };
            row.content_id = params[1];
            return { rows: [{ content_id: row.content_id }] };
          }
          if (normalized.startsWith('SELECT content_id FROM artifact_registry WHERE id')) {
            const row = active().registry.get(String(params[0]));
            return { rows: row ? [{ content_id: row.content_id }] : [] };
          }
          if (normalized.startsWith('INSERT INTO artifact_run_receipts')) {
            const id = String(params[0]);
            if (active().receipts.has(id)) return { rows: [] };
            active().receipts.set(id, {
              id,
              project_id: String(params[1]),
              operation_idempotency_key: String(params[2]),
              validated_input_digest: String(params[3]),
              run_id: params[4] != null ? String(params[4]) : null,
              generation: Number(params[5]),
              artifact_id: String(params[6]),
              content_id: params[7] != null ? String(params[7]) : null,
            });
            return { rows: [{ id }], rowCount: 1 };
          }
          if (normalized.startsWith('SELECT') && normalized.includes('FROM artifact_run_receipts')) {
            const key = String(params[0]);
            const digest = String(params[1]);
            const found = [...active().receipts.values()].find(
              (row) => row.operation_idempotency_key === key && row.validated_input_digest === digest,
            );
            return { rows: found ? [found] : [] };
          }
          if (normalized.startsWith('INSERT INTO nous_events')) {
            if (options.eventError) throw new Error(options.eventError);
            const key = String(params[0]);
            if (active().events.has(key)) return { rows: [] };
            const id = String(sequence++);
            active().events.set(key, { id, params });
            return { rows: [{ id }] };
          }
          if (normalized.startsWith('SELECT id, project_id, event_type, event_class, source, subject_type, subject_id')) {
            const row = active().events.get(String(params[0]));
            if (!row) return { rows: [] };
            const values = row.params;
            return {
              rows: [{
                id: row.id,
                project_id: values[2],
                event_type: values[3],
                event_class: values[4],
                source: values[5],
                subject_type: values[6],
                subject_id: values[7],
                task_id: values[8],
                run_id: values[9],
                session_id: values[10],
                host_event_id: values[1],
                causation_id: values[11],
                correlation_id: values[12],
                generation: values[13],
                trust_level: values[14],
                idempotency_key: values[0],
                payload: JSON.parse(String(values[15])),
              }],
            };
          }
          if (normalized.startsWith('SELECT id FROM nous_events')) {
            const row = active().events.get(String(params[0]));
            return { rows: row ? [{ id: row.id }] : [] };
          }
          throw new Error(`unexpected_query:${normalized}`);
        },
        release() { releaseCount += 1; },
      };
    },
  };
  return pool;
}

function artifactOnDisk(): { root: string; input: PromotionInput; abs: string } {
  const root = mkdtempSync(join(tmpdir(), 'nous-promotion-'));
  const rel = 'evidence/final-report.md';
  const contents = Buffer.from('verified artifact\n', 'utf8');
  const abs = join(root, 'projects', 'proj', 'runtime', ...rel.split('/'));
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, contents);
  return {
    root,
    abs,
    input: {
      nousRoot: root,
      projectId: 'project-uuid-1',
      projectSlug: 'proj',
      artifactId: 'art-verified-1',
      pointer: `nous://project/proj/runtime/${encodeURIComponent(rel)}`,
      digest: createHash('sha256').update(contents).digest('hex'),
      byteSize: contents.byteLength,
      artifactClass: 'canonical_report',
      freshness: 'current',
      eventId: 'artifact-promotion-1',
    },
  };
}

function assertTransactionOrder(calls: string[]) {
  assert.deepEqual(calls.slice(0, 15), [
    'BEGIN',
    'SELECT id FROM projects WHERE slug = $1 LIMIT 1',
    'SELECT pg_advisory_xact_lock(hashtext($1))',
    'SELECT id, digest_algorithm, digest_algorithm_version, digest, size_bytes FROM artifact_content_identity WHERE project_id = $1 AND digest_algorithm = $2 AND digest_algorithm_version = $3 AND digest = $4',
    'INSERT INTO artifact_content_identity ( id, project_id, digest_algorithm, digest_algorithm_version, digest, size_bytes ) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (project_id, digest_algorithm, digest_algorithm_version, digest, size_bytes) DO NOTHING RETURNING id',
    'SELECT id, digest_algorithm, digest_algorithm_version, digest, size_bytes FROM artifact_content_identity WHERE project_id = $1 AND digest_algorithm = $2 AND digest_algorithm_version = $3 AND digest = $4 AND size_bytes = $5',
    'SELECT pg_advisory_xact_lock(hashtext($1))',
    'SELECT id FROM artifact_registry WHERE id = $1',
    // superseded_at is the retention candidacy clock — set once here, never
    // touched by the retention lane, so a mark/unmark cycle cannot reset it.
    "UPDATE artifact_registry SET lifecycle_state = 'superseded', superseded_at = now(), updated_at = now() WHERE project_id = $1 AND path = $2 AND artifact_type = 'canonical_pointer' AND lifecycle_state = 'promoted' AND id <> $3 RETURNING id",
    'INSERT INTO artifact_registry ( id, project_id, project_slug, job_id, job_type, artifact_type, lifecycle_state, path, digest, size_bytes, retention_until, metadata, content_id, supersedes_artifact_id, corrects_artifact_id, correction_reason ) VALUES ($1,$2,$3,$1,\'lifecycle\',\'canonical_pointer\',\'promoted\',$4,$5,$6,NULL,$7::jsonb,$8,$9,$10,$11) ON CONFLICT (id) DO NOTHING RETURNING id',
    'SELECT project_slug, job_id, job_type, artifact_type, lifecycle_state, path, digest, size_bytes, retention_until, metadata, content_id, corrects_artifact_id, correction_reason FROM artifact_registry WHERE id = $1',
    'INSERT INTO nous_events ( idempotency_key, host_event_id, project_id, event_type, event_class, source, subject_type, subject_id, task_id, run_id, session_id, causation_id, correlation_id, generation, trust_level, payload, occurred_at, received_at, created_at ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16::jsonb,COALESCE($17::timestamptz,NOW()),COALESCE($18::timestamptz,NOW()),COALESCE($18::timestamptz,NOW())) ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING RETURNING id',
    'SELECT content_id FROM artifact_registry WHERE id = $1',
    'INSERT INTO artifact_run_receipts ( id, project_id, operation_idempotency_key, validated_input_digest, run_id, generation, artifact_id, content_id ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (id) DO NOTHING RETURNING id',
    'COMMIT',
  ]);
}

test('promoteVerifiedArtifact uses one client and commits pointer plus event in order', async () => {
  const disk = artifactOnDisk();
  const pool = createFakePool({ projectId: 'project-uuid-1' });
  try {
    const result = await promoteVerifiedArtifact(disk.input, pool);
    assert.deepEqual(result, {
      ok: true,
      artifactId: disk.input.artifactId,
      eventId: disk.input.eventId,
      inserted: true,
    });
    assert.equal(pool.connectCount, 1);
    assert.equal(pool.releaseCount, 1);
    assertTransactionOrder(pool.calls);
  } finally {
    rmSync(disk.root, { recursive: true, force: true });
  }
});

test('event envelope uses supplied project ID, never the project slug', async () => {
  const disk = artifactOnDisk();
  const pool = createFakePool({ projectId: disk.input.projectId });
  try {
    const result = await promoteVerifiedArtifact(disk.input, pool);
    assert.equal(result.ok, true);
    const event = pool.snapshot().events.get(disk.input.eventId);
    assert.ok(event);
    assert.equal(event.params[2], disk.input.projectId);
    assert.notEqual(event.params[2], disk.input.projectSlug);
  } finally {
    rmSync(disk.root, { recursive: true, force: true });
  }
});

test('resolved project UUID mismatch rolls back before registration and append', async () => {
  const disk = artifactOnDisk();
  const pool = createFakePool({ projectId: 'different-project-id' });
  try {
    const result = await promoteVerifiedArtifact(disk.input, pool);
    assert.deepEqual(result, { ok: false, error: 'artifact_registration_failed' });
    assert.equal(pool.snapshot().registry.size, 0);
    assert.equal(pool.snapshot().events.size, 0);
    assert.equal(pool.calls.some((call) => call.startsWith('INSERT INTO artifact_registry')), false);
    assert.equal(pool.calls.some((call) => call.startsWith('INSERT INTO nous_events')), false);
    assert.equal(pool.calls.at(-1), 'ROLLBACK');
  } finally {
    rmSync(disk.root, { recursive: true, force: true });
  }
});

test('unknown project rolls back without creating a project', async () => {
  const disk = artifactOnDisk();
  const pool = createFakePool();
  try {
    const result = await promoteVerifiedArtifact(disk.input, pool);
    assert.deepEqual(result, { ok: false, error: 'artifact_registration_failed' });
    assert.equal(pool.snapshot().registry.size, 0);
    assert.equal(pool.snapshot().events.size, 0);
    assert.equal(pool.calls.includes('INSERT INTO projects (slug, name, type, lifecycle_stage) VALUES ($1, $1, $2, $3) RETURNING id'), false);
    assert.equal(pool.calls.at(-1), 'ROLLBACK');
    assert.equal(pool.releaseCount, 1);
  } finally {
    rmSync(disk.root, { recursive: true, force: true });
  }
});

test('preflight and in-transaction verification reject escapes, secrets, non-files, and digest or size drift', async () => {
  const disk = artifactOnDisk();
  const outside = join(disk.root, 'outside.txt');
  const secretLikeRel = `evidence/${'AKIA'}1234567890ABCDEF-report.md`;
  const secretLikeAbs = join(disk.root, 'projects', 'proj', 'runtime', ...secretLikeRel.split('/'));
  writeFileSync(outside, 'secret');
  writeFileSync(secretLikeAbs, 'verified artifact\n');
  const cases: Array<{ patch: Partial<PromotionInput>; expected: string }> = [
    { patch: { pointer: 'nous://project/proj/runtime/%2E%2E%2Fsecret' }, expected: 'invalid_artifact_pointer' },
    { patch: { pointer: `nous://project/proj/runtime/${encodeURIComponent(secretLikeRel)}` }, expected: 'invalid_artifact_pointer' },
    { patch: { digest: 'a'.repeat(64) }, expected: 'artifact_verification_failed' },
    { patch: { byteSize: disk.input.byteSize + 1 }, expected: 'artifact_verification_failed' },
  ];
  try {
    for (const item of cases) {
      const pool = createFakePool({ projectId: 'project-uuid-1' });
      const result = await promoteVerifiedArtifact({ ...disk.input, ...item.patch }, pool);
      assert.deepEqual(result, { ok: false, error: item.expected });
      assert.equal(pool.connectCount, 0);
    }

    const directoryInput = {
      ...disk.input,
      pointer: 'nous://project/proj/runtime/evidence',
      digest: 'a'.repeat(64),
      byteSize: 0,
    };
    const directoryResult = await promoteVerifiedArtifact(directoryInput, createFakePool({ projectId: 'project-uuid-1' }));
    assert.deepEqual(directoryResult, { ok: false, error: 'artifact_verification_failed' });
  } finally {
    rmSync(disk.root, { recursive: true, force: true });
  }
});

test('preflight and in-transaction verification reject symlinks', async (t) => {
  const disk = artifactOnDisk();
  const outside = join(disk.root, 'outside.txt');
  writeFileSync(outside, 'secret');
  const symlink = join(disk.root, 'projects', 'proj', 'runtime', 'evidence', 'link.md');
  try {
    try {
      symlinkSync(outside, symlink);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EPERM') {
        t.skip('platform cannot create symlink');
        return;
      }
      throw error;
    }
    const symlinkInput = {
      ...disk.input,
      pointer: 'nous://project/proj/runtime/evidence%2Flink.md',
      digest: createHash('sha256').update('secret').digest('hex'),
      byteSize: 6,
    };
    const symlinkResult = await promoteVerifiedArtifact(symlinkInput, createFakePool({ projectId: 'project-uuid-1' }));
    assert.deepEqual(symlinkResult, { ok: false, error: 'artifact_verification_failed' });
  } finally {
    rmSync(disk.root, { recursive: true, force: true });
  }
});

test('a file changed after preflight is rolled back and client released', async () => {
  const disk = artifactOnDisk();
  const pool = createFakePool({ projectId: 'project-uuid-1' });
  const original = lstatSync(disk.abs);
  try {
    const result = await promoteVerifiedArtifact(disk.input, pool, {
      afterPreflight: () => writeFileSync(disk.abs, 'changed after preflight\n'),
    });
    assert.deepEqual(result, { ok: false, error: 'artifact_verification_failed' });
    assert.equal(pool.snapshot().registry.size, 0);
    assert.equal(pool.snapshot().events.size, 0);
    assert.equal(pool.calls.at(-1), 'ROLLBACK');
    assert.equal(pool.releaseCount, 1);
    assert.notEqual(lstatSync(disk.abs).size, original.size);
  } finally {
    rmSync(disk.root, { recursive: true, force: true });
  }
});

test('conflicting event identity dedupe rolls back the new pointer and does not broadcast', async () => {
  const disk = artifactOnDisk();
  const pool = createFakePool({ projectId: 'project-uuid-1' });
  let broadcasts = 0;
  const off = nousBus.onEvent('lifecycle:artifact:promoted', () => { broadcasts += 1; });
  try {
    const first = await promoteVerifiedArtifact(disk.input, pool);
    assert.equal(first.ok, true);
    const conflictingAbs = join(disk.root, 'projects', 'proj', 'runtime', 'evidence', 'other-report.md');
    const conflictingBytes = Buffer.from('different verified artifact\n', 'utf8');
    writeFileSync(conflictingAbs, conflictingBytes);
    const conflicting = {
      ...disk.input,
      artifactId: 'art-conflicting-2',
      pointer: 'nous://project/proj/runtime/evidence%2Fother-report.md',
      digest: createHash('sha256').update(conflictingBytes).digest('hex'),
      byteSize: conflictingBytes.byteLength,
    };
    const result = await promoteVerifiedArtifact(conflicting, pool);
    assert.deepEqual(result, { ok: false, error: 'artifact_identity_conflict' });
    assert.equal(pool.snapshot().registry.has(conflicting.artifactId), false);
    assert.equal(pool.snapshot().registry.size, 1);
    assert.equal(pool.snapshot().events.size, 1);
    assert.equal(broadcasts, 1);
    assert.equal(pool.calls.at(-1), 'ROLLBACK');
  } finally {
    off();
    rmSync(disk.root, { recursive: true, force: true });
  }
});

test('exact retry dedupes and broadcasts only the first successful event', async () => {
  const disk = artifactOnDisk();
  const pool = createFakePool({ projectId: 'project-uuid-1' });
  let broadcasts = 0;
  const off = nousBus.onEvent('lifecycle:artifact:promoted', () => { broadcasts += 1; });
  try {
    assert.deepEqual(await promoteVerifiedArtifact(disk.input, pool), {
      ok: true,
      artifactId: disk.input.artifactId,
      eventId: disk.input.eventId,
      inserted: true,
    });
    const retry = await promoteVerifiedArtifact(disk.input, pool);
    assert.deepEqual(retry, {
      ok: true,
      artifactId: disk.input.artifactId,
      eventId: disk.input.eventId,
      inserted: false,
    });
    assert.equal(broadcasts, 1);
    assert.equal(pool.snapshot().registry.size, 1);
    assert.equal(pool.snapshot().events.size, 1);
  } finally {
    off();
    rmSync(disk.root, { recursive: true, force: true });
  }
});

test('a legal 160-character event ID promotes with a bounded derived session ID', async () => {
  const disk = artifactOnDisk();
  const eventId = 'e'.repeat(160);
  const pool = createFakePool({ projectId: 'project-uuid-1' });
  try {
    const result = await promoteVerifiedArtifact({ ...disk.input, eventId }, pool);
    assert.equal(result.ok, true);
    const row = pool.snapshot().events.get(eventId);
    assert.ok(row);
    const sessionId = row.params[10];
    assert.equal(sessionId, `artifact-promotion:${createHash('sha256').update(eventId).digest('hex').slice(0, 32)}`);
    assert.equal(String(sessionId).length <= 160, true);
  } finally {
    rmSync(disk.root, { recursive: true, force: true });
  }
});

test('listener failure after COMMIT does not change success or trigger rollback', async () => {
  const disk = artifactOnDisk();
  const pool = createFakePool({ projectId: 'project-uuid-1' });
  const off = nousBus.onEvent('lifecycle:artifact:promoted', () => {
    throw new Error('listener_failed');
  });
  try {
    const result = await promoteVerifiedArtifact(disk.input, pool);
    assert.deepEqual(result, {
      ok: true,
      artifactId: disk.input.artifactId,
      eventId: disk.input.eventId,
      inserted: true,
    });
    assert.equal(pool.snapshot().registry.size, 1);
    assert.equal(pool.snapshot().events.size, 1);
    assert.equal(pool.calls.includes('ROLLBACK'), false);
    assert.equal(pool.calls.at(-1), 'COMMIT');
  } finally {
    off();
    rmSync(disk.root, { recursive: true, force: true });
  }
});

test('append failure and commit failure never broadcast and always roll back', async () => {
  const disk = artifactOnDisk();
  let broadcasts = 0;
  const off = nousBus.onEvent('lifecycle:artifact:promoted', () => { broadcasts += 1; });
  try {
    const appendFailurePool = createFakePool({ projectId: 'project-uuid-1', eventError: 'append_failed' });
    const appendResult = await promoteVerifiedArtifact(disk.input, appendFailurePool);
    assert.deepEqual(appendResult, { ok: false, error: 'artifact_registration_failed' });
    assert.equal(appendFailurePool.snapshot().registry.size, 0);
    assert.equal(appendFailurePool.snapshot().events.size, 0);
    assert.equal(appendFailurePool.calls.at(-1), 'ROLLBACK');

    const commitFailurePool = createFakePool({ projectId: 'project-uuid-1', commitError: 'commit_failed' });
    const commitResult = await promoteVerifiedArtifact(disk.input, commitFailurePool);
    assert.deepEqual(commitResult, { ok: false, error: 'artifact_registration_failed' });
    assert.equal(commitFailurePool.snapshot().registry.size, 0);
    assert.equal(commitFailurePool.snapshot().events.size, 0);
    assert.equal(commitFailurePool.calls.at(-1), 'ROLLBACK');
    assert.equal(broadcasts, 0);
  } finally {
    off();
    rmSync(disk.root, { recursive: true, force: true });
  }
});

test('malformed timestamps are rejected before acquiring a client', async () => {
  const disk = artifactOnDisk();
  const pool = createFakePool({ projectId: 'project-uuid-1' });
  try {
    const result = await promoteVerifiedArtifact(disk.input, pool, { now: () => 'not-a-time' });
    assert.deepEqual(result, { ok: false, error: 'invalid_artifact_pointer' });
    assert.equal(pool.connectCount, 0);
  } finally {
    rmSync(disk.root, { recursive: true, force: true });
  }
});

test('preflight errors do not connect or broadcast', async () => {
  const disk = artifactOnDisk();
  const pool = createFakePool({ projectId: 'project-uuid-1' });
  let broadcasts = 0;
  const off = nousBus.onEvent('lifecycle:artifact:promoted', () => { broadcasts += 1; });
  try {
    const result = await promoteVerifiedArtifact({ ...disk.input, pointer: 'nous://project/proj/runtime/%2E%2E%2Fsecret' }, pool);
    assert.deepEqual(result, { ok: false, error: 'invalid_artifact_pointer' });
    assert.equal(pool.connectCount, 0);
    assert.equal(broadcasts, 0);
  } finally {
    off();
    rmSync(disk.root, { recursive: true, force: true });
  }
});

// Windows without Developer Mode denies symlink creation; the primary test above
// still covers the lstat branch on supported hosts.
void symlinkSync; // retain explicit symlink fixture dependency for supported hosts.

test('event payload is exact bounded promotion metadata and excludes raw content', async () => {
  const disk = artifactOnDisk();
  const pool = createFakePool({ projectId: 'project-uuid-1' });
  try {
    await promoteVerifiedArtifact(disk.input, pool, { now: () => '2026-08-20T00:00:00.000Z' });
    const row = pool.snapshot().events.get(disk.input.eventId);
    assert.ok(row);
    const payload = JSON.parse(String(row.params[15]));
    assert.deepEqual(payload, {
      artifactId: disk.input.artifactId,
      projectSlug: disk.input.projectSlug,
      pointer: disk.input.pointer,
      digest: disk.input.digest,
      byteSize: disk.input.byteSize,
      artifactClass: disk.input.artifactClass,
      freshness: disk.input.freshness,
    });
    assert.equal(JSON.stringify(payload).includes('verified artifact'), false);
    const registry = pool.snapshot().registry.get(disk.input.artifactId);
    assert.ok(registry);
    assert.equal(registry.project_id, 'project-uuid-1');
    assert.equal(registry.project_slug, disk.input.projectSlug);
  } finally {
    rmSync(disk.root, { recursive: true, force: true });
  }
});

test('promoteVerifiedArtifact hashes invalid utf8 as raw bytes and records content identity separately', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-promotion-raw-'));
  const rel = 'evidence/binary.bin';
  const contents = Buffer.from([0xff, 0xfe, 0x00, 0x80, 0xfd]);
  const abs = join(root, 'projects', 'proj', 'runtime', ...rel.split('/'));
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, contents);
  const utf8Digest = createHash('sha256').update(contents.toString('utf8')).digest('hex');
  const rawDigest = createHash('sha256').update(contents).digest('hex');
  const pool = createFakePool({ projectId: 'project-uuid-1' });
  try {
    const result = await promoteVerifiedArtifact({
      nousRoot: root,
      projectId: 'project-uuid-1',
      projectSlug: 'proj',
      artifactId: 'art-verified-raw',
      pointer: `nous://project/proj/runtime/${encodeURIComponent(rel)}`,
      digest: rawDigest,
      byteSize: contents.byteLength,
      artifactClass: 'canonical_report',
      freshness: 'current',
      eventId: 'artifact-promotion-raw',
    }, pool);
    assert.equal(result.ok, true);
    assert.notEqual(rawDigest, utf8Digest);
    assert.equal(pool.snapshot().content.size, 1);
    const content = [...pool.snapshot().content.values()][0];
    assert.equal(content.digest, rawDigest);
    assert.notEqual(content.digest, utf8Digest);
    assert.equal(content.size_bytes, contents.byteLength);
    assert.equal(content.digest_algorithm, 'sha256');
    assert.equal(content.digest_algorithm_version, '1');
    assert.notEqual(content.id, 'art-verified-raw');
    assert.notEqual(content.id, 'artifact-promotion-raw');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('matching bytes reuse one content identity while artifact, event, and run ids stay separate', async () => {
  const disk = artifactOnDisk();
  const copyRel = 'evidence/copy.md';
  const copyAbs = join(disk.root, 'projects', 'proj', 'runtime', ...copyRel.split('/'));
  mkdirSync(dirname(copyAbs), { recursive: true });
  writeFileSync(copyAbs, readFileSync(disk.abs));
  const pool = createFakePool({ projectId: 'project-uuid-1' });
  try {
    const first = await promoteVerifiedArtifact(disk.input, pool);
    const second = await promoteVerifiedArtifact({
      ...disk.input,
      artifactId: 'art-verified-2',
      pointer: `nous://project/proj/runtime/${encodeURIComponent(copyRel)}`,
      eventId: 'artifact-promotion-2',
    }, pool);
    assert.equal(first.ok, true);
    assert.equal(second.ok, true);
    assert.equal(pool.snapshot().registry.size, 2);
    assert.equal(pool.snapshot().events.size, 2);
    assert.equal(pool.snapshot().content.size, 1);
    const contentId = [...pool.snapshot().content.keys()][0];
    assert.equal(pool.snapshot().registry.has(contentId), false);
    assert.equal(pool.snapshot().events.has(contentId), false);
    assert.notEqual(disk.input.artifactId, disk.input.eventId);
    assert.notEqual(contentId, disk.input.artifactId);
    assert.notEqual(contentId, disk.input.eventId);
  } finally {
    rmSync(disk.root, { recursive: true, force: true });
  }
});

test('digest match with size mismatch fails closed and publishes neither pointer nor event', async () => {
  const disk = artifactOnDisk();
  const pool = createFakePool({ projectId: 'project-uuid-1' });
  try {
    const first = await promoteVerifiedArtifact(disk.input, pool);
    assert.equal(first.ok, true);
    const existing = [...pool.snapshot().content.values()][0];
    existing.size_bytes = Number(existing.size_bytes) + 1;
    const copyRel = 'evidence/copy.md';
    const copyAbs = join(disk.root, 'projects', 'proj', 'runtime', ...copyRel.split('/'));
    mkdirSync(dirname(copyAbs), { recursive: true });
    writeFileSync(copyAbs, readFileSync(disk.abs));
    const second = await promoteVerifiedArtifact({
      ...disk.input,
      artifactId: 'art-verified-2',
      pointer: `nous://project/proj/runtime/${encodeURIComponent(copyRel)}`,
      eventId: 'artifact-promotion-2',
    }, pool);
    assert.deepEqual(second, { ok: false, error: 'artifact_identity_conflict' });
    assert.equal(pool.snapshot().registry.size, 1);
    assert.equal(pool.snapshot().events.size, 1);
    assert.equal(pool.snapshot().content.size, 1);
    assert.equal(pool.calls.at(-1), 'ROLLBACK');
  } finally {
    rmSync(disk.root, { recursive: true, force: true });
  }
});

test('tampered run receipt surfaces operation_identity_conflict, not a generic failure', async () => {
  const disk = artifactOnDisk();
  const pool = createFakePool({ projectId: 'project-uuid-1' });
  try {
    const first = await promoteVerifiedArtifact(disk.input, pool);
    assert.equal(first.ok, true);
    // Same operation identity (idempotency key + validated input digest), but the
    // committed receipt now carries a different artifact binding.
    const receipt = [...pool.snapshot().receipts.values()][0];
    receipt.artifact_id = 'art-tampered';

    const second = await promoteVerifiedArtifact(disk.input, pool);
    // Run-receipt identity failure must stay distinguishable from an artifact
    // identity conflict and from the generic registration failure.
    assert.deepEqual(second, { ok: false, error: 'operation_identity_conflict' });
    assert.equal(pool.calls.at(-1), 'ROLLBACK');
    assert.equal(pool.snapshot().registry.size, 1);
    assert.equal(pool.snapshot().events.size, 1);
    assert.equal(pool.snapshot().receipts.size, 1);
  } finally {
    rmSync(disk.root, { recursive: true, force: true });
  }
});

test('untampered exact rerun still dedupes successfully after the receipt mapping', async () => {
  const disk = artifactOnDisk();
  const pool = createFakePool({ projectId: 'project-uuid-1' });
  try {
    const first = await promoteVerifiedArtifact(disk.input, pool);
    const second = await promoteVerifiedArtifact(disk.input, pool);
    assert.deepEqual(first, { ok: true, artifactId: disk.input.artifactId, eventId: disk.input.eventId, inserted: true });
    assert.deepEqual(second, { ok: true, artifactId: disk.input.artifactId, eventId: disk.input.eventId, inserted: false });
    assert.equal(pool.snapshot().receipts.size, 1, 'exact rerun must not duplicate the receipt');
  } finally {
    rmSync(disk.root, { recursive: true, force: true });
  }
});
