/**
 * K2 — transport integration between the K1 durable-jobs lane, the bounded host
 * dispatch seam, and the pure K2 capsule/result core.
 *
 * MASTER_PLAN §9.3: "one frozen bounded capsule goes through the selected
 * harness's native execution mechanism, and one bounded structured result
 * returns through `submit_result`". `semantic-capsule.ts` builds the capsule and
 * `result-validation.ts` grades the result; neither knows about a job, a lease,
 * an adapter, or a retry. This module is exactly that missing seam and nothing
 * more:
 *
 *   leased K1 job + trusted §7 binding
 *     -> derive capsule (pure)
 *     -> bind capsuleId/digest into a bounded host dispatch request
 *     -> adapter returns one bounded structured result
 *     -> validate that result against the EXACT capsule
 *     -> hand candidate proposals onward
 *
 * What it deliberately does NOT do:
 *
 *   - it owns no schema. The K1 lane owns the durable job/lease/cursor tables and
 *     may later add capsule columns, so capsule identity is read and written
 *     through INJECTED callbacks (`readExpectedCapsule` / `recordCapsuleIdentity`)
 *     rather than any table, column, migration, or SQL statement here;
 *   - it spawns no host. The adapter is injected and may be absent; with no
 *     adapter the transport is `unavailable` and fails closed, exactly as H0's
 *     host-control service does before a genuine adapter is bound;
 *   - it ratifies nothing. An `ok` outcome is a set of `candidate` proposals
 *     produced by the frozen validator, and this module cannot promote,
 *     publish, or accept any of them;
 *   - it adds no public MCP route. The existing `OrchestrationResult` /
 *     `submit_result` envelope is accepted as a carrier so no parallel result
 *     path is invented.
 *
 * Idempotency is capsule identity, not a timestamp. Two dispatches of the same
 * bounded operation over the same source under the same §7 binding derive the
 * same `capsuleId`/`capsuleDigest`, so an exact retry re-reads the recorded
 * identity, agrees with it, and reports `replayed` instead of writing a second
 * one. Any disagreement — a changed binding, a changed source, a borrowed
 * capsule — is a conflict that is refused rather than overwritten.
 *
 * Containment: nothing crossing this boundary carries raw source, prompt,
 * transcript, provider, account, model, machine path, stdout, or stderr. Adapter
 * and persistence failures are reduced to a closed reason code before they are
 * returned, because their messages can carry a connection string, a credential,
 * or a host path.
 *
 * ponytail: the remaining integration ceiling is a genuine H0 adapter. Until a
 * real adapter is bound, dispatch is structurally exercised but never actually
 * executed. The persistence half of that ceiling is CLOSED:
 * `capsule-persistence.ts` implements `recordCapsuleIdentity` /
 * `readExpectedCapsule` against durable PostgreSQL with a database-side current
 * lease fence, and `capsule-dispatch.ts` composes the two. This module still
 * owns no schema and takes both callbacks injected, so a caller may substitute
 * its own — durability is then only as strong as that implementation.
 */

import {
  type KnowledgeError,
  type EligibleSourceClass,
} from './contracts.js';
import {
  K1_ELIGIBILITY_CONTRACT_VERSION,
  type HostDispatchIntent,
} from './eligibility.js';
import {
  K2_SEMANTIC_CAPSULE_CONTRACT_VERSION,
  PROPOSAL_SCHEMA_VERSION,
  buildSemanticCapsule,
  type SemanticCapsule,
  type SemanticCapsuleBinding,
} from './semantic-capsule.js';
import {
  RESULT_MAX_BYTES,
  validateSemanticResult,
  type ValidatedSemanticResult,
} from './result-validation.js';

export const K2_TRANSPORT_CONTRACT_VERSION = 'k2_transport/v1' as const;

/** Closed rejection vocabulary. A caller may branch on these; it never parses text. */
export const K2_TRANSPORT_REJECTIONS = [
  'adapter_failed',
  'adapter_result_too_large',
  'capsule_build_failed',
  'capsule_identity_conflict',
  'capsule_not_dispatched',
  'job_identity_mismatch',
  'lease_not_current',
  'persistence_failed',
  'project_mismatch',
  'request_invalid',
  'result_capsule_mismatch',
  'result_invalid',
  'result_not_succeeded',
] as const;
export type K2TransportRejection = (typeof K2_TRANSPORT_REJECTIONS)[number];

const ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const CAPSULE_ID_RE = /^kcap_[0-9a-f]{32}$/;
const JOB_ID_RE = /^job_[0-9a-f]{32}$/;
/** Attempts are bounded: an unbounded attempt counter is a retry loop, not a lease. */
const MAX_ATTEMPT = 1_000;

/**
 * The bounded facts K2 needs about a job the K1 lane has already leased. This is
 * a READ shape, not a table: K1 owns the durable row and may carry far more.
 */
export type LeasedKnowledgeJob = {
  jobId: string;
  projectId: string;
  leaseId: string;
  attempt: number;
  /** ISO-8601 instant at which the lease stops being current. */
  leaseExpiresAt: string;
  state: 'leased';
};

export type K2DispatchRequest = {
  projectSlug: string;
  lease: LeasedKnowledgeJob;
  hostDispatchIntent: HostDispatchIntent;
  binding: SemanticCapsuleBinding;
  operationIdempotencyKey: string;
};

export type K2DeliveredResultInput = K2DispatchRequest & { result: unknown };

/** The identity triple a capsule row is keyed by. Carries no content. */
export type ExpectedCapsuleRef = {
  projectId: string;
  jobId: string;
  operationIdempotencyKey: string;
};

/** What a durable store must return for a previously dispatched capsule. */
export type StoredCapsuleIdentity = {
  projectId: string;
  jobId: string;
  leaseId: string;
  attempt: number;
  operationIdempotencyKey: string;
  capsuleId: string;
  capsuleDigest: string;
};

/**
 * The bounded identity K2 asks the K1 lane to persist. Every field is an
 * identity, a digest, a version, or a bounded enum — there is no statement, no
 * body, no prompt, no provider, and no path, so persisting it can never violate
 * §9.2 whatever table it eventually lands in.
 */
export type CapsuleIdentityRecord = {
  projectId: string;
  projectSlug: string;
  jobId: string;
  leaseId: string;
  attempt: number;
  operationIdempotencyKey: string;
  capsuleId: string;
  capsuleDigest: string;
  capsuleContractVersion: typeof K2_SEMANTIC_CAPSULE_CONTRACT_VERSION;
  proposalSchemaVersion: typeof PROPOSAL_SCHEMA_VERSION;
  evidenceId: string;
  sourceDigest: string;
  sourceClass: EligibleSourceClass;
};

export type RecordCapsuleIdentityResult = {
  /** `duplicate` means an identity already existed; `stored` is the winning row. */
  status: 'recorded' | 'duplicate';
  stored: StoredCapsuleIdentity;
};

/**
 * Injected persistence seam. K2 owns no schema, so it never writes SQL: the K1
 * lane supplies an idempotent upsert whose conflict clause must NOT overwrite an
 * existing identity, and a project-scoped read.
 */
export type K2TransportPersistence = {
  readExpectedCapsule: (ref: ExpectedCapsuleRef) => Promise<StoredCapsuleIdentity | null>;
  recordCapsuleIdentity: (identity: CapsuleIdentityRecord) => Promise<RecordCapsuleIdentityResult>;
};

/** What actually crosses the host boundary. Identity + capsule + result bounds. */
export type BoundedHostDispatchRequest = {
  contractVersion: typeof K2_TRANSPORT_CONTRACT_VERSION;
  capsuleId: string;
  capsuleDigest: string;
  jobId: string;
  projectId: string;
  leaseId: string;
  attempt: number;
  operationIdempotencyKey: string;
  capsule: SemanticCapsule;
  resultContract: {
    proposalSchemaVersion: typeof PROPOSAL_SCHEMA_VERSION;
    maxResultBytes: number;
  };
};

/**
 * The harness seam. One bounded request in, one bounded structured result out.
 * The return type is `unknown` on purpose: an adapter is untrusted, and every
 * byte it returns is graded by the frozen validator before it means anything.
 */
export type K2SemanticAdapter = {
  dispatch: (request: BoundedHostDispatchRequest) => Promise<unknown>;
};

