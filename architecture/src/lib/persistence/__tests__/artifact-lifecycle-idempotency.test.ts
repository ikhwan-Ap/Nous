import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { registerArtifactPointer, registerPatchBackups } from '../artifact-lifecycle.js';
import { __setPoolForTesting } from '../executor-persistence-internal.js';

// ── In-memory fake for the exact SQL surface used by artifact registration ──

type RegistryRow = Record<string, unknown>;
type Snapshot = {
  registry: Map<string, RegistryRow>;
  events: Map<string, RegistryRow>;
  projects: Map<string, string>;
  content: Map<string, RegistryRow>;
};

function createFakePool(options: { failEventInsertMessage?: string; projectSlugs?: string[] } = {}) {
  const initialProjects = new Map((options.projectSlugs ?? []).map((slug, index) => [slug, `proj-${index + 1}`]));
  const empty = (): Snapshot => ({
    registry: new Map(),
    events: new Map(),
    projects: new Map(initialProjects),
    content: new Map(),
  });
  let committed: Snapshot = empty();
  let pending: Snapshot | null = null;
  let projectSeq = 1;

  const queries: Array<{ sql: string; params: unknown[] }> = [];

  const active = (): Snapshot => pending ?? committed;

  return {
    snapshot: () => committed,
    queries,
    async connect() {
      return {
        async query(sql: string, params: unknown[] = []) {
          const s = sql.replace(/\s+/g, ' ').trim();
          queries.push({ sql: s, params });
          if (/pg_advisory_xact_lock/.test(s)) return { rows: [] };
          if (s === 'BEGIN') {
            pending = {
              registry: new Map(committed.registry),
              events: new Map(committed.events),
              projects: new Map(committed.projects),
              content: new Map(committed.content),
            };
            return { rows: [] };
          }
          if (s === 'COMMIT') {
            if (!pending) throw new Error('COMMIT without BEGIN');
            committed = pending;
            pending = null;
            return { rows: [] };
          }
          if (s === 'ROLLBACK') {
            pending = null;
            return { rows: [] };
          }
          if (s.startsWith('SELECT id FROM projects WHERE slug')) {
            const id = active().projects.get(String(params[0]));
            return { rows: id ? [{ id }] : [] };
          }
          if (s.startsWith('INSERT INTO projects')) {
            const slug = String(params[0]);
            const id = `proj-${projectSeq++}`;
            active().projects.set(slug, id);
            return { rows: [{ id }] };
          }
          if (s.startsWith('INSERT INTO artifact_content_identity')) {
            const digest = String(params[4]);
            const existing = [...active().content.values()].find(
              (row) => row.project_id === params[1] && row.digest_algorithm === params[2]
                && row.digest_algorithm_version === params[3] && row.digest === digest
                && Number(row.size_bytes) === Number(params[5]),
            );
            if (existing) return { rows: [] };
            const row: RegistryRow = {
              id: String(params[0]),
              project_id: params[1],
              digest_algorithm: params[2],
              digest_algorithm_version: params[3],
              digest,
              size_bytes: params[5],
            };
            active().content.set(String(params[0]), row);
            return { rows: [{ id: row.id }] };
          }
          if (s.startsWith('SELECT') && s.includes('FROM artifact_content_identity')) {
            const rows = [...active().content.values()].filter(
              (item) => item.project_id === params[0] && item.digest_algorithm === params[1]
                && item.digest_algorithm_version === params[2] && item.digest === params[3],
            );
            return { rows };
          }
          if (s.startsWith('SELECT id FROM artifact_registry WHERE id')) {
            const row = active().registry.get(String(params[0]));
            return { rows: row ? [{ id: row.id }] : [] };
          }
          // Retire the current version of one canonical pointer. Mirrors the
          // partial unique index: at most one promoted pointer row per
          // (project, path), so at most one row can ever be returned here.
          if (s.startsWith("UPDATE artifact_registry SET lifecycle_state = 'superseded'")) {
            const retired = [...active().registry.values()].filter(
              (row) => row.project_id === params[0] && row.path === params[1]
                && row.artifact_type === 'canonical_pointer'
                && row.lifecycle_state === 'promoted'
                && row.id !== params[2],
            );
            for (const row of retired) row.lifecycle_state = 'superseded';
            return { rows: retired.map((row) => ({ id: row.id })) };
          }
          if (s.startsWith('INSERT INTO artifact_registry')) {
            const id = String(params[0]);
            if (active().registry.has(id)) return { rows: [] };
            let row: RegistryRow;
            if (s.includes("'lifecycle','canonical_pointer','promoted'")) {
              row = {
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
              };
            } else {
              row = {
                id,
                project_id: params[1],
                project_slug: params[2],
                job_id: params[3],
                job_type: params[4],
                artifact_type: 'patch_backup',
                lifecycle_state: 'generated',
                path: params[5],
                digest: params[6],
                size_bytes: params[7],
                retention_until: params[8],
                metadata: params[9],
                content_id: params[10],
              };
            }
            active().registry.set(id, row);
            return { rows: [{ id }] };
          }
          if (s.startsWith('SELECT project_slug, job_id, job_type, artifact_type') && s.includes('FROM artifact_registry WHERE id')) {
            const row = active().registry.get(String(params[0]));
            return { rows: row ? [row] : [] };
          }
          if (s.startsWith('UPDATE artifact_registry SET content_id')) {
            const row = active().registry.get(String(params[0]));
            if (!row || row.content_id != null) return { rows: [] };
            row.content_id = params[1];
            return { rows: [{ content_id: row.content_id }] };
          }
          if (s.startsWith('SELECT content_id FROM artifact_registry WHERE id')) {
            const row = active().registry.get(String(params[0]));
            return { rows: row ? [{ content_id: row.content_id }] : [] };
          }
          if (s.startsWith('INSERT INTO artifact_events')) {
            if (options.failEventInsertMessage) throw new Error(options.failEventInsertMessage);
            const id = String(params[0]);
            if (active().events.has(id)) return { rows: [] };
            active().events.set(id, {
              id,
              artifact_id: params[1],
              job_id: params[2],
              job_type: params[3],
              event_type: 'generated',
              metadata: params[4],
            });
            return { rows: [{ id }] };
          }
          throw new Error(`unexpected query: ${s.slice(0, 100)}`);
        },
        release() {},
      };
    },
  };
}

