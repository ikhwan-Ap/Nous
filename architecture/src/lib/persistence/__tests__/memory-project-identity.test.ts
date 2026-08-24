/**
 * Memory recall/status must never map an unknown project to the empty global
 * identity. `?? ''` turned an unresolved slug into a blank project id, which
 * `readProjectDecisionAuthorities` reports as `missing_project_id` — the same
 * annotation a real database outage produces. That conflates "this project has
 * no lifecycle identity" with "the authority store failed", so the two cases
 * must annotate distinctly while both still failing closed.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { memoryRecall, memoryStatus } from '../memory-recall.js';
import type { MemoryHybridDeps } from '../memory-records.js';

const decisionRecord = {
  id: 'mem_alpha_decision',
  project_slug: 'alpha',
  kind: 'checkpoint',
  content: 'Ratified DEC-001: alpha uses bounded lanes.',
  summary: 'DEC-001',
  evidence_ref: null,
  verification_level: 'unverified',
  trust_tier: 'continuity',
  session_id: null,
  metadata: { recordClass: 'decision', isNewDecision: true },
  forgotten_at: null,
  created_at: '2026-08-20T10:00:00.000Z',
  updated_at: '2026-08-20T10:00:00.000Z',
};

const briefingRecord = {
  ...decisionRecord,
  id: 'mem_alpha_brief',
  content: 'Briefing: alpha lane status.',
  summary: 'Brief',
  metadata: { recordClass: 'briefing', isNewDecision: false, title: 'Brief' },
  created_at: '2026-08-20T10:01:00.000Z',
};

function authorityRow(projectId: string, decisionId: string) {
  return {
    project_id: projectId,
    decision_id: decisionId,
    event_id: '1',
    idempotency_key: `decision-ratified:${projectId}:${decisionId}`,
    state: 'active',
    supersedes_decision_id: null,
    superseded_by_decision_id: null,
    rationale: `Rationale for ${decisionId}`,
  };
}

/**
 * Records the exact project id every authority lookup is issued with, so a test
 * can prove a blank global identity is never queried.
 */
function mockPool(opts: {
  records: any[];
  authorities: any[];
  lookups: Array<unknown>;
}) {
  return {
    connect: async () => ({
      query: async (sql: string, params: unknown[] = []) => {
        const s = sql.replace(/\s+/g, ' ').trim();
        if (s.includes('FROM decision_authority_store')) {
          opts.lookups.push(params[0]);
          return { rows: opts.authorities.filter((a) => a.project_id === params[0]) };
        }
        if (s.includes('SELECT id, content, metadata FROM memory_records')) return { rows: [] };
        if (s.includes('FROM memory_records') && s.includes('ORDER BY created_at DESC')) {
          const rows = opts.records
            .filter((r) => r.project_slug === params[0] && !r.forgotten_at)
            .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
          const numeric = params.filter((p) => typeof p === 'number') as number[];
          const offset = numeric.length >= 2 ? numeric[numeric.length - 1] : 0;
          const limit = numeric.length >= 2 ? numeric[numeric.length - 2] : rows.length;
          return { rows: rows.slice(offset, offset + limit) };
        }
        if (s.includes('COUNT(*) FILTER') && s.includes('FROM memory_records')) {
          const active = opts.records.filter((r) => r.project_slug === params[0] && !r.forgotten_at);
          return {
            rows: [{
              turns: active.filter((r) => r.kind === 'turn').length,
              checkpoints: active.filter((r) => r.kind === 'checkpoint').length,
              forgotten: 0,
              total_active: active.length,
            }],
          };
        }
        if (s.includes('FROM memory_outbox')) {
          return { rows: [{ queued: 0, sent: 0, failed: 0, oldest_queued: null }] };
        }
        return { rows: [] };
      },
      release: () => {},
    }),
  };
}

function deps(opts: {
  records: any[];
  authorities: any[];
  lookups: Array<unknown>;
  resolveLifecycleProjectId?: (slug: string) => string | null;
}): MemoryHybridDeps {
  return {
    nousRoot: process.cwd(),
    defaultProjectSlug: 'alpha',
    getPool: async () => mockPool(opts) as never,
    resolveProjectId: async () => 'proj-uuid-1',
    ...(opts.resolveLifecycleProjectId ? { resolveLifecycleProjectId: opts.resolveLifecycleProjectId } : {}),
  } as MemoryHybridDeps;
}

