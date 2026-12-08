import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspectEvidence } from '../evidence-inspect.js';
import {
  MEMORY_CHECKPOINT_CONTRACT,
  MEMORY_RETAIN_CONTRACT,
  MEMORY_SUMMARY_MAX_CHARS,
  checkpointPointerResolves,
  classifyMemoryRecordClass,
  decisionContentFingerprint,
  evidencePointerPresent,
  extractDecisionAuthorityIds,
  formatEvidenceRefSummary,
  isMemoryForgetEnabled,
  memoryCheckpoint,
  memoryRetain,
  normalizeEvidencePointer,
  summarizeMemoryContent,
  toMemoryHitView,
  type MemoryRecordView,
} from '../memory-hybrid.js';
import {
  ACHIEVEMENT_MIGRATION,
  MIGRATION,
  authorityRow,
  baseDeps,
  mockPool,
} from './memory-hybrid.fixtures.js';

test('memory hybrid entrypoint is a thin compatibility barrel over cohesive domains', () => {
  const persistenceDir = fileURLToPath(new URL('..', import.meta.url));
  for (const name of ['memory-records.ts', 'memory-checkpoint.ts', 'memory-recall.ts']) {
    assert.equal(existsSync(fileURLToPath(new URL(`../${name}`, import.meta.url))), true, `${name} must exist`);
  }
  const entrypoint = readFileSync(fileURLToPath(new URL('../memory-hybrid.ts', import.meta.url)), 'utf8');
  assert.doesNotMatch(entrypoint, /export \* from/);
  assert.match(entrypoint, /from ['"]\.\/memory-records\.js['"]/);
  assert.match(entrypoint, /from ['"]\.\/memory-checkpoint\.js['"]/);
  assert.match(entrypoint, /from ['"]\.\/memory-recall\.js['"]/);
  assert.doesNotMatch(entrypoint, /\b(?:async )?function\b|\bconst\s+MEMORY_/);
  assert.ok(persistenceDir.replace(/[\\/]$/, '').endsWith('persistence'));
});

test('migration file present with memory_records + memory_outbox', () => {
  assert.ok(existsSync(MIGRATION), `missing ${MIGRATION}`);
  const sql = readFileSync(MIGRATION, 'utf8');
  assert.match(sql, /CREATE TABLE IF NOT EXISTS memory_records/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS memory_outbox/);
  assert.match(sql, /kind IN \('turn', 'checkpoint'\)/);
  assert.match(sql, /verification_level/);
  assert.match(sql, /trust_tier/);
  assert.match(sql, /idempotency_key TEXT/);
  assert.match(sql, /idx_memory_records_idempotency/);
  assert.match(sql, /queued.*sent.*failed/s);
});

test('atomic achievement migration accepts git-only checkpoints and records workspace projection intent', () => {
  assert.ok(existsSync(ACHIEVEMENT_MIGRATION), `missing ${ACHIEVEMENT_MIGRATION}`);
  const sql = readFileSync(ACHIEVEMENT_MIGRATION, 'utf8');
  assert.match(sql, /FROM pg_constraint/);
  assert.match(sql, /pg_get_constraintdef/);
  assert.match(sql, /ALTER TABLE memory_records DROP CONSTRAINT/);
  assert.match(sql, /ADD CONSTRAINT memory_records_evidence_check/);
  assert.match(sql, /evidence_ref->>'gitRevision'.*\^\[0-9A-Fa-f\]\{40\}\$/s);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS workspace_projection_pending/);
  assert.match(sql, /idempotency_key TEXT PRIMARY KEY/);
  assert.match(sql, /moved_at TIMESTAMPTZ/);
  assert.match(sql, /idx_workspace_projection_pending_open/);
});

test('normalizeEvidencePointer + presence helpers', () => {
  assert.equal(evidencePointerPresent(null), false);
  assert.equal(evidencePointerPresent({}), false);
  assert.equal(evidencePointerPresent({ path: 'projects/x/a.json' }), true);
  assert.equal(evidencePointerPresent({ caseId: 'R001' }), true);
  assert.equal(evidencePointerPresent({ artifactId: 'art_1' }), true);
  assert.equal(evidencePointerPresent({ gitRevision: 'a'.repeat(40) }), true);

  const ref = normalizeEvidencePointer({ evidencePath: ' projects/nous/x ', caseId: ' R001 ' });
  assert.deepEqual(ref, { path: 'projects/nous/x', caseId: 'R001' });
});

test('normalizeEvidencePointer accepts validated full git revision and rejects invalid forms', () => {
  const full = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2';
  assert.deepEqual(normalizeEvidencePointer({ gitRevision: full }), { gitRevision: full });
  // Invalid forms fail closed: no partial/invalid revision is persisted.
  assert.equal(normalizeEvidencePointer({ gitRevision: 'a1b2c3d4e5f6' }), null);
  assert.equal(normalizeEvidencePointer({ gitRevision: 'a1b2c3d4e5f6g' }), null);
  assert.equal(normalizeEvidencePointer({ gitRevision: `;rm -rf /` }), null);
  assert.equal(normalizeEvidencePointer({ gitRevision: '' }), null);
});

test('checkpointPointerResolves rejects missing', () => {
  assert.equal(checkpointPointerResolves({ exists: false, freshness: 'missing' }), false);
  assert.equal(checkpointPointerResolves({ exists: true, freshness: 'missing' }), false);
  assert.equal(checkpointPointerResolves({ exists: true, freshness: 'fresh' }), true);
  assert.equal(checkpointPointerResolves({ exists: true, freshness: 'stale_risk' }), true);
  assert.equal(checkpointPointerResolves({ exists: true, freshness: 'historical_only' }), true);
});

test('checkpointPointerResolves rejects fail-closed artifact inspection', () => {
  assert.equal(
    checkpointPointerResolves({ exists: false, freshness: 'stale_risk' }),
    false,
  );
  assert.equal(
    checkpointPointerResolves({ exists: false, freshness: 'historical_only' }),
    false,
  );
});

test('isMemoryForgetEnabled defaults off', () => {
  assert.equal(isMemoryForgetEnabled({}), false);
  assert.equal(isMemoryForgetEnabled({ NOUS_MEMORY_FORGET_ENABLED: 'true' }), true);
  assert.equal(isMemoryForgetEnabled({ NOUS_MEMORY_FORGET: '1' }), true);
  assert.equal(isMemoryForgetEnabled({}, false), false);
  assert.equal(isMemoryForgetEnabled({}, true), true);
});

test('classifyMemoryRecordClass heuristic + explicit', () => {
  assert.equal(classifyMemoryRecordClass('DEC-042 approved').recordClass, 'decision');
  assert.equal(classifyMemoryRecordClass('DEC-043 closed').recordClass, 'decision');
  assert.equal(classifyMemoryRecordClass('keputusan PM: lanjut audit').recordClass, 'decision');
  assert.equal(classifyMemoryRecordClass('we decide to freeze context').recordClass, 'decision');
  assert.equal(classifyMemoryRecordClass('status update: lanjut phase 2').recordClass, 'briefing');
  assert.equal(classifyMemoryRecordClass('brief handoff for next session').recordClass, 'briefing');
  assert.equal(classifyMemoryRecordClass('session note about files').recordClass, 'continuity');
  assert.equal(classifyMemoryRecordClass('').recordClass, 'unknown');
  assert.equal(classifyMemoryRecordClass('anything', 'decision').recordClass, 'decision');
  assert.equal(classifyMemoryRecordClass('DEC-1', 'briefing').recordClassSource, 'explicit');
});

test('extractDecisionAuthorityIds fails closed on malformed input and extracts unique ids', () => {
  assert.deepEqual(extractDecisionAuthorityIds(null), []);
  assert.deepEqual(extractDecisionAuthorityIds({}), []);
  assert.deepEqual(extractDecisionAuthorityIds('DEC-001 and DEC-002'), ['DEC-001', 'DEC-002']);
  assert.deepEqual(extractDecisionAuthorityIds('DEC-001 DEC-002 DEC-001'), ['DEC-001', 'DEC-002']);
  assert.deepEqual(extractDecisionAuthorityIds('C-001, C-002'), ['C-001', 'C-002']);
  assert.deepEqual(extractDecisionAuthorityIds('DEC-12345'), []);
  assert.deepEqual(extractDecisionAuthorityIds('DEC-001;DEC-002'), ['DEC-001', 'DEC-002']);
});

test('decisionContentFingerprint stable + summary/evidence helpers', () => {
  const a = decisionContentFingerprint('DEC-1  Hello');
  const b = decisionContentFingerprint('dec-1 hello');
  assert.equal(a, b);
  assert.notEqual(a, decisionContentFingerprint('DEC-2 Hello'));

  const long = 'x'.repeat(300);
  const sum = summarizeMemoryContent(long, 'Title');
  assert.ok(sum.length <= MEMORY_SUMMARY_MAX_CHARS);
  assert.match(sum, /^Title:/);
  assert.match(sum, /…$/);

  assert.equal(formatEvidenceRefSummary(null), null);
  assert.equal(
    formatEvidenceRefSummary({ path: 'projects/h/e.json', caseId: 'R1' }),
    'path=projects/h/e.json; caseId=R1',
  );
});

test('toMemoryHitView shape — mayTreatAsPassProof always false', () => {
  const rec: MemoryRecordView = {
    id: 'mem_x',
    projectSlug: 'nous',
    projectId: 'p',
    kind: 'checkpoint',
    content: 'DEC-100 ship memory classification',
    evidenceRef: { path: 'projects/nous/runtime/evidence/x.json', caseId: 'R042' },
    verificationLevel: 'informational',
    trustTier: 'checkpoint_pointer',
    sessionId: 's1',
    metadata: {
      recordClass: 'decision',
      title: 'Ship class',
      isNewDecision: true,
      contentFingerprint: decisionContentFingerprint('DEC-100 ship memory classification'),
    },
    forgottenAt: null,
    createdAt: '2026-08-06T12:00:00.000Z',
    updatedAt: '2026-08-06T12:00:00.000Z',
  };
  const hit = toMemoryHitView(rec, { score: 1 });
  assert.equal(hit.kind, 'checkpoint');
  assert.equal(hit.recordClass, 'decision');
  assert.equal(hit.isNewDecision, true);
  assert.equal(hit.mayTreatAsPassProof, false);
  assert.equal(hit.evidenceRefSummary, 'path=projects/nous/runtime/evidence/x.json; caseId=R042');
  assert.ok(hit.summary.length <= MEMORY_SUMMARY_MAX_CHARS);
  assert.match(hit.summary, /Ship class/);
  assert.equal(hit.createdAt, '2026-08-06T12:00:00.000Z');
});

test('memoryRetain soft-fails without pool', async () => {
  const result = await memoryRetain(
    { content: 'hello' },
    {
      nousRoot: process.cwd(),
      defaultProjectSlug: 'nous',
      getPool: async () => null,
    },
  );
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.contract, MEMORY_RETAIN_CONTRACT);
  assert.match(result.error, /db: skipped/);
  assert.equal(result.db.status, 'skipped');
});

test('memoryRetain stores turn + classification metadata', async () => {
  const store = { records: [] as any[], outbox: [] as any[] };
  const result = await memoryRetain(
    { content: 'session note', sessionId: 's1', title: 'Handoff' },
    baseDeps(store),
  );
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.contract, MEMORY_RETAIN_CONTRACT);
  assert.equal(result.record.kind, 'turn');
  assert.equal(result.record.trustTier, 'continuity');
  assert.equal(result.record.verificationLevel, 'informational');
  assert.equal(result.record.evidenceRef, null);
  assert.equal(result.mayTreatAsPassProof, false);
  assert.equal(result.classification.recordClass, 'continuity');
  assert.equal(result.classification.title, 'Handoff');
  assert.equal(result.classification.isNewDecision, false);
  assert.equal(result.record.metadata.recordClass, 'continuity');
  assert.ok(result.notes.some((n) => n.includes('continuity')));
  assert.equal(store.records.length, 1);
  assert.equal(store.outbox.length, 1);
  assert.equal(store.outbox[0].status, 'sent');
});

test('memoryRetain commits record and outbox in one transaction', async () => {
  const statements: string[] = [];
  const store = { records: [] as any[], outbox: [] as any[] };
  const pool = mockPool(store);
  const originalConnect = pool.connect;
  const deps = baseDeps(store, {
    getPool: async () => ({
      connect: async () => {
        const client = await originalConnect();
        return {
          ...client,
          query: async (sql: string, params?: unknown[]) => {
            statements.push(sql.trim());
            return client.query(sql, params);
          },
        };
      },
    }) as any,
  });

  const result = await memoryRetain({ content: 'transactional note' }, deps);

  assert.equal(result.ok, true);
  assert.equal(statements[0], 'BEGIN');
  assert.equal(statements.at(-1), 'COMMIT');
  assert.equal(statements.includes('ROLLBACK'), false);
});

test('memoryCheckpoint rolls back when outbox persistence fails', async () => {
  const statements: string[] = [];
  const store = { records: [] as any[], outbox: [] as any[] };
  const pool = mockPool(store);
  const originalConnect = pool.connect;
  const deps = baseDeps(store, {
    getPool: async () => ({
      connect: async () => {
        const client = await originalConnect();
        return {
          ...client,
          query: async (sql: string, params?: unknown[]) => {
            statements.push(sql.trim());
            if (sql.includes('INSERT INTO memory_outbox')) throw new Error('outbox unavailable');
            return client.query(sql, params);
          },
        };
      },
    }) as any,
  });

  const result = await memoryCheckpoint(
    { content: 'bounded checkpoint', path: 'projects/nous/runtime/evidence/x.json' },
    deps,
  );

  assert.equal(result.ok, false);
  assert.equal(statements[0], 'BEGIN');
  assert.equal(statements.at(-1), 'ROLLBACK');
  assert.equal(statements.includes('COMMIT'), false);
});

test('memoryRetain decision class + isNewDecision de-dupe', async () => {
  const store = { records: [] as any[], outbox: [] as any[] };
  const deps = baseDeps(store);
  const first = await memoryRetain(
    { content: 'DEC-200 freeze file_review workers', recordClass: 'decision', title: 'Freeze' },
    deps,
  );
  assert.equal(first.ok, true);
  if (!first.ok) return;
  assert.equal(first.classification.recordClass, 'decision');
  assert.equal(first.classification.isNewDecision, true);

  const dup = await memoryRetain(
    { content: 'DEC-200 freeze file_review workers', recordClass: 'decision' },
    deps,
  );
  assert.equal(dup.ok, true);
  if (!dup.ok) return;
  assert.equal(dup.classification.recordClass, 'decision');
  assert.equal(dup.classification.isNewDecision, false);
});

test('memoryRetain rejects explicit decision-class content without a supported authority ID', async () => {
  const store = { records: [] as any[], outbox: [] as any[] };
  const result = await memoryRetain(
    { content: 'we decided to freeze file_review workers', recordClass: 'decision' },
    baseDeps(store),
  );
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.reason, 'decision_authority_id_required');
  assert.match(result.error, /authority ID required/i);
  assert.equal(store.records.length, 0);
  assert.equal(store.outbox.length, 0);
});

test('memoryRetain rejects heuristically classified decision content without an authority ID', async () => {
  const store = { records: [] as any[], outbox: [] as any[] };
  const result = await memoryRetain({ content: 'keputusan PM: lanjut audit' }, baseDeps(store));
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.reason, 'decision_authority_id_required');
  assert.equal(store.records.length, 0);
});

test('DEC-1000 aligns classification with extraction: not decision, retained as continuity', async () => {
  assert.equal(classifyMemoryRecordClass('DEC-1000 approved').recordClass, 'continuity');
  assert.deepEqual(extractDecisionAuthorityIds('DEC-1000'), []);
  const store = { records: [] as any[], outbox: [] as any[] };
  const result = await memoryRetain({ content: 'DEC-1000 approved' }, baseDeps(store));
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.classification.recordClass, 'continuity');
  assert.equal(store.records.length, 1);
});

test('memoryCheckpoint rejects missing evidence pointer', async () => {
  const store = { records: [] as any[], outbox: [] as any[] };
  const result = await memoryCheckpoint({ content: 'ckpt' }, baseDeps(store));
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.contract, MEMORY_CHECKPOINT_CONTRACT);
  assert.match(result.error, /evidence pointer required/i);
  assert.equal(store.records.length, 0);
});

test('memoryCheckpoint accepts a validated full git revision via injected resolver', async () => {
  const store = { records: [] as any[], outbox: [] as any[] };
  const full = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2';
  const result = await memoryCheckpoint(
    { content: 'git verified snapshot', gitRevision: full },
    baseDeps(store, {
      resolveGitRevision: async (revision) => {
        assert.equal(revision, full);
        return { ok: true, revision: full };
      },
      inspectEvidence: async () => {
        throw new Error('must_not_inspect_evidence_for_git');
      },
    }),
  );
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.record.evidenceRef?.gitRevision, full);
  assert.equal(result.record.trustTier, 'checkpoint_pointer');
  assert.equal(result.record.metadata.claimsLivePass, false);
});

test('memoryCheckpoint fails closed when git revision resolver rejects', async () => {
  const store = { records: [] as any[], outbox: [] as any[] };
  const full = 'b'.repeat(40);
  const result = await memoryCheckpoint(
    { content: 'git verified snapshot', gitRevision: full },
    baseDeps(store, {
      resolveGitRevision: async () => ({ ok: false, error: 'git_revision_not_found' }),
    }),
  );
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.match(result.error, /does not resolve/i);
  assert.equal(store.records.length, 0);
});

