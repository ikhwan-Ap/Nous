/**
 * K1 trusted evidence recheck producer.
 *
 * `eligibility.ts` is the pure gate: it grades an `EvidenceRecheckReceipt` it
 * never derives, and fails closed on every non-positive receipt. Until now
 * nothing in production *produced* that receipt, so the gate could only ever be
 * driven by a caller asserting its own verdict. This module is the missing
 * trusted producer: it derives the receipt from durable lifecycle authority.
 *
 * Authority boundary (NOUS_EVIDENCE_SPEC):
 *
 *   - §7 defines evidence-binding identity as projectId + claim/criterion +
 *     proof role + anchor/selected digest + dependency fingerprint +
 *     inspector/runner/contract versions, and states that current projection
 *     fields (`current`, `superseded`, `revoked`, `payload_expired`) change only
 *     by applying committed events. §7 is therefore *metadata* law — it never
 *     asks a reader to open a body. This module honours that: the default path
 *     performs NO file I/O and reads no artifact bytes.
 *   - Live byte re-inspection belongs to the §2/§4 inspector lane. It is offered
 *     here only as an INJECTED dependency (`deps.inspectDigest`), and its verdict
 *     may only ever *downgrade* a metadata pass. There is no fabricated digest
 *     check: with no inspector injected, `digestOk` reports exactly what the
 *     durable content identity says, and nothing more is claimed.
 *
 * Trust boundary: `projectId` is the TRUSTED active-project scope resolved by
 * the caller's context, never a caller-supplied selector. Every statement is
 * filtered on it, and the joins re-apply it to the artifact and content rows, so
 * a binding id belonging to another project reads as absent rather than as
 * someone else's evidence.
 *
 * This module owns no schema. It adds no table, column, migration, route, or
 * server surface — it is a read-only projection over tables the evidence lanes
 * already own. It also dispatches nothing: it returns a receipt, and the
 * orchestration helper composes recheck -> classify -> bounded intent. No host
 * is spawned, and no model, provider, prompt, or policy is selected anywhere.
 *
 * ponytail: the durable K1 job/cursor/lease ceiling is still open. This
 * producer answers "is this evidence still current, right now"; it does not
 * enqueue, lease, or advance a cursor, because those are durable-state concerns
 * owned by the execution-identity lane that owns the schema.
 */

import {
  ELIGIBLE_SOURCE_CLASSES,
  type EligibleSourceClass,
} from './contracts.js';
import {
  classifyK1Eligibility,
  isAcceptedEvidenceMetadata,
  K1_ELIGIBILITY_CONTRACT_VERSION,
  type AcceptedEvidenceMetadata,
  type EvidenceRecheckReceipt,
  type HostDispatchIntent,
  type K1EligibilityDecision,
} from './eligibility.js';
import {
  ARTIFACT_DIGEST_ALGORITHM,
  ARTIFACT_DIGEST_ALGORITHM_VERSION,
  artifactContentIdentityFromDigest,
} from '../persistence/artifact-content-identity.js';

export const EVIDENCE_RECHECK_CONTRACT_VERSION = 'k1_evidence_recheck/v1' as const;

/** Structural read seam. Deliberately matches `ArtifactQueryClient` without
 *  importing `pg`, so a caller may pass a pooled client, a transaction client,
 *  or a test double. This module only ever issues one SELECT through it. */
export type EvidenceRecheckClient = {
  query(sql: string, params?: unknown[]): Promise<{ rows: any[]; rowCount?: number }>;
};

/** The §7 context a caller may additionally require the stored binding to match. */
export type EvidenceBindingContextExpectation = {
  anchorSelectedDigest: string;
  dependencyFingerprint: string;
  inspectorVersion: string;
  runnerVersion: string;
  contractVersion: string;
};

export type EvidenceRecheckRequest = {
  /** Accepted metadata whose continued currency is being rechecked. Its
   *  `projectId` is the trusted scope and its `evidenceId` is the binding id. */
  metadata: AcceptedEvidenceMetadata;
  /** Optional §7 context the caller expects the current binding to still carry. */
  expectedContext?: EvidenceBindingContextExpectation;
};

/** Bounded identity handed to an injected inspector: no body, no path, no handle. */
export type EvidenceInspectionRequest = {
  projectId: string;
  artifactId: string;
  contentDigest: string;
  sizeBytes: number;
};

/** A bounded inspector verdict. Deliberately three booleans: an inspector
 *  reports facts, it does not get to name the K1 outcome. */
export type EvidenceInspectionVerdict = {
  available: boolean;
  containmentOk: boolean;
  digestOk: boolean;
};

export type EvidenceRecheckDeps = {
  /** Optional live re-inspection from the §2/§4 inspector lane. Omitted by
   *  default because §7 authority is metadata-only. */
  inspectDigest?: (request: EvidenceInspectionRequest) => Promise<EvidenceInspectionVerdict>;
};

