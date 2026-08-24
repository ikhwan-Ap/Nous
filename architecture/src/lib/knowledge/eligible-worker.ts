/**
 * K1 eligible-event consumer: the production caller of `enqueueKnowledgeJob`.
 *
 * `eligible-event.ts` announces that a finalized, current binding became
 * eligible. This lane consumes those announcements and drives
 * recheck -> classify -> durable enqueue. Together they close the seam that
 * made the K1 lane complete but unreachable.
 *
 * PROJECT SCOPE. The lane takes the REGISTERED SLUG and resolves it to
 * `projects.id` itself, exactly as the promoter and publication lanes do. It
 * deliberately does NOT accept a project id from its caller: the lifecycle
 * worker's `NOUS_PROJECT_ID` is a TEXT lifecycle key (a slug-like identifier
 * for events/state/locks), whereas `knowledge_jobs.project_id` is a UUID
 * foreign key to `projects(id)`. Those are two different identity spaces, and
 * feeding the former where the latter is required fails every real
 * `--lane all` run. Resolving from the slug is what keeps the two coherent.
 *
 * WHY STATE-BASED AND NOT A WATERMARK CURSOR. The other ledger lanes advance a
 * cursor by `nous_events.id`, and therefore need the settled-xid8 barrier from
 * `ledger-watermark.ts`: BIGSERIAL ids are allocated before commit, so a
 * cursor-advancing lane can step over an id that had not committed yet and
 * exclude it FOREVER.
 *
 * This lane deliberately does not advance a cursor, so that failure mode does
 * not exist here. Outstanding work is derived by ANTI-JOIN against the durable
 * `knowledge_jobs` state: an event is pending exactly while no job row exists
 * for its identity. A late-committing event becomes visible on a later pass and
 * is picked up then, because "has no job row" is still true — there is no
 * position it can fall behind.
 *
 * THE OTHER SIDE OF THAT COIN. An anti-join is a permanent trap for an event
 * that can never produce a job. The SELECT prefilters structural poison (wrong
 * jsonb type, wrong event version, non-canonical digest), but RESIDUAL poison —
 * a well-formed payload with an ineligible class, a bad size, an extra key, or
 * a mismatched project — is refused by the reader, not by SQL. Left alone it
 * would be reselected on every pass, occupy the bounded batch window, and
 * starve valid work. So a SETTLED refusal is recorded in
 * `knowledge_eligible_quarantine` and excluded by a second anti-join.
 *
 * A TRANSIENT failure is never quarantined: nothing durable was written, so the
 * event must stay pending. Quarantining it would silently drop real work.
 *
 * IDEMPOTENCE. Restart and replay are safe at three independent layers:
 *   1. the anti-joins hide events that already have a job or a dead letter;
 *   2. `enqueueKnowledgeJob` inserts `ON CONFLICT (job_id) DO NOTHING`;
 *   3. the event's own identity is derived, so one source identity is one event.
 * A second worker running concurrently can duplicate effort but not durable
 * state, which is why no advisory lock is taken.
 *
 * EXECUTION BOUNDARY. This lane spawns no host and selects no model, provider,
 * prompt, or tool. It asks the K1 worker to record durable eligibility and
 * reports counts. WHO executes the work remains the host's decision.
 */

import { withNousEventClient } from '../events/store.js';
import { normalizeProjectSlug } from '../persistence/project-ensure.js';
import { KNOWLEDGE_ELIGIBLE_EVENT_TYPE, KNOWLEDGE_ELIGIBLE_EVENT_VERSION, readKnowledgeEligibleEvent } from './eligible-event.js';
import { enqueueKnowledgeJob, type KnowledgeEnqueueResult } from './worker.js';
import type { EvidenceRecheckRequest } from './evidence-recheck.js';

export const KNOWLEDGE_ELIGIBLE_WORKER_CONTRACT_VERSION = 'k1_eligible_worker/v1' as const;

/** Canonical `projects.id` form, re-checked after resolution as defence in
 *  depth: `knowledge_jobs.project_id` is UUID, so a non-uuid scope could only
 *  ever raise at the database. */
const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const MAX_LIMIT = 500;

type QueryClient = {
  query(sql: string, params?: unknown[]): Promise<{ rows: any[]; rowCount?: number }>;
};

