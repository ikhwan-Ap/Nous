/**
 * K1 production worker: durable enqueue, one-winner lease, bounded completion.
 *
 * This is the PRODUCTION wiring for the K1 lane. `evidence-recheck.ts` produces
 * the trusted receipt, `eligibility.ts` grades it, `job-persistence.ts` decides
 * what that means for durable state, and this module is the only place that
 * actually writes. Each public function is one short transaction.
 *
 * EXECUTION BOUNDARY — the load-bearing claim of this file:
 *
 *   This worker emits a bounded `HostDispatchIntent` and stops. It does not
 *   spawn a model, harness, CLI, or process; it does not choose a provider,
 *   model, prompt, tool set, or temperature; it imports no adapter and holds no
 *   host handle. K1's job is to decide WHAT is eligible for bounded semantic
 *   work and to record that durably. WHO executes it, and with what, is the
 *   host's decision (AGENTS.md: "Host (Claude Code): owns agent loop, models,
 *   native tools, permissions"), and K2's contract to carry.
 *
 *   Nothing here reads or writes a prompt, transcript, stdout, stderr, source
 *   body, model request/response, or filesystem path. The durable row is typed
 *   metadata only; the intent carries source identity only.
 *
 * Concurrency: the lease is taken with `SELECT ... FOR UPDATE` inside a
 * transaction, and every mutating statement re-states the full fence in its
 * WHERE clause. Liveness is always `lease_expires_at > clock_timestamp()` —
 * the DATABASE clock, never a worker's, so a worker with a skewed or paused
 * clock cannot believe it still holds an expired lease.
 */

import { withNousEventClient } from '../events/store.js';
import {
  planKnowledgeJobEnqueue,
  planKnowledgeJobCompletion,
  planKnowledgeJobLeaseAcquire,
  toSizeBytes,
  KNOWLEDGE_JOB_CONTRACT_VERSION,
  type KnowledgeJobRow,
} from './job-persistence.js';
import {
  recheckCurrentEvidence,
  type EvidenceRecheckClient,
  type EvidenceRecheckDeps,
  type EvidenceRecheckRequest,
} from './evidence-recheck.js';
import type { HostDispatchIntent, K1IneligibleReason } from './eligibility.js';

export { KNOWLEDGE_JOB_CONTRACT_VERSION };

/** Structural read/write seam: a pooled client, a transaction client, or a
 *  test double. Matches `EvidenceRecheckClient` so one client serves both. */
export type KnowledgeJobClient = EvidenceRecheckClient;

type Opts = { databaseUrl?: string; client?: KnowledgeJobClient };

/** Bounded default lease TTL. Long enough for bounded semantic work, short
 *  enough that a crashed worker's job returns to the queue promptly. */
export const KNOWLEDGE_JOB_DEFAULT_LEASE_TTL_MS = 300_000;
const MAX_LEASE_TTL_MS = 3_600_000;

/** Columns read back for a fencing decision. `lease_live` is computed by the
 *  DATABASE so no worker clock participates in the liveness verdict. */
const JOB_COLUMNS = `job_id, project_id, evidence_id, content_digest, size_bytes,
       source_class, schema_version, state, generation, lease_holder_id,
       lease_epoch, attempts,
       lease_expires_at > clock_timestamp() AS lease_live`;

/** The exact shape `job-persistence` predicates expect: typed columns plus the
 *  database's liveness verdict, and deliberately NOT `lease_expires_at` itself
 *  (a raw timestamp invites a worker-clock comparison). */
function fenceRow(row: Record<string, unknown>): Record<string, unknown> {
  return {
    job_id: row.job_id,
    project_id: row.project_id,
    evidence_id: row.evidence_id,
    content_digest: row.content_digest,
    size_bytes: row.size_bytes,
    source_class: row.source_class,
    schema_version: Number(row.schema_version),
    state: row.state,
    generation: row.generation,
    lease_holder_id: row.lease_holder_id ?? null,
    lease_epoch: row.lease_epoch,
    lease_live: row.lease_live === true,
    attempts: row.attempts,
  };
}

