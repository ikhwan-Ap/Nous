import { fileURLToPath } from 'node:url';
import {
  type MemoryHybridDeps,
} from '../memory-hybrid.js';

export function authorityRow(decisionId: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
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
export const MIGRATION = fileURLToPath(
  new URL('../../../../db/migrations/2026-08-06_memory_hybrid.sql', import.meta.url),
);
export const ACHIEVEMENT_MIGRATION = fileURLToPath(
  new URL('../../../../db/migrations/2026-08-16_atomic_achievement.sql', import.meta.url),
);

export function mockPool(store: {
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

export function baseDeps(store: { records: any[]; outbox: any[] }, extras: Partial<MemoryHybridDeps> = {}): MemoryHybridDeps {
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