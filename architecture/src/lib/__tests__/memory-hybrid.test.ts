import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  MEMORY_CHECKPOINT_CONTRACT,
  MEMORY_CONTINUITY_NOTES,
  MEMORY_FORGET_APPLY_CONTRACT,
  MEMORY_FORGET_PLAN_CONTRACT,
  MEMORY_RECALL_CONTRACT,
  MEMORY_RETAIN_CONTRACT,
  MEMORY_STATUS_CONTRACT,
  MEMORY_SUMMARY_MAX_CHARS,
  checkpointPointerResolves,
  classifyMemoryRecordClass,
  decisionContentFingerprint,
  evidencePointerPresent,
  formatEvidenceRefSummary,
  isMemoryForgetEnabled,
  memoryCheckpoint,
  memoryForgetApply,
  memoryForgetPlan,
  memoryRecall,
  memoryRetain,
  memoryStatus,
  normalizeEvidencePointer,
  summarizeMemoryContent,
  toMemoryHitView,
  type MemoryHybridDeps,
  type MemoryRecordView,
} from '../persistence/memory-hybrid.js';

/** Resolve from this file so tests pass whether cwd is repo root or architecture/. */
const MIGRATION = fileURLToPath(
  new URL('../../../db/migrations/2026-08-06_memory_hybrid.sql', import.meta.url),
);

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