export type KnowledgeEnqueueResult =
  | {
      ok: true;
      contractVersion: typeof KNOWLEDGE_JOB_CONTRACT_VERSION;
      status: 'enqueued' | 'deduped';
      row: KnowledgeJobRow;
      hostDispatchIntent: HostDispatchIntent;
    }
  | {
      ok: false;
      contractVersion: typeof KNOWLEDGE_JOB_CONTRACT_VERSION;
      status: 'ineligible';
      reason: K1IneligibleReason;
      hostDispatchIntent: null;
    }
  | {
      ok: false;
      contractVersion: typeof KNOWLEDGE_JOB_CONTRACT_VERSION;
      status: 'failed';
      error: string;
      hostDispatchIntent: null;
    };

/**
 * Recheck one accepted source and, ONLY if it is still verified and eligible,
 * enqueue exactly one durable job.
 *
 * Order is load-bearing and is what the "ineligible creates no row" requirement
 * actually means: the recheck and the eligibility gate both run BEFORE any
 * INSERT is composed. An ineligible source returns here without a statement
 * ever being sent, so there is no row to roll back and no dispatch to retract.
 *
 * The INSERT is `ON CONFLICT DO NOTHING` on the derived job identity, so an
 * exact retry is inert — idempotency comes from the identity itself, not from a
 * dedupe column. A changed digest/size/binding/class derives a different
 * job_id and therefore inserts a NEW row rather than mutating the old one.
 */
export async function enqueueKnowledgeJob(
  request: EvidenceRecheckRequest,
  opts: Opts = {},
  deps: EvidenceRecheckDeps = {},
): Promise<KnowledgeEnqueueResult> {
  const ineligible = (reason: K1IneligibleReason): KnowledgeEnqueueResult => ({
    ok: false,
    contractVersion: KNOWLEDGE_JOB_CONTRACT_VERSION,
    status: 'ineligible',
    reason,
    hostDispatchIntent: null,
  });

  const result = await withNousEventClient(async (client) => {
    // 1. Trusted recheck against durable authority. Reads only; no write yet.
    const recheck = await recheckCurrentEvidence(request, client as KnowledgeJobClient, deps);
    // 2. The fail-closed gate decides. No row is composed unless it admits.
    const plan = planKnowledgeJobEnqueue({ metadata: request?.metadata, recheck });
    if (!plan.enqueue) return { kind: 'ineligible' as const, reason: plan.reason };

    // 3. Only now does anything durable happen.
    const row = plan.row;
    const inserted = await client.query(
      `INSERT INTO knowledge_jobs (
         job_id, project_id, evidence_id, content_digest, size_bytes,
         source_class, schema_version, state, generation, lease_epoch, attempts
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending', 1, 0, 0)
       ON CONFLICT (job_id) DO NOTHING
       RETURNING job_id`,
      [row.jobId, row.projectId, row.evidenceId, row.contentDigest,
        row.sizeBytes, row.sourceClass, row.schemaVersion],
    );
    return {
      kind: 'ok' as const,
      // No RETURNING row means the identity was already present: an exact
      // retry, which is inert by design rather than an error. `rows.length` is
      // used rather than `rowCount` because the shared client seam only
      // guarantees `rows`, and DO NOTHING returns an empty set either way.
      status: (inserted.rows?.length ?? 0) > 0
        ? ('enqueued' as const)
        : ('deduped' as const),
      row,
      intent: plan.hostDispatchIntent,
    };
  }, opts.databaseUrl ?? '', opts.client as never);

  if (!result.ok) {
    return {
      ok: false,
      contractVersion: KNOWLEDGE_JOB_CONTRACT_VERSION,
      status: 'failed',
      // The driver error is not propagated: it can carry a connection string or
      // host detail, and this lane must not become a raw sink.
      error: result.error === 'no_database_url' ? 'no_database_url' : 'enqueue_failed',
      hostDispatchIntent: null,
    };
  }
  if (result.value.kind === 'ineligible') return ineligible(result.value.reason);
  return {
    ok: true,
    contractVersion: KNOWLEDGE_JOB_CONTRACT_VERSION,
    status: result.value.status,
    row: result.value.row,
    hostDispatchIntent: result.value.intent,
  };
}

export type KnowledgeLeaseResult =
  | {
      ok: true;
      jobId: string;
      holderId: string;
      leaseEpoch: number;
      generation: number;
      expiresAt: string;
    }
  | { ok: false; error: string };

