/**
 * PostgreSQL adapter for K2 crash-safe capsule dispatch identity.
 *
 * `k2-transport.ts` owns no schema by design: it reads and writes capsule
 * identity through INJECTED `readExpectedCapsule` / `recordCapsuleIdentity`
 * callbacks, and its closing ponytail names the gap this module closes —
 * "until K1 persists capsule identity, ... durability is only as strong as that
 * implementation". `2026-09-03_knowledge_capsule_identity.sql` supplies the
 * table; this module is the fenced adapter over it.
 *
 * It IMPLEMENTS the injected contract exactly — same method names, same
 * argument shapes, same `duplicate` semantics — so the transport's proven
 * conflict/replay behaviour carries over unchanged. It invents no parallel
 * vocabulary and adds no method the transport does not already call.
 *
 * THE LEASE IS RE-CHECKED IN THE DATABASE, NOT TRUSTED FROM THE CALLER.
 *
 *   This is the load-bearing property. The transport's `reconcile` compares a
 *   stored attempt against the attempt the CALLER declared, which is exactly
 *   right for detecting a straggler that knows it is old — but a straggler that
 *   has been EVICTED does not know it. It still believes it holds the lease and
 *   will happily declare a higher attempt.
 *
 *   So the write reads its fence from the live `knowledge_jobs` row in the same
 *   statement: `INSERT ... SELECT FROM knowledge_jobs WHERE lease_holder_id =
 *   the declared leaseId AND state = 'leased' AND lease_expires_at >
 *   clock_timestamp()`. The epoch and generation stamped onto the capsule row
 *   are COPIED from that row, never from the caller. An evicted holder's SELECT
 *   yields no row, so the INSERT writes nothing and is rejected as
 *   `lease_not_current` — it cannot stamp itself current by asserting a number.
 *
 *   Liveness is always the DATABASE clock. A worker with a skewed or paused
 *   clock cannot believe it still holds an expired lease.
 *
 * ONE STATEMENT, NOT A TRANSACTION. The fenced write is a single INSERT ...
 * SELECT ... ON CONFLICT DO UPDATE, so its lease check, its identity check, and
 * its write are one atomic unit under a single snapshot. This matters because
 * the injected client may be a pooled `pg.Pool`, where each `query()` call
 * checks out a DIFFERENT connection: a hand-rolled BEGIN/COMMIT would silently
 * span connections and fence nothing. Atomicity here is a property of the
 * statement, so it holds for a pool, a dedicated client, and a transaction
 * client alike.
 *
 * Conflict never overwrites. An exact retry dedupes on the primary key; a
 * DIFFERENT capsule for the same (project, job, operation) is refused as
 * `capsule_identity_conflict` even under a valid newer lease, because the
 * operation was already answered by other bytes. The `DO UPDATE ... WHERE`
 * clause re-states capsule agreement AND strict attempt advance, so only the
 * fence columns can ever move, and only forward — the migration's trigger
 * enforces the same rule at the database level, so this is the matching
 * application-side fence rather than the only one.
 *
 * NO BODY, NO PATH. The durable row is thirteen columns of identity, digest,
 * version, bounded integer, and timestamp. `projectSlug`, `evidenceId`, and
 * `sourceClass` arrive on the record because the transport's type carries them
 * for the DISPATCH, and are deliberately NOT persisted: the slug is host-facing
 * naming, and the evidence id and class already live on the referenced
 * `knowledge_jobs` row, where the composite FK guarantees they belong to this
 * project. Storing them again would duplicate authority that can then drift.
 *
 * ponytail: identity persistence only. This module binds no adapter, contacts
 * no host, and promotes no proposal; the remaining K2 ceiling is a genuine H0
 * harness adapter.
 */

import type {
  CapsuleIdentityRecord,
  ExpectedCapsuleRef,
  K2TransportPersistence,
  RecordCapsuleIdentityResult,
  StoredCapsuleIdentity,
} from './k2-transport.js';

