import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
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
};

function createFakePool(options: { failEventInsertMessage?: string; projectSlugs?: string[] } = {}) {
  const initialProjects = new Map((options.projectSlugs ?? []).map((slug, index) => [slug, `proj-${index + 1}`]));
  const empty = (): Snapshot => ({ registry: new Map(), events: new Map(), projects: new Map(initialProjects) });
  let committed: Snapshot = empty();
  let pending: Snapshot | null = null;
  let projectSeq = 1;

  const active = (): Snapshot => pending ?? committed;

  return {
    snapshot: () => committed,
    async connect() {
      return {
        async query(sql: string, params: unknown[] = []) {
          const s = sql.replace(/\s+/g, ' ').trim();
          if (s === 'BEGIN') {
            pending = {
              registry: new Map(committed.registry),
              events: new Map(committed.events),
              projects: new Map(committed.projects),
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
              };
            }
            active().registry.set(id, row);
            return { rows: [{ id }] };
          }
          if (s.startsWith('SELECT project_slug, job_id, job_type, artifact_type') && s.includes('FROM artifact_registry WHERE id')) {
            const row = active().registry.get(String(params[0]));
            return { rows: row ? [row] : [] };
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
