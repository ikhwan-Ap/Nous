/**
 * K2 — bounded harness-neutral semantic candidate capsule (pure logic, no I/O).
 *
 * MASTER_PLAN order 11 / §9.3: "the selected harness adapter receives one
 * bounded frozen candidate capsule". This module builds exactly that capsule and
 * nothing else. It does not dispatch, execute, publish, or persist, and it names
 * no model, provider, account, credential, prompt, or transcript — §9.2 makes
 * those forbidden knowledge fields, so they are absent by construction rather
 * than filtered later.
 *
 * What the capsule may carry is deliberately closed:
 *
 *   - canonical identity binding only: the K1-derived job identity (project,
 *     evidence, content digest, size, eligible class) plus the §7 evidence
 *     binding (claim/criterion/proof role + anchor selected digest, dependency
 *     fingerprint, inspector/runner/contract versions);
 *   - the operation idempotency key, so the same bounded operation over the same
 *     source derives the same capsule identity;
 *   - the requested structured proposal schema, which may only NARROW the frozen
 *     ceilings, never widen them.
 *
 * The source BODY never enters. K1 already authenticated the bytes and the
 * capsule carries their digest; the harness reads the source through its own
 * native mechanism under host authority. That is what makes this harness-neutral
 * — no prompt is authored here, only a typed request.
 *
 * Identity: `capsuleId`/`capsuleDigest` are derived from a canonical
 * key-sorted serialization, so two capsules describing the same facts are the
 * same capsule regardless of construction order. Every §7 dimension
 * participates, so evidence re-bound under a changed selector, dependency set,
 * or contract version is a DIFFERENT capsule rather than a silent reuse.
 *
 * ponytail: this is the pure capsule core only. The durable job row, lease,
 * cursor, and the actual adapter dispatch/`submit_result` wiring are owned by
 * the K1 durable-jobs lane and H0 transport; this module owns no schema and
 * adds no migration, route, server, or worker surface.
 */

import { createHash } from 'node:crypto';
import { containsBareSecret } from '../security/redaction.js';
import {
  DISCOVERY_DELTA_CLASSES,
  ELIGIBLE_SOURCE_CLASSES,
  KNOWLEDGE_KINDS,
  KNOWLEDGE_SCHEMA_VERSION,
  type DiscoveryDeltaClass,
  type EligibleSourceClass,
  type KnowledgeError,
  type KnowledgeKind,
  type KnowledgeResult,
} from './contracts.js';
import { K1_ELIGIBILITY_CONTRACT_VERSION, type HostDispatchIntent } from './eligibility.js';

export const K2_SEMANTIC_CAPSULE_CONTRACT_VERSION = 'k2_semantic_capsule/v1' as const;
/** The structured proposal schema this capsule requests back. Versioned separately
 *  from the knowledge schema so a result contract can move without reopening §9.2. */
export const PROPOSAL_SCHEMA_VERSION = 1 as const;

/** Frozen §9.2 ceilings. A requested schema may narrow these; nothing may widen them. */
export const PROPOSAL_MAX_COUNT = 64;
export const STATEMENT_MAX_BYTES = 1_000;
export const DEPENDENCY_MAX_COUNT = 32;
/** Hard byte ceiling on the canonical capsule. Mirrors the §9.2 checkpoint bound. */
export const CAPSULE_MAX_BYTES = 64 * 1024;
/** Hard structural depth bound: the capsule shape is shallow and fully known. */
export const CAPSULE_MAX_DEPTH = 6;

const ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;
const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const VERSION_RE = /^[A-Za-z0-9_.:-]{1,64}$/;
const JOB_ID_RE = /^job_[0-9a-f]{32}$/;
const INTENT_ID_RE = /^knowledge_dispatch_[0-9a-f]{32}$/;
const OPERATION_KEY_RE = /^[A-Za-z0-9_.:-]{1,160}$/;

/**
 * Raw-sink key and value guards. Mirrors the frozen `contracts.ts` posture: a
 * forbidden field is refused rather than stripped, so a caller can never believe
 * it shipped context that was silently dropped.
 */
