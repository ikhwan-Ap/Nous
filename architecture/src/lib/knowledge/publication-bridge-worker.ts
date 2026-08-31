/**
 * K3 publication bridge lane: the scheduled caller of `publishPendingCandidates`.
 *
 * THE SEAM THIS CLOSES. K3-A admitted versions and K3-B could publish them, but
 * nothing ran between the two, so admitted knowledge never became project
 * authority. `publication-bridge-persistence.ts` is that caller; this module is
 * what makes it run on its own, on the same one-shot lane contract as every
 * other lifecycle lane.
 *
 * WHY THIS LANE MAY PUBLISH WHEN `reconciliation-worker.ts` MAY NOT.
 * That lane's header states a scheduled worker must not publish, because
 * `evaluateAuthority` refuses an automatic actor at an explicit-approval tier
 * and refuses a reviewer who is also the producer. Both remain true here. The
 * difference is that this lane does not MINT a reviewer identity for itself:
 *
 *   - the reviewer is a fixed identity outside every producer id shape, so
 *     `reviewer_id <> producer_id` holds structurally rather than by luck;
 *   - the producer is READ from durable capsule provenance, never fabricated;
 *   - the clearance is derived from the tier, so the pair is one the authority
 *     law admits rather than one it refuses at the database;
 *   - Tier C is unreachable — the delegation is scoped to A and B, and the
 *     actor is honestly `automatic: true`, which `evaluateAuthority` refuses at
 *     C before it even reads the delegation.
 *
 * So the lane publishes exactly what a machine may attribute and holds
 * everything a person must still decide. A conflict or an explicit discussion
 * request is counted as `held` and left for review; holding is a stable
 * outcome, not a failure, and the lane reports it without going degraded.
 *
 * PROJECT SCOPE. Takes the REGISTERED SLUG and resolves `projects.id` itself,
 * exactly as the K1 eligible and K3 reconciliation lanes do: the knowledge
 * tables key by UUID while the lifecycle worker carries a TEXT slug. Both
 * identifiers travel on to the bridge, which needs the slug for the E5
 * dependency edge it writes into slug-keyed storage.
 *
 * NO NEW CURSOR. The lane owns no table and keeps no watermark. Its
 * "cursor" is the anti-join against `knowledge_publications`: a published
 * candidate simply stops being selected, so a crash mid-pass costs a retry of
 * at most the unpublished remainder.
 *
 * EXECUTION BOUNDARY. No host is spawned; no model, provider, prompt, or tool
 * is selected. The lane reads durable state, applies a decision table, writes
 * publications, and reports counts.
 */

import { withNousEventClient } from '../events/store.js';
import { normalizeProjectSlug } from '../persistence/project-ensure.js';
import { publishPendingCandidates } from './publication-bridge-persistence.js';

export const KNOWLEDGE_PUBLICATION_BRIDGE_WORKER_CONTRACT_VERSION = 'k3_publication_bridge_worker/v1' as const;

/**
 * Canonical `projects.id` form, re-checked after resolution as defence in
 * depth: every knowledge table keys by UUID, so a non-uuid scope could only
 * ever raise at the database.
 */
const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const MAX_LIMIT = 200;

type QueryClient = {
  query(sql: string, params?: unknown[]): Promise<{ rows: any[]; rowCount?: number }>;
};

export type KnowledgePublicationBridgeWorkerDeps = {
  client?: QueryClient;
};

export type KnowledgePublicationBridgeWorkerResult =
  | {
      ok: true;
      /** `degraded` when a candidate the rules admitted could not be published. */
      status: 'ok' | 'degraded';
      /** Publications written this pass. */
      workUnits: number;
      /** Candidates awaiting a person. A stable outcome, not a failure. */
      held: number;
      /** Admitted candidates the publication gate refused. */
      failed: number;
      /** A full batch may mean more work remains; disclosed, never assumed done. */
      truncated: boolean;
    }
  | {
      ok: false;
      error:
        | 'no_database_url'
        | 'invalid_worker_input'
        | 'project_not_registered'
        | 'knowledge_publication_bridge_failed';
    };

const RESOLVE_PROJECT_SQL = 'SELECT id FROM projects WHERE slug = $1 LIMIT 1';

/**
 * Run one bounded publication pass for one project.
 *
 * Fail-closed at every boundary. An unregistered project, an invalid slug, and
 * a database failure are each reported as their own error rather than as a
 * quiet zero-work success — the outcome that would let the lane look healthy
 * while no admitted knowledge ever reached authority.
 */
export async function projectPendingKnowledgePublications(
  input: { databaseUrl: string; registeredProjectSlug: string; limit: number },
  deps: KnowledgePublicationBridgeWorkerDeps = {},
): Promise<KnowledgePublicationBridgeWorkerResult> {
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
    Number.isSafeInteger(input.limit) ? input.limit : 50,
    MAX_LIMIT,
  ));

  const outcome = await withNousEventClient(async (client) => {
    // Resolve the trusted scope BEFORE anything is scoped by it.
    const resolved = await client.query(RESOLVE_PROJECT_SQL, [slug]);
    const projectId = resolved.rows?.[0]?.id ? String(resolved.rows[0].id) : '';
    if (!projectId || !UUID_RE.test(projectId)) {
      return { kind: 'unregistered' as const };
    }

    // Both identifiers travel together: the bridge selects by UUID and writes
    // the E5 dependency edge into slug-keyed storage.
    const pass = await publishPendingCandidates(client as QueryClient, {
      projectId,
      projectSlug: slug,
      limit,
    });
    if (!pass.ok) return { kind: 'failed' as const };
    return {
      kind: 'ok' as const,
      published: pass.published,
      held: pass.held,
      failed: pass.failed,
      truncated: pass.examined >= limit,
    };
  }, input.databaseUrl ?? '', deps.client as never);

  if (!outcome.ok) {
    return {
      ok: false,
      error: outcome.error === 'no_database_url' ? 'no_database_url' : 'knowledge_publication_bridge_failed',
    };
  }
  if (outcome.value.kind === 'unregistered') return { ok: false, error: 'project_not_registered' };
  if (outcome.value.kind === 'failed') return { ok: false, error: 'knowledge_publication_bridge_failed' };

  const { published, held, failed, truncated } = outcome.value;
  return {
    ok: true,
    // `failed` degrades the pass; `held` does not. A refused publication is a
    // candidate the rules admitted and the gate rejected — something is wrong
    // and must be visible. A held candidate is the system working as designed.
    status: failed > 0 ? 'degraded' : 'ok',
    workUnits: published,
    held,
    failed,
    truncated,
  };
}
