/**
 * K3-A PostgreSQL transactional persistence for canonical knowledge identity
 * and append-only version admission.
 *
 * Extracted from architecture/src/lib/knowledge/canonical-identity.ts (US-12a).
 */
import { ASSERTION_CLASSES, type AssertionClass } from './contracts.js';
import {
  deriveCanonicalKnowledgeIdentity,
  deriveStatementDigest,
  hasForbiddenLookupText,
  type CanonicalKnowledgeIdentity,
  type CanonicalKnowledgeIdentityInput,
} from './canonical-identity-core.js';

/** MASTER_PLAN S9.2: 1,000 UTF-8 bytes per normalized statement. */
export const STATEMENT_MAX_BYTES = 1_000;
/** A display label is a label, not a paragraph. Narrower on purpose. */
export const DISPLAY_LABEL_MAX_BYTES = 200;
/** Dense per-record version ceiling. An unbounded counter is a rewrite loop. */
export const VERSION_MAX = 10_000;
/**
 * The K2 attempt ceiling, mirroring `knowledge_capsule_identity`'s own CHECK
 * (`attempt >= 1 AND attempt <= 1000`).
 */
export const ATTEMPT_MAX = 1_000;
/**
 * `lease_epoch` and `generation` are `INTEGER` in `knowledge_capsule_identity`
 * with a lower CHECK of 1 and no upper bound, so the column's own ceiling is
 * int4.
 */
export const FENCE_COUNTER_MAX = 2_147_483_647;

const KNOWLEDGE_ID_RE = /^know_[0-9a-f]{32}$/;
const OPERATION_ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;
/** K1's `lease_holder_id` charset, which `knowledge_capsule_identity.lease_id`
 *  CHECKs identically. Same identity under two names; one bound. */
const LEASE_ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;
const JOB_ID_RE = /^job_[0-9a-f]{32}$/;
const CAPSULE_ID_RE = /^kcap_[0-9a-f]{32}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** Normalize a bounded text field. Statements are never case-folded. */
function normalizeText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.normalize('NFC').trim().replace(/\s+/gu, ' ');
  return normalized || null;
}

function withinBytes(value: string, max: number): boolean {
  return Buffer.byteLength(value, 'utf8') <= max;
}

/** Closed rejection vocabulary. A caller branches on these; it never parses text. */
export type KnowledgeAdmissionError =
  | 'invalid_knowledge_identity'
  | 'capsule_not_dispatched'
  | 'operation_conflict'
  | 'admission_failed';

export type StoredKnowledgeVersion = {
  knowledgeId: string;
  versionNo: number;
  statementDigest: string;
  jobId: string;
  operationId: string;
  capsuleId: string;
  sourceDigest: string;
};

/**
 * Four distinct durable facts, reported apart because a caller must act on them
 * differently:
 *
 *   recorded          a new identity and its first version
 *   version_appended  a new statement under an existing identity
 *   exact_duplicate   the same claim already current under this identity, from
 *                     a DIFFERENT operation — S2's `exact_duplicate` class,
 *                     which "closes the duplicate candidate without changing
 *                     canonical authority"
 *   duplicate         an exact retry of the SAME operation — inert
 */
export type KnowledgeAdmissionOutcome =
  | {
      ok: true;
      status: 'recorded' | 'version_appended' | 'exact_duplicate' | 'duplicate';
      identity: CanonicalKnowledgeIdentity;
      stored: StoredKnowledgeVersion;
    }
  | { ok: false; error: KnowledgeAdmissionError };

export type KnowledgeVersionCandidate = CanonicalKnowledgeIdentityInput & {
  displayLabel: string;
  statement: string;
  assertionClass: AssertionClass;
  jobId: string;
  operationId: string;
  capsuleId: string;
  /**
   * The COMPLETE K2 lease fence this statement came back under.
   * All four are matched against `knowledge_capsule_identity`; the database
   * decides currency from the live capsule row.
   */
  leaseId: string;
  attempt: number;
  leaseEpoch: number;
  generation: number;
};