const RAW_KEY_PART_RE = /(?:prompt|transcript|sourcebody|sourcequote|sourcetext|sourcecontent|body|provider|account|model|credential|apikey|token|secret|password|stdout|stderr|cwd|path)/i;
const RAW_VALUE_RE = /(?:raw\s*(?:prompt|transcript|source)|(?:prompt|transcript)\s*(?:text|body|content)|source\s*(?:body|quote|text|content)|model\s*(?:request|response|output)|stdout|stderr|(?:api[_ -]?key|secret|credential|password)\s*[:=]|\b(?:bearer|sk-[a-z0-9_-]{8,})\b)/i;
const MACHINE_PATH_RE = /(?:^[A-Za-z]:[\\/]|^\\\\|^\/(?:Users|home|var|tmp|private|workspace)(?:\/|$))/;

/** §7 evidence-binding identity. Exactly the dimensions `evidenceBindingId` hashes. */
export type SemanticCapsuleBinding = {
  claimId: string;
  criterionId: string;
  proofRole: string;
  anchorSelectedDigest: string;
  dependencyFingerprint: string;
  inspectorVersion: string;
  runnerVersion: string;
  contractVersion: string;
};

/** The structured proposal schema the capsule requests. Bounds only — no prompt. */
export type RequestedProposalSchema = {
  proposalSchemaVersion: typeof PROPOSAL_SCHEMA_VERSION;
  maxProposals: number;
  statementMaxBytes: number;
  maxDependencies: number;
  allowedKnowledgeKinds: readonly KnowledgeKind[];
  allowedDeltaClasses: readonly DiscoveryDeltaClass[];
};

/** Caller-supplied narrowing of the requested schema. Every field is optional. */
export type RequestedProposalSchemaInput = {
  maxProposals?: number;
  statementMaxBytes?: number;
  maxDependencies?: number;
  allowedKnowledgeKinds?: readonly KnowledgeKind[];
  allowedDeltaClasses?: readonly DiscoveryDeltaClass[];
};

export type SemanticCapsuleInput = {
  /** Registered project slug. Must stay distinct from the lifecycle `projectId`. */
  projectSlug: string;
  /** The bounded typed intent K1's gate produced. Never hand-minted here. */
  hostDispatchIntent: HostDispatchIntent;
  binding: SemanticCapsuleBinding;
  operationIdempotencyKey: string;
  requestedProposalSchema?: RequestedProposalSchemaInput;
};

/** The frozen bounded capsule handed to the selected adapter. */
export type SemanticCapsule = {
  schemaVersion: typeof KNOWLEDGE_SCHEMA_VERSION;
  capsuleContractVersion: typeof K2_SEMANTIC_CAPSULE_CONTRACT_VERSION;
  capsuleId: string;
  capsuleDigest: string;
  projectId: string;
  projectSlug: string;
  operationIdempotencyKey: string;
  source: {
    jobId: string;
    evidenceId: string;
    contentDigest: string;
    sizeBytes: number;
    sourceClass: EligibleSourceClass;
  };
  binding: SemanticCapsuleBinding;
  requestedProposalSchema: RequestedProposalSchema;
};

const INPUT_KEYS = new Set([
  'projectSlug', 'hostDispatchIntent', 'binding', 'operationIdempotencyKey', 'requestedProposalSchema',
]);
const BINDING_KEYS = new Set([
  'claimId', 'criterionId', 'proofRole', 'anchorSelectedDigest', 'dependencyFingerprint',
  'inspectorVersion', 'runnerVersion', 'contractVersion',
]);
const INTENT_KEYS = new Set([
  'contractVersion', 'intentId', 'jobId', 'projectId', 'evidenceId', 'contentDigest',
  'sizeBytes', 'sourceClass', 'schemaVersion',
]);
const REQUESTED_SCHEMA_KEYS = new Set([
  'maxProposals', 'statementMaxBytes', 'maxDependencies', 'allowedKnowledgeKinds', 'allowedDeltaClasses',
]);

function fail(errors: KnowledgeError[]): KnowledgeResult<never> {
  return { ok: false, errors };
}

