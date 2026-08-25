/**
 * K3 freshness reconciliation lane: the production caller of
 * `reconcileKnowledgeFreshness`.
 *
 * THE SEAM THIS CLOSES. `freshness-reconciliation.ts` was complete and proven
 * but had no non-test caller, so durable freshness never advanced on its own.
 * That is not a cosmetic gap: freshness is the one K3 fact that changes with NO
 * new review — a governing decision is revoked, a child is corrected, an alias
 * becomes ambiguous — so without a scheduled consumer, a record that had gone
 * stale in fact stayed `current` in storage indefinitely, and every consumer
 * reading that projection was told a stale record was current authority.
 *
 * WHAT THIS LANE DELIBERATELY DOES NOT DO, AND WHY.
 *
 * It does not publish, ratify, persist lineage, or accept an alias. Every one of
 * those acts requires a REVIEWER IDENTITY, and `evaluateAuthority` refuses an
 * actor that is automatic at an explicit-approval tier, refuses an LLM-backed
 * actor outright, and refuses a reviewer who is also the proposer. A scheduled
 * worker is automatic and has no human behind it, so any reviewer identity it
 * supplied would be one it minted for itself — precisely the producer self-PASS
 * that `knowledge_publications`, `knowledge_lineage_edges`, and
 * `knowledge_aliases` each refuse in their own CHECK constraints.
 *
 * So those acts stay host/PM-driven by design, and this lane wires the ONE K3
 * act that is deterministic and authority-free: recomputing what already-durable
 * dependency state implies about freshness. It asserts no new meaning. Every
 * verdict it persists is derived by `computeKnowledgeFreshness` from rows a
 * caller cannot fabricate.
 *
 * PROJECT SCOPE. The lane takes the REGISTERED SLUG and resolves it to
 * `projects.id` itself, exactly as the K1 eligible lane does, because the
 * knowledge tables key by the UUID while the lifecycle worker carries a TEXT
 * slug. Both identifiers are then passed to the reconciler together, which reads
 * E5's slug-keyed tables — and the reconciler's own statement is scoped by both.
 *
 * NO NEW GRAPH, NO NEW CURSOR. This lane owns no table. It resumes from the
 * `reconciled_at` watermark already on `knowledge_freshness_state`, so a crash
 * mid-batch leaves earlier rows correctly reconciled and later rows simply not
 * yet updated. Restart-safety is a property of per-row idempotent upserts.
 *
 * EXECUTION BOUNDARY. No host is spawned and no model, provider, prompt, or tool
 * is selected. The lane reads durable state, derives, writes a projection, and
 * reports counts.
 */

import { withNousEventClient } from '../events/store.js';
import { normalizeProjectSlug } from '../persistence/project-ensure.js';
import { reconcileKnowledgeFreshness } from './freshness-reconciliation.js';

export const KNOWLEDGE_RECONCILIATION_WORKER_CONTRACT_VERSION = 'k3_reconciliation_worker/v1' as const;

/**
 * Canonical `projects.id` form, re-checked after resolution as defence in
 * depth: every knowledge table keys by UUID, so a non-uuid scope could only
 * ever raise at the database.
 */
const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const MAX_LIMIT = 256;

type QueryClient = {
  query(sql: string, params?: unknown[]): Promise<{ rows: any[]; rowCount?: number }>;
};

export type KnowledgeReconciliationWorkerDeps = {
  client?: QueryClient;
};

export type KnowledgeReconciliationWorkerResult =
  | {
      ok: true;
      /** `degraded` when the pass recorded at least one non-current record. */
      status: 'ok' | 'degraded';
      workUnits: number;
      /** Records whose persisted freshness is not `current`. */
      degraded: number;
      /** A full batch may mean more work remains; disclosed, never assumed done. */
      truncated: boolean;
    }
  | {
      ok: false;
      error:
        | 'no_database_url'
        | 'invalid_worker_input'
        | 'project_not_registered'
        | 'knowledge_reconciliation_failed';
    };

const RESOLVE_PROJECT_SQL = 'SELECT id FROM projects WHERE slug = $1 LIMIT 1';

/**
 * Run one bounded reconciliation pass for one project.
 *
 * Fail-closed at every boundary. An unregistered project, a corrupt durable row,
 * and a database failure are each reported as their own error rather than as a
 * quiet zero-work success — the outcome that would let a lane look healthy while
 * every stale record kept reading as current.
 */
export async function projectPendingKnowledgeFreshness(
  input: { databaseUrl: string; registeredProjectSlug: string; limit: number },
  deps: KnowledgeReconciliationWorkerDeps = {},
): Promise<KnowledgeReconciliationWorkerResult> {
  if (!input || typeof input !== 'object') return { ok: false, error: 'invalid_worker_input' };
  if (!input.databaseUrl && !deps.client) return { ok: false, error: 'no_database_url' };

  // Slug validity is `project-ensure`'s to define, not this lane's. A second
  // regex here would fork that authority and could drift into rejecting a slug
  // the registry accepted, making a real project unreachable.
  let slug: string;
  try {
    slug = normalizeProjectSlug(input.registeredProjectSlug);
  } catch {
    return { ok: false, error: 'invalid_worker_input' };
  }

  const limit = Math.max(1, Math.min(
    Number.isSafeInteger(input.limit) ? input.limit : 100,
    MAX_LIMIT,
  ));

  const outcome = await withNousEventClient(async (client) => {
    // Resolve the trusted scope BEFORE anything is scoped by it.
    const resolved = await client.query(RESOLVE_PROJECT_SQL, [slug]);
    const projectId = resolved.rows?.[0]?.id ? String(resolved.rows[0].id) : '';
    if (!projectId || !UUID_RE.test(projectId)) {
      return { kind: 'unregistered' as const };
    }

    // Both identifiers travel together: the reconciler reads knowledge tables by
    // UUID and E5's tables by slug, and its own statement is scoped by both.
    const pass = await reconcileKnowledgeFreshness(client as QueryClient, {
      projectId,
      projectSlug: slug,
      limit,
    });
    if (!pass.ok) return { kind: 'failed' as const };
    return {
      kind: 'ok' as const,
      workUnits: pass.reconciled,
      degraded: pass.degraded,
      truncated: pass.truncated,
    };
  }, input.databaseUrl ?? '', deps.client as never);

  if (!outcome.ok) {
    return {
      ok: false,
      error: outcome.error === 'no_database_url' ? 'no_database_url' : 'knowledge_reconciliation_failed',
    };
  }
  if (outcome.value.kind === 'unregistered') return { ok: false, error: 'project_not_registered' };
  if (outcome.value.kind === 'failed') return { ok: false, error: 'knowledge_reconciliation_failed' };

  const { workUnits, degraded, truncated } = outcome.value;
  return {
    ok: true,
    // `degraded` keeps ok=true: the pass made correct progress, but a batch that
    // just recorded blockers must never look clean.
    status: degraded > 0 ? 'degraded' : 'ok',
    workUnits,
    degraded,
    truncated,
  };
}
