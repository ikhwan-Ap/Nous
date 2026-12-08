/**
 * Coordinator lease acquisition, renewal, and release over
 * `orchestration_submissions` with project-scoped 2-arg PostgreSQL advisory
 * locks (REL-04).
 *
 * Extracted from architecture/src/lib/persistence/orchestration-submissions.ts (US-12a).
 */
import { withNousEventClient } from '../events/store.js';
import { ID_RE } from './orchestration-authority-validation.js';

export const PROJECT_SUBMISSIONS_LOCK_SQL =
  "SELECT pg_advisory_xact_lock(hashtext('nous:orchestration-submissions:v1'), hashtext($1))";

export type QueryClient = {
  query(sql: string, params?: unknown[]): Promise<{ rows: any[] }>;
};

export type CoordinatorLeaseIdentity = {
  projectId: string;
  planId: string;
  runId: string;
  generation: number;
};

export type CoordinatorLeaseGrant = {
  holderId: string;
  leaseEpoch: number;
  expiresAt: string;
};

export type CoordinatorLeaseResult =
  | {
      ok: true;
      status: 'acquired' | 'renewed' | 'released' | 'deduped';
      lease: CoordinatorLeaseGrant;
    }
  | { ok: false; error: string };

const MAX_LEASE_TTL_MS = 3_600_000;

export function validLeaseInput(
  input: CoordinatorLeaseIdentity & {
    holderId: string;
    leaseEpoch?: number;
    ttlMs?: number;
  },
): boolean {
  // typeof precedes ID_RE because RegExp.test stringifies: a missing runId would
  // otherwise be coerced to "undefined", which this character class accepts.
  return typeof input.projectId === 'string'
    && ID_RE.test(input.projectId)
    && typeof input.planId === 'string'
    && ID_RE.test(input.planId)
    && typeof input.runId === 'string'
    && ID_RE.test(input.runId)
    && typeof input.holderId === 'string'
    && ID_RE.test(input.holderId)
    && Number.isSafeInteger(input.generation)
    && input.generation >= 0
    && (input.leaseEpoch === undefined
      || (Number.isSafeInteger(input.leaseEpoch) && input.leaseEpoch >= 0))
    && (input.ttlMs === undefined
      || (Number.isSafeInteger(input.ttlMs)
        && input.ttlMs > 0
        && input.ttlMs <= MAX_LEASE_TTL_MS));
}

export function normalizeLease(row: Record<string, unknown>): CoordinatorLeaseGrant | null {
  const leaseEpoch = Number(row.lease_epoch);
  const expiresAt = row.lease_expires_at instanceof Date
    ? row.lease_expires_at.toISOString()
    : String(row.lease_expires_at ?? '');
  if (
    !ID_RE.test(String(row.lease_holder_id ?? ''))
    || !Number.isSafeInteger(leaseEpoch)
    || leaseEpoch < 1
    || !Number.isFinite(Date.parse(expiresAt))
  ) return null;
  return {
    holderId: String(row.lease_holder_id),
    leaseEpoch,
    expiresAt,
  };
}

async function withCoordinatorLease(
  identity: CoordinatorLeaseIdentity,
  opts: { databaseUrl?: string; client?: QueryClient },
  action: (client: QueryClient, current: Record<string, unknown>) => Promise<CoordinatorLeaseResult>,
): Promise<CoordinatorLeaseResult> {
  const result = await withNousEventClient(async (client) => {
    await client.query('BEGIN');
    try {
      await client.query(
        PROJECT_SUBMISSIONS_LOCK_SQL,
        [identity.projectId],
      );
      const selected = await client.query(
        `SELECT project_id, plan_id, run_id, generation, status,
                lease_holder_id, lease_epoch, lease_expires_at,
                lease_expires_at > clock_timestamp() AS lease_live
         FROM orchestration_submissions
         WHERE project_id = $1 AND plan_id = $2 AND status = 'active'
         FOR UPDATE`,
        [identity.projectId, identity.planId],
      );
      const current = selected.rows[0];
      if (
        !current
        || current.project_id !== identity.projectId
        || current.plan_id !== identity.planId
        || current.run_id !== identity.runId
        || Number(current.generation) !== identity.generation
      ) throw new Error('lease_not_found');
      const value = await action(client, current);
      await client.query('COMMIT');
      return value;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    }
  }, opts.databaseUrl ?? '', opts.client);
  return result.ok
    ? result.value
    : {
        ok: false,
        error: ['no_database_url', 'lease_not_found'].includes(result.error)
          ? result.error
          : 'lease_operation_failed',
      };
}