function error(code: string, field: string | undefined, message: string): KnowledgeError {
  return field ? { code, field, message } : { code, message };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isPlainArray(value: unknown): value is unknown[] {
  return Array.isArray(value) && Object.getPrototypeOf(value) === Array.prototype;
}

/** A record whose keys are exactly the allowed set — no extra sink/authority field. */
function hasExactKeys(value: Record<string, unknown>, allowed: Set<string>): boolean {
  const keys = Object.keys(value);
  return keys.length === allowed.size && keys.every((key) => allowed.has(key));
}

function isForbiddenKey(key: string): boolean {
  if (containsBareSecret(key)) return true;
  // Declared identity fields whose names collide with the sink vocabulary are
  // allowed by exact name; everything else matching a sink part is refused.
  if (BINDING_KEYS.has(key) || INTENT_KEYS.has(key) || INPUT_KEYS.has(key) || REQUESTED_SCHEMA_KEYS.has(key)) return false;
  const normalized = key.replace(/[^A-Za-z0-9]/g, '');
  return RAW_KEY_PART_RE.test(normalized);
}

function hasForbiddenText(value: string): boolean {
  return RAW_VALUE_RE.test(value) || MACHINE_PATH_RE.test(value) || containsBareSecret(value);
}

/**
 * Structural scan for raw sinks, circular references, and excessive depth. Runs
 * before any field is read so a hostile shape is refused rather than partly
 * interpreted.
 */
function scanInput(
  value: unknown,
  field: string,
  errors: KnowledgeError[],
  seen: WeakSet<object>,
  depth: number,
): void {
  if (typeof value === 'string') {
    if (hasForbiddenText(value)) {
      errors.push(error('K2_FORBIDDEN_CONTENT', field, 'raw, provider, or path content is forbidden in a capsule'));
    }
    return;
  }
  if (!value || typeof value !== 'object') return;
  if (depth > CAPSULE_MAX_DEPTH) {
    errors.push(error('K2_DEPTH_EXCEEDED', field, 'capsule input exceeds its structural depth bound'));
    return;
  }
  if (seen.has(value)) {
    errors.push(error('K2_CIRCULAR_INPUT', field, 'capsule input must not contain circular references'));
    return;
  }
  seen.add(value);
  for (const [key, nested] of Object.entries(value)) {
    const child = `${field}.${key}`;
    if (isForbiddenKey(key)) {
      errors.push(error('K2_FORBIDDEN_CONTENT', child, 'raw sink field is forbidden in a capsule'));
    }
    scanInput(nested, child, errors, seen, depth + 1);
  }
  seen.delete(value);
}

function validBinding(value: unknown): value is SemanticCapsuleBinding {
  if (!isPlainRecord(value) || !hasExactKeys(value, BINDING_KEYS)) return false;
  return (
    typeof value.claimId === 'string' && ID_RE.test(value.claimId)
    && typeof value.criterionId === 'string' && ID_RE.test(value.criterionId)
    && typeof value.proofRole === 'string' && ID_RE.test(value.proofRole)
    && typeof value.anchorSelectedDigest === 'string' && SHA256_RE.test(value.anchorSelectedDigest)
    && typeof value.dependencyFingerprint === 'string' && SHA256_RE.test(value.dependencyFingerprint)
    && typeof value.inspectorVersion === 'string' && VERSION_RE.test(value.inspectorVersion)
    && typeof value.runnerVersion === 'string' && VERSION_RE.test(value.runnerVersion)
    && typeof value.contractVersion === 'string' && VERSION_RE.test(value.contractVersion)
  );
}

/**
 * The intent must be a structurally intact K1 product. It is re-validated rather
 * than trusted: this module is the last pure gate before a capsule exists, and a
 * borrowed or edited intent must not become a dispatchable capsule.
 */
function validIntent(value: unknown): value is HostDispatchIntent {
  if (!isPlainRecord(value) || !hasExactKeys(value, INTENT_KEYS)) return false;
  return (
    value.contractVersion === K1_ELIGIBILITY_CONTRACT_VERSION
    && typeof value.intentId === 'string' && INTENT_ID_RE.test(value.intentId)
    && typeof value.jobId === 'string' && JOB_ID_RE.test(value.jobId)
    && typeof value.projectId === 'string' && ID_RE.test(value.projectId)
    && typeof value.evidenceId === 'string' && ID_RE.test(value.evidenceId)
    && typeof value.contentDigest === 'string' && SHA256_RE.test(value.contentDigest)
    && typeof value.sizeBytes === 'number' && Number.isSafeInteger(value.sizeBytes) && value.sizeBytes >= 0
    && (ELIGIBLE_SOURCE_CLASSES as readonly string[]).includes(value.sourceClass as string)
    && value.schemaVersion === KNOWLEDGE_SCHEMA_VERSION
  );
}

/** Resolve the requested schema, refusing any widening of a frozen ceiling. */
function resolveRequestedSchema(
  value: unknown,
  errors: KnowledgeError[],
): RequestedProposalSchema | null {
  if (value === undefined) {
    return {
      proposalSchemaVersion: PROPOSAL_SCHEMA_VERSION,
      maxProposals: PROPOSAL_MAX_COUNT,
      statementMaxBytes: STATEMENT_MAX_BYTES,
      maxDependencies: DEPENDENCY_MAX_COUNT,
      allowedKnowledgeKinds: [...KNOWLEDGE_KINDS],
      allowedDeltaClasses: [...DISCOVERY_DELTA_CLASSES],
    };
  }
  if (!isPlainRecord(value)) {
    errors.push(error('K2_REQUESTED_SCHEMA_INVALID', 'requestedProposalSchema', 'requested schema must be an object'));
    return null;
  }
  for (const key of Object.keys(value)) {
    if (!REQUESTED_SCHEMA_KEYS.has(key)) {
      errors.push(error('K2_FIELD_UNKNOWN', `requestedProposalSchema.${key}`, 'unknown requested schema field'));
    }
  }

  const bounded = (key: 'maxProposals' | 'statementMaxBytes' | 'maxDependencies', ceiling: number): number | null => {
    const raw = value[key];
    if (raw === undefined) return ceiling;
    if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < 1 || raw > ceiling) {
      errors.push(error('K2_REQUESTED_SCHEMA_INVALID', `requestedProposalSchema.${key}`, `${key} must be a positive integer no greater than its frozen ceiling`));
      return null;
    }
    return raw;
  };
  const maxProposals = bounded('maxProposals', PROPOSAL_MAX_COUNT);
  const statementMaxBytes = bounded('statementMaxBytes', STATEMENT_MAX_BYTES);
  const maxDependencies = bounded('maxDependencies', DEPENDENCY_MAX_COUNT);

  const vocabulary = <T extends string>(
    key: 'allowedKnowledgeKinds' | 'allowedDeltaClasses',
    frozen: readonly T[],
  ): readonly T[] | null => {
    const raw = value[key];
    if (raw === undefined) return frozen;
    if (!isPlainArray(raw) || raw.length === 0 || raw.length > frozen.length) {
      errors.push(error('K2_REQUESTED_SCHEMA_INVALID', `requestedProposalSchema.${key}`, `${key} must be a non-empty bounded subset of the frozen vocabulary`));
      return null;
    }
    const seen = new Set<string>();
    for (const entry of raw) {
      if (typeof entry !== 'string' || !(frozen as readonly string[]).includes(entry) || seen.has(entry)) {
        errors.push(error('K2_REQUESTED_SCHEMA_INVALID', `requestedProposalSchema.${key}`, `${key} contains an unknown or duplicate value`));
        return null;
      }
      seen.add(entry);
    }
    // Preserve the frozen order so the capsule identity is order-independent.
    return frozen.filter((entry) => seen.has(entry));
  };
  const allowedKnowledgeKinds = vocabulary('allowedKnowledgeKinds', KNOWLEDGE_KINDS);
  const allowedDeltaClasses = vocabulary('allowedDeltaClasses', DISCOVERY_DELTA_CLASSES);

  if (maxProposals === null || statementMaxBytes === null || maxDependencies === null
    || allowedKnowledgeKinds === null || allowedDeltaClasses === null) return null;

  return {
    proposalSchemaVersion: PROPOSAL_SCHEMA_VERSION,
    maxProposals,
    statementMaxBytes,
    maxDependencies,
    allowedKnowledgeKinds,
    allowedDeltaClasses,
  };
}