function backupPatchResult(sourcePath: string, backupPath: string) {
  return { path: sourcePath, applied: true, reason: `backup:${backupPath}` };
}

// ── registerPatchBackups ─────────────────────────────────────────────

test('registerPatchBackups exact retry is a no-op and counts only new inserts', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-idem-backup-'));
  try {
    const backupPath = join(root, 'backup-a.txt');
    writeFileSync(backupPath, 'backup-content', 'utf8');
    const pr = [backupPatchResult(join(root, 'src.ts'), backupPath)];
    const pool = createFakePool();
    __setPoolForTesting(pool as any);

    const first = await registerPatchBackups('job-1', 'proj', pr);
    assert.equal(first.ok, true);
    assert.equal(first.count, 1);
    const idsAfterFirst = [...pool.snapshot().registry.keys()];
    assert.equal(pool.snapshot().registry.size, 1);
    assert.equal(pool.snapshot().events.size, 1);

    const second = await registerPatchBackups('job-1', 'proj', pr);
    assert.equal(second.ok, true);
    assert.equal(second.count, 0);
    assert.equal(pool.snapshot().registry.size, 1);
    assert.equal(pool.snapshot().events.size, 1);
    assert.deepEqual([...pool.snapshot().registry.keys()], idsAfterFirst);
  } finally {
    __setPoolForTesting(null);
    rmSync(root, { recursive: true, force: true });
  }
});