type QueryClient = {
  query(sql: string, params?: unknown[]): Promise<{ rows: any[]; rowCount?: number }>;
};

const VERSION_READ_COLUMNS =
  'v.knowledge_id, v.project_id, v.version_no, v.statement_digest, v.job_id, v.operation_id, v.capsule_id, v.source_digest';

/**
 * The whole admission, as ONE atomic chained-CTE statement.
 *
 * Holds atomicity for a pooled `pg.Pool`, dedicated client, or transaction
 * client alike: gates on the complete K2 lease fence first so no dangling
 * `knowledge_records` row is created on refusal, checks exact-duplicate and
 * prior-operation idempotency under one snapshot, guards `updated_at` on
 * genuine appends, and appends immutable versions up to `VERSION_MAX`.
 */
export const ADMIT_KNOWLEDGE_VERSION_SQL = `
  WITH capsule AS (
    SELECT kci.capsule_id, kci.source_digest
      FROM knowledge_capsule_identity kci
     WHERE kci.project_id = $2::uuid
       AND kci.job_id = $7::text
       AND kci.operation_id = $8::text
       AND kci.capsule_id = $9::text
       AND kci.lease_id = $14::text
       AND kci.attempt = $15::int
       AND kci.lease_epoch = $16::int
       AND kci.generation = $17::int
  ),
  current AS (
    SELECT v.statement_digest
      FROM knowledge_record_versions v
     WHERE v.knowledge_id = $1::text AND v.project_id = $2::uuid
     ORDER BY v.version_no DESC
     LIMIT 1
  ),
  priorop AS (
    SELECT 1 AS answered
      FROM knowledge_record_versions v
     WHERE v.knowledge_id = $1::text AND v.project_id = $2::uuid
       AND v.operation_id = $8::text
  ),
  appendable AS (
    SELECT 1 AS go
      FROM capsule
     WHERE NOT EXISTS (SELECT 1 FROM current WHERE current.statement_digest = $13::text)
       AND NOT EXISTS (SELECT 1 FROM priorop)
  ),
  ident AS (
    INSERT INTO knowledge_records (
      knowledge_id, project_id, context_id, knowledge_kind,
      normalized_local_key, schema_version, identity_contract_version,
      created_at, updated_at
    )
    SELECT $1::text, $2::uuid, $3::text, $4::text, $5::text, 1, $6::text,
           clock_timestamp(), clock_timestamp()
      FROM capsule
    ON CONFLICT (knowledge_id) DO UPDATE SET updated_at = clock_timestamp()
      WHERE EXISTS (SELECT 1 FROM appendable)
    RETURNING knowledge_id, project_id, (xmax = 0) AS identity_created
  ),
  existing AS (
    SELECT r.knowledge_id, r.project_id, false AS identity_created
      FROM knowledge_records r, capsule
     WHERE r.knowledge_id = $1::text AND r.project_id = $2::uuid
       AND NOT EXISTS (SELECT 1 FROM ident)
  ),
  resolved AS (
    SELECT knowledge_id, project_id, identity_created FROM ident
    UNION ALL
    SELECT knowledge_id, project_id, identity_created FROM existing
  ),
  nextver AS (
    SELECT COALESCE(MAX(v.version_no), 0) + 1 AS version_no
      FROM knowledge_record_versions v
      JOIN resolved ON resolved.knowledge_id = v.knowledge_id
  ),
  ins AS (
    INSERT INTO knowledge_record_versions (
      knowledge_id, version_no, project_id,
      normalized_statement, display_label, assertion_class, statement_digest,
      job_id, operation_id, capsule_id, source_digest, recorded_at
    )
    SELECT resolved.knowledge_id, nextver.version_no, resolved.project_id,
           $10::text, $11::text, $12::text, $13::text,
           $7::text, $8::text, capsule.capsule_id, capsule.source_digest,
           clock_timestamp()
      FROM resolved, nextver, capsule
     WHERE nextver.version_no <= ${VERSION_MAX}
       AND EXISTS (SELECT 1 FROM appendable)
    ON CONFLICT (knowledge_id, operation_id) DO NOTHING
    RETURNING knowledge_id, version_no, statement_digest,
              job_id, operation_id, capsule_id, source_digest
  )
  SELECT resolved.knowledge_id, resolved.identity_created,
         ins.version_no, ins.statement_digest,
         ins.job_id, ins.operation_id, ins.capsule_id, ins.source_digest
    FROM resolved LEFT JOIN ins ON ins.knowledge_id = resolved.knowledge_id
`;