export const KNOWLEDGE_CAPSULE_PERSISTENCE_CONTRACT = 'knowledge_capsule_persistence/v1' as const;

/**
 * The EXACT durable columns, frozen. The acceptance suite asserts the applied
 * table against this list, so a fourteenth column cannot appear in PostgreSQL
 * without failing here first — which is what keeps "no raw sink" a structural
 * property rather than a review convention.
 */
export const KNOWLEDGE_CAPSULE_IDENTITY_COLUMNS = [
  'project_id', 'job_id', 'operation_id',
  'capsule_id', 'capsule_digest',
  'source_digest', 'schema_version', 'capsule_contract_version',
  'lease_id', 'attempt', 'lease_epoch', 'generation',
  'recorded_at',
] as const;

/** Closed rejection vocabulary. A caller branches on these; it never parses text. */
export type CapsuleIdentityError =
  | 'invalid_capsule_identity'
  | 'job_not_found'
  | 'lease_not_current'
  | 'capsule_identity_conflict'
  | 'record_failed';

/**
 * `superseded` is reported distinctly from `recorded` because they are
 * different durable facts: one is a first dispatch, the other replaced a live
 * fence. The transport's own contract admits only `recorded | duplicate`, and
 * `createK2TransportPersistence` narrows it there.
 */
export type RecordCapsuleIdentityOutcome =
  | { ok: true; status: 'recorded' | 'duplicate' | 'superseded'; stored: StoredCapsuleIdentity }
  | { ok: false; error: CapsuleIdentityError };

type QueryClient = {
  query(sql: string, params?: unknown[]): Promise<{ rows: any[]; rowCount?: number }>;
};

const ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const CAPSULE_ID_RE = /^kcap_[0-9a-f]{32}$/;
const JOB_ID_RE = /^job_[0-9a-f]{32}$/;
const VERSION_RE = /^[A-Za-z0-9_./:-]{1,64}$/;
/** Mirrors the transport's own ceiling: an unbounded counter is a retry loop. */
const MAX_ATTEMPT = 1_000;

/** `INTEGER`/`BIGINT` may arrive from `pg` as a string. A silent NaN must never
 *  compare equal to a real fence value, so the coercion fails closed. */