test('registerPatchBackups derives distinct IDs for distinct paths and jobs', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-idem-distinct-'));
  try {
    const backupA = join(root, 'backup-a.txt');
    const backupB = join(root, 'backup-b.txt');
    writeFileSync(backupA, 'content-a', 'utf8');
    writeFileSync(backupB, 'content-b', 'utf8');
    const pool = createFakePool();
    __setPoolForTesting(pool as any);

    const first = await registerPatchBackups('job-1', 'proj', [
      backupPatchResult(join(root, 'src-a.ts'), backupA),
      backupPatchResult(join(root, 'src-b.ts'), backupB),
    ]);
    assert.equal(first.ok, true);
    assert.equal(first.count, 2);
    const idsA = [...pool.snapshot().registry.keys()];
    assert.equal(idsA.length, 2);
    assert.notEqual(idsA[0], idsA[1]);

    const second = await registerPatchBackups('job-2', 'proj', [
      backupPatchResult(join(root, 'src-a.ts'), backupA),
      backupPatchResult(join(root, 'src-b.ts'), backupB),
    ]);
    assert.equal(second.ok, true);
    assert.equal(second.count, 2);
    const allIds = [...pool.snapshot().registry.keys()];
    assert.equal(allIds.length, 4);
    const newIds = allIds.filter((id) => !idsA.includes(id));
    assert.equal(newIds.length, 2);
    assert.notEqual(newIds[0], newIds[1]);
  } finally {
    __setPoolForTesting(null);
    rmSync(root, { recursive: true, force: true });
  }
});

test('registerPatchBackups rejects a conflicting existing identity without overwriting', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-idem-conflict-'));
  const originalConsoleError = console.error;
  try {
    const backupPath = join(root, 'backup-a.txt');
    writeFileSync(backupPath, 'backup-content', 'utf8');
    const pr = [backupPatchResult(join(root, 'src.ts'), backupPath)];
    const pool = createFakePool();
    __setPoolForTesting(pool as any);
    console.error = () => {};

    const first = await registerPatchBackups('job-1', 'proj', pr);
    assert.equal(first.ok, true);
    assert.equal(first.count, 1);
    const row = pool.snapshot().registry.values().next().value as RegistryRow;
    row.digest = 'tampered-digest';

    const second = await registerPatchBackups('job-1', 'proj', pr);
    assert.equal(second.ok, false);
    assert.equal((second as { error?: string }).error, 'artifact_identity_conflict');
    assert.equal(pool.snapshot().registry.size, 1);
    assert.equal(pool.snapshot().events.size, 1);
    assert.equal((pool.snapshot().registry.values().next().value as RegistryRow).digest, 'tampered-digest');
  } finally {
    console.error = originalConsoleError;
    __setPoolForTesting(null);
    rmSync(root, { recursive: true, force: true });
  }
});

test('registerPatchBackups rolls back the registry row when the event insert fails and returns a bounded error', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-idem-rollback-'));
  const originalConsoleError = console.error;
  try {
    const backupPath = join(root, 'backup-a.txt');
    writeFileSync(backupPath, 'backup-content', 'utf8');
    const pr = [backupPatchResult(join(root, 'src.ts'), backupPath)];
    const pool = createFakePool({
      failEventInsertMessage: 'pg error postgres://user:tok3n@db.internal/private — relation artifact_events failed at /secret/backup/path',
    });
    __setPoolForTesting(pool as any);
    console.error = () => {};

    const r = await registerPatchBackups('job-1', 'proj', pr);
    assert.equal(r.ok, false);
    assert.equal((r as { error?: string }).error, 'artifact_registration_failed');
    assert.equal(String((r as { error?: string }).error).includes('postgres://'), false);
    assert.equal(String((r as { error?: string }).error).includes('/secret/backup'), false);
    assert.equal(pool.snapshot().registry.size, 0);
    assert.equal(pool.snapshot().events.size, 0);
    assert.equal(pool.snapshot().projects.size, 0);
  } finally {
    console.error = originalConsoleError;
    __setPoolForTesting(null);
    rmSync(root, { recursive: true, force: true });
  }
});

test('registerPatchBackups treats a null digest deterministically across retries', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-idem-nulldigest-'));
  try {
    const missingBackup = join(root, 'does-not-exist.txt');
    const pr = [backupPatchResult(join(root, 'src.ts'), missingBackup)];
    const pool = createFakePool();
    __setPoolForTesting(pool as any);

    const first = await registerPatchBackups('job-1', 'proj', pr);
    assert.equal(first.ok, true);
    assert.equal(first.count, 1);
    const firstId = [...pool.snapshot().registry.keys()][0];
    assert.equal((pool.snapshot().registry.get(firstId) as RegistryRow).digest, null);

    const second = await registerPatchBackups('job-1', 'proj', pr);
    assert.equal(second.ok, true);
    assert.equal(second.count, 0);
    assert.deepEqual([...pool.snapshot().registry.keys()], [firstId]);
  } finally {
    __setPoolForTesting(null);
    rmSync(root, { recursive: true, force: true });
  }
});