function toCount(value: unknown): number | null {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value >= 0 ? value : null;
  if (typeof value === 'string' && /^\d{1,15}$/.test(value)) return Number(value);
  return null;
}

/**
 * Map a durable row to the read shape. Fails closed (null) on malformed rows.
 */
function toStored(row: unknown): StoredKnowledgeVersion | null {
  if (!isPlainRecord(row)) return null;
  const versionNo = toCount(row.version_no);
  if (
    versionNo === null || versionNo < 1
    || typeof row.knowledge_id !== 'string' || !KNOWLEDGE_ID_RE.test(row.knowledge_id)
    || typeof row.statement_digest !== 'string' || !SHA256_RE.test(row.statement_digest)
    || typeof row.job_id !== 'string' || !JOB_ID_RE.test(row.job_id)
    || typeof row.operation_id !== 'string' || !OPERATION_ID_RE.test(row.operation_id)
    || typeof row.capsule_id !== 'string' || !CAPSULE_ID_RE.test(row.capsule_id)
    || typeof row.source_digest !== 'string' || !SHA256_RE.test(row.source_digest)
  ) return null;
  return {
    knowledgeId: row.knowledge_id,
    versionNo,
    statementDigest: row.statement_digest,
    jobId: row.job_id,
    operationId: row.operation_id,
    capsuleId: row.capsule_id,
    sourceDigest: row.source_digest,
  };
}

/**
 * Explain an admission that appended nothing (read-only diagnostic).
 */
async function classifyNoAppend(
  client: QueryClient,
  identity: CanonicalKnowledgeIdentity,
  statementDigest: string,
  candidate: KnowledgeVersionCandidate,
): Promise<KnowledgeAdmissionOutcome> {
  // 1. Did THIS operation already write a version under this identity?
  const sameOperation = await client.query(
    `SELECT ${VERSION_READ_COLUMNS}
       FROM knowledge_record_versions v
      WHERE v.knowledge_id = $1::text AND v.project_id = $2::uuid AND v.operation_id = $3::text`,
    [identity.knowledgeId, identity.projectId, candidate.operationId],
  );
  const existing = toStored(sameOperation.rows?.[0]);
  if (sameOperation.rows?.[0]) {
    if (!existing) return { ok: false, error: 'operation_conflict' };
    if (existing.statementDigest === statementDigest) {
      return { ok: true, status: 'duplicate', identity, stored: existing };
    }
    return { ok: false, error: 'operation_conflict' };
  }

  // 2. Is this exact claim already current under this identity, from another operation?
  const current = await client.query(
    `SELECT ${VERSION_READ_COLUMNS}
       FROM knowledge_record_versions v
      WHERE v.knowledge_id = $1::text AND v.project_id = $2::uuid
      ORDER BY v.version_no DESC
      LIMIT 1`,
    [identity.knowledgeId, identity.projectId],
  );
  const latest = toStored(current.rows?.[0]);
  if (latest && latest.statementDigest === statementDigest) {
    return { ok: true, status: 'exact_duplicate', identity, stored: latest };
  }

  // 3. Unexplained non-append (e.g., version ceiling) fails closed.
  return { ok: false, error: 'admission_failed' };
}