/**
 * The result of handing a capsule to the host without executing it here.
 *
 * `request` is the SAME `BoundedHostDispatchRequest` an in-process adapter
 * would have received, so the host executes the contract the grader will later
 * check against. `replayed` reports that this operation's identity was already
 * durable — the handoff is inert, not a second dispatch.
 */
export type K2HandoffOutcome =
  | {
      status: 'handed_off';
      contractVersion: typeof K2_TRANSPORT_CONTRACT_VERSION;
      replayed: boolean;
      request: BoundedHostDispatchRequest;
    }
  | {
      status: 'rejected';
      contractVersion: typeof K2_TRANSPORT_CONTRACT_VERSION;
      reason: K2TransportRejection;
      errors: KnowledgeError[];
    };

export type K2TransportOutcome =
  | {
      status: 'validated';
      contractVersion: typeof K2_TRANSPORT_CONTRACT_VERSION;
      capsuleId: string;
      capsuleDigest: string;
      jobId: string;
      projectId: string;
      attempt: number;
      /** True when this capsule identity was already recorded — an inert retry. */
      replayed: boolean;
      result: ValidatedSemanticResult;
    }
  | {
      status: 'rejected';
      contractVersion: typeof K2_TRANSPORT_CONTRACT_VERSION;
      reason: K2TransportRejection;
      errors: KnowledgeError[];
    }
  | {
      status: 'unavailable';
      contractVersion: typeof K2_TRANSPORT_CONTRACT_VERSION;
      reason: 'adapter_unavailable';
    };

export type K2TransportService = {
  /** Derive, bind, dispatch, and validate in one bounded pass. */
  dispatch: (request: K2DispatchRequest) => Promise<K2TransportOutcome>;
  /**
   * Derive, fence, and durably record the capsule identity, then STOP and
   * return the bounded request for the host to execute out of process.
   *
   * This is the opening of the asynchronous path, and the only one the
   * architecture actually permits: Nous never owns the agent loop, so the
   * in-process `adapter` can never be the door for genuine semantic work. It
   * needs no adapter and contacts no host, and it grades nothing — the result
   * comes back later through `validateDeliveredResult`, matched against this
   * exact recorded identity.
   */
  handOffCapsuleToHost: (request: K2DispatchRequest) => Promise<K2HandoffOutcome>;
  /**
   * Validate a result that arrived separately — the asynchronous
   * `submit_result` path — against the capsule that was actually dispatched.
   * Needs no adapter and contacts no host.
   */
  validateDeliveredResult: (input: K2DeliveredResultInput) => Promise<K2TransportOutcome>;
};

export type K2TransportOptions = {
  adapter?: K2SemanticAdapter;
  persistence: K2TransportPersistence;
  now?: () => number;
};

const REQUEST_KEYS = new Set([
  'projectSlug', 'lease', 'hostDispatchIntent', 'binding', 'operationIdempotencyKey',
]);
const LEASE_KEYS = new Set([
  'jobId', 'projectId', 'leaseId', 'attempt', 'leaseExpiresAt', 'state',
]);