test('registerArtifactPointer stores metadata only and exact retry is inert', async () => {
  const pool = createFakePool({ projectSlugs: ['proj'] });
  __setPoolForTesting(pool as any);
  try {
    const input = {
      projectSlug: 'proj',
      pointer: 'nous://project/proj/runtime/evidence%2Ffinal-report.md',
      digest: 'a'.repeat(64),
      byteSize: 42,
      artifactClass: 'canonical_report',
      freshness: 'current' as const,
    };
    const first = await registerArtifactPointer(input);
    const second = await registerArtifactPointer(input);

    assert.equal(first.ok, true);
    assert.equal(first.status, 'registered');
    assert.equal(second.ok, true);
    assert.equal(second.status, 'deduped');
    assert.equal(pool.snapshot().registry.size, 1);
    assert.equal(pool.snapshot().events.size, 0);
    const row = [...pool.snapshot().registry.values()][0];
    assert.equal(row.path, input.pointer);
    assert.equal(row.digest, input.digest);
    assert.equal(JSON.stringify(row).includes('artifact body'), false);
    const metadata = JSON.parse(String(row.metadata));
    assert.equal(metadata.boundedSummary, 'canonical_report; freshness=current; bytes=42');
    assert.equal(metadata.artifactClass, input.artifactClass);
    assert.equal(metadata.freshness, input.freshness);
  } finally {
    __setPoolForTesting(null);
  }
});

test('registerArtifactPointer uses the explicitly supplied pool instead of shared persistence', async () => {
  const sharedPool = createFakePool();
  const acceptancePool = createFakePool({ projectSlugs: ['proj'] });
  __setPoolForTesting(sharedPool as any);
  try {
    const result = await registerArtifactPointer({
      projectSlug: 'proj',
      pointer: 'nous://project/proj/runtime/evidence%2Ffinal-report.md',
      digest: 'a'.repeat(64),
      byteSize: 42,
      artifactClass: 'canonical_report',
      freshness: 'current',
    }, acceptancePool as any);

    assert.equal(result.ok, true);
    assert.equal(sharedPool.snapshot().registry.size, 0);
    assert.equal(acceptancePool.snapshot().registry.size, 1);
  } finally {
    __setPoolForTesting(null);
  }
});

test('registerArtifactPointer rejects non-canonical project pointers before SQL', async () => {
  const pool = createFakePool({ projectSlugs: ['proj'] });
  __setPoolForTesting(pool as any);
  try {
    for (const pointer of [
      'nous://project/proj/runtime/../../prompts/x',
      'nous://project/proj/runtime/a%0Ab',
      'nous://project/proj/runtime/%2E%2E%2Fsecret',
      `nous://project/proj/runtime/${'x'.repeat(2049)}`,
    ]) {
      const result = await registerArtifactPointer({
        projectSlug: 'proj',
        pointer,
        digest: 'a'.repeat(64),
        byteSize: 1,
        artifactClass: 'canonical_report',
        freshness: 'current',
      });
      assert.deepEqual(result, { ok: false, error: 'invalid_artifact_pointer' }, pointer);
    }
    assert.equal(pool.snapshot().registry.size, 0);
  } finally {
    __setPoolForTesting(null);
  }
});

test('registerArtifactPointer never persists a caller-supplied source excerpt', async () => {
  const pool = createFakePool({ projectSlugs: ['proj'] });
  __setPoolForTesting(pool as any);
  try {
    const sourceExcerpt = 'artifact body api_key=sk-live-not-for-durable-storage';
    const legacyInput = {
      projectSlug: 'proj',
      pointer: 'nous://project/proj/runtime/evidence%2Ffinal-report.md',
      digest: 'a'.repeat(64),
      byteSize: 42,
      artifactClass: 'canonical_report',
      freshness: 'current' as const,
      boundedSummary: sourceExcerpt,
    };
    const result = await registerArtifactPointer(legacyInput);

    assert.equal(result.ok, true);
    assert.equal(JSON.stringify([...pool.snapshot().registry.values()]).includes(sourceExcerpt), false);
  } finally {
    __setPoolForTesting(null);
  }
});