/**
 * Deterministic canonical serialization: object keys sorted, arrays kept in
 * their declared (frozen-vocabulary) order. Two capsules with the same facts
 * serialize byte-identically regardless of construction order, so the digest is
 * a stable identity rather than an artifact of literal key order.
 */
function canonicalize(value: unknown): string {
  if (value === null || typeof value === 'number' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, nested]) => nested !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, nested]) => `${JSON.stringify(key)}:${canonicalize(nested)}`).join(',')}}`;
  }
  return 'null';
}

/** Canonical serialization of a built capsule. Stable input to the digest. */
export function canonicalizeSemanticCapsule(capsule: SemanticCapsule): string {
  return canonicalize(capsule);
}

/**
 * Build one bounded frozen semantic candidate capsule.
 *
 * Fails closed on every uncertainty: a malformed intent, a broken §7 binding, a
 * widened schema request, an unknown key, a raw sink, or an oversize result all
 * return errors and NO capsule. Nothing is dispatched, executed, or persisted.
 */
export function buildSemanticCapsule(input: SemanticCapsuleInput): KnowledgeResult<SemanticCapsule> {
  if (!isPlainRecord(input)) {
    return fail([error('K2_CAPSULE_INPUT_INVALID', undefined, 'capsule input must be a plain object')]);
  }

  const errors: KnowledgeError[] = [];
  scanInput(input, 'capsule', errors, new WeakSet<object>(), 0);
  for (const key of Object.keys(input)) {
    if (INPUT_KEYS.has(key) || isForbiddenKey(key)) continue;
    errors.push(error('K2_FIELD_UNKNOWN', `capsule.${key}`, 'unknown capsule input field'));
  }

  if (!validIntent(input.hostDispatchIntent)) {
    errors.push(error('K2_DISPATCH_INTENT_INVALID', 'hostDispatchIntent', 'a structurally intact K1 host-dispatch intent is required'));
  }
  if (!validBinding(input.binding)) {
    errors.push(error('K2_BINDING_INVALID', 'binding', 'a complete §7 evidence binding identity is required'));
  }
  if (typeof input.operationIdempotencyKey !== 'string' || !OPERATION_KEY_RE.test(input.operationIdempotencyKey)) {
    errors.push(error('K2_OPERATION_KEY_INVALID', 'operationIdempotencyKey', 'operationIdempotencyKey must be a bounded identity'));
  }
  if (typeof input.projectSlug !== 'string' || !SLUG_RE.test(input.projectSlug)) {
    errors.push(error('K2_PROJECT_SLUG_INVALID', 'projectSlug', 'projectSlug must be a registered lowercase slug'));
  }

  const requestedProposalSchema = resolveRequestedSchema(input.requestedProposalSchema, errors);

  if (errors.length || !requestedProposalSchema) return fail(errors);

  const intent = input.hostDispatchIntent;
  const binding = input.binding;

  // §9.2/F0 gate 3: the lifecycle id and the registered slug are distinct
  // identities. A slug equal to the project id means one was coerced from the
  // other, and no downstream reader could tell them apart again.
  if (intent.projectId === input.projectSlug) {
    return fail([error('K2_PROJECT_IDENTITY_INVALID', 'projectSlug', 'projectSlug and projectId must remain distinct identities')]);
  }

  const body: Omit<SemanticCapsule, 'capsuleId' | 'capsuleDigest'> = {
    schemaVersion: KNOWLEDGE_SCHEMA_VERSION,
    capsuleContractVersion: K2_SEMANTIC_CAPSULE_CONTRACT_VERSION,
    projectId: intent.projectId,
    projectSlug: input.projectSlug,
    operationIdempotencyKey: input.operationIdempotencyKey,
    source: {
      jobId: intent.jobId,
      evidenceId: intent.evidenceId,
      contentDigest: intent.contentDigest,
      sizeBytes: intent.sizeBytes,
      sourceClass: intent.sourceClass,
    },
    binding: {
      claimId: binding.claimId,
      criterionId: binding.criterionId,
      proofRole: binding.proofRole,
      anchorSelectedDigest: binding.anchorSelectedDigest,
      dependencyFingerprint: binding.dependencyFingerprint,
      inspectorVersion: binding.inspectorVersion,
      runnerVersion: binding.runnerVersion,
      contractVersion: binding.contractVersion,
    },
    requestedProposalSchema,
  };

  // The digest covers the whole capsule body, so every identity dimension —
  // including each §7 field and the operation key — participates in identity.
  const canonicalBody = canonicalize(body);
  if (Buffer.byteLength(canonicalBody, 'utf8') > CAPSULE_MAX_BYTES) {
    return fail([error('K2_CAPSULE_TOO_LARGE', undefined, 'capsule exceeds its 64 KiB ceiling')]);
  }
  const capsuleDigest = createHash('sha256').update(canonicalBody, 'utf8').digest('hex');

  return {
    ok: true,
    value: {
      ...body,
      capsuleId: `kcap_${capsuleDigest.slice(0, 32)}`,
      capsuleDigest,
    },
  };
}
