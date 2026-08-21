import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspectEvidence } from '../evidence-inspect.js';
import {
  DECISION_ANNOTATION_ACTIVE_RATIONALE_MAX,
  DECISION_ANNOTATION_CHAIN_MAX,
  DECISION_ANNOTATION_CHAIN_RATIONALE_MAX,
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
  extractDecisionAuthorityIds,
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
} from '../memory-hybrid.js';

function authorityRow(decisionId: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    project_id: 'lifecycle-proj-nous',
    decision_id: decisionId,
    event_id: '1',
    idempotency_key: `decision-ratified:lifecycle-proj-nous:${decisionId}`,
    state: 'active',
    supersedes_decision_id: null,
    superseded_by_decision_id: null,
    rationale: `Rationale for ${decisionId}`,
    ...overrides,
  };
}

/** Resolve from this file so tests pass whether cwd is repo root or architecture/. */
const MIGRATION = fileURLToPath(
  new URL('../../../../db/migrations/2026-08-06_memory_hybrid.sql', import.meta.url),
);
const ACHIEVEMENT_MIGRATION = fileURLToPath(
  new URL('../../../../db/migrations/2026-08-16_atomic_achievement.sql', import.meta.url),
);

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

function mockPool(store: {
  records: any[];
  outbox: any[];
  authorities?: any[];
  authorityLookups?: { count: number };
}) {
  return {
    connect: async () => ({
      query: async (sql: string, params: unknown[] = []) => {
        const s = sql.replace(/\s+/g, ' ').trim();

        if (s.includes('FROM decision_authority_store')) {
          if (store.authorityLookups) store.authorityLookups.count += 1;
          return {
            rows: (store.authorities ?? []).filter((a) => a.project_id === params[0]),
          };
        }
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
            (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
              || String(a.id).localeCompare(String(b.id)),
          );
          const numeric = params.filter((p) => typeof p === 'number') as number[];
          const offset = numeric.length >= 2 ? numeric[numeric.length - 1] : 0;
          const lim = numeric.length >= 2 ? numeric[numeric.length - 2] : (numeric.length === 1 ? numeric[0] : rows.length);
          return { rows: rows.slice(offset, offset + lim) };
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
    nousRoot: process.cwd(),
    defaultProjectSlug: 'nous',
    getPool: async () => mockPool(store) as any,
    resolveProjectId: async () => 'proj-uuid-1',
    resolveLifecycleProjectId: (slug) => slug === 'nous' ? 'lifecycle-proj-nous' : null,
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
        path: 'projects/nous/runtime/evidence/x.json',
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

test('memoryRecall returns PM-readable hit shape with mayTreatAsPassProof=false', async () => {
  const store = {
    authorities: [authorityRow('DEC-300', { rationale: 'Classify memory hits' })],
    records: [
      {
        id: 'mem_1',
        project_id: 'proj-uuid-1',
        project_slug: 'nous',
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
        project_slug: 'nous',
        kind: 'checkpoint',
        content: 'DEC-300 classify memory hits',
        evidence_ref: { path: 'projects/nous/runtime/evidence/x.json', caseId: 'R300' },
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
  assert.equal(decision!.evidenceRefSummary, 'path=projects/nous/runtime/evidence/x.json; caseId=R300');
  assert.equal(decision!.mayTreatAsPassProof, false);
});

test('memoryRecall keeps decision hits only when every extracted authority resolves active (multi-ID fail-closed)', async () => {
  const store = {
    authorities: [
      authorityRow('DEC-510'),
      authorityRow('DEC-511'),
    ],
    records: [
      {
        id: 'mem_multi_active',
        project_id: 'p',
        project_slug: 'nous',
        kind: 'turn',
        content: 'DEC-510 and DEC-511 both active',
        evidence_ref: null,
        verification_level: 'informational',
        trust_tier: 'continuity',
        session_id: null,
        metadata: { recordClass: 'decision', isNewDecision: false },
        forgotten_at: null,
        created_at: '2026-08-06T11:00:00.000Z',
        updated_at: '2026-08-06T11:00:00.000Z',
      },
      {
        id: 'mem_multi_mixed',
        project_id: 'p',
        project_slug: 'nous',
        kind: 'turn',
        content: 'DEC-512 is superseded by DEC-513',
        evidence_ref: null,
        verification_level: 'informational',
        trust_tier: 'continuity',
        session_id: null,
        metadata: { recordClass: 'decision', isNewDecision: false },
        forgotten_at: null,
        created_at: '2026-08-06T11:00:00.000Z',
        updated_at: '2026-08-06T11:00:00.000Z',
      },
      {
        id: 'mem_unknown',
        project_id: 'p',
        project_slug: 'nous',
        kind: 'turn',
        content: 'DEC-599 unknown authority',
        evidence_ref: null,
        verification_level: 'informational',
        trust_tier: 'continuity',
        session_id: null,
        metadata: { recordClass: 'decision', isNewDecision: false },
        forgotten_at: null,
        created_at: '2026-08-06T11:00:00.000Z',
        updated_at: '2026-08-06T11:00:00.000Z',
      },
    ],
    outbox: [],
  };
  const result = await memoryRecall({ limit: 10 }, baseDeps(store));
  assert.equal(result.ok, true);
  if (!result.ok) return;
  const keptIds = result.hits.map((h) => h.id);
  assert.ok(keptIds.includes('mem_multi_active'));
  assert.ok(!keptIds.includes('mem_multi_mixed'));
  assert.ok(!keptIds.includes('mem_unknown'));
  assert.ok(result.notes.some((n) => /excluded.*decision/i.test(n)));
});

test('memoryRecall excludes unknown/superseded decision hits and keeps non-decision hits', async () => {
  const store = {
    authorities: [
      authorityRow('DEC-601', { state: 'superseded', superseded_by_decision_id: 'DEC-602' }),
      authorityRow('DEC-602', { supersedes_decision_id: 'DEC-601' }),
    ],
    records: [
      {
        id: 'mem_superseded',
        project_id: 'p',
        project_slug: 'nous',
        kind: 'turn',
        content: 'DEC-601 old decision',
        evidence_ref: null,
        verification_level: 'informational',
        trust_tier: 'continuity',
        session_id: null,
        metadata: { recordClass: 'decision', isNewDecision: false },
        forgotten_at: null,
        created_at: '2026-08-06T11:00:00.000Z',
        updated_at: '2026-08-06T11:00:00.000Z',
      },
      {
        id: 'mem_plain',
        project_id: 'p',
        project_slug: 'nous',
        kind: 'turn',
        content: 'plain continuity note',
        evidence_ref: null,
        verification_level: 'informational',
        trust_tier: 'continuity',
        session_id: null,
        metadata: { recordClass: 'continuity', isNewDecision: false },
        forgotten_at: null,
        created_at: '2026-08-06T11:00:00.000Z',
        updated_at: '2026-08-06T11:00:00.000Z',
      },
    ],
    outbox: [],
  };
  const result = await memoryRecall({ limit: 10 }, baseDeps(store));
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(result.hits.map((h) => h.id), ['mem_plain']);
  assert.ok(result.notes.some((n) => /excluded.*decision/i.test(n)));
});

test('explicit includeSupersededDecisionAuthority annotates superseded decision hits with auditable metadata', async () => {
  const store = {
    authorities: [
      authorityRow('DEC-701', { state: 'superseded', superseded_by_decision_id: 'DEC-702', supersedes_decision_id: 'DEC-700' }),
      authorityRow('DEC-700', { state: 'superseded', superseded_by_decision_id: 'DEC-701' }),
      authorityRow('DEC-702', { supersedes_decision_id: 'DEC-701' }),
    ],
    records: [
      {
        id: 'mem_sup_annotated',
        project_id: 'p',
        project_slug: 'nous',
        kind: 'turn',
        content: 'DEC-701 old decision',
        evidence_ref: null,
        verification_level: 'informational',
        trust_tier: 'continuity',
        session_id: null,
        metadata: { recordClass: 'decision', isNewDecision: false },
        forgotten_at: null,
        created_at: '2026-08-06T11:00:00.000Z',
        updated_at: '2026-08-06T11:00:00.000Z',
      },
    ],
    outbox: [],
  };
  const result = await memoryRecall(
    { limit: 10, includeSupersededDecisionAuthority: true },
    baseDeps(store),
  );
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(result.hits.map((h) => h.id), ['mem_sup_annotated']);
  const annotation = result.hits[0].decisionAuthority;
  assert.ok(annotation);
  assert.equal(annotation?.requestedId, 'DEC-701');
  assert.equal(annotation?.isActive, false);
  assert.equal(annotation?.supersededByDecisionId, 'DEC-702');
  assert.equal(annotation?.activeAuthorityId, 'DEC-702');
  assert.equal(annotation?.activeRationale, 'Rationale for DEC-702');
  assert.deepEqual(
    annotation?.predecessorChain.map((d) => [d.decisionId, d.state]),
    [['DEC-701', 'superseded'], ['DEC-700', 'superseded']],
  );
  assert.ok(result.notes.some((n) => /includeSupersededDecisionAuthority=true/.test(n)));
});

test('explicit historical recall still excludes unknown IDs even when a sibling ID resolves', async () => {
  const store = {
    authorities: [
      authorityRow('DEC-901', { state: 'superseded', superseded_by_decision_id: 'DEC-903' }),
      authorityRow('DEC-903', { supersedes_decision_id: 'DEC-901' }),
    ],
    records: [
      {
        id: 'mem_mixed_unknown',
        project_id: 'p',
        project_slug: 'nous',
        kind: 'turn',
        content: 'DEC-901 and DEC-902 mixed',
        evidence_ref: null,
        verification_level: 'informational',
        trust_tier: 'continuity',
        session_id: null,
        metadata: { recordClass: 'decision', isNewDecision: false },
        forgotten_at: null,
        created_at: '2026-08-06T11:00:00.000Z',
        updated_at: '2026-08-06T11:00:00.000Z',
      },
      {
        id: 'mem_mixed_plain',
        project_id: 'p',
        project_slug: 'nous',
        kind: 'turn',
        content: 'plain note',
        evidence_ref: null,
        verification_level: 'informational',
        trust_tier: 'continuity',
        session_id: null,
        metadata: { recordClass: 'continuity', isNewDecision: false },
        forgotten_at: null,
        created_at: '2026-08-06T11:00:00.000Z',
        updated_at: '2026-08-06T11:00:00.000Z',
      },
    ],
    outbox: [],
  };
  const result = await memoryRecall(
    { limit: 10, includeSupersededDecisionAuthority: true },
    baseDeps(store),
  );
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(result.hits.map((h) => h.id), ['mem_mixed_plain']);
  assert.ok(result.notes.some((n) => /excluded.*decision/i.test(n)));
});

test('memoryRecall degrades honestly when authority lookup fails: non-decision hits + warning, decision hits excluded', async () => {
  const store = {
    authorities: undefined,
    records: [
      {
        id: 'mem_d_unknown',
        project_id: 'p',
        project_slug: 'nous',
        kind: 'turn',
        content: 'DEC-801 decision',
        evidence_ref: null,
        verification_level: 'informational',
        trust_tier: 'continuity',
        session_id: null,
        metadata: { recordClass: 'decision', isNewDecision: false },
        forgotten_at: null,
        created_at: '2026-08-06T11:00:00.000Z',
        updated_at: '2026-08-06T11:00:00.000Z',
      },
      {
        id: 'mem_p_ok',
        project_id: 'p',
        project_slug: 'nous',
        kind: 'turn',
        content: 'plain note',
        evidence_ref: null,
        verification_level: 'informational',
        trust_tier: 'continuity',
        session_id: null,
        metadata: { recordClass: 'continuity', isNewDecision: false },
        forgotten_at: null,
        created_at: '2026-08-06T11:00:00.000Z',
        updated_at: '2026-08-06T11:00:00.000Z',
      },
    ],
    outbox: [],
  };
  const deps = baseDeps(store);
  const pool = deps.getPool;
  deps.getPool = async () => {
    const client = await (await (pool as NonNullable<typeof pool>)())!.connect();
    return {
      connect: async () => ({
        query: async (sql: string, params: unknown[] = []) => {
          if (sql.includes('FROM decision_authority_store')) {
            throw new Error('authority_store_down');
          }
          return (client as any).query(sql, params);
        },
        release: () => (client as any).release?.(),
      }),
      end: async () => {},
      on: () => undefined,
    };
  };
  const result = await memoryRecall({ limit: 10 }, deps);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(result.hits.map((h) => h.id), ['mem_p_ok']);
  assert.ok(result.notes.some((n) => /authority lookup failed/i.test(n)));
  assert.ok(result.notes.some((n) => /excluded.*decision/i.test(n)));
});

test('memoryRecall fills the requested limit past excluded decision rows (overfetch beyond SQL window)', async () => {
  const authorities = [authorityRow('DEC-555', { state: 'superseded', superseded_by_decision_id: 'DEC-556' }), authorityRow('DEC-556', { supersedes_decision_id: 'DEC-555' })];
  const records = [
    {
      id: 'mem_newest_excluded',
      project_id: 'p',
      project_slug: 'nous',
      kind: 'turn',
      content: 'DEC-555 superseded decision (newest)',
      evidence_ref: null,
      verification_level: 'informational',
      trust_tier: 'continuity',
      session_id: null,
      metadata: { recordClass: 'decision', isNewDecision: false },
      forgotten_at: null,
      created_at: '2026-08-06T11:05:00.000Z',
      updated_at: '2026-08-06T11:05:00.000Z',
    },
    {
      id: 'mem_eligible_1',
      project_id: 'p',
      project_slug: 'nous',
      kind: 'turn',
      content: 'plain continuity one',
      evidence_ref: null,
      verification_level: 'informational',
      trust_tier: 'continuity',
      session_id: null,
      metadata: { recordClass: 'continuity', isNewDecision: false },
      forgotten_at: null,
      created_at: '2026-08-06T11:04:00.000Z',
      updated_at: '2026-08-06T11:04:00.000Z',
    },
    {
      id: 'mem_eligible_2',
      project_id: 'p',
      project_slug: 'nous',
      kind: 'turn',
      content: 'plain continuity two',
      evidence_ref: null,
      verification_level: 'informational',
      trust_tier: 'continuity',
      session_id: null,
      metadata: { recordClass: 'continuity', isNewDecision: false },
      forgotten_at: null,
      created_at: '2026-08-06T11:03:00.000Z',
      updated_at: '2026-08-06T11:03:00.000Z',
    },
  ];
  const store = { authorities, records, outbox: [] };
  const result = await memoryRecall({ limit: 2 }, baseDeps(store));
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.hitCount, 2);
  assert.deepEqual(result.hits.map((h) => h.id), ['mem_eligible_1', 'mem_eligible_2']);
});

test('memoryRecall returns an honest note when the hard scan cap prevents filling the requested limit', async () => {
  const authorities = [authorityRow('DEC-557', { state: 'superseded', superseded_by_decision_id: 'DEC-558' }), authorityRow('DEC-558', { supersedes_decision_id: 'DEC-557' })];
  // 90 excluded decision rows + 1 eligible row. With limit=10 the bounded
  // scan cap is max(limit*8, limit+16)=80 < 91, so the cap is the limiter.
  const records: any[] = [];
  for (let i = 0; i < 90; i++) {
    records.push({
      id: `mem_excluded_${i}`,
      project_id: 'p',
      project_slug: 'nous',
      kind: 'turn',
      content: 'DEC-557 superseded decision',
      evidence_ref: null,
      verification_level: 'informational',
      trust_tier: 'continuity',
      session_id: null,
      metadata: { recordClass: 'decision', isNewDecision: false },
      forgotten_at: null,
      created_at: new Date(Date.UTC(2026, 7, 6, 12, 0, 0) - (90 - i) * 1000).toISOString(),
      updated_at: new Date(Date.UTC(2026, 7, 6, 12, 0, 0) - (90 - i) * 1000).toISOString(),
    });
  }
  records.push({
    id: 'mem_only_eligible',
    project_id: 'p',
    project_slug: 'nous',
    kind: 'turn',
    content: 'the only eligible note',
    evidence_ref: null,
    verification_level: 'informational',
    trust_tier: 'continuity',
    session_id: null,
    metadata: { recordClass: 'continuity', isNewDecision: false },
    forgotten_at: null,
    created_at: '2026-08-06T10:00:00.000Z',
    updated_at: '2026-08-06T10:00:00.000Z',
  });
  const store = { authorities, records, outbox: [] };
  const result = await memoryRecall({ limit: 10 }, baseDeps(store));
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.ok(result.hits.length < 10);
  assert.ok(result.notes.some((n) => /scan cap/i.test(n)));
});

test('memoryRecall lookups decision authority once per project (batched, no N+1)', async () => {
  const lookups = { count: 0 };
  const store = {
    authorities: [
      authorityRow('DEC-521'),
      authorityRow('DEC-522'),
      authorityRow('DEC-523'),
    ],
    authorityLookups: lookups,
    records: [
      {
        id: 'mem_n1_1',
        project_id: 'p',
        project_slug: 'nous',
        kind: 'turn',
        content: 'DEC-521 decision one',
        evidence_ref: null,
        verification_level: 'informational',
        trust_tier: 'continuity',
        session_id: null,
        metadata: { recordClass: 'decision', isNewDecision: false },
        forgotten_at: null,
        created_at: '2026-08-06T11:00:00.000Z',
        updated_at: '2026-08-06T11:00:00.000Z',
      },
      {
        id: 'mem_n1_2',
        project_id: 'p',
        project_slug: 'nous',
        kind: 'turn',
        content: 'DEC-522 decision two',
        evidence_ref: null,
        verification_level: 'informational',
        trust_tier: 'continuity',
        session_id: null,
        metadata: { recordClass: 'decision', isNewDecision: false },
        forgotten_at: null,
        created_at: '2026-08-06T11:00:00.000Z',
        updated_at: '2026-08-06T11:00:00.000Z',
      },
      {
        id: 'mem_n1_3',
        project_id: 'p',
        project_slug: 'nous',
        kind: 'turn',
        content: 'DEC-523 decision three',
        evidence_ref: null,
        verification_level: 'informational',
        trust_tier: 'continuity',
        session_id: null,
        metadata: { recordClass: 'decision', isNewDecision: false },
        forgotten_at: null,
        created_at: '2026-08-06T11:00:00.000Z',
        updated_at: '2026-08-06T11:00:00.000Z',
      },
    ],
    outbox: [],
  };
  const result = await memoryRecall({ limit: 10 }, baseDeps(store));
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(lookups.count, 1);
  assert.equal(result.hitCount, 3);
});

test('memory recall and status resolve slug to lifecycle project identity for decision authority', async () => {
  const store = {
    authorities: [authorityRow('DEC-524', { project_id: 'lifecycle-proj-nous' })],
    records: [{
      id: 'mem_lifecycle_identity',
      project_id: 'proj-uuid-1',
      project_slug: 'nous',
      kind: 'turn',
      content: 'DEC-524 active decision',
      evidence_ref: null,
      verification_level: 'informational',
      trust_tier: 'continuity',
      session_id: null,
      metadata: { recordClass: 'decision', isNewDecision: false },
      forgotten_at: null,
      created_at: '2026-08-06T11:00:00.000Z',
      updated_at: '2026-08-06T11:00:00.000Z',
    }],
    outbox: [],
  };
  const deps = baseDeps(store);

  const recalled = await memoryRecall({}, deps);
  assert.equal(recalled.ok, true);
  if (!recalled.ok) return;
  assert.deepEqual(recalled.hits.map((hit) => hit.id), ['mem_lifecycle_identity']);

  const status = await memoryStatus({}, deps);
  assert.equal(status.ok, true);
  if (!status.ok) return;
  assert.deepEqual(status.lastDecisions.map((hit) => hit.id), ['mem_lifecycle_identity']);
});

test('decision authority annotations are bounded and secret-redacted', async () => {
  const store = {
    authorities: [
      authorityRow('DEC-949', { state: 'superseded', superseded_by_decision_id: 'DEC-950' }),
      authorityRow('DEC-950', {
        state: 'superseded',
        superseded_by_decision_id: 'DEC-951',
        supersedes_decision_id: 'DEC-949',
        rationale: 'Superseded rationale ' + 's'.repeat(600),
      }),
      authorityRow('DEC-951', {
        supersedes_decision_id: 'DEC-950',
        rationale: 'Active rationale with sk-ant-abcdefghijklmnopqrstuvwxyz secret ' + 'a'.repeat(800),
      }),
    ],
    records: [
      {
        id: 'mem_bounded_annotation',
        project_id: 'p',
        project_slug: 'nous',
        kind: 'turn',
        content: 'DEC-950 old decision',
        evidence_ref: null,
        verification_level: 'informational',
        trust_tier: 'continuity',
        session_id: null,
        metadata: { recordClass: 'decision', isNewDecision: false },
        forgotten_at: null,
        created_at: '2026-08-06T11:00:00.000Z',
        updated_at: '2026-08-06T11:00:00.000Z',
      },
    ],
    outbox: [],
  };
  const result = await memoryRecall(
    { limit: 10, includeSupersededDecisionAuthority: true },
    baseDeps(store),
  );
  assert.equal(result.ok, true);
  if (!result.ok) return;
  const annotation = result.hits[0].decisionAuthority;
  assert.ok(annotation);
  assert.equal(annotation?.requestedId, 'DEC-950');
  assert.equal(annotation?.isActive, false);
  assert.equal(annotation?.activeAuthorityId, 'DEC-951');
  assert.ok((annotation?.activeRationale.length ?? 0) <= DECISION_ANNOTATION_ACTIVE_RATIONALE_MAX);
  assert.match(annotation?.activeRationale ?? '', /REDACTED/);
  assert.ok(!(annotation?.activeRationale ?? '').includes('sk-ant-'));
  assert.ok((annotation?.predecessorChain.length ?? 0) <= DECISION_ANNOTATION_CHAIN_MAX);
  for (const entry of annotation?.predecessorChain ?? []) {
    assert.ok(entry.rationale.length <= DECISION_ANNOTATION_CHAIN_RATIONALE_MAX);
  }
});

test('memoryStatus returns counts + lastDecisions + lastBriefings', async () => {
  const store = {
    authorities: [authorityRow('DEC-400', { rationale: 'Last decision' })],
    records: [
      {
        id: 'mem_t',
        project_id: 'p',
        project_slug: 'nous',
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
        project_slug: 'nous',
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
        project_slug: 'nous',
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

test('memoryStatus gates lastDecisions through the same active-only authority check (superseded/unknown excluded)', async () => {
  const store = {
    authorities: [
      authorityRow('DEC-800'),
      authorityRow('DEC-801', { state: 'superseded', superseded_by_decision_id: 'DEC-802' }),
      authorityRow('DEC-802', { supersedes_decision_id: 'DEC-801' }),
    ],
    records: [
      {
        id: 'mem_superseded_decision',
        project_id: 'p',
        project_slug: 'nous',
        kind: 'turn',
        content: 'DEC-801 superseded decision',
        evidence_ref: null,
        verification_level: 'informational',
        trust_tier: 'continuity',
        session_id: null,
        metadata: { recordClass: 'decision', isNewDecision: false },
        forgotten_at: null,
        created_at: '2026-08-06T11:00:00.000Z',
        updated_at: '2026-08-06T11:00:00.000Z',
      },
      {
        id: 'mem_unknown_decision',
        project_id: 'p',
        project_slug: 'nous',
        kind: 'turn',
        content: 'DEC-899 unknown decision',
        evidence_ref: null,
        verification_level: 'informational',
        trust_tier: 'continuity',
        session_id: null,
        metadata: { recordClass: 'decision', isNewDecision: false },
        forgotten_at: null,
        created_at: '2026-08-06T11:01:00.000Z',
        updated_at: '2026-08-06T11:01:00.000Z',
      },
      {
        id: 'mem_active_decision',
        project_id: 'p',
        project_slug: 'nous',
        kind: 'turn',
        content: 'DEC-800 active decision',
        evidence_ref: null,
        verification_level: 'informational',
        trust_tier: 'continuity',
        session_id: null,
        metadata: { recordClass: 'decision', isNewDecision: false },
        forgotten_at: null,
        created_at: '2026-08-06T11:02:00.000Z',
        updated_at: '2026-08-06T11:02:00.000Z',
      },
      {
        id: 'mem_brief',
        project_id: 'p',
        project_slug: 'nous',
        kind: 'turn',
        content: 'brief status: lanjut',
        evidence_ref: null,
        verification_level: 'informational',
        trust_tier: 'continuity',
        session_id: null,
        metadata: { recordClass: 'briefing', isNewDecision: false, title: 'Brief' },
        forgotten_at: null,
        created_at: '2026-08-06T11:03:00.000Z',
        updated_at: '2026-08-06T11:03:00.000Z',
      },
    ],
    outbox: [],
  };
  const result = await memoryStatus({}, baseDeps(store));
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(result.lastDecisions.map((h) => h.id), ['mem_active_decision']);
  assert.deepEqual(result.lastBriefings.map((h) => h.id), ['mem_brief']);
  assert.ok(result.notes.some((n) => /excluded.*decision/i.test(n)));
});

test('memoryRecall across multiple decision pages issues exactly one authority lookup and dedupes gate warnings', async () => {
  const lookups = { count: 0 };
  let pageQueries = 0;
  // 79 unknown decision rows (excluded) followed by one eligible continuity row.
  // limit=10 makes the bounded scan (scanCap=max(80,26)=80) page through four
  // 20-row pages of excluded decision rows before the eligible row lands on the
  // final page and the cap note fires with collected < limit.
  const records: any[] = [];
  for (let i = 0; i < 79; i++) {
    records.push({
      id: `mem_multi_excluded_${i}`,
      project_id: 'p',
      project_slug: 'nous',
      kind: 'turn',
      content: 'DEC-777 unknown decision',
      evidence_ref: null,
      verification_level: 'informational',
      trust_tier: 'continuity',
      session_id: null,
      metadata: { recordClass: 'decision', isNewDecision: false },
      forgotten_at: null,
      created_at: new Date(Date.UTC(2026, 7, 6, 12, 0, 0) - (79 - i) * 1000).toISOString(),
      updated_at: new Date(Date.UTC(2026, 7, 6, 12, 0, 0) - (79 - i) * 1000).toISOString(),
    });
  }
  records.push({
    id: 'mem_multi_eligible',
    project_id: 'p',
    project_slug: 'nous',
    kind: 'turn',
    content: 'the only eligible note',
    evidence_ref: null,
    verification_level: 'informational',
    trust_tier: 'continuity',
    session_id: null,
    metadata: { recordClass: 'continuity', isNewDecision: false },
    forgotten_at: null,
    created_at: '2026-08-06T10:00:00.000Z',
    updated_at: '2026-08-06T10:00:00.000Z',
  });
  const store = { authorities: [], authorityLookups: lookups, records, outbox: [] };
  const deps = baseDeps(store);
  const pool = deps.getPool;
  deps.getPool = async () => {
    const client = await (await (pool as NonNullable<typeof pool>)())!.connect();
    return {
      connect: async () => ({
        query: async (sql: string, params: unknown[] = []) => {
          const s = sql.replace(/\s+/g, ' ').trim();
          if (s.includes('FROM memory_records') && s.includes('ORDER BY created_at DESC')) pageQueries += 1;
          return (client as any).query(sql, params);
        },
        release: () => (client as any).release?.(),
      }),
      end: async () => {},
      on: () => undefined,
    };
  };
  const result = await memoryRecall({ limit: 10 }, deps);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(lookups.count, 1);
  assert.ok(pageQueries > 1, `expected multiple recall pages, got ${pageQueries}`);
  const warnings = result.notes.filter((n) => /excluded.*decision/i.test(n));
  assert.equal(warnings.length, 1);
  assert.deepEqual(result.hits.map((h) => h.id), ['mem_multi_eligible']);
  assert.ok(result.notes.some((n) => /scan cap/i.test(n)));
});

test('memoryStatus notes honest lastDecisions underfill when decision rows were excluded', async () => {
  const store = {
    authorities: [
      authorityRow('DEC-801', { state: 'superseded', superseded_by_decision_id: 'DEC-802' }),
      authorityRow('DEC-802', { supersedes_decision_id: 'DEC-801' }),
    ],
    records: [
      {
        id: 'mem_superseded_only',
        project_id: 'p',
        project_slug: 'nous',
        kind: 'turn',
        content: 'DEC-801 superseded decision',
        evidence_ref: null,
        verification_level: 'informational',
        trust_tier: 'continuity',
        session_id: null,
        metadata: { recordClass: 'decision', isNewDecision: false },
        forgotten_at: null,
        created_at: '2026-08-06T11:00:00.000Z',
        updated_at: '2026-08-06T11:00:00.000Z',
      },
    ],
    outbox: [],
  };
  const result = await memoryStatus({}, baseDeps(store));
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(result.lastDecisions, []);
  assert.ok(result.notes.some((n) => /excluded.*decision/i.test(n)));
  assert.ok(result.notes.some((n) => /lastDecisions underfilled/i.test(n)));
});

test('memoryStatus degrades honestly when authority lookup fails (lastDecisions empty, briefings kept)', async () => {
  const store = {
    authorities: undefined,
    records: [
      {
        id: 'mem_s_d_unknown',
        project_id: 'p',
        project_slug: 'nous',
        kind: 'turn',
        content: 'DEC-810 decision',
        evidence_ref: null,
        verification_level: 'informational',
        trust_tier: 'continuity',
        session_id: null,
        metadata: { recordClass: 'decision', isNewDecision: false },
        forgotten_at: null,
        created_at: '2026-08-06T11:00:00.000Z',
        updated_at: '2026-08-06T11:00:00.000Z',
      },
      {
        id: 'mem_s_brief',
        project_id: 'p',
        project_slug: 'nous',
        kind: 'turn',
        content: 'brief status: lanjut',
        evidence_ref: null,
        verification_level: 'informational',
        trust_tier: 'continuity',
        session_id: null,
        metadata: { recordClass: 'briefing', isNewDecision: false, title: 'Brief' },
        forgotten_at: null,
        created_at: '2026-08-06T11:01:00.000Z',
        updated_at: '2026-08-06T11:01:00.000Z',
      },
    ],
    outbox: [],
  };
  const deps = baseDeps(store);
  const pool = deps.getPool;
  deps.getPool = async () => {
    const client = await (await (pool as NonNullable<typeof pool>)())!.connect();
    return {
      connect: async () => ({
        query: async (sql: string, params: unknown[] = []) => {
          if (sql.includes('FROM decision_authority_store')) {
            throw new Error('authority_store_down');
          }
          return (client as any).query(sql, params);
        },
        release: () => (client as any).release?.(),
      }),
      end: async () => {},
      on: () => undefined,
    };
  };
  const result = await memoryStatus({}, deps);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(result.lastDecisions, []);
  assert.deepEqual(result.lastBriefings.map((h) => h.id), ['mem_s_brief']);
  assert.ok(result.notes.some((n) => /authority lookup failed/i.test(n)));
  assert.ok(result.notes.some((n) => /excluded.*decision/i.test(n)));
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
        project_slug: 'nous',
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