/** Structural gate over the candidate. A shape that fails never reaches a statement. */
function validCandidate(value: unknown): value is KnowledgeVersionCandidate {
  if (!isPlainRecord(value)) return false;
  const label = normalizeText(value.displayLabel);
  const statement = normalizeText(value.statement);
  return (
    typeof value.jobId === 'string' && JOB_ID_RE.test(value.jobId)
    && typeof value.operationId === 'string' && OPERATION_ID_RE.test(value.operationId)
    && typeof value.capsuleId === 'string' && CAPSULE_ID_RE.test(value.capsuleId)
    && typeof value.leaseId === 'string' && LEASE_ID_RE.test(value.leaseId)
    && typeof value.attempt === 'number' && Number.isSafeInteger(value.attempt)
    && value.attempt >= 1 && value.attempt <= ATTEMPT_MAX
    && typeof value.leaseEpoch === 'number' && Number.isSafeInteger(value.leaseEpoch)
    && value.leaseEpoch >= 1 && value.leaseEpoch <= FENCE_COUNTER_MAX
    && typeof value.generation === 'number' && Number.isSafeInteger(value.generation)
    && value.generation >= 1 && value.generation <= FENCE_COUNTER_MAX
    && (ASSERTION_CLASSES as readonly string[]).includes(value.assertionClass as string)
    && label !== null && withinBytes(label, DISPLAY_LABEL_MAX_BYTES) && !hasForbiddenLookupText(label)
    && statement !== null && withinBytes(statement, STATEMENT_MAX_BYTES) && !hasForbiddenLookupText(statement)
  );
}

/**
 * Admit one immutable version under a canonical identity.
 *
 * Idempotent on the CLAIM, not on a timestamp. An exact retry of the same
 * operation writes nothing and reports `duplicate`; the same claim arriving
 * under a different operation closes as `exact_duplicate` and leaves canonical
 * authority untouched; a different claim under the same operation is refused
 * and never overwrites.
 */
export async function admitKnowledgeVersion(
  client: QueryClient,
  candidate: KnowledgeVersionCandidate,
): Promise<KnowledgeAdmissionOutcome> {
  if (!validCandidate(candidate)) return { ok: false, error: 'invalid_knowledge_identity' };
  const derived = deriveCanonicalKnowledgeIdentity(candidate);
  if (!derived.ok) return { ok: false, error: 'invalid_knowledge_identity' };
  const identity = derived.value;

  const statement = normalizeText(candidate.statement)!;
  const displayLabel = normalizeText(candidate.displayLabel)!;
  const statementDigest = deriveStatementDigest(candidate.assertionClass, statement, displayLabel);

  try {
    const result = await client.query(ADMIT_KNOWLEDGE_VERSION_SQL, [
      identity.knowledgeId, identity.projectId, identity.contextId,
      identity.knowledgeKind, identity.normalizedLocalKey,
      identity.identityContractVersion,
      candidate.jobId, candidate.operationId, candidate.capsuleId,
      statement, displayLabel, candidate.assertionClass, statementDigest,
      // $14..$17 — the whole K2 fence, compared against the live capsule row.
      candidate.leaseId, candidate.attempt, candidate.leaseEpoch, candidate.generation,
    ]);
    const row = result.rows?.[0];
    if (!row) return { ok: false, error: 'capsule_not_dispatched' };

    const stored = toStored(row);
    if (!stored) return await classifyNoAppend(client, identity, statementDigest, candidate);
    return {
      ok: true,
      status: row.identity_created === true ? 'recorded' : 'version_appended',
      identity,
      stored,
    };
  } catch {
    // The driver error is discarded on purpose: it can carry a connection
    // string or host detail, and this lane must not become a raw sink.
    return { ok: false, error: 'admission_failed' };
  }
}