test('memoryCheckpoint rejects a short git revision before invoking resolver', async () => {
  const store = { records: [] as any[], outbox: [] as any[] };
  const result = await memoryCheckpoint(
    { content: 'git verified snapshot', gitRevision: 'a1b2c3d4e5f6' },
    baseDeps(store, {
      resolveGitRevision: async () => {
        throw new Error('must_not_resolve_invalid_revision');
      },
    }),
  );
  assert.equal(result.ok, false);
  if (result.ok) return;
  // Invalid revision is normalized to null before the resolver is invoked.
  assert.match(result.error, /evidence pointer required/i);
  assert.equal(store.records.length, 0);
});

test('memoryCheckpoint rejects unresolved evidence pointer', async () => {
  const store = { records: [] as any[], outbox: [] as any[] };
  const result = await memoryCheckpoint(
    { content: 'ckpt', caseId: 'R999' },
    baseDeps(store, {
      inspectEvidence: async () =>
        ({
          ok: true,
          exists: false,
          freshness: 'missing',
          maySupportClaim: false,
          mustRevalidate: true,
          path: null,
          caseId: 'R999',
          artifactId: null,
          notes: ['missing'],
        }) as any,
    }),
  );
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.match(result.error, /does not resolve/i);
  assert.equal(store.records.length, 0);
});