/**
 * Settled refusal reasons. Mirrors the CHECK on the quarantine table.
 *
 * Two absences are deliberate:
 *   * a TRANSIENT failure never lands here — nothing durable was written, so
 *     the event must stay pending and be retried;
 *   * there is no `cross_project` reason, because the selection binds
 *     `e.project_id = $1` and the reader echoes that same trusted column. An
 *     event from another project is never SELECTed in the first place, so a
 *     cross-project arm would be unreachable vocabulary. Isolation is enforced
 *     by the query and by the composite FK on `knowledge_jobs`, not by a
 *     quarantine label. A forged event that names a binding outside its own
 *     project is refused by the durable gate and recorded as
 *     `evidence_ineligible`, which is what actually happened to it.
 */
export type KnowledgeQuarantineReason =
  | 'event_ineligible'
  | 'evidence_ineligible';

export type KnowledgeEligibleWorkerDeps = {
  client?: QueryClient;
  enqueue?: (
    request: EvidenceRecheckRequest,
    opts?: { client?: QueryClient },
  ) => Promise<KnowledgeEnqueueResult>;
};

export type KnowledgeEligibleWorkerResult =
  | { ok: true; status: 'ok' | 'degraded'; workUnits: number; quarantined: number }
  | {
      ok: false;
      error: 'no_database_url' | 'invalid_worker_input' | 'project_not_registered' | 'knowledge_enqueue_failed';
    };

const RESOLVE_PROJECT_SQL = 'SELECT id FROM projects WHERE slug = $1 LIMIT 1';

/**
 * Pending eligible events for one project.
 *
 * The first anti-join is on the derived job identity's own inputs — project,
 * binding, digest — which is exactly `idx_knowledge_jobs_evidence`. A corrected
 * binding or changed digest does not match an existing row and is therefore
 * correctly still pending, which is what makes re-work reachable rather than
 * deduped away.
 *
 * The second anti-join excludes settled dead letters, so residual poison is
 * refused once rather than on every pass.
 *
 * The payload shape checks live in SQL as well as in
 * `readKnowledgeEligibleEvent` on purpose: the reader is the authority, but a
 * structurally poison row excluded here never consumes a slot in the batch.
 *
 * Ordered by id so the oldest eligible source is served first. `$1::uuid` casts
 * the RESOLVED parameter; `e.project_id` is compared as text and never cast,
 * because casting an arbitrary stored value would raise and stall the lane.
 */
const PENDING_SQL = `SELECT e.id, e.project_id, e.event_type, e.payload
  FROM nous_events e
 WHERE e.event_type = '${KNOWLEDGE_ELIGIBLE_EVENT_TYPE}'
   AND e.project_id = $1
   AND jsonb_typeof(e.payload) = 'object'
   AND e.payload->>'eventVersion' = '${KNOWLEDGE_ELIGIBLE_EVENT_VERSION}'
   AND e.payload->>'evidenceBindingId' IS NOT NULL
   AND e.payload->>'contentDigest' ~ '^[0-9a-f]{64}$'
   AND NOT EXISTS (
         SELECT 1 FROM knowledge_jobs j
          WHERE j.project_id = $1::uuid
            AND j.evidence_id = e.payload->>'evidenceBindingId'
            AND j.content_digest = e.payload->>'contentDigest'
       )
   AND NOT EXISTS (
         SELECT 1 FROM knowledge_eligible_quarantine q
          WHERE q.event_id = e.id
       )
 ORDER BY e.id
 LIMIT $2`;

/**
 * Record a settled refusal. Idempotent so two workers racing on the same poison
 * event both succeed, and bounded so no payload is ever copied here.
 */
const QUARANTINE_SQL = `INSERT INTO knowledge_eligible_quarantine (event_id, project_id, reason)
 VALUES ($1, $2::uuid, $3)
 ON CONFLICT (event_id) DO NOTHING`;