export type EvidenceDispatchPlan = {
  contractVersion: typeof EVIDENCE_RECHECK_CONTRACT_VERSION;
  recheck: EvidenceRecheckReceipt;
  decision: K1EligibilityDecision;
  hostDispatchIntent: HostDispatchIntent | null;
};

const DIGEST_RE = /^[0-9a-f]{64}$/;
const VERSION_RE = /^[A-Za-z0-9_.:-]{1,64}$/;
/** §5 closed ingestion classes; only durable bounded evidence may back K1 work. */
const ADMISSIBLE_INGESTION_CLASS = 'durable_bounded';
/** Artifact lifecycle states that still represent a live current version.
 *  `artifact_registry` never uses 'current' — its live state is 'promoted'. */
const LIVE_ARTIFACT_STATES = new Set(['promoted']);

/**
 * One bounded, project-scoped read over durable lifecycle authority.
 *
 * Only typed metadata columns are selected. No `ar.path`, no body, no JSONB
 * escape hatch beyond the bounded pointer metadata that already carries the
 * artifact class. The admission receipt is the most recent one for the binding,
 * matching the `(project_id, binding_id, created_at DESC)` index.
 */
const RECHECK_SQL = `SELECT eb.id AS binding_id,
       eb.project_id,
       eb.artifact_id,
       eb.content_id,
       eb.lifecycle_state,
       eb.anchor_selected_digest,
       eb.dependency_fingerprint,
       eb.inspector_version,
       eb.runner_version,
       eb.contract_version,
       ar.lifecycle_state AS artifact_lifecycle_state,
       ar.digest AS artifact_digest,
       ar.size_bytes AS artifact_size_bytes,
       ar.metadata AS artifact_metadata,
       ar.payload_deleted_at,
       aci.digest AS content_digest,
       aci.size_bytes AS content_size_bytes,
       aci.digest_algorithm,
       aci.digest_algorithm_version,
       adm.authority_tier,
       adm.anchor_outcome,
       adm.body_admitted,
       adm.ingestion_class
  FROM evidence_bindings eb
  JOIN artifact_registry ar ON ar.id = eb.artifact_id AND ar.project_id = eb.project_id
  JOIN artifact_content_identity aci ON aci.id = eb.content_id AND aci.project_id = eb.project_id
  LEFT JOIN LATERAL (
       SELECT authority_tier, anchor_outcome, body_admitted, ingestion_class
         FROM evidence_admission_receipts
        WHERE binding_id = eb.id AND project_id = eb.project_id
        ORDER BY created_at DESC
        LIMIT 1
  ) adm ON TRUE
 WHERE eb.id = $1 AND eb.project_id = $2`;

/** `BIGINT` arrives from `pg` as a string; a silent NaN must never read as a match. */
function toSize(value: unknown): number | null {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value >= 0 ? value : null;
  if (typeof value === 'string' && /^\d{1,15}$/.test(value)) return Number(value);
  return null;
}

function toMetadata(value: unknown): Record<string, unknown> | null {
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  }
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * Build the receipt in exactly the shape `classifyK1Eligibility` consumes.
 * Identity fields always echo the ACCEPTED metadata, never the freshly read
 * row: a receipt that renamed itself to match changed storage would let the
 * gate's identity check pass on evidence that had actually moved.
 */
function receipt(
  metadata: AcceptedEvidenceMetadata,
  outcome: EvidenceRecheckReceipt['outcome'],
  facts: Partial<Pick<EvidenceRecheckReceipt, 'containmentOk' | 'available' | 'digestOk' | 'classOk'>> = {},
): EvidenceRecheckReceipt {
  const positive = outcome === 'verified';
  return {
    outcome,
    projectId: metadata.projectId,
    evidenceId: metadata.evidenceId,
    contentDigest: metadata.contentDigest,
    sizeBytes: metadata.sizeBytes,
    sourceClass: metadata.sourceClass,
    containmentOk: facts.containmentOk ?? positive,
    available: facts.available ?? positive,
    digestOk: facts.digestOk ?? positive,
    classOk: facts.classOk ?? positive,
  };
}

/**
 * Perform a current evidence recheck against durable lifecycle authority and
 * return the exact receipt `classifyK1Eligibility` consumes.
 *
 * Fails closed on every uncertainty: a missing, cross-project, superseded,
 * retired, tombstoned, changed, unadmitted, or malformed record yields a
 * non-positive outcome, and the gate turns every one of those into "no intent".
 */