/**
 * Claim one job for bounded work. Exactly one concurrent caller wins.
 *
 * The row is pinned with `FOR UPDATE` before the fence is evaluated, so two
 * workers racing on the same job serialize rather than both reading a free
 * lease. The UPDATE then re-states the ENTIRE fence — project, job, generation,
 * claimable state, and "unheld or expired" — so even if the pin were lost the
 * statement could not grant a second live lease.
 *
 * Acquiring bumps `lease_epoch` unconditionally, including on takeover of an
 * expired lease. That is what makes the previous holder's epoch permanently
 * stale: it can never satisfy the completion fence again, so its late write is
 * refused rather than silently overwriting the new holder's work.
 */
export async function acquireKnowledgeJobLease(
  input: { projectId: string; jobId: string; holderId: string; ttlMs?: number },
  opts: Opts = {},
): Promise<KnowledgeLeaseResult> {
  const ttlMs = input?.ttlMs ?? KNOWLEDGE_JOB_DEFAULT_LEASE_TTL_MS;
  if (!Number.isSafeInteger(ttlMs) || ttlMs <= 0 || ttlMs > MAX_LEASE_TTL_MS) {
    return { ok: false, error: 'invalid_lease_ttl' };
  }

  const result = await withNousEventClient(async (client) => {
    await client.query('BEGIN');
    try {
      const selected = await client.query(
        `SELECT ${JOB_COLUMNS} FROM knowledge_jobs
          WHERE job_id = $1 AND project_id = $2
          FOR UPDATE`,
        [input.jobId, input.projectId],
      );
      const current = selected.rows?.[0];
      // Absent, or present only in ANOTHER project — both read as not found
      // rather than leaking that the id exists elsewhere.
      if (!current) {
        await client.query('ROLLBACK');
        return { ok: false as const, error: 'job_not_found' };
      }
      const plan = planKnowledgeJobLeaseAcquire({
        row: fenceRow(current),
        holderId: input.holderId,
        projectId: input.projectId,
        jobId: input.jobId,
      });
      if (!plan.ok) {
        await client.query('ROLLBACK');
        return { ok: false as const, error: plan.error };
      }
      const updated = await client.query(
        `UPDATE knowledge_jobs
            SET lease_holder_id = $1,
                lease_epoch = lease_epoch + 1,
                lease_expires_at = clock_timestamp() + ($2::bigint * interval '1 millisecond'),
                state = 'leased',
                attempts = attempts + 1,
                updated_at = clock_timestamp()
          WHERE job_id = $3 AND project_id = $4 AND generation = $5
            AND state IN ('pending', 'leased')
            AND (lease_holder_id IS NULL OR lease_expires_at <= clock_timestamp())
          RETURNING lease_epoch, generation, lease_expires_at`,
        [input.holderId, ttlMs, input.jobId, input.projectId, plan.generation],
      );
      const row = updated.rows?.[0];
      if (!row) {
        await client.query('ROLLBACK');
        return { ok: false as const, error: 'lease_held' };
      }
      await client.query('COMMIT');
      const expiresAt = row.lease_expires_at instanceof Date
        ? row.lease_expires_at.toISOString()
        : String(row.lease_expires_at ?? '');
      return {
        ok: true as const,
        jobId: input.jobId,
        holderId: input.holderId,
        leaseEpoch: Number(row.lease_epoch),
        generation: Number(row.generation),
        expiresAt,
      };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    }
  }, opts.databaseUrl ?? '', opts.client as never);

  return result.ok
    ? result.value
    : { ok: false, error: result.error === 'no_database_url' ? 'no_database_url' : 'lease_failed' };
}

/**
 * Close a job. Refused unless the caller still holds the CURRENT lease.
 *
 * Both the pure fence and the UPDATE's WHERE clause require holder AND epoch
 * AND live expiry. A worker that stalled past its expiry — and whose job was
 * therefore taken over at a higher epoch — fails both, so a stale completion
 * cannot overwrite the current holder's outcome.
 *
 * The cursor advance shares this transaction: position and outcome commit
 * together or not at all, so a restart never sees a job closed with the cursor
 * left behind (or the reverse).
 */