test('registerArtifactPointer accepts semantically identical reordered JSONB metadata', async () => {
  const pool = createFakePool({ projectSlugs: ['proj'] });
  __setPoolForTesting(pool as any);
  try {
    const input = {
      projectSlug: 'proj',
      pointer: 'nous://project/proj/runtime/evidence%2Ffinal-report.md',
      digest: 'a'.repeat(64),
      byteSize: 42,
      artifactClass: 'canonical_report',
      freshness: 'current' as const,
    };
    assert.equal((await registerArtifactPointer(input)).ok, true);
    const row = [...pool.snapshot().registry.values()][0];
    row.metadata = {
      trustLabel: 'inspected_pointer',
      boundedSummary: 'canonical_report; freshness=current; bytes=42',
      freshness: 'current',
      artifactClass: 'canonical_report',
    };

    assert.equal((await registerArtifactPointer(input)).ok, true);
  } finally {
    __setPoolForTesting(null);
  }
});

test('registerArtifactPointer rejects retry metadata drift', async () => {
  const pool = createFakePool({ projectSlugs: ['proj'] });
  __setPoolForTesting(pool as any);
  try {
    const input = {
      projectSlug: 'proj',
      pointer: 'nous://project/proj/runtime/evidence%2Ffinal-report.md',
      digest: 'a'.repeat(64),
      byteSize: 42,
      artifactClass: 'canonical_report',
      freshness: 'current' as const,
    };
    assert.equal((await registerArtifactPointer(input)).ok, true);
    const row = [...pool.snapshot().registry.values()][0];
    row.size_bytes = 43;

    assert.deepEqual(await registerArtifactPointer(input), { ok: false, error: 'artifact_identity_conflict' });
  } finally {
    __setPoolForTesting(null);
  }
});

test('registerArtifactPointer refuses unknown projects without creating one', async () => {
  const pool = createFakePool();
  __setPoolForTesting(pool as any);
  try {
    const result = await registerArtifactPointer({
      projectSlug: 'unknown',
      pointer: 'nous://project/unknown/runtime/evidence%2Ffinal-report.md',
      digest: 'a'.repeat(64),
      byteSize: 42,
      artifactClass: 'canonical_report',
      freshness: 'current',
    });

    assert.deepEqual(result, { ok: false, error: 'artifact_registration_failed' });
    assert.equal(pool.snapshot().projects.size, 0);
    assert.equal(pool.snapshot().registry.size, 0);
  } finally {
    __setPoolForTesting(null);
  }
});

test('registerArtifactPointer rejects conflicting retry identity', async () => {
  const pool = createFakePool({ projectSlugs: ['proj'] });
  __setPoolForTesting(pool as any);
  try {
    const input = {
      projectSlug: 'proj',
      pointer: 'nous://project/proj/runtime/evidence%2Ffinal-report.md',
      digest: 'a'.repeat(64),
      byteSize: 42,
      artifactClass: 'canonical_report',
      freshness: 'current' as const,
    };
    const first = await registerArtifactPointer(input);
    assert.equal(first.ok, true);
    const row = [...pool.snapshot().registry.values()][0];
    row.digest = 'b'.repeat(64);

    const second = await registerArtifactPointer(input);
    assert.deepEqual(second, { ok: false, error: 'artifact_identity_conflict' });
  } finally {
    __setPoolForTesting(null);
  }
});

test('registerArtifactPointer rejects malformed pointers before SQL', async () => {
  const pool = createFakePool();
  __setPoolForTesting(pool as any);
  try {
    const result = await registerArtifactPointer({
      projectSlug: 'proj',
      pointer: 'file:///private/report.md',
      digest: 'a'.repeat(64),
      byteSize: 1,
      artifactClass: 'canonical_report',
      freshness: 'current',
    });
    assert.deepEqual(result, { ok: false, error: 'invalid_artifact_pointer' });
    assert.equal(pool.snapshot().registry.size, 0);
  } finally {
    __setPoolForTesting(null);
  }
});