test('normalizeEvidencePointer + presence helpers', () => {
  assert.equal(evidencePointerPresent(null), false);
  assert.equal(evidencePointerPresent({}), false);
  assert.equal(evidencePointerPresent({ path: 'projects/x/a.json' }), true);
  assert.equal(evidencePointerPresent({ caseId: 'R001' }), true);
  assert.equal(evidencePointerPresent({ artifactId: 'art_1' }), true);
  assert.equal(evidencePointerPresent({ gitRevision: 'a'.repeat(40) }), true);

  const ref = normalizeEvidencePointer({ evidencePath: ' projects/hermes/x ', caseId: ' R001 ' });
  assert.deepEqual(ref, { path: 'projects/hermes/x', caseId: 'R001' });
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

test('isMemoryForgetEnabled defaults off', () => {
  assert.equal(isMemoryForgetEnabled({}), false);
  assert.equal(isMemoryForgetEnabled({ HERMES_MEMORY_FORGET_ENABLED: 'true' }), true);
  assert.equal(isMemoryForgetEnabled({ HERMES_MEMORY_FORGET: '1' }), true);
  assert.equal(isMemoryForgetEnabled({}, false), false);
  assert.equal(isMemoryForgetEnabled({}, true), true);
});

test('classifyMemoryRecordClass heuristic + explicit', () => {
  assert.equal(classifyMemoryRecordClass('DEC-042 approved').recordClass, 'decision');
  assert.equal(classifyMemoryRecordClass('C-013 closed').recordClass, 'decision');
  assert.equal(classifyMemoryRecordClass('keputusan PM: lanjut audit').recordClass, 'decision');
  assert.equal(classifyMemoryRecordClass('we decide to freeze context').recordClass, 'decision');
  assert.equal(classifyMemoryRecordClass('status update: lanjut phase 2').recordClass, 'briefing');
  assert.equal(classifyMemoryRecordClass('brief handoff for next session').recordClass, 'briefing');
  assert.equal(classifyMemoryRecordClass('session note about files').recordClass, 'continuity');
  assert.equal(classifyMemoryRecordClass('').recordClass, 'unknown');
  assert.equal(classifyMemoryRecordClass('anything', 'decision').recordClass, 'decision');
  assert.equal(classifyMemoryRecordClass('DEC-1', 'briefing').recordClassSource, 'explicit');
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
    projectSlug: 'hermes',
    projectId: 'p',
    kind: 'checkpoint',
    content: 'DEC-100 ship memory classification',
    evidenceRef: { path: 'projects/hermes/runtime/evidence/x.json', caseId: 'R042' },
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
  assert.equal(hit.evidenceRefSummary, 'path=projects/hermes/runtime/evidence/x.json; caseId=R042');
  assert.ok(hit.summary.length <= MEMORY_SUMMARY_MAX_CHARS);
  assert.match(hit.summary, /Ship class/);
  assert.equal(hit.createdAt, '2026-08-06T12:00:00.000Z');
});

function mockPool(store: {
  records: any[];
  outbox: any[];
}) {
  return {
    connect: async () => ({
      query: async (sql: string, params: unknown[] = []) => {
        const s = sql.replace(/\s+/g, ' ').trim();

        if (s.startsWith('SELECT id FROM projects')) {
          return { rows: [{ id: 'proj-uuid-1' }] };
        }
        if (s.startsWith('INSERT INTO projects')) {
          return { rows: [{ id: 'proj-uuid-1' }] };
        }
        if (s.startsWith('INSERT INTO memory_records')) {
          const existing = params[1]
            ? store.records.find((row) => row.idempotency_key === params[1])
            : null;
          if (existing) return { rows: [], rowCount: 0 };
          const row = {
            id: params[0],
            idempotency_key: params[1],
            project_id: params[2],
            project_slug: params[3],
            kind: params[4],
            content: params[5],
            evidence_ref: params[6] ? JSON.parse(String(params[6])) : null,
            verification_level: params[7],
            trust_tier: params[8],
            session_id: params[9],
            metadata: params[10] ? JSON.parse(String(params[10])) : {},
            forgotten_at: null,
            created_at: params[11],
            updated_at: params[11],
          };
          store.records.push(row);
          return { rows: [{ id: params[0] }], rowCount: 1 };
        }
        if (s.startsWith('SELECT id FROM memory_records WHERE idempotency_key')) {
          const row = store.records.find((record) => record.idempotency_key === params[0]);
          return { rows: row ? [{ id: row.id }] : [] };
        }
        if (s.startsWith('INSERT INTO memory_outbox')) {
          store.outbox.push({
            id: params[0],
            record_id: params[1],
            target: 'postgres',
            status: 'sent',
            attempts: 1,
            created_at: params[2],
            sent_at: params[2],
          });
          return { rows: [], rowCount: 1 };
        }
        if (s.startsWith('SELECT * FROM memory_records WHERE id')) {
          const row = store.records.find((r) => r.id === params[0]);
          return { rows: row ? [row] : [] };
        }
        // prior decision fingerprint count
        if (s.includes('COUNT(*)::int AS n') && s.includes("metadata->>'recordClass' = 'decision'")) {
          const fp = String(params[1] || '');
          const n = store.records.filter(
            (r) =>
              r.project_slug === params[0] &&
              !r.forgotten_at &&
              r.metadata?.recordClass === 'decision' &&
              r.metadata?.contentFingerprint === fp,
          ).length;
          return { rows: [{ n }] };
        }
        // loadPriorDecisionFingerprints
        if (s.includes('SELECT id, content, metadata FROM memory_records')) {
          const rows = store.records.filter((r) => r.project_slug === params[0] && !r.forgotten_at);
          return {
            rows: rows.map((r) => ({ id: r.id, content: r.content, metadata: r.metadata })),
          };
        }
        if (s.includes('FROM memory_records') && s.includes('ORDER BY created_at DESC')) {
          let rows = store.records.filter((r) => r.project_slug === params[0] && !r.forgotten_at);
          // optional ILIKE filter when query param present as %...%
          if (typeof params[1] === 'string' && params[1].startsWith('%')) {
            const q = String(params[1]).slice(1, -1).toLowerCase();
            rows = rows.filter((r) => String(r.content).toLowerCase().includes(q));
          }
          rows = [...rows].sort(
            (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime(),
          );
          const lim = typeof params[params.length - 1] === 'number' ? (params[params.length - 1] as number) : rows.length;
          return { rows: rows.slice(0, lim) };
        }
        if (s.includes('COUNT(*) FILTER') && s.includes('FROM memory_records')) {
          const active = store.records.filter((r) => r.project_slug === params[0] && !r.forgotten_at);
          return {
            rows: [
              {
                turns: active.filter((r) => r.kind === 'turn').length,
                checkpoints: active.filter((r) => r.kind === 'checkpoint').length,
                forgotten: store.records.filter((r) => r.project_slug === params[0] && r.forgotten_at).length,
                total_active: active.length,
              },
            ],
          };
        }
        if (s.includes('FROM memory_outbox')) {
          return {
            rows: [
              {
                queued: store.outbox.filter((o) => o.status === 'queued').length,
                sent: store.outbox.filter((o) => o.status === 'sent').length,
                failed: store.outbox.filter((o) => o.status === 'failed').length,
                oldest_queued: null,
              },
            ],
          };
        }
        if (s.includes('UPDATE memory_records') && s.includes('forgotten_at')) {
          const ids = params[1] as string[];
          for (const id of ids) {
            const row = store.records.find((r) => r.id === id);
            if (row) row.forgotten_at = params[0];
          }
          return { rows: [], rowCount: ids.length };
        }
        if (s.includes('SELECT id, kind, created_at FROM memory_records')) {
          let rows = store.records.filter((r) => r.project_slug === params[0] && !r.forgotten_at);
          if (Array.isArray(params[1])) {
            const ids = params[1] as string[];
            rows = rows.filter((r) => ids.includes(r.id));
          }
          return {
            rows: rows.map((r) => ({ id: r.id, kind: r.kind, created_at: r.created_at })),
          };
        }
        return { rows: [] };
      },
      release: () => {},
    }),
  };
}

function baseDeps(store: { records: any[]; outbox: any[] }, extras: Partial<MemoryHybridDeps> = {}): MemoryHybridDeps {
  return {
    hermesRoot: process.cwd(),
    defaultProjectSlug: 'hermes',
    getPool: async () => mockPool(store) as any,
    resolveProjectId: async () => 'proj-uuid-1',
    inspectEvidence: async () =>
      ({
        ok: true,
        contract: 'evidence_inspect/v1',
        sourceType: 'evidence',
        freshness: 'fresh',
        claimClass: 'historical',
        maySupportClaim: true,
        mustRevalidate: true,
        recommendedCheckOrder: ['repo_status'],
        exists: true,
        promotedAt: null,
        path: 'projects/hermes/runtime/evidence/x.json',
        caseId: null,
        artifactId: null,
        trustLabel: null,
        notes: [],
        dualPromoteHint: '',
      }) as any,
    forgetEnabled: false,
    now: () => new Date('2026-08-06T12:00:00.000Z'),
    ...extras,
  };
}

test('memoryRetain soft-fails without pool', async () => {
  const result = await memoryRetain(
    { content: 'hello' },
    {
      hermesRoot: process.cwd(),
      defaultProjectSlug: 'hermes',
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

test('memoryCheckpoint accepts resolvable pointer (no live PASS claim)', async () => {
  const store = { records: [] as any[], outbox: [] as any[] };
  const result = await memoryCheckpoint(
    {
      content: 'brief status: lanjut after review',
      path: 'projects/hermes/runtime/evidence/x.json',
      title: 'Post-review',
    },
    baseDeps(store),
  );
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.contract, MEMORY_CHECKPOINT_CONTRACT);
  assert.equal(result.record.kind, 'checkpoint');
  assert.equal(result.record.trustTier, 'checkpoint_pointer');
  assert.equal(result.record.evidenceRef?.path, 'projects/hermes/runtime/evidence/x.json');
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
    path: 'projects/hermes/runtime/evidence/x.json',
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
    path: 'projects/hermes/runtime/evidence/x.json',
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
    path: 'projects/hermes/runtime/evidence/x.json',
    idempotencyKey,
    metadata: { dependencies: ['digest-one'] },
  }, deps);
  assert.equal(first.ok, true);

  const changed = await memoryCheckpoint({
    content: 'verified snapshot two',
    path: 'projects/hermes/runtime/evidence/x.json',
    idempotencyKey,
    metadata: { dependencies: ['digest-two'] },
  }, deps);
  assert.equal(changed.ok, false);
  if (changed.ok) return;
  assert.equal(changed.reason, 'idempotency_conflict');
  assert.equal(store.records.length, 1);
  assert.equal(store.outbox.length, 1);
});

test('memoryRecall returns PM-readable hit shape with mayTreatAsPassProof=false', async () => {
  const store = {
    records: [
      {
        id: 'mem_1',
        project_id: 'proj-uuid-1',
        project_slug: 'hermes',
        kind: 'turn',
        content: 'hello world continuity',
        evidence_ref: null,
        verification_level: 'informational',
        trust_tier: 'continuity',
        session_id: null,
        metadata: { recordClass: 'continuity', isNewDecision: false },
        forgotten_at: null,
        created_at: '2026-08-06T11:00:00.000Z',
        updated_at: '2026-08-06T11:00:00.000Z',
      },
      {
        id: 'mem_2',
        project_id: 'proj-uuid-1',
        project_slug: 'hermes',
        kind: 'checkpoint',
        content: 'DEC-300 classify memory hits',
        evidence_ref: { path: 'projects/hermes/runtime/evidence/x.json', caseId: 'R300' },
        verification_level: 'informational',
        trust_tier: 'checkpoint_pointer',
        session_id: null,
        metadata: {
          recordClass: 'decision',
          title: 'Classify',
          isNewDecision: true,
          contentFingerprint: decisionContentFingerprint('DEC-300 classify memory hits'),
        },
        forgotten_at: null,
        created_at: '2026-08-06T11:30:00.000Z',
        updated_at: '2026-08-06T11:30:00.000Z',
      },
    ],
    outbox: [],
  };
  const result = await memoryRecall({ query: 'hello' }, baseDeps(store));
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.contract, MEMORY_RECALL_CONTRACT);
  assert.equal(result.mayTreatAsPassProof, false);
  assert.equal(result.hitCount, 1);
  assert.match(result.hits[0].contentPreview, /hello/);
  assert.equal(result.hits[0].kind, 'turn');
  assert.equal(result.hits[0].recordClass, 'continuity');
  assert.equal(result.hits[0].isNewDecision, false);
  assert.equal(result.hits[0].mayTreatAsPassProof, false);
  assert.ok(result.hits[0].summary.length <= MEMORY_SUMMARY_MAX_CHARS);
  assert.ok(result.notes.includes(MEMORY_CONTINUITY_NOTES));

  const all = await memoryRecall({ limit: 10 }, baseDeps(store));
  assert.equal(all.ok, true);
  if (!all.ok) return;
  const decision = all.hits.find((h) => h.id === 'mem_2');
  assert.ok(decision);
  assert.equal(decision!.recordClass, 'decision');
  assert.equal(decision!.isNewDecision, true);
  assert.equal(decision!.evidenceRefSummary, 'path=projects/hermes/runtime/evidence/x.json; caseId=R300');
  assert.equal(decision!.mayTreatAsPassProof, false);
});

test('memoryStatus returns counts + lastDecisions + lastBriefings', async () => {
  const store = {
    records: [
      {
        id: 'mem_t',
        project_id: 'p',
        project_slug: 'hermes',
        kind: 'turn',
        content: 't',
        evidence_ref: null,
        verification_level: 'informational',
        trust_tier: 'continuity',
        session_id: null,
        metadata: { recordClass: 'continuity', isNewDecision: false },
        forgotten_at: null,
        created_at: '2026-08-06T11:00:00.000Z',
        updated_at: '2026-08-06T11:00:00.000Z',
      },
      {
        id: 'mem_c',
        project_id: 'p',
        project_slug: 'hermes',
        kind: 'checkpoint',
        content: 'DEC-400 last decision',
        evidence_ref: { path: 'x' },
        verification_level: 'informational',
        trust_tier: 'checkpoint_pointer',
        session_id: null,
        metadata: {
          recordClass: 'decision',
          isNewDecision: true,
          title: 'D400',
          contentFingerprint: decisionContentFingerprint('DEC-400 last decision'),
        },
        forgotten_at: null,
        created_at: '2026-08-06T11:10:00.000Z',
        updated_at: '2026-08-06T11:10:00.000Z',
      },
      {
        id: 'mem_b',
        project_id: 'p',
        project_slug: 'hermes',
        kind: 'checkpoint',
        content: 'brief status: lanjut',
        evidence_ref: { path: 'y' },
        verification_level: 'informational',
        trust_tier: 'checkpoint_pointer',
        session_id: null,
        metadata: { recordClass: 'briefing', isNewDecision: false, title: 'Brief' },
        forgotten_at: null,
        created_at: '2026-08-06T11:20:00.000Z',
        updated_at: '2026-08-06T11:20:00.000Z',
      },
    ],
    outbox: [{ id: 'o1', record_id: 'mem_t', status: 'sent' }],
  };
  const result = await memoryStatus({}, baseDeps(store));
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.contract, MEMORY_STATUS_CONTRACT);
  assert.equal(result.counts.turns, 1);
  assert.equal(result.counts.checkpoints, 2);
  assert.equal(result.outbox.sent, 1);
  assert.equal(result.forgetEnabled, false);
  assert.equal(result.mayTreatAsPassProof, false);
  assert.equal(result.lastDecisions.length, 1);
  assert.equal(result.lastDecisions[0].recordClass, 'decision');
  assert.equal(result.lastDecisions[0].mayTreatAsPassProof, false);
  assert.equal(result.lastBriefings.length, 1);
  assert.equal(result.lastBriefings[0].recordClass, 'briefing');
});

test('memoryForgetPlan/Apply safely reject when disabled', async () => {
  const store = { records: [] as any[], outbox: [] as any[] };
  const plan = await memoryForgetPlan({ recordIds: ['mem_1'] }, baseDeps(store, { forgetEnabled: false }));
  assert.equal(plan.ok, false);
  if (plan.ok) return;
  assert.equal(plan.contract, MEMORY_FORGET_PLAN_CONTRACT);
  assert.match(plan.error, /disabled/i);

  const apply = await memoryForgetApply({ recordIds: ['mem_1'] }, baseDeps(store, { forgetEnabled: false }));
  assert.equal(apply.ok, false);
  if (apply.ok) return;
  assert.equal(apply.contract, MEMORY_FORGET_APPLY_CONTRACT);
});

test('memoryForgetApply soft-deletes when enabled', async () => {
  const store = {
    records: [
      {
        id: 'mem_del',
        project_id: 'p',
        project_slug: 'hermes',
        kind: 'turn',
        content: 'bye',
        evidence_ref: null,
        verification_level: 'informational',
        trust_tier: 'continuity',
        session_id: null,
        metadata: {},
        forgotten_at: null,
        created_at: '2026-08-06T11:00:00.000Z',
        updated_at: '2026-08-06T11:00:00.000Z',
      },
    ],
    outbox: [],
  };
  const result = await memoryForgetApply(
    { recordIds: ['mem_del'] },
    baseDeps(store, { forgetEnabled: true }),
  );
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.forgottenCount, 1);
  assert.equal(store.records[0].forgotten_at, '2026-08-06T12:00:00.000Z');
});