export async function projectPendingKnowledgeEligibility(
  input: { databaseUrl: string; registeredProjectSlug: string; limit: number },
  deps: KnowledgeEligibleWorkerDeps = {},
): Promise<KnowledgeEligibleWorkerResult> {
  if (!input || typeof input !== 'object') return { ok: false, error: 'invalid_worker_input' };
  if (!input.databaseUrl && !deps.client) return { ok: false, error: 'no_database_url' };
  // Slug validity is `project-ensure`'s to define, not this lane's. A second
  // regex here would be a fork of that authority: it could drift into rejecting
  // a slug the registry accepted (an unreachable project) or accepting one it
  // would not. Reusing the authoritative normalizer keeps exactly one
  // definition of a registered slug in the codebase.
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
  const enqueue = deps.enqueue
    ?? ((request: EvidenceRecheckRequest, opts?: { client?: QueryClient }) =>
      enqueueKnowledgeJob(request, { databaseUrl: input.databaseUrl, client: opts?.client as never }));

  const outcome = await withNousEventClient(async (client) => {
    // 1. Resolve the trusted scope BEFORE any statement is scoped by it.
    const resolved = await client.query(RESOLVE_PROJECT_SQL, [slug]);
    const projectId = resolved.rows?.[0]?.id ? String(resolved.rows[0].id) : '';
    if (!projectId || !UUID_RE.test(projectId)) {
      return { kind: 'unregistered' as const };
    }

    const quarantine = async (eventId: unknown, reason: KnowledgeQuarantineReason): Promise<void> => {
      // A malformed id can never be a valid BIGINT parameter; skip rather than
      // raise, since raising here would stall the very lane this protects.
      if (typeof eventId !== 'string' && typeof eventId !== 'number') return;
      if (!/^\d{1,19}$/.test(String(eventId))) return;
      await client.query(QUARANTINE_SQL, [String(eventId), projectId, reason]);
    };

    const pending = await client.query(PENDING_SQL, [projectId, limit]);
    let workUnits = 0;
    let quarantined = 0;

    for (const row of pending.rows ?? []) {
      const metadata = readKnowledgeEligibleEvent({
        // The TRUSTED project scope is the row's own column, never the payload.
        projectId: typeof row?.project_id === 'string' ? row.project_id : '',
        eventType: typeof row?.event_type === 'string' ? row.event_type : '',
        payload: row?.payload,
      });
      // Residual poison the SQL prefilter cannot express: ineligible class, bad
      // size, extra/missing key. Settled, so it is remembered and never
      // reselected.
      if (!metadata) {
        await quarantine(row?.id, 'event_ineligible');
        quarantined += 1;
        continue;
      }
      // No cross-project arm here: the selection binds `e.project_id = $1` and
      // the reader echoes that same trusted column, so `metadata.projectId` is
      // that value by construction. A comparison would be dead code, and a
      // quarantine reason for it would be vocabulary nothing can reach.
      // Isolation is the query's job and the composite FK's job.

      // The durable gate re-derives the receipt from lifecycle authority; this
      // lane asserts no verdict of its own and passes no expectedContext,
      // because §7 identity is re-read inside the recheck.
      const result = await enqueue({ metadata }, { client: client as QueryClient });
      if (result.ok) { workUnits += 1; continue; }
      if (result.status === 'ineligible') {
        // A settled refusal: the evidence moved on (superseded, revoked,
        // digest changed). Retrying cannot change it, so it is remembered.
        await quarantine(row?.id, 'evidence_ineligible');
        quarantined += 1;
        continue;
      }
      // Transient. Stop the batch and let the scheduler retry: the anti-join
      // re-offers this event next pass precisely because no row was written.
      // Deliberately NOT quarantined — that would discard real work.
      return { kind: 'failed' as const };
    }
    return { kind: 'ok' as const, workUnits, quarantined };
  }, input.databaseUrl ?? '', deps.client as never);

  if (!outcome.ok) {
    return { ok: false, error: outcome.error === 'no_database_url' ? 'no_database_url' : 'knowledge_enqueue_failed' };
  }
  if (outcome.value.kind === 'unregistered') return { ok: false, error: 'project_not_registered' };
  if (outcome.value.kind === 'failed') return { ok: false, error: 'knowledge_enqueue_failed' };
  const { workUnits, quarantined } = outcome.value;
  return {
    ok: true,
    // `degraded` keeps ok=true: the pass made correct progress, but a fully
    // quarantined batch must never look healthy.
    status: quarantined > 0 ? 'degraded' : 'ok',
    workUnits,
    quarantined,
  };
}