function error(code: string, field: string | undefined, message: string): KnowledgeError {
  return field ? { code, field, message } : { code, message };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function hasExactKeys(value: Record<string, unknown>, allowed: Set<string>): boolean {
  const keys = Object.keys(value);
  return keys.length === allowed.size && keys.every((key) => allowed.has(key));
}

function reject(reason: K2TransportRejection, errors: KnowledgeError[]): K2TransportOutcome {
  return { status: 'rejected', contractVersion: K2_TRANSPORT_CONTRACT_VERSION, reason, errors };
}

/**
 * Structural lease check. Every field is an identity, a bounded integer, or an
 * instant — a lease carries no free text, so there is nothing here to redact.
 */
function validLease(value: unknown): value is LeasedKnowledgeJob {
  if (!isPlainRecord(value) || !hasExactKeys(value, LEASE_KEYS)) return false;
  return (
    typeof value.jobId === 'string' && JOB_ID_RE.test(value.jobId)
    && typeof value.projectId === 'string' && ID_RE.test(value.projectId)
    && typeof value.leaseId === 'string' && ID_RE.test(value.leaseId)
    && typeof value.attempt === 'number' && Number.isSafeInteger(value.attempt)
    && value.attempt >= 1 && value.attempt <= MAX_ATTEMPT
    && typeof value.leaseExpiresAt === 'string' && Number.isFinite(Date.parse(value.leaseExpiresAt))
    && value.state === 'leased'
  );
}

/** The exact intent shape K1 emits. Re-checked so a borrowed intent cannot ride in. */
function validIntent(value: unknown): value is HostDispatchIntent {
  return isPlainRecord(value)
    && value.contractVersion === K1_ELIGIBILITY_CONTRACT_VERSION
    && typeof value.jobId === 'string' && JOB_ID_RE.test(value.jobId)
    && typeof value.projectId === 'string' && ID_RE.test(value.projectId);
}

function storedMatches(stored: StoredCapsuleIdentity, capsule: SemanticCapsule): boolean {
  return isPlainRecord(stored)
    && typeof stored.capsuleId === 'string' && CAPSULE_ID_RE.test(stored.capsuleId)
    && typeof stored.capsuleDigest === 'string' && SHA256_RE.test(stored.capsuleDigest)
    && stored.capsuleId === capsule.capsuleId
    && stored.capsuleDigest === capsule.capsuleDigest;
}

/**
 * `submit_result` carries a bounded K2 payload inside `OrchestrationResult`. The
 * envelope is unwrapped rather than re-validated: `submitOrchestrationResult`
 * already owns lifecycle plan/run authority, and duplicating that check here
 * would create a second, drifting definition of a valid submission.
 */
type Unwrapped =
  | { ok: true; payload: unknown }
  | { ok: false; reason: K2TransportRejection; errors: KnowledgeError[] };

function unwrapSubmission(value: unknown): Unwrapped {
  if (!isPlainRecord(value) || !Array.isArray(value.results) || typeof value.planId !== 'string') {
    // Not an orchestration envelope: the adapter returned the bounded payload
    // directly, which is equally valid. The validator grades it either way.
    return { ok: true, payload: value };
  }
  if (value.results.length !== 1) {
    return {
      ok: false,
      reason: 'result_invalid',
      errors: [error('K2_TRANSPORT_RESULT_ENVELOPE_INVALID', 'results', 'one capsule carries exactly one task result')],
    };
  }
  const [entry] = value.results;
  if (!isPlainRecord(entry)) {
    return {
      ok: false,
      reason: 'result_invalid',
      errors: [error('K2_TRANSPORT_RESULT_ENVELOPE_INVALID', 'results', 'task result must be a plain object')],
    };
  }
  if (entry.status !== 'succeeded') {
    // A failed, blocked, or cancelled task produced no admissible knowledge.
    // Whatever sits in `output` is not a result to be graded.
    return {
      ok: false,
      reason: 'result_not_succeeded',
      errors: [error('K2_TRANSPORT_RESULT_NOT_SUCCEEDED', 'results', 'only a succeeded task result carries proposals')],
    };
  }
  return { ok: true, payload: entry.output };
}

/** Serialized-size guard applied BEFORE validation, so a huge blob is never walked. */
function withinResultBound(value: unknown): boolean {
  try {
    return Buffer.byteLength(JSON.stringify(value) ?? 'null', 'utf8') <= RESULT_MAX_BYTES;
  } catch {
    // Circular or non-serializable: not an oversize result, but not a bounded
    // one either. It is refused by the validator's own structural scan.
    return true;
  }
}

/**
 * Grade a returned payload against the exact capsule that requested it. A
 * capsule-binding failure is surfaced distinctly because a result addressed to a
 * different capsule is a transport fault, not a malformed proposal set.
 */
function gradeResult(
  payload: unknown,
  capsule: SemanticCapsule,
  identity: { attempt: number; replayed: boolean },
): K2TransportOutcome {
  const validated = validateSemanticResult(payload, capsule);
  if (!validated.ok) {
    const mismatched = validated.errors.some((item) => item.code === 'K2_CAPSULE_BINDING_MISMATCH');
    return reject(mismatched ? 'result_capsule_mismatch' : 'result_invalid', validated.errors);
  }
  return {
    status: 'validated',
    contractVersion: K2_TRANSPORT_CONTRACT_VERSION,
    capsuleId: capsule.capsuleId,
    capsuleDigest: capsule.capsuleDigest,
    jobId: capsule.source.jobId,
    projectId: capsule.projectId,
    attempt: identity.attempt,
    replayed: identity.replayed,
    result: validated.value,
  };
}

type Prepared =
  | { ok: true; capsule: SemanticCapsule; request: K2DispatchRequest }
  | { ok: false; outcome: K2TransportOutcome };

/**
 * Shared pre-flight for both entry points: validate the request, confirm the
 * lease is current and owns this exact job, then derive the capsule. Nothing
 * here performs I/O, so an invalid request never spends a read or reaches a host.
 */
function prepare(input: unknown, extraKeys: Set<string>, now: number): Prepared {
  const fail = (reason: K2TransportRejection, errors: KnowledgeError[]): Prepared =>
    ({ ok: false, outcome: reject(reason, errors) });

  if (!isPlainRecord(input)) {
    return fail('request_invalid', [error('K2_TRANSPORT_REQUEST_INVALID', undefined, 'dispatch request must be a plain object')]);
  }
  for (const key of Object.keys(input)) {
    if (REQUEST_KEYS.has(key) || extraKeys.has(key)) continue;
    // Refused rather than ignored: an unknown field may be an authority or raw
    // sink the caller believes it shipped.
    return fail('request_invalid', [error('K2_TRANSPORT_FIELD_UNKNOWN', key, 'unknown dispatch request field')]);
  }
  if (typeof input.projectSlug !== 'string' || typeof input.operationIdempotencyKey !== 'string') {
    return fail('request_invalid', [error('K2_TRANSPORT_REQUEST_INVALID', undefined, 'projectSlug and operationIdempotencyKey must be strings')]);
  }
  if (!validIntent(input.hostDispatchIntent)) {
    return fail('request_invalid', [error('K2_TRANSPORT_INTENT_INVALID', 'hostDispatchIntent', 'a structurally intact K1 host-dispatch intent is required')]);
  }
  if (!validLease(input.lease)) {
    return fail('lease_not_current', [error('K2_TRANSPORT_LEASE_INVALID', 'lease', 'a structurally intact current lease is required')]);
  }
  const lease = input.lease;
  if (Date.parse(lease.leaseExpiresAt) <= now) {
    return fail('lease_not_current', [error('K2_TRANSPORT_LEASE_EXPIRED', 'lease.leaseExpiresAt', 'the lease is no longer current')]);
  }
  const intent = input.hostDispatchIntent;
  // Containment before identity: a lease from another project must never be
  // able to drive work over evidence it does not own.
  if (lease.projectId !== intent.projectId) {
    return fail('project_mismatch', [error('K2_TRANSPORT_PROJECT_MISMATCH', 'lease.projectId', 'the lease belongs to a different project')]);
  }
  if (lease.jobId !== intent.jobId) {
    return fail('job_identity_mismatch', [error('K2_TRANSPORT_JOB_MISMATCH', 'lease.jobId', 'the lease describes a different job identity')]);
  }

  const built = buildSemanticCapsule({
    projectSlug: input.projectSlug,
    hostDispatchIntent: intent,
    binding: input.binding as SemanticCapsuleBinding,
    operationIdempotencyKey: input.operationIdempotencyKey,
  });
  if (!built.ok) return fail('capsule_build_failed', built.errors);

  return { ok: true, capsule: built.value, request: input as unknown as K2DispatchRequest };
}

export function createK2TransportService(options: K2TransportOptions): K2TransportService {
  const { adapter, persistence } = options;
  const now = options.now ?? (() => Date.now());

  const ref = (capsule: SemanticCapsule): ExpectedCapsuleRef => ({
    projectId: capsule.projectId,
    jobId: capsule.source.jobId,
    operationIdempotencyKey: capsule.operationIdempotencyKey,
  });

  /**
   * Read a previously recorded identity. A thrown error is reduced to a closed
   * reason: a persistence exception can carry a connection string.
   */
  const read = async (capsule: SemanticCapsule): Promise<
    { ok: true; stored: StoredCapsuleIdentity | null } | { ok: false; outcome: K2TransportOutcome }
  > => {
    try {
      const stored = await persistence.readExpectedCapsule(ref(capsule));
      return { ok: true, stored: stored ?? null };
    } catch {
      return {
        ok: false,
        outcome: reject('persistence_failed', [error('K2_TRANSPORT_PERSISTENCE_FAILED', undefined, 'capsule identity could not be read')]),
      };
    }
  };

  /**
   * A stored identity must agree with the freshly derived capsule, and must not
   * belong to a newer attempt. Disagreement is a conflict, never an overwrite.
   */
  const reconcile = (
    stored: StoredCapsuleIdentity,
    capsule: SemanticCapsule,
    lease: LeasedKnowledgeJob,
  ): K2TransportOutcome | null => {
    if (!storedMatches(stored, capsule)) {
      return reject('capsule_identity_conflict', [error(
        'K2_TRANSPORT_CAPSULE_IDENTITY_CONFLICT',
        'capsuleId',
        'a different capsule identity is already recorded for this operation',
      )]);
    }
    if (Number.isSafeInteger(stored.attempt) && stored.attempt > lease.attempt) {
      // A newer attempt already owns this operation; this lease is a straggler.
      return reject('lease_not_current', [error('K2_TRANSPORT_ATTEMPT_SUPERSEDED', 'lease.attempt', 'a newer attempt has superseded this lease')]);
    }
    return null;
  };

  /**
   * Derive, fence, and durably record identity, yielding the bounded request.
   *
   * Shared by `dispatch` and `handOffCapsuleToHost` so there is exactly one
   * definition of what a recorded dispatch is. The two callers differ only in
   * what happens AFTER this returns: one calls an in-process adapter, the other
   * returns the request for the host to execute.
   */
  const bindIdentity = async (
    request: K2DispatchRequest,
  ): Promise<
    | { ok: true; replayed: boolean; capsule: SemanticCapsule; dispatchRequest: BoundedHostDispatchRequest }
    | { ok: false; outcome: K2TransportOutcome }
  > => {
    const prepared = prepare(request, new Set<string>(), now());
    if (!prepared.ok) return { ok: false, outcome: prepared.outcome };
    const { capsule } = prepared;
    const lease = prepared.request.lease;

    const existing = await read(capsule);
    if (!existing.ok) return { ok: false, outcome: existing.outcome };

    let replayed = false;
    if (existing.stored) {
      const conflict = reconcile(existing.stored, capsule, lease);
      if (conflict) return { ok: false, outcome: conflict };
      replayed = true;
    } else {
      const identity: CapsuleIdentityRecord = {
        projectId: capsule.projectId,
        projectSlug: capsule.projectSlug,
        jobId: capsule.source.jobId,
        leaseId: lease.leaseId,
        attempt: lease.attempt,
        operationIdempotencyKey: capsule.operationIdempotencyKey,
        capsuleId: capsule.capsuleId,
        capsuleDigest: capsule.capsuleDigest,
        capsuleContractVersion: K2_SEMANTIC_CAPSULE_CONTRACT_VERSION,
        proposalSchemaVersion: capsule.requestedProposalSchema.proposalSchemaVersion,
        evidenceId: capsule.source.evidenceId,
        sourceDigest: capsule.source.contentDigest,
        sourceClass: capsule.source.sourceClass,
      };
      let recorded: RecordCapsuleIdentityResult;
      try {
        recorded = await persistence.recordCapsuleIdentity(identity);
      } catch {
        return { ok: false, outcome: reject('persistence_failed', [error('K2_TRANSPORT_PERSISTENCE_FAILED', undefined, 'capsule identity could not be recorded')]) };
      }
      if (!recorded || !isPlainRecord(recorded.stored)) {
        return { ok: false, outcome: reject('persistence_failed', [error('K2_TRANSPORT_PERSISTENCE_FAILED', undefined, 'capsule identity write returned no stored identity')]) };
      }
      // A concurrent writer may have won the upsert. The row it stored is
      // authoritative, so it is reconciled exactly like a prior attempt.
      const conflict = reconcile(recorded.stored, capsule, lease);
      if (conflict) return { ok: false, outcome: conflict };
      replayed = recorded.status === 'duplicate';
    }

    // Identity is now durable and the host has still not been contacted, so a
    // result can always be matched back to the capsule that asked for it.
    return {
      ok: true,
      replayed,
      capsule,
      dispatchRequest: {
        contractVersion: K2_TRANSPORT_CONTRACT_VERSION,
        capsuleId: capsule.capsuleId,
        capsuleDigest: capsule.capsuleDigest,
        jobId: capsule.source.jobId,
        projectId: capsule.projectId,
        leaseId: lease.leaseId,
        attempt: lease.attempt,
        operationIdempotencyKey: capsule.operationIdempotencyKey,
        capsule,
        resultContract: {
          proposalSchemaVersion: capsule.requestedProposalSchema.proposalSchemaVersion,
          maxResultBytes: RESULT_MAX_BYTES,
        },
      },
    };
  };

  return {
    async dispatch(request) {
      // Availability is settled BEFORE any durable write. Recording an identity
      // for a capsule no host could ever receive would durably assert a dispatch
      // that never happened, and `validateDeliveredResult` would then admit a
      // result for work Nous never sent. The handoff path is exempt precisely
      // because its host IS reachable — out of process, by the caller.
      if (!adapter) {
        return { status: 'unavailable', contractVersion: K2_TRANSPORT_CONTRACT_VERSION, reason: 'adapter_unavailable' };
      }

      const bound = await bindIdentity(request);
      if (!bound.ok) return bound.outcome;
      const { capsule, replayed, dispatchRequest } = bound;

      let returned: unknown;
      try {
        returned = await adapter.dispatch(dispatchRequest);
      } catch {
        // The message is discarded on purpose: an adapter error can carry a
        // command line, a path, or a credential.
        return reject('adapter_failed', [error('K2_TRANSPORT_ADAPTER_FAILED', undefined, 'the harness adapter did not return a bounded result')]);
      }
      if (!withinResultBound(returned)) {
        return reject('adapter_result_too_large', [error('K2_TRANSPORT_RESULT_TOO_LARGE', undefined, 'the adapter result exceeds its byte ceiling')]);
      }
      const unwrapped = unwrapSubmission(returned);
      if (!unwrapped.ok) return reject(unwrapped.reason, unwrapped.errors);

      return gradeResult(unwrapped.payload, capsule, {
        attempt: dispatchRequest.attempt,
        replayed,
      });
    },

    async handOffCapsuleToHost(request) {
      const bound = await bindIdentity(request);
      if (!bound.ok) {
        const { outcome } = bound;
        // `unavailable` is unreachable here: this path consults no adapter.
        // Narrowing keeps that structural fact in the type rather than a
        // comment, so a future edit that reintroduces it will not compile.
        if (outcome.status !== 'rejected') {
          return reject('persistence_failed', [error(
            'K2_TRANSPORT_PERSISTENCE_FAILED',
            undefined,
            'capsule identity could not be bound',
          )]) as K2HandoffOutcome;
        }
        return outcome;
      }
      return {
        status: 'handed_off',
        contractVersion: K2_TRANSPORT_CONTRACT_VERSION,
        replayed: bound.replayed,
        request: bound.dispatchRequest,
      };
    },

    async validateDeliveredResult(input) {
      const prepared = prepare(input, new Set(['result']), now());
      if (!prepared.ok) return prepared.outcome;
      const { capsule } = prepared;
      const lease = prepared.request.lease;

      const existing = await read(capsule);
      if (!existing.ok) return existing.outcome;
      if (!existing.stored) {
        // Nothing recorded means no capsule was ever dispatched for this
        // operation, so this result answers a question Nous never asked.
        return reject('capsule_not_dispatched', [error('K2_TRANSPORT_CAPSULE_NOT_DISPATCHED', undefined, 'no capsule identity was recorded for this operation')]);
      }
      const conflict = reconcile(existing.stored, capsule, lease);
      if (conflict) return conflict;

      const delivered = (input as K2DeliveredResultInput).result;
      if (!withinResultBound(delivered)) {
        return reject('adapter_result_too_large', [error('K2_TRANSPORT_RESULT_TOO_LARGE', undefined, 'the delivered result exceeds its byte ceiling')]);
      }
      const unwrapped = unwrapSubmission(delivered);
      if (!unwrapped.ok) return reject(unwrapped.reason, unwrapped.errors);

      return gradeResult(unwrapped.payload, capsule, { attempt: lease.attempt, replayed: true });
    },
  };
}