function toCount(value: unknown): number | null {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value >= 0 ? value : null;
  if (typeof value === 'string' && /^\d{1,15}$/.test(value)) return Number(value);
  return null;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/**
 * Structural gate over the bounded identity the transport hands over. Every
 * field is an identity, a digest, a version, or a bounded integer — a shape
 * that fails here never reaches a statement.
 */
function validIdentity(value: unknown): value is CapsuleIdentityRecord {
  if (!isPlainRecord(value)) return false;
  return (
    typeof value.projectId === 'string' && ID_RE.test(value.projectId)
    && typeof value.jobId === 'string' && JOB_ID_RE.test(value.jobId)
    && typeof value.operationIdempotencyKey === 'string' && ID_RE.test(value.operationIdempotencyKey)
    && typeof value.capsuleId === 'string' && CAPSULE_ID_RE.test(value.capsuleId)
    && typeof value.capsuleDigest === 'string' && SHA256_RE.test(value.capsuleDigest)
    && typeof value.sourceDigest === 'string' && SHA256_RE.test(value.sourceDigest)
    && typeof value.capsuleContractVersion === 'string' && VERSION_RE.test(value.capsuleContractVersion)
    && typeof value.leaseId === 'string' && ID_RE.test(value.leaseId)
    && typeof value.attempt === 'number' && Number.isSafeInteger(value.attempt)
    && value.attempt >= 1 && value.attempt <= MAX_ATTEMPT
  );
}

function validRef(value: unknown): value is ExpectedCapsuleRef {
  if (!isPlainRecord(value)) return false;
  return (
    typeof value.projectId === 'string' && ID_RE.test(value.projectId)
    && typeof value.jobId === 'string' && JOB_ID_RE.test(value.jobId)
    && typeof value.operationIdempotencyKey === 'string' && ID_RE.test(value.operationIdempotencyKey)
  );
}

/**
 * Map a durable row to the transport's read shape.
 *
 * A row that fails this gate is reported as ABSENT rather than repaired: a
 * partially readable identity would let the transport grade a result against a
 * capsule it cannot actually confirm was dispatched.
 */
function toStored(row: unknown): StoredCapsuleIdentity | null {
  if (!isPlainRecord(row)) return null;
  const attempt = toCount(row.attempt);
  if (
    attempt === null || attempt < 1
    || typeof row.project_id !== 'string'
    || typeof row.job_id !== 'string' || !JOB_ID_RE.test(row.job_id)
    || typeof row.operation_id !== 'string' || !ID_RE.test(row.operation_id)
    || typeof row.capsule_id !== 'string' || !CAPSULE_ID_RE.test(row.capsule_id)
    || typeof row.capsule_digest !== 'string' || !SHA256_RE.test(row.capsule_digest)
    || typeof row.lease_id !== 'string' || !ID_RE.test(row.lease_id)
  ) return null;
  return {
    projectId: row.project_id,
    jobId: row.job_id,
    leaseId: row.lease_id,
    attempt,
    operationIdempotencyKey: row.operation_id,
    capsuleId: row.capsule_id,
    capsuleDigest: row.capsule_digest,
  };
}

const READ_COLUMNS = 'project_id, job_id, operation_id, capsule_id, capsule_digest, lease_id, attempt';

/**
 * Read the capsule identity recorded for one bounded operation.
 *
 * Project-scoped: an operation belonging to another project reads as absent
 * rather than as someone else's dispatch. `null` is the honest answer for both
 * "nothing recorded" and "unreadable" — the transport treats absence as
 * `capsule_not_dispatched` and refuses to grade, which is fail-closed, whereas
 * a fabricated identity would be a lie it acts on.
 */
export async function readExpectedCapsule(
  client: QueryClient,
  ref: ExpectedCapsuleRef,
): Promise<StoredCapsuleIdentity | null> {
  if (!validRef(ref)) return null;
  try {
    const result = await client.query(
      `SELECT ${READ_COLUMNS}
         FROM knowledge_capsule_identity
        WHERE project_id = $1::uuid AND job_id = $2::text AND operation_id = $3::text`,
      [ref.projectId, ref.jobId, ref.operationIdempotencyKey],
    );
    return toStored(result.rows?.[0]) ?? null;
  } catch {
    // The driver error is discarded on purpose: it can carry a connection
    // string or host detail, and this lane must not become a raw sink.
    return null;
  }
}

/**
 * The whole fenced write, as ONE atomic statement.
 *
 * The `SELECT` is the lease fence: it yields a row only when the declared
 * holder is the CURRENT live holder of this exact job in this exact project, so
 * an evicted or absent holder inserts nothing at all. `lease_epoch` and
 * `generation` are projected FROM that row, which is what makes the stamped
 * fence the database's fact rather than the caller's claim.
 *
 * The `DO UPDATE ... WHERE` is the identity fence: it permits an update only
 * when the stored capsule AGREES and the incoming attempt is STRICTLY newer.
 * A disagreeing capsule and a non-advancing attempt both fall through to no
 * row, which `classifyNoWrite` then separates — they are very different facts.
 *
 * `xmax = 0` is true only for a freshly inserted tuple, so it distinguishes a
 * first dispatch from a supersession without a second round trip.
 *
 * EVERY parameter carries an explicit cast. In a bare `INSERT ... SELECT $1,
 * ...` the placeholders sit in a SELECT list rather than in a VALUES row, so
 * PostgreSQL does not infer their types from the target columns the way it
 * would for a plain INSERT. An uncast `$1` compared against a `uuid` column and
 * an uncast `$9` compared against `integer` are the two that actually bite:
 * `pg` sends both as text, and the resolution that follows is the server's to
 * choose, not this statement's to state. Naming the types makes the plan
 * deterministic and turns a malformed project id into an immediate cast error
 * instead of a silently non-matching comparison — which, in a fenced write
 * whose whole job is to match the live lease row, would read as "no lease".
 */
const FENCED_WRITE_SQL = `
  INSERT INTO knowledge_capsule_identity (
    project_id, job_id, operation_id, capsule_id, capsule_digest,
    source_digest, schema_version, capsule_contract_version,
    lease_id, attempt, lease_epoch, generation, recorded_at
  )
  SELECT $1::uuid, $2::text, $3::text, $4::text, $5::text, $6::text, 1,
         $7::text, $8::text, $9::int,
         j.lease_epoch, j.generation, clock_timestamp()
    FROM knowledge_jobs j
   WHERE j.job_id = $2::text
     AND j.project_id = $1::uuid
     AND j.lease_holder_id = $8::text
     AND j.state = 'leased'
     AND j.lease_expires_at > clock_timestamp()
  ON CONFLICT (project_id, job_id, operation_id) DO UPDATE
    SET lease_id = EXCLUDED.lease_id,
        attempt = EXCLUDED.attempt,
        lease_epoch = EXCLUDED.lease_epoch,
        generation = EXCLUDED.generation,
        recorded_at = clock_timestamp()
    WHERE knowledge_capsule_identity.capsule_id = EXCLUDED.capsule_id
      AND knowledge_capsule_identity.capsule_digest = EXCLUDED.capsule_digest
      AND knowledge_capsule_identity.attempt < EXCLUDED.attempt
  RETURNING ${READ_COLUMNS}, (xmax = 0) AS inserted
`;

/**
 * Explain a fenced write that wrote nothing.
 *
 * Purely diagnostic: the write already did or did not happen atomically above,
 * and nothing here changes durable state. It exists because a single statement
 * cannot report WHICH fence refused it, and the three answers demand different
 * caller behaviour — a conflict is a bug in the caller's capsule derivation, a
 * duplicate is success, and a stale lease means stop working entirely.
 *
 * Read in the order the fences apply, so a row that fails two of them is
 * reported as the more specific failure.
 *
 * These reads are NOT part of the fenced write's snapshot, so a concurrent
 * writer can change the row between the refusal and this explanation. That is
 * acceptable precisely because the outcome is already decided: this call cannot
 * write, cannot retry, and cannot turn a refusal into a success. The only
 * effect of losing such a race is a less apt reason code on an operation that
 * failed either way — for instance a takeover landing here would report
 * `lease_not_current`, which is exactly what happened. Making it snapshot-exact
 * would mean holding a transaction open across the whole classification to
 * sharpen an error message.
 */
async function classifyNoWrite(
  client: QueryClient,
  identity: CapsuleIdentityRecord,
): Promise<RecordCapsuleIdentityOutcome> {
  const existing = await client.query(
    `SELECT ${READ_COLUMNS}
       FROM knowledge_capsule_identity
      WHERE project_id = $1::uuid AND job_id = $2::text AND operation_id = $3::text`,
    [identity.projectId, identity.jobId, identity.operationIdempotencyKey],
  );
  const raw = existing.rows?.[0];

  if (raw) {
    const stored = toStored(raw);
    // A row that exists but is not structurally readable is refused, never
    // overwritten: overwriting would destroy the record of what was actually
    // dispatched, and trusting it would grade against an unconfirmed capsule.
    if (!stored) return { ok: false, error: 'capsule_identity_conflict' };
    // Identity disagreement is a conflict at ANY attempt, so a newer lease can
    // never launder a substitution of the capsule this operation was answered by.
    if (stored.capsuleId !== identity.capsuleId || stored.capsuleDigest !== identity.capsuleDigest) {
      return { ok: false, error: 'capsule_identity_conflict' };
    }
    // Agreeing identity, not newer: an exact retry. Inert by design — nothing
    // was written, so `recorded_at` still names the dispatch that happened.
    if (identity.attempt <= stored.attempt) {
      return { ok: true, status: 'duplicate', stored };
    }
    // Agreeing and strictly newer, yet nothing was written: the ONLY remaining
    // refusal is the lease fence, so this caller no longer holds the job.
    return { ok: false, error: 'lease_not_current' };
  }

  // Nothing recorded at all, so the lease SELECT produced no row. Distinguish
  // "not this caller's job" from "no longer this caller's lease": the first is
  // a scoping error, the second is an eviction.
  const job = await client.query(
    'SELECT 1 AS present FROM knowledge_jobs WHERE job_id = $1::text AND project_id = $2::uuid',
    [identity.jobId, identity.projectId],
  );
  // Absent, or present only in ANOTHER project — both read as not found rather
  // than leaking that the id exists elsewhere.
  return job.rows?.[0]
    ? { ok: false, error: 'lease_not_current' }
    : { ok: false, error: 'job_not_found' };
}

/**
 * Record the capsule identity for one bounded dispatch, fenced by the CURRENT
 * lease.
 *
 * Idempotent on the identity, not on a timestamp: an exact retry writes
 * nothing and reports `duplicate`. A conflicting capsule is refused and never
 * overwrites. A strictly newer attempt supersedes IN PLACE — moving only the
 * fence columns — and only while the declaring holder still holds a live lease.
 */
export async function recordCapsuleIdentity(
  client: QueryClient,
  identity: CapsuleIdentityRecord,
): Promise<RecordCapsuleIdentityOutcome> {
  if (!validIdentity(identity)) return { ok: false, error: 'invalid_capsule_identity' };

  try {
    const result = await client.query(FENCED_WRITE_SQL, [
      identity.projectId, identity.jobId, identity.operationIdempotencyKey,
      identity.capsuleId, identity.capsuleDigest, identity.sourceDigest,
      identity.capsuleContractVersion, identity.leaseId, identity.attempt,
    ]);
    const row = result.rows?.[0];
    if (!row) return await classifyNoWrite(client, identity);

    const stored = toStored(row);
    // The statement wrote a row that does not read back cleanly. Reporting
    // success would hand the transport an identity it cannot rely on.
    if (!stored) return { ok: false, error: 'record_failed' };
    return { ok: true, status: row.inserted === true ? 'recorded' : 'superseded', stored };
  } catch {
    // The driver error is not propagated: it may carry a connection string or
    // host detail. The transport reduces this to `persistence_failed` anyway.
    return { ok: false, error: 'record_failed' };
  }
}

/**
 * Bind the transport's injected persistence seam to a PostgreSQL client.
 *
 * The client is supplied by the caller (pool, transaction client, or double);
 * this module opens no connection and reads no environment, so the authority
 * boundary cannot drift into the K2 lane.
 *
 * The transport's contract has no error channel on either method: a read
 * returns `StoredCapsuleIdentity | null`, and a write returns a result or
 * THROWS. So a refusal is thrown here, and the transport already reduces a
 * thrown persistence error to its closed `persistence_failed` reason with the
 * message discarded. The thrown value carries a bare closed code — never a
 * driver message — so nothing crossing this boundary can leak a connection
 * string, credential, or host path even if a future caller did log it.
 *
 * `superseded` maps to `recorded` because the transport's contract admits only
 * `recorded | duplicate`. That is the honest mapping: a supersession DID write
 * this attempt's identity, so it is not a replay, and the transport's
 * `replayed` flag correctly reports false.
 */
export function createK2TransportPersistence(client: QueryClient): K2TransportPersistence {
  return {
    readExpectedCapsule: (ref) => readExpectedCapsule(client, ref),
    async recordCapsuleIdentity(identity): Promise<RecordCapsuleIdentityResult> {
      const outcome = await recordCapsuleIdentity(client, identity);
      if (!outcome.ok) throw new Error(outcome.error);
      return {
        status: outcome.status === 'duplicate' ? 'duplicate' : 'recorded',
        stored: outcome.stored,
      };
    },
  };
}