test('memoryRecall never issues an authority lookup under the empty global identity', async () => {
  const lookups: unknown[] = [];
  const result = await memoryRecall({ limit: 10 }, deps({
    records: [decisionRecord, briefingRecord],
    authorities: [authorityRow('alpha', 'DEC-001')],
    lookups,
    resolveLifecycleProjectId: () => null,
  }));

  assert.equal(result.ok, true);
  if (!result.ok) return;
  // A blank project id is a cross-project read of "no project" — never issue it.
  assert.equal(lookups.includes(''), false, 'authority lookup ran with an empty project id');
  assert.deepEqual(lookups, []);
  // Still fails closed: the decision row is withheld.
  assert.deepEqual(result.hits.map((h) => h.id), ['mem_alpha_brief']);
  // ...and it says the identity is unmapped, not that the store failed.
  assert.ok(
    result.notes.some((n) => /identity|unmapped/i.test(n)),
    `expected an unmapped-identity note, got ${JSON.stringify(result.notes)}`,
  );
  assert.equal(
    result.notes.some((n) => /lookup failed/i.test(n)),
    false,
    'unmapped identity must not be reported as an authority-store failure',
  );
});

test('memoryStatus never maps an unknown project to the empty global identity', async () => {
  const lookups: unknown[] = [];
  const result = await memoryStatus({}, deps({
    records: [decisionRecord, briefingRecord],
    authorities: [authorityRow('alpha', 'DEC-001')],
    lookups,
    resolveLifecycleProjectId: () => null,
  }));

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(lookups, []);
  assert.deepEqual(result.lastDecisions, []);
  assert.deepEqual(result.lastBriefings.map((h) => h.id), ['mem_alpha_brief']);
  assert.ok(
    result.notes.some((n) => /identity|unmapped/i.test(n)),
    `expected an unmapped-identity note, got ${JSON.stringify(result.notes)}`,
  );
  assert.equal(result.notes.some((n) => /lookup failed/i.test(n)), false);
});

test('a resolved project still gates decisions against its own authority rows', async () => {
  const lookups: unknown[] = [];
  const result = await memoryRecall({ limit: 10 }, deps({
    records: [decisionRecord, briefingRecord],
    authorities: [authorityRow('alpha', 'DEC-001')],
    lookups,
    resolveLifecycleProjectId: (slug) => (slug === 'alpha' ? 'alpha' : null),
  }));

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(lookups, ['alpha']);
  assert.deepEqual(result.hits.map((h) => h.id).sort(), ['mem_alpha_brief', 'mem_alpha_decision']);
  assert.equal(result.notes.some((n) => /lookup failed|unmapped/i.test(n)), false);
});

test('a genuine authority-store outage stays distinct from an unmapped identity', async () => {
  const lookups: unknown[] = [];
  const base = deps({
    records: [decisionRecord, briefingRecord],
    authorities: [authorityRow('alpha', 'DEC-001')],
    lookups,
    resolveLifecycleProjectId: (slug) => (slug === 'alpha' ? 'alpha' : null),
  });
  const failing: MemoryHybridDeps = {
    ...base,
    getPool: async () => {
      const pool = await (base.getPool as NonNullable<MemoryHybridDeps['getPool']>)();
      const client = await (pool as never as { connect: () => Promise<any> }).connect();
      return {
        connect: async () => ({
          query: async (sql: string, params: unknown[] = []) => {
            if (sql.includes('FROM decision_authority_store')) throw new Error('authority_store_down');
            return client.query(sql, params);
          },
          release: () => client.release?.(),
        }),
      } as never;
    },
  };

  const result = await memoryRecall({ limit: 10 }, failing);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(result.hits.map((h) => h.id), ['mem_alpha_brief']);
  // The outage path keeps its own distinct annotation.
  assert.ok(result.notes.some((n) => /lookup failed/i.test(n)));
});