export async function recheckCurrentEvidence(
  request: EvidenceRecheckRequest,
  client: EvidenceRecheckClient,
  deps: EvidenceRecheckDeps = {},
): Promise<EvidenceRecheckReceipt> {
  // Guard before spending a read. A malformed request cannot describe real
  // evidence, so there is nothing a query could legitimately confirm.
  if (!request || typeof request !== 'object' || !isAcceptedEvidenceMetadata(request.metadata)) {
    const fallback = (request as { metadata?: Partial<AcceptedEvidenceMetadata> } | undefined)?.metadata;
    return {
      outcome: 'failed',
      projectId: typeof fallback?.projectId === 'string' ? fallback.projectId : '',
      evidenceId: typeof fallback?.evidenceId === 'string' ? fallback.evidenceId : '',
      contentDigest: typeof fallback?.contentDigest === 'string' ? fallback.contentDigest : '',
      sizeBytes: typeof fallback?.sizeBytes === 'number' ? fallback.sizeBytes : 0,
      sourceClass: (ELIGIBLE_SOURCE_CLASSES as readonly string[]).includes(fallback?.sourceClass as string)
        ? (fallback?.sourceClass as EligibleSourceClass)
        : ELIGIBLE_SOURCE_CLASSES[0],
      containmentOk: false,
      available: false,
      digestOk: false,
      classOk: false,
    };
  }
  const metadata = request.metadata;

  const expected = request.expectedContext;
  if (expected !== undefined) {
    if (
      !expected || typeof expected !== 'object'
      || !DIGEST_RE.test(expected.anchorSelectedDigest ?? '')
      || !DIGEST_RE.test(expected.dependencyFingerprint ?? '')
      || !VERSION_RE.test(expected.inspectorVersion ?? '')
      || !VERSION_RE.test(expected.runnerVersion ?? '')
      || !VERSION_RE.test(expected.contractVersion ?? '')
    ) return receipt(metadata, 'failed', { containmentOk: false, available: false, digestOk: false, classOk: false });
  }

  let row: Record<string, unknown> | undefined;
  try {
    // Both filters are parameterised on the TRUSTED scope: the binding id and
    // the active project. No caller string is interpolated into the statement.
    const result = await client.query(RECHECK_SQL, [metadata.evidenceId, metadata.projectId]);
    row = result?.rows?.[0];
  } catch {
    // An unreadable authority is never an implied pass. The error is not
    // propagated or logged here: it may carry a connection string or host
    // detail, and this module must not become a raw sink.
    return receipt(metadata, 'failed', { containmentOk: false, available: false, digestOk: false, classOk: false });
  }

  // Absent, or present only in another project — both read as unavailable.
  if (!row) return receipt(metadata, 'unavailable', { containmentOk: false, available: false, digestOk: false, classOk: false });
  if (row.project_id !== metadata.projectId || row.binding_id !== metadata.evidenceId) {
    return receipt(metadata, 'unavailable', { containmentOk: false, available: false, digestOk: false, classOk: false });
  }

  // §7 identity must be structurally intact before any verdict is derived. A
  // binding missing a required digest or version is not a stale or changed
  // proof — it is an unusable record, and guessing its state would be invention.
  if (
    !DIGEST_RE.test(String(row.anchor_selected_digest ?? ''))
    || !DIGEST_RE.test(String(row.dependency_fingerprint ?? ''))
    || !VERSION_RE.test(String(row.inspector_version ?? ''))
    || !VERSION_RE.test(String(row.runner_version ?? ''))
    || !VERSION_RE.test(String(row.contract_version ?? ''))
  ) return receipt(metadata, 'failed', { containmentOk: false, available: false, digestOk: false, classOk: false });

  // Lifecycle: only a `current` binding may back new work. `superseded` is a
  // legitimate historical version, so it reports `stale` rather than an error.
  if (row.lifecycle_state !== 'current') {
    return receipt(metadata, 'stale', { containmentOk: true, available: false, digestOk: false, classOk: false });
  }

  // The current binding must still point at a live, non-tombstoned artifact
  // version. A deleted payload is explicitly `unavailable`, not a digest
  // mismatch: the bytes are gone, so no digest claim can be made about them.
  if (!LIVE_ARTIFACT_STATES.has(String(row.artifact_lifecycle_state ?? ''))) {
    return receipt(metadata, 'unavailable', { containmentOk: true, available: false, digestOk: false, classOk: false });
  }
  if (row.payload_deleted_at !== null && row.payload_deleted_at !== undefined) {
    return receipt(metadata, 'unavailable', { containmentOk: true, available: false, digestOk: false, classOk: false });
  }

  // Content identity: the durable digest/size must still be exactly the accepted
  // identity, the registry and content rows must agree with each other, and the
  // content id must be the identity actually derived from those bytes.
  const contentSize = toSize(row.content_size_bytes);
  const artifactSize = toSize(row.artifact_size_bytes);
  const derived = artifactContentIdentityFromDigest(metadata.projectId, metadata.contentDigest, metadata.sizeBytes);
  if (
    row.digest_algorithm !== ARTIFACT_DIGEST_ALGORITHM
    || String(row.digest_algorithm_version) !== ARTIFACT_DIGEST_ALGORITHM_VERSION
    || row.content_digest !== metadata.contentDigest
    || row.artifact_digest !== metadata.contentDigest
    || contentSize === null || contentSize !== metadata.sizeBytes
    || artifactSize === null || artifactSize !== metadata.sizeBytes
    || row.content_id !== derived.id
  ) return receipt(metadata, 'mismatch', { containmentOk: true, available: true, digestOk: false, classOk: false });

  // A declared §7 context must match the stored binding exactly. A changed
  // selector, dependency set, or contract version is a different proof version
  // under §7, so the accepted metadata is describing evidence that moved.
  if (
    expected
    && (row.anchor_selected_digest !== expected.anchorSelectedDigest
      || row.dependency_fingerprint !== expected.dependencyFingerprint
      || row.inspector_version !== expected.inspectorVersion
      || row.runner_version !== expected.runnerVersion
      || row.contract_version !== expected.contractVersion)
  ) return receipt(metadata, 'mismatch', { containmentOk: true, available: true, digestOk: true, classOk: false });

  // Admission/authority metadata: evidence with no admission receipt has no
  // durable authority, and a merely `qualified` anchor is not current authority.
  // Revocation surfaces here — a revoked body is not admitted.
  if (
    row.anchor_outcome !== 'current'
    || row.body_admitted !== true
    || row.ingestion_class !== ADMISSIBLE_INGESTION_CLASS
    || !['A', 'B', 'C'].includes(String(row.authority_tier ?? ''))
  ) return receipt(metadata, 'ineligible', { containmentOk: false, available: true, digestOk: true, classOk: false });

  // Class: the stored artifact class must equal the accepted class AND still be
  // an eligible K1 source class.
  const storedMetadata = toMetadata(row.artifact_metadata);
  const storedClass = storedMetadata?.artifactClass;
  if (
    typeof storedClass !== 'string'
    || storedClass !== metadata.sourceClass
    || !(ELIGIBLE_SOURCE_CLASSES as readonly string[]).includes(storedClass)
  ) return receipt(metadata, 'ineligible', { containmentOk: true, available: true, digestOk: true, classOk: false });

  // Metadata authority is now satisfied. An injected inspector may only
  // DOWNGRADE this verdict — it is consulted last, and never consulted at all
  // once metadata authority has already refused.
  if (deps.inspectDigest) {
    let verdict: EvidenceInspectionVerdict;
    try {
      verdict = await deps.inspectDigest({
        projectId: metadata.projectId,
        artifactId: String(row.artifact_id),
        contentDigest: metadata.contentDigest,
        sizeBytes: metadata.sizeBytes,
      });
    } catch {
      return receipt(metadata, 'failed', { containmentOk: false, available: false, digestOk: false, classOk: true });
    }
    if (!verdict || typeof verdict !== 'object') {
      return receipt(metadata, 'failed', { containmentOk: false, available: false, digestOk: false, classOk: true });
    }
    if (verdict.containmentOk !== true) {
      return receipt(metadata, 'failed', { containmentOk: false, available: verdict.available === true, digestOk: false, classOk: true });
    }
    if (verdict.available !== true) {
      return receipt(metadata, 'unavailable', { containmentOk: true, available: false, digestOk: false, classOk: true });
    }
    if (verdict.digestOk !== true) {
      return receipt(metadata, 'mismatch', { containmentOk: true, available: true, digestOk: false, classOk: true });
    }
  }

  return receipt(metadata, 'verified');
}

/**
 * Compose recheck -> classify -> bounded intent.
 *
 * The intent is produced by `classifyK1Eligibility` alone, so the single
 * fail-closed gate stays authoritative and this helper cannot mint an intent of
 * its own. It selects no host, model, provider, or prompt and performs no
 * dispatch: an eligible result is a typed *intention* to do bounded work.
 */
export async function planCurrentEvidenceDispatch(
  request: EvidenceRecheckRequest,
  client: EvidenceRecheckClient,
  deps: EvidenceRecheckDeps = {},
): Promise<EvidenceDispatchPlan> {
  const recheck = await recheckCurrentEvidence(request, client, deps);
  const decision = classifyK1Eligibility({ metadata: request?.metadata, recheck });
  return {
    contractVersion: EVIDENCE_RECHECK_CONTRACT_VERSION,
    recheck,
    decision,
    hostDispatchIntent: decision.eligible ? decision.hostDispatchIntent : null,
  };
}

export { K1_ELIGIBILITY_CONTRACT_VERSION };