export async function completeKnowledgeJob(
  input: {
    projectId: string;
    jobId: string;
    holderId: string;
    leaseEpoch: number;
    outcome: 'completed' | 'failed';
  },
  opts: Opts = {},
): Promise<{ ok: true; state: 'completed' | 'failed' } | { ok: false; error: string }> {
  const result = await withNousEventClient(async (client) => {
    await client.query('BEGIN');
    try {
      const selected = await client.query(
        `SELECT ${JOB_COLUMNS} FROM knowledge_jobs
          WHERE job_id = $1 AND project_id = $2
          FOR UPDATE`,
        [input.jobId, input.projectId],
      );
      const current = selected.rows?.[0];
      if (!current) {
        await client.query('ROLLBACK');
        return { ok: false as const, error: 'job_not_found' };
      }
      const plan = planKnowledgeJobCompletion({
        row: fenceRow(current),
        holderId: input.holderId,
        leaseEpoch: input.leaseEpoch,
        projectId: input.projectId,
        jobId: input.jobId,
        outcome: input.outcome,
      });
      if (!plan.ok) {
        await client.query('ROLLBACK');
        return { ok: false as const, error: plan.error };
      }
      const updated = await client.query(
        `UPDATE knowledge_jobs
            SET state = $1,
                lease_holder_id = NULL,
                lease_expires_at = NULL,
                updated_at = clock_timestamp()
          WHERE job_id = $2 AND project_id = $3
            AND lease_holder_id = $4 AND lease_epoch = $5
            AND lease_expires_at > clock_timestamp()
            AND state = 'leased'
          RETURNING state`,
        [plan.state, input.jobId, input.projectId, input.holderId, input.leaseEpoch],
      );
      if (!updated.rows?.[0]) {
        await client.query('ROLLBACK');
        return { ok: false as const, error: 'lease_stale' };
      }
      // Durable restart position, atomic with the outcome above.
      await client.query(
        `INSERT INTO knowledge_job_cursor (project_id, last_job_id, last_completed_at, processed_count)
         VALUES ($1, $2, clock_timestamp(), 1)
         ON CONFLICT (project_id) DO UPDATE
           SET last_job_id = EXCLUDED.last_job_id,
               last_completed_at = EXCLUDED.last_completed_at,
               processed_count = knowledge_job_cursor.processed_count + 1,
               updated_at = clock_timestamp()`,
        [input.projectId, input.jobId],
      );
      await client.query('COMMIT');
      return { ok: true as const, state: plan.state };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    }
  }, opts.databaseUrl ?? '', opts.client as never);

  return result.ok
    ? result.value
    : { ok: false, error: result.error === 'no_database_url' ? 'no_database_url' : 'completion_failed' };
}

/**
 * Bounded restart position for one project. Read-only.
 *
 * Reported for visibility and bounded resumption ONLY. Job selection is
 * state-based (see the cursor rationale in the 2026-09-02 migration), so this
 * value never filters work and a job committed after the cursor advanced is
 * still picked up on the next pass.
 */
export async function readKnowledgeJobCursor(
  projectId: string,
  opts: Opts = {},
): Promise<
  | { ok: true; projectId: string; lastJobId: string | null; processedCount: number }
  | { ok: false; error: string }
> {
  const result = await withNousEventClient(async (client) => {
    const res = await client.query(
      `SELECT project_id, last_job_id, processed_count
         FROM knowledge_job_cursor WHERE project_id = $1`,
      [projectId],
    );
    const row = res.rows?.[0];
    // A project that has completed nothing yet is a zeroed position, not an
    // error: the lane bootstraps rather than failing on first run.
    if (!row) return { ok: true as const, projectId, lastJobId: null, processedCount: 0 };
    return {
      ok: true as const,
      projectId,
      lastJobId: row.last_job_id === null || row.last_job_id === undefined
        ? null
        : String(row.last_job_id),
      processedCount: toSizeBytes(row.processed_count) ?? 0,
    };
  }, opts.databaseUrl ?? '', opts.client as never);

  return result.ok
    ? result.value
    : { ok: false, error: result.error === 'no_database_url' ? 'no_database_url' : 'cursor_read_failed' };
}