export async function acquireCoordinatorLease(
  input: CoordinatorLeaseIdentity & { holderId: string; ttlMs: number },
  opts: { databaseUrl?: string; client?: QueryClient } = {},
): Promise<CoordinatorLeaseResult> {
  if (!validLeaseInput(input)) return { ok: false, error: 'invalid_lease_identity' };
  return withCoordinatorLease(input, opts, async (client, current) => {
    const currentLease = normalizeLease(current);
    if (current.lease_live === true) {
      if (currentLease?.holderId === input.holderId) {
        return { ok: true, status: 'deduped', lease: currentLease };
      }
      return { ok: false, error: 'lease_held' };
    }
    const updated = await client.query(
      `UPDATE orchestration_submissions
       SET lease_holder_id = $1,
           lease_epoch = lease_epoch + 1,
           lease_expires_at = clock_timestamp() + ($2::integer * interval '1 millisecond'),
           updated_at = clock_timestamp()
       WHERE project_id = $3 AND plan_id = $4 AND run_id = $5
         AND generation = $6 AND status = 'active'
         AND (lease_holder_id IS NULL OR lease_expires_at <= clock_timestamp())
       RETURNING lease_holder_id, lease_epoch, lease_expires_at`,
      [input.holderId, input.ttlMs, input.projectId, input.planId, input.runId, input.generation],
    );
    const lease = updated.rows[0] && normalizeLease(updated.rows[0]);
    return lease
      ? { ok: true, status: 'acquired', lease }
      : { ok: false, error: 'lease_held' };
  });
}

export async function renewCoordinatorLease(
  input: CoordinatorLeaseIdentity & {
    holderId: string;
    leaseEpoch: number;
    ttlMs: number;
  },
  opts: { databaseUrl?: string; client?: QueryClient } = {},
): Promise<CoordinatorLeaseResult> {
  if (!validLeaseInput(input)) return { ok: false, error: 'invalid_lease_identity' };
  return withCoordinatorLease(input, opts, async (client, current) => {
    if (
      current.lease_live !== true
      || current.lease_holder_id !== input.holderId
      || Number(current.lease_epoch) !== input.leaseEpoch
    ) return { ok: false, error: 'lease_stale' };
    const updated = await client.query(
      `UPDATE orchestration_submissions
       SET lease_expires_at = clock_timestamp() + ($1::integer * interval '1 millisecond'),
           updated_at = clock_timestamp()
       WHERE project_id = $2 AND plan_id = $3 AND run_id = $4
         AND generation = $5 AND status = 'active'
         AND lease_holder_id = $6 AND lease_epoch = $7
         AND lease_expires_at > clock_timestamp()
       RETURNING lease_holder_id, lease_epoch, lease_expires_at`,
      [input.ttlMs, input.projectId, input.planId, input.runId, input.generation, input.holderId, input.leaseEpoch],
    );
    const lease = updated.rows[0] && normalizeLease(updated.rows[0]);
    return lease
      ? { ok: true, status: 'renewed', lease }
      : { ok: false, error: 'lease_stale' };
  });
}

export async function releaseCoordinatorLease(
  input: CoordinatorLeaseIdentity & { holderId: string; leaseEpoch: number },
  opts: { databaseUrl?: string; client?: QueryClient } = {},
): Promise<CoordinatorLeaseResult> {
  if (!validLeaseInput(input)) return { ok: false, error: 'invalid_lease_identity' };
  return withCoordinatorLease(input, opts, async (client, current) => {
    if (
      current.lease_live !== true
      || current.lease_holder_id !== input.holderId
      || Number(current.lease_epoch) !== input.leaseEpoch
    ) return { ok: false, error: 'lease_stale' };
    const previous = normalizeLease(current);
    if (!previous) return { ok: false, error: 'lease_stale' };
    const updated = await client.query(
      `UPDATE orchestration_submissions
       SET lease_holder_id = NULL, lease_expires_at = NULL,
           updated_at = clock_timestamp()
       WHERE project_id = $1 AND plan_id = $2 AND run_id = $3
         AND generation = $4 AND status = 'active'
         AND lease_holder_id = $5 AND lease_epoch = $6
         AND lease_expires_at > clock_timestamp()
       RETURNING lease_epoch`,
      [input.projectId, input.planId, input.runId, input.generation, input.holderId, input.leaseEpoch],
    );
    return updated.rows[0]
      ? { ok: true, status: 'released', lease: previous }
      : { ok: false, error: 'lease_stale' };
  });
}