test('registerPatchBackups hashes raw file bytes, not utf8-decoded text', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-idem-rawbytes-'));
  try {
    const backupPath = join(root, 'backup.bin');
    const bytes = Buffer.from([0xff, 0xfe, 0x00, 0x80, 0xfd]);
    writeFileSync(backupPath, bytes);
    const utf8Digest = createHash('sha256').update(readFileSync(backupPath, 'utf8')).digest('hex');
    const rawDigest = createHash('sha256').update(bytes).digest('hex');
    assert.notEqual(rawDigest, utf8Digest);
    const pool = createFakePool();
    __setPoolForTesting(pool as any);

    const result = await registerPatchBackups('job-1', 'proj', [
      backupPatchResult(join(root, 'src.ts'), backupPath),
    ]);
    assert.equal(result.ok, true);
    const row = [...pool.snapshot().registry.values()][0];
    assert.equal(row.digest, rawDigest);
    assert.notEqual(row.digest, utf8Digest);
    assert.equal(row.size_bytes, bytes.byteLength);
    assert.equal(pool.snapshot().content.size, 1);
    const content = [...pool.snapshot().content.values()][0];
    assert.equal(content.digest, rawDigest);
    assert.equal(content.size_bytes, bytes.byteLength);
    assert.equal(content.digest_algorithm, 'sha256');
    assert.equal(content.digest_algorithm_version, '1');
    assert.notEqual(content.id, [...pool.snapshot().registry.keys()][0]);
  } finally {
    __setPoolForTesting(null);
    rmSync(root, { recursive: true, force: true });
  }
});

test('matching content identity is reused across jobs and paths while artifact ids stay separate', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-idem-reuse-'));
  try {
    const backupA = join(root, 'backup-a.bin');
    const backupB = join(root, 'backup-b.bin');
    const bytes = Buffer.from('same-bytes', 'utf8');
    writeFileSync(backupA, bytes);
    writeFileSync(backupB, bytes);
    const pool = createFakePool();
    __setPoolForTesting(pool as any);

    const first = await registerPatchBackups('job-1', 'proj', [
      backupPatchResult(join(root, 'src-a.ts'), backupA),
    ]);
    const second = await registerPatchBackups('job-2', 'proj', [
      backupPatchResult(join(root, 'src-b.ts'), backupB),
    ]);
    assert.equal(first.ok, true);
    assert.equal(second.ok, true);
    assert.equal(pool.snapshot().registry.size, 2);
    assert.equal(pool.snapshot().content.size, 1);
    const artifactIds = [...pool.snapshot().registry.keys()];
    assert.notEqual(artifactIds[0], artifactIds[1]);
    const contentId = [...pool.snapshot().content.keys()][0];
    assert.equal(artifactIds.includes(contentId), false);
  } finally {
    __setPoolForTesting(null);
    rmSync(root, { recursive: true, force: true });
  }
});

test('registerArtifactPointer reuses content identity for matching digest+size and keeps pointer ids separate', async () => {
  const pool = createFakePool({ projectSlugs: ['proj'] });
  __setPoolForTesting(pool as any);
  try {
    const digest = 'a'.repeat(64);
    const first = await registerArtifactPointer({
      projectSlug: 'proj',
      pointer: 'nous://project/proj/runtime/evidence%2Ffinal-report.md',
      digest,
      byteSize: 42,
      artifactClass: 'canonical_report',
      freshness: 'current',
    });
    const second = await registerArtifactPointer({
      projectSlug: 'proj',
      pointer: 'nous://project/proj/runtime/evidence%2Fcopy.md',
      digest,
      byteSize: 42,
      artifactClass: 'canonical_report',
      freshness: 'current',
    });
    assert.equal(first.ok, true);
    assert.equal(second.ok, true);
    if (!first.ok || !second.ok) return;
    assert.notEqual(first.artifactId, second.artifactId);
    assert.equal(pool.snapshot().registry.size, 2);
    assert.equal(pool.snapshot().content.size, 1);
    const content = [...pool.snapshot().content.values()][0];
    assert.equal(content.digest, digest);
    assert.equal(content.size_bytes, 42);
    assert.notEqual(content.id, first.artifactId);
    assert.notEqual(content.id, second.artifactId);
  } finally {
    __setPoolForTesting(null);
  }
});