test('memoryCheckpoint rejects valid path plus forged artifactId', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-ckpt-mixed-'));
  mkdirSync(join(root, 'projects', 'nous', 'runtime', 'evidence'), { recursive: true });
  writeFileSync(join(root, 'projects', 'nous', 'runtime', 'evidence', 'x.json'), '{"ok":true}', 'utf8');
  const store = { records: [] as any[], outbox: [] as any[] };
  try {
    const result = await memoryCheckpoint(
      {
        content: 'ckpt',
        path: 'projects/nous/runtime/evidence/x.json',
        artifactId: 'art-forged',
        projectSlug: 'nous',
      },
      baseDeps(store, {
        nousRoot: root,
        inspectEvidence,
        lookupArtifact: async () => null,
        artifactRegistry: { getCase: () => null },
      }),
    );
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(result.error, /does not resolve/i);
    assert.equal(store.records.length, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('memoryCheckpoint rejects promoted case plus unrelated verified artifactId', async () => {
  const store = { records: [] as any[], outbox: [] as any[] };
  const result = await memoryCheckpoint(
    { content: 'ckpt', caseId: 'R001', artifactId: 'art-1', projectSlug: 'nous' },
    baseDeps(store, {
      inspectEvidence: async () =>
        ({
          ok: true,
          exists: false,
          freshness: 'missing',
          maySupportClaim: false,
          mustRevalidate: true,
          path: null,
          caseId: 'R001',
          artifactId: 'art-1',
          notes: ['caseId and artifactId cannot be combined'],
        }) as any,
    }),
  );
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.match(result.error, /does not resolve/i);
  assert.equal(store.records.length, 0);
});

test('memoryCheckpoint rejects artifactId when inspect exists is false', async () => {
  const store = { records: [] as any[], outbox: [] as any[] };
  const result = await memoryCheckpoint(
    { content: 'ckpt', artifactId: 'art-1', projectSlug: 'nous' },
    baseDeps(store, {
      inspectEvidence: async () =>
        ({
          ok: true,
          exists: false,
          freshness: 'missing',
          maySupportClaim: false,
          mustRevalidate: true,
          path: 'nous://project/nous/runtime/evidence%2Ffinal-report.md',
          caseId: null,
          artifactId: 'art-1',
          notes: ['bytes missing'],
        }) as any,
    }),
  );
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.match(result.error, /does not resolve/i);
  assert.equal(store.records.length, 0);
});

test('memoryCheckpoint accepts resolvable pointer (no live PASS claim)', async () => {
  const store = { records: [] as any[], outbox: [] as any[] };
  const result = await memoryCheckpoint(
    {
      content: 'brief status: lanjut after review',
      path: 'projects/nous/runtime/evidence/x.json',
      title: 'Post-review',
    },
    baseDeps(store),
  );
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.contract, MEMORY_CHECKPOINT_CONTRACT);
  assert.equal(result.record.kind, 'checkpoint');
  assert.equal(result.record.trustTier, 'checkpoint_pointer');
  assert.equal(result.record.evidenceRef?.path, 'projects/nous/runtime/evidence/x.json');
  assert.equal(result.evidenceInspect.mustRevalidate, true);
  assert.equal(result.mayTreatAsPassProof, false);
  assert.equal(result.classification.recordClass, 'briefing');
  assert.equal(result.classification.title, 'Post-review');
  assert.ok(result.notes.some((n) => /not claim live PASS/i.test(n)));
  assert.equal(result.record.metadata.claimsLivePass, false);
});

test('memoryCheckpoint reuses a stable idempotency key without duplicate rows', async () => {
  const store = { records: [] as any[], outbox: [] as any[] };
  const deps = baseDeps(store);
  const request = {
    content: 'nous-lifecycle@v1 achieved; live revalidation required.',
    path: 'projects/nous/runtime/evidence/x.json',
    idempotencyKey: `achievement-checkpoint:${'a'.repeat(64)}`,
  };
  const first = await memoryCheckpoint(request, deps);
  const replay = await memoryCheckpoint(request, deps);
  assert.equal(first.ok, true);
  assert.equal(replay.ok, true);
  if (!first.ok || !replay.ok) return;
  assert.equal(first.record.id, replay.record.id);
  assert.equal(first.deduped, false);
  assert.equal(replay.deduped, true);
  assert.equal(store.records.length, 1);
  assert.equal(store.outbox.length, 1);
});

test('memoryCheckpoint rejects malformed idempotency keys', async () => {
  const store = { records: [] as any[], outbox: [] as any[] };
  const result = await memoryCheckpoint({
    content: 'checkpoint',
    path: 'projects/nous/runtime/evidence/x.json',
    idempotencyKey: 'contains spaces',
  }, baseDeps(store));
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.reason, 'invalid_idempotency_key');
  assert.equal(store.records.length, 0);
});

test('memoryCheckpoint rejects changed content behind a reused idempotency key', async () => {
  const store = { records: [] as any[], outbox: [] as any[] };
  const deps = baseDeps(store);
  const idempotencyKey = `achievement-checkpoint:${'b'.repeat(64)}`;
  const first = await memoryCheckpoint({
    content: 'verified snapshot one',
    path: 'projects/nous/runtime/evidence/x.json',
    idempotencyKey,
    metadata: { dependencies: ['digest-one'] },
  }, deps);
  assert.equal(first.ok, true);

  const changed = await memoryCheckpoint({
    content: 'verified snapshot two',
    path: 'projects/nous/runtime/evidence/x.json',
    idempotencyKey,
    metadata: { dependencies: ['digest-two'] },
  }, deps);
  assert.equal(changed.ok, false);
  if (changed.ok) return;
  assert.equal(changed.reason, 'idempotency_conflict');
  assert.equal(store.records.length, 1);
  assert.equal(store.outbox.length, 1);
});