test('content identity admission takes a digest-keyed advisory xact lock before mismatch SELECT', async () => {
  const pool = createFakePool({ projectSlugs: ['proj'] });
  const digest = 'a'.repeat(64);
  const result = await registerArtifactPointer({
    projectSlug: 'proj',
    pointer: 'nous://project/proj/runtime/evidence%2Ffinal-report.md',
    digest,
    byteSize: 42,
    artifactClass: 'canonical_report',
    freshness: 'current',
  }, pool);
  assert.equal(result.ok, true);
  const lockIdx = pool.queries.findIndex((entry) => /pg_advisory_xact_lock\s*\(\s*hashtext\s*\(\s*\$1\s*\)\s*\)/i.test(entry.sql));
  const selectIdx = pool.queries.findIndex((entry) => (
    /SELECT\b/i.test(entry.sql)
    && /FROM artifact_content_identity/i.test(entry.sql)
    && !/INSERT/i.test(entry.sql)
  ));
  assert.ok(lockIdx >= 0, 'must serialize admissions with a transaction-scoped advisory lock');
  assert.ok(selectIdx > lockIdx, 'lock must precede the mismatch SELECT');
  const lockKey = String(pool.queries[lockIdx].params[0] ?? '');
  assert.match(lockKey, /proj-1/);
  assert.match(lockKey, /sha256/);
  assert.equal(lockKey.includes(digest), true);
  assert.equal(lockKey.includes('42'), false, 'lock key is digest identity, not size');
});

test('digest match with size mismatch fails closed and does not publish a second content identity', async () => {
  const pool = createFakePool({ projectSlugs: ['proj'] });
  __setPoolForTesting(pool as any);
  try {
    const digest = 'a'.repeat(64);
    const first = await registerArtifactPointer({
      projectSlug: 'proj',
      pointer: 'nous://project/proj/runtime/evidence%2Ffinal-report.md',
      digest,
      byteSize: 42,
      artifactClass: 'canonical_report',
      freshness: 'current',
    });
    assert.equal(first.ok, true);
    const second = await registerArtifactPointer({
      projectSlug: 'proj',
      pointer: 'nous://project/proj/runtime/evidence%2Fcorrupt.md',
      digest,
      byteSize: 43,
      artifactClass: 'canonical_report',
      freshness: 'current',
    });
    assert.deepEqual(second, { ok: false, error: 'artifact_identity_conflict' });
    assert.equal(pool.snapshot().registry.size, 1);
    assert.equal(pool.snapshot().content.size, 1);
    assert.equal([...pool.snapshot().content.values()][0].size_bytes, 42);
  } finally {
    __setPoolForTesting(null);
  }
});

test('legacy matching registry row with null content_id is linked, not silently deduped', async () => {
  const pool = createFakePool({ projectSlugs: ['proj'] });
  __setPoolForTesting(pool as any);
  try {
    const input = {
      projectSlug: 'proj',
      pointer: 'nous://project/proj/runtime/evidence%2Ffinal-report.md',
      digest: 'a'.repeat(64),
      byteSize: 42,
      artifactClass: 'canonical_report',
      freshness: 'current' as const,
    };
    const first = await registerArtifactPointer(input);
    assert.equal(first.ok, true);
    if (!first.ok) return;
    const row = pool.snapshot().registry.get(first.artifactId) as RegistryRow;
    row.content_id = null;
    assert.equal(row.content_id, null);

    const second = await registerArtifactPointer(input);
    assert.equal(second.ok, true);
    if (!second.ok) return;
    assert.equal(second.status, 'deduped');
    assert.equal(second.artifactId, first.artifactId);
    const linked = pool.snapshot().registry.get(first.artifactId) as RegistryRow;
    assert.notEqual(linked.content_id, null);
    assert.equal(pool.snapshot().content.has(String(linked.content_id)), true);

    const third = await registerArtifactPointer(input);
    assert.equal(third.ok, true);
    if (!third.ok) return;
    assert.equal(third.status, 'deduped');
    assert.equal((pool.snapshot().registry.get(first.artifactId) as RegistryRow).content_id, linked.content_id);
  } finally {
    __setPoolForTesting(null);
  }
});
