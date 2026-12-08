/**
 * K2 — deterministic semantic result validation and grouped review (pure logic).
 *
 * MASTER_PLAN order 11 / §9.3: "deterministic validation and grouped review
 * return typed proposals only". This module is that validator. It grades one
 * bounded structured result against the exact capsule that requested it and
 * returns typed CANDIDATE proposals grouped for review.
 *
 * What it deliberately does NOT do (DoD K2/K3 and §9.1):
 *
 *   - it never ratifies, accepts, publishes, or promotes anything. Every
 *     admitted proposal is `state: 'candidate'`, and a result that tries to
 *     declare its own state/disposition/authority is refused rather than
 *     stripped — "structured model output cannot select trust, audience,
 *     approval, lifecycle status, evidence freshness, or publication state";
 *   - it persists nothing and performs no I/O. There is no client, no
 *     transaction, and no event append here;
 *   - it names no model, provider, account, or prompt. §9.2 makes those
 *     forbidden knowledge fields, so `modelId`/`promptVersion` are refused as
 *     unknown keys rather than carried. A harness-neutral result describes
 *     knowledge, not the runtime that produced it.
 *
 * Provenance is re-derived from the ACTIVE capsule, never copied from the
 * result. A result may only *agree* with its capsule's identities; every
 * proposal then inherits capsule/evidence/job/§7-binding provenance that the
 * producer could not have forged, because the capsule digest is recomputed and
 * a tampered capsule is refused before any proposal is read.
 *
 * Grouped review follows KNOWLEDGE_AND_DECISIONS_SPEC §3: the batch is grouped
 * by capability/workflow/entity/rule/unknown so reviewers see coherent units
 * rather than disconnected fragments. Grouping is deterministic — group order
 * and member order are sorted — so the same result always renders the same
 * review surface.
 *
 * ponytail: this validator is the admissibility gate only. Semantic
 * ratification, publication, supersession, and the durable proposal store are
 * K3 concerns owned by lanes that own schema; nothing here writes them.
 */

import {
  DISCOVERY_DELTA_CLASSES,
  KNOWLEDGE_KINDS,
  type AssertionClass,
  type DiscoveryDeltaClass,
  type KnowledgeError,
  type KnowledgeKind,
  type KnowledgeResult,
} from './contracts.js';
import { containsBareSecret } from '../security/redaction.js';
import {
  CAPSULE_MAX_BYTES,
  K2_SEMANTIC_CAPSULE_CONTRACT_VERSION,
  PROPOSAL_SCHEMA_VERSION,
  canonicalizeSemanticCapsule,
  type SemanticCapsule,
} from './semantic-capsule.js';
import { createHash } from 'node:crypto';

export const K2_RESULT_VALIDATION_CONTRACT_VERSION = 'k2_result_validation/v2' as const;

/**
 * Closed review-grouping vocabulary (KNOWLEDGE_AND_DECISIONS_SPEC §3). These are
 * REVIEW surfaces, not knowledge kinds: several kinds legitimately review together
 * as one "rule" unit, and anything uncertain reviews as "unknown" whatever its kind.
 */
export const PROPOSAL_REVIEW_GROUPS = ['capability', 'entity', 'rule', 'unknown', 'workflow'] as const;
export type ProposalReviewGroup = (typeof PROPOSAL_REVIEW_GROUPS)[number];

/**
 * A producer may raise a specific need for human attention. These are requests,
 * never outcomes: none means approved, ratified, accepted, or published.
 */
export const REVIEW_REQUEST_KINDS = Object.freeze([
  'discussion_required',
  'review_required',
  'approval_requested',
] as const);
export type ReviewRequestKind = (typeof REVIEW_REQUEST_KINDS)[number];

/** Closed machine-readable reasons; free-form rationale is intentionally absent. */
export const REVIEW_REQUEST_REASONS = Object.freeze([
  'ambiguous_meaning',
  'conflicting_evidence',
  'insufficient_context',
  'normative_choice',
  'high_impact',
] as const);
export type ReviewRequestReason = (typeof REVIEW_REQUEST_REASONS)[number];

export type ProposalReviewRequest = {
  kind: ReviewRequestKind;
  reason: ReviewRequestReason;
};

/** Hard ceiling on the serialized result, independent of the capsule's own bound. */
export const RESULT_MAX_BYTES = 64 * 1024;
/** The result envelope is shallow and fully known; anything deeper is hostile. */
export const RESULT_MAX_DEPTH = 6;

const ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const CAPSULE_ID_RE = /^kcap_[0-9a-f]{32}$/;
const JOB_ID_RE = /^job_[0-9a-f]{32}$/;

const RAW_KEY_PART_RE = /(?:prompt|transcript|sourcebody|sourcequote|sourcetext|sourcecontent|body|provider|account|model|credential|apikey|token|secret|password|stdout|stderr|cwd|path)/i;
const RAW_VALUE_RE = /(?:raw\s*(?:prompt|transcript|source)|(?:prompt|transcript)\s*(?:text|body|content)|source\s*(?:body|quote|text|content)|model\s*(?:request|response|output)|stdout|stderr|(?:api[_ -]?key|secret|credential|password)\s*[:=]|\b(?:bearer|sk-[a-z0-9_-]{8,})\b|\bcurrent\s+pass\b)/i;
const MACHINE_PATH_RE = /(?:^[A-Za-z]:[\\/]|^\\\\|^\/(?:Users|home|var|tmp|private|workspace)(?:\/|$))/;
/** Any machine path anywhere in a statement, not only at its start. */
const EMBEDDED_PATH_RE = /(?:[A-Za-z]:[\\/][^\s]{2,}|(?:^|\s)\/(?:Users|home|var|tmp|private|workspace)\/[^\s]{2,})/;

/** A bounded class distribution over one closed semantic vocabulary. */
export type ClassDistribution = Partial<Record<DiscoveryDeltaClass | KnowledgeKind, number>>;

/** Calibrated probability metadata attached to a bounded proposal. */
export type CalibratedProbability = {
  pCalibrated: number;
  uncertainty?: number;
  classDistribution?: ClassDistribution;
  calibrationProfileId: string;
};

/** A typed proposal exactly as a harness returns it. No state, no authority. */
export type SemanticProposal = {
  proposalId: string;
  knowledgeKind: KnowledgeKind;
  deltaClass: DiscoveryDeltaClass;
  statement: string;
  dependencies: string[];
  governingDecisionIds: string[];
  /** Optional producer-raised attention request. It carries no authority. */
  reviewRequest?: ProposalReviewRequest;
  /** Optional calibrated probability estimate and distribution. */
  calibratedProbability?: CalibratedProbability;
};

/** Provenance re-derived from the active capsule; never copied from the result. */
export type ProposalProvenance = {
  capsuleId: string;
  capsuleDigest: string;
  jobId: string;
  projectId: string;
  evidenceId: string;
  sourceDigest: string;
  claimId: string;
  criterionId: string;
  proofRole: string;
};

/** An admitted proposal. `state` is frozen to `candidate` by construction. */
export type ValidatedSemanticProposal = {
  proposalId: string;
  knowledgeKind: KnowledgeKind;
  deltaClass: DiscoveryDeltaClass;
  assertionClass: AssertionClass;
  statement: string;
  dependencies: string[];
  governingDecisionIds: string[];
  state: 'candidate';
  reviewGroup: ProposalReviewGroup;
  /** Preserved as a request only; downstream review/PM authority decides it. */
  reviewRequest?: ProposalReviewRequest;
  /** Validated calibrated probability estimate, when supplied. */
  calibratedProbability?: CalibratedProbability;
  provenance: ProposalProvenance;
};

export type ProposalReviewGrouping = {
  group: ProposalReviewGroup;
  proposalIds: string[];
};

export type ValidatedSemanticResult = {
  contractVersion: typeof K2_RESULT_VALIDATION_CONTRACT_VERSION;
  proposalSchemaVersion: typeof PROPOSAL_SCHEMA_VERSION;
  capsuleId: string;
  capsuleDigest: string;
  projectId: string;
  proposals: ValidatedSemanticProposal[];
  reviewGroups: ProposalReviewGrouping[];
};

const RESULT_KEYS = new Set([
  'proposalSchemaVersion', 'capsuleId', 'capsuleDigest', 'jobId', 'projectId',
  'evidenceId', 'sourceDigest', 'proposals',
]);
const PROPOSAL_KEYS = new Set([
  'proposalId', 'knowledgeKind', 'deltaClass', 'statement', 'dependencies', 'governingDecisionIds',
  'reviewRequest', 'calibratedProbability',
]);
const REVIEW_REQUEST_KEYS = new Set(['kind', 'reason']);
const CALIBRATED_PROBABILITY_KEYS = new Set([
  'pCalibrated', 'uncertainty', 'classDistribution', 'calibrationProfileId',
]);
const CLASS_DISTRIBUTION_SUM_MIN = 0.999;
const CLASS_DISTRIBUTION_SUM_MAX = 1.001;

/**
 * Kinds whose own definition is uncertainty. Mirrors the frozen `contracts.ts`
 * pair check: an uncertain kind cannot ride the one delta class that derives
 * `explicit_fact`.
 */
const UNCERTAIN_KNOWLEDGE_KINDS = new Set<KnowledgeKind>(['assumption', 'open_question']);

/**
 * Knowledge kind -> review surface. Several kinds share the "rule" surface
 * because a reviewer judges an obligation, constraint, requirement, risk, and
 * driver as one normative unit; splitting them would produce exactly the
 * disconnected-fragment review §3 forbids.
 */
const REVIEW_GROUP_BY_KIND: Record<KnowledgeKind, ProposalReviewGroup> = {
  glossary_term: 'entity',
  entity: 'entity',
  relation: 'entity',
  workflow: 'workflow',
  workflow_rule: 'workflow',
  capability: 'capability',
  constraint: 'rule',
  requirement: 'rule',
  acceptance_obligation: 'rule',
  architecture_driver: 'rule',
  risk: 'rule',
  open_question: 'unknown',
  assumption: 'unknown',
};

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

function isForbiddenKey(key: string): boolean {
  if (containsBareSecret(key)) return true;
  if (RESULT_KEYS.has(key) || PROPOSAL_KEYS.has(key)) return false;
  return RAW_KEY_PART_RE.test(key.replace(/[^A-Za-z0-9]/g, ''));
}

function hasForbiddenText(value: string): boolean {
  return RAW_VALUE_RE.test(value) || MACHINE_PATH_RE.test(value) || EMBEDDED_PATH_RE.test(value) || containsBareSecret(value);
}

function normalizedStatement(value: unknown, maxBytes: number): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.normalize('NFC').trim().replace(/\s+/gu, ' ');
  return normalized && Buffer.byteLength(normalized, 'utf8') <= maxBytes ? normalized : null;
}

function mapAssertion(deltaClass: DiscoveryDeltaClass): AssertionClass {
  if (deltaClass === 'stated') return 'explicit_fact';
  if (deltaClass === 'assumed' || deltaClass === 'inferred') return 'inference';
  // `unknown` and `proposed_decision` both derive `unknown`; §9.2 forbids a
  // proposed decision from ever deriving a ratified decision here.
  return 'unknown';
}

function scanResult(
  value: unknown,
  field: string,
  errors: KnowledgeError[],
  seen: WeakSet<object>,
  depth: number,
): void {
  if (typeof value === 'string') {
    if (hasForbiddenText(value)) {
      errors.push(error('K2_FORBIDDEN_CONTENT', field, 'raw, provider, or path content is forbidden in a result'));
    }
    return;
  }
  if (!value || typeof value !== 'object') return;
  if (depth > RESULT_MAX_DEPTH) {
    errors.push(error('K2_DEPTH_EXCEEDED', field, 'result exceeds its structural depth bound'));
    return;
  }
  if (seen.has(value)) {
    errors.push(error('K2_CIRCULAR_INPUT', field, 'result must not contain circular references'));
    return;
  }
  seen.add(value);
  for (const [key, nested] of Object.entries(value)) {
    const child = `${field}.${key}`;
    if (isForbiddenKey(key)) {
      errors.push(error('K2_FORBIDDEN_CONTENT', child, 'raw sink or forbidden identity field is forbidden in a result'));
    }
    scanResult(nested, child, errors, seen, depth + 1);
  }
  seen.delete(value);
}

/**
 * The active capsule must be a structurally intact, digest-consistent product of
 * `buildSemanticCapsule`. A tampered capsule is refused BEFORE any proposal is
 * read, so forged provenance can never be minted from it.
 */
function validCapsule(capsule: unknown): capsule is SemanticCapsule {
  if (!isPlainRecord(capsule)) return false;
  if (capsule.capsuleContractVersion !== K2_SEMANTIC_CAPSULE_CONTRACT_VERSION) return false;
  if (typeof capsule.capsuleId !== 'string' || !CAPSULE_ID_RE.test(capsule.capsuleId)) return false;
  if (typeof capsule.capsuleDigest !== 'string' || !SHA256_RE.test(capsule.capsuleDigest)) return false;
  if (!isPlainRecord(capsule.source) || !isPlainRecord(capsule.binding)) return false;
  if (!isPlainRecord(capsule.requestedProposalSchema)) return false;

  // Recompute the digest over the capsule body exactly as the builder derived it.
  const { capsuleId, capsuleDigest, ...body } = capsule as Record<string, unknown>;
  const canonicalBody = canonicalizeSemanticCapsule(body as unknown as SemanticCapsule);
  if (Buffer.byteLength(canonicalBody, 'utf8') > CAPSULE_MAX_BYTES) return false;
  const recomputed = createHash('sha256').update(canonicalBody, 'utf8').digest('hex');
  return recomputed === capsuleDigest && capsuleId === `kcap_${recomputed.slice(0, 32)}`;
}

function checkReviewRequest(
  value: unknown,
  field: string,
  errors: KnowledgeError[],
): ProposalReviewRequest | undefined {
  if (value === undefined) return undefined;
  if (!isPlainRecord(value)) {
    errors.push(error('K2_REVIEW_REQUEST_INVALID', field, 'reviewRequest must be a plain object'));
    return undefined;
  }
  for (const key of Object.keys(value)) {
    if (!REVIEW_REQUEST_KEYS.has(key)) {
      errors.push(error('K2_REVIEW_REQUEST_FIELD_UNKNOWN', `${field}.${key}`, 'unknown review request field'));
    }
  }
  const rawKind = value.kind;
  const rawReason = value.reason;
  if (!(REVIEW_REQUEST_KINDS as readonly unknown[]).includes(rawKind)) {
    errors.push(error('K2_REVIEW_REQUEST_KIND_UNKNOWN', `${field}.kind`, 'unknown review request kind'));
  }
  if (!(REVIEW_REQUEST_REASONS as readonly unknown[]).includes(rawReason)) {
    errors.push(error('K2_REVIEW_REQUEST_REASON_UNKNOWN', `${field}.reason`, 'unknown review request reason'));
  }
  if (errors.some((item) => item.field === field || item.field?.startsWith(`${field}.`))) {
    return undefined;
  }
  return { kind: rawKind as ReviewRequestKind, reason: rawReason as ReviewRequestReason };
}

function isUnitNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
}

export function checkCalibratedProbability(
  value: unknown,
  field: string,
  errors: KnowledgeError[],
): CalibratedProbability | undefined {
  if (value === undefined) return undefined;
  if (!isPlainRecord(value)) {
    errors.push(error('K2_CALIBRATED_PROBABILITY_INVALID', field, 'calibratedProbability must be a plain object'));
    return undefined;
  }

  const initialErrorCount = errors.length;
  for (const key of Object.keys(value)) {
    if (!CALIBRATED_PROBABILITY_KEYS.has(key)) {
      errors.push(error('K2_FIELD_UNKNOWN', `${field}.${key}`, 'unknown calibratedProbability field'));
    }
  }

  const rawP = value.pCalibrated;
  const rawUncertainty = value.uncertainty;
  const rawDistribution = value.classDistribution;
  const rawProfileId = value.calibrationProfileId;

  if (!isUnitNumber(rawP)) {
    errors.push(error('K2_CALIBRATED_PROBABILITY_INVALID', `${field}.pCalibrated`, 'pCalibrated must be a finite number in [0, 1]'));
  }
  if (rawUncertainty !== undefined && !isUnitNumber(rawUncertainty)) {
    errors.push(error('K2_CALIBRATED_PROBABILITY_INVALID', `${field}.uncertainty`, 'uncertainty must be a finite number in [0, 1]'));
  }
  if (typeof rawProfileId !== 'string' || !ID_RE.test(rawProfileId)) {
    errors.push(error('K2_CALIBRATED_PROBABILITY_INVALID', `${field}.calibrationProfileId`, 'calibrationProfileId must match the bounded identifier format'));
  }

  let classDistribution: ClassDistribution | undefined;
  if (rawDistribution !== undefined) {
    if (!isPlainRecord(rawDistribution)) {
      errors.push(error('K2_CLASS_DISTRIBUTION_INVALID', `${field}.classDistribution`, 'classDistribution must be a plain object'));
    } else {
      const distKeys = Object.keys(rawDistribution);
      if (distKeys.length === 0) {
        errors.push(error('K2_CLASS_DISTRIBUTION_INVALID', `${field}.classDistribution`, 'classDistribution must not be empty'));
      } else {
        const allDelta = distKeys.every((k) => (DISCOVERY_DELTA_CLASSES as readonly string[]).includes(k));
        const allKind = distKeys.every((k) => (KNOWLEDGE_KINDS as readonly string[]).includes(k));
        if (!allDelta && !allKind) {
          errors.push(error('K2_CLASS_DISTRIBUTION_INVALID', `${field}.classDistribution`, 'classDistribution keys must belong to one closed semantic vocabulary'));
        } else {
          const snapshot: Record<string, number> = {};
          let sum = 0;
          for (const key of distKeys) {
            const prob = rawDistribution[key];
            if (!isUnitNumber(prob)) {
              errors.push(error('K2_CLASS_DISTRIBUTION_INVALID', `${field}.classDistribution.${key}`, 'distribution value must be a finite number in [0, 1]'));
            } else {
              snapshot[key] = prob;
              sum += prob;
            }
          }
          if (errors.length === initialErrorCount && (sum < CLASS_DISTRIBUTION_SUM_MIN || sum > CLASS_DISTRIBUTION_SUM_MAX)) {
            errors.push(error('K2_CLASS_DISTRIBUTION_INVALID', `${field}.classDistribution`, 'classDistribution values must sum within [0.999, 1.001]'));
          } else if (errors.length === initialErrorCount) {
            classDistribution = snapshot as ClassDistribution;
          }
        }
      }
    }
  }

  if (errors.length > initialErrorCount || !isUnitNumber(rawP) || typeof rawProfileId !== 'string' || !ID_RE.test(rawProfileId)) {
    return undefined;
  }

  return {
    pCalibrated: rawP,
    ...(rawUncertainty !== undefined ? { uncertainty: rawUncertainty as number } : {}),
    ...(classDistribution !== undefined ? { classDistribution } : {}),
    calibrationProfileId: rawProfileId,
  };
}

function checkIds(
  values: unknown,
  field: string,
  errors: KnowledgeError[],
  max: number,
): string[] {
  if (!isPlainArray(values)) {
    errors.push(error('K2_ID_LIST_INVALID', field, `${field} must be a plain array`));
    return [];
  }
  if (values.length > max) {
    errors.push(error('K2_DEPENDENCY_COUNT_EXCEEDED', field, `${field} exceeds its bound`));
    return [];
  }
  const result: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    if (typeof value !== 'string' || !ID_RE.test(value)) {
      errors.push(error('K2_ID_INVALID', field, `${field} contains an invalid identity`));
    } else if (seen.has(value)) {
      errors.push(error('K2_DUPLICATE_ID', field, `${field} contains a duplicate identity`));
    } else {
      seen.add(value);
      result.push(value);
    }
  }
  return result;
}

/**
 * Deterministically validate one bounded structured result against the capsule
 * that requested it, returning typed candidate proposals and a grouped review
 * surface.
 *
 * Fails closed on every uncertainty: a tampered capsule, a mismatched or
 * cross-project binding, an unknown key, a raw sink, a malformed or
 * oversize proposal set, or any attempt to declare authority. Nothing is
 * ratified or persisted — an `ok` result is a set of candidates awaiting review.
 */
export function validateSemanticResult(
  input: unknown,
  capsule: SemanticCapsule,
): KnowledgeResult<ValidatedSemanticResult> {
  if (!validCapsule(capsule)) {
    return fail([error('K2_CAPSULE_REQUIRED', undefined, 'validation requires an intact digest-consistent capsule')]);
  }
  if (!isPlainRecord(input)) {
    return fail([error('K2_RESULT_INVALID', undefined, 'result must be a plain object')]);
  }

  const errors: KnowledgeError[] = [];
  scanResult(input, 'result', errors, new WeakSet<object>(), 0);
  for (const key of Object.keys(input)) {
    if (RESULT_KEYS.has(key) || isForbiddenKey(key)) continue;
    errors.push(error('K2_FIELD_UNKNOWN', `result.${key}`, 'unknown result field'));
  }
  // A circular or hostile shape cannot be meaningfully compared field by field.
  if (errors.some((e) => e.code === 'K2_CIRCULAR_INPUT' || e.code === 'K2_DEPTH_EXCEEDED')) return fail(errors);

  const schema = capsule.requestedProposalSchema;

  if (input.proposalSchemaVersion !== PROPOSAL_SCHEMA_VERSION) {
    errors.push(error('K2_PROPOSAL_SCHEMA_VERSION_UNSUPPORTED', 'proposalSchemaVersion', 'unsupported proposal schema version'));
  }

  // Identity agreement. The result may only echo what the capsule already
  // declared; project mismatch is reported distinctly because cross-project
  // leakage is a containment failure rather than an ordinary mismatch.
  if (typeof input.capsuleId !== 'string' || !CAPSULE_ID_RE.test(input.capsuleId) || input.capsuleId !== capsule.capsuleId
    || typeof input.capsuleDigest !== 'string' || input.capsuleDigest !== capsule.capsuleDigest) {
    errors.push(error('K2_CAPSULE_BINDING_MISMATCH', 'capsuleId', 'result is bound to a different capsule'));
  }
  if (input.projectId !== capsule.projectId) {
    errors.push(error('K2_PROJECT_BINDING_MISMATCH', 'projectId', 'result is bound to a different project'));
  }
  if (typeof input.jobId !== 'string' || !JOB_ID_RE.test(input.jobId) || input.jobId !== capsule.source.jobId) {
    errors.push(error('K2_JOB_BINDING_MISMATCH', 'jobId', 'result is bound to a different job identity'));
  }
  if (input.evidenceId !== capsule.source.evidenceId) {
    errors.push(error('K2_EVIDENCE_BINDING_MISMATCH', 'evidenceId', 'result is bound to a different evidence identity'));
  }
  if (input.sourceDigest !== capsule.source.contentDigest) {
    errors.push(error('K2_SOURCE_DIGEST_BINDING_MISMATCH', 'sourceDigest', 'result declares a different source content digest'));
  }

  const rawProposals = input.proposals;
  if (!isPlainArray(rawProposals)) {
    errors.push(error('K2_PROPOSALS_INVALID', 'proposals', 'proposals must be a plain array'));
    return fail(errors);
  }
  if (rawProposals.length === 0) {
    errors.push(error('K2_PROPOSALS_EMPTY', 'proposals', 'a result must contain at least one proposal'));
  }
  if (rawProposals.length > schema.maxProposals) {
    errors.push(error('K2_PROPOSAL_COUNT_EXCEEDED', 'proposals', 'result exceeds the requested proposal ceiling'));
    return fail(errors);
  }

  const allowedKinds = new Set<string>(schema.allowedKnowledgeKinds);
  const allowedClasses = new Set<string>(schema.allowedDeltaClasses);
  const proposalIds = new Set<string>();
  const proposals: ValidatedSemanticProposal[] = [];

  for (let index = 0; index < rawProposals.length; index += 1) {
    const raw = rawProposals[index];
    const field = `proposals[${index}]`;
    if (!isPlainRecord(raw)) {
      errors.push(error('K2_PROPOSAL_INVALID', field, 'proposal must be a plain object'));
      continue;
    }
    for (const key of Object.keys(raw)) {
      if (PROPOSAL_KEYS.has(key) || isForbiddenKey(key)) continue;
      // A state/disposition/authority claim lands here: it is not a known
      // proposal field, so it is refused rather than ignored.
      errors.push(error('K2_FIELD_UNKNOWN', `${field}.${key}`, 'unknown proposal field'));
    }

    if (typeof raw.proposalId !== 'string' || !ID_RE.test(raw.proposalId)) {
      errors.push(error('K2_PROPOSAL_ID_INVALID', `${field}.proposalId`, 'proposalId is invalid'));
    } else if (proposalIds.has(raw.proposalId)) {
      errors.push(error('K2_DUPLICATE_PROPOSAL_ID', `${field}.proposalId`, 'proposalId must be unique'));
    } else {
      proposalIds.add(raw.proposalId);
    }

    const kindKnown = typeof raw.knowledgeKind === 'string' && (KNOWLEDGE_KINDS as readonly string[]).includes(raw.knowledgeKind);
    const classKnown = typeof raw.deltaClass === 'string' && (DISCOVERY_DELTA_CLASSES as readonly string[]).includes(raw.deltaClass);
    if (!kindKnown) errors.push(error('K2_KNOWLEDGE_KIND_UNKNOWN', `${field}.knowledgeKind`, 'unknown knowledge kind'));
    else if (!allowedKinds.has(raw.knowledgeKind as string)) {
      errors.push(error('K2_KNOWLEDGE_KIND_NOT_REQUESTED', `${field}.knowledgeKind`, 'knowledge kind was not requested by the capsule'));
    }
    if (!classKnown) errors.push(error('K2_DELTA_CLASS_UNKNOWN', `${field}.deltaClass`, 'unknown discovery delta class'));
    else if (!allowedClasses.has(raw.deltaClass as string)) {
      errors.push(error('K2_DELTA_CLASS_NOT_REQUESTED', `${field}.deltaClass`, 'delta class was not requested by the capsule'));
    }
    if (kindKnown && classKnown && raw.deltaClass === 'stated' && UNCERTAIN_KNOWLEDGE_KINDS.has(raw.knowledgeKind as KnowledgeKind)) {
      errors.push(error('K2_ASSERTION_INCOHERENT', `${field}.knowledgeKind`, 'an uncertain knowledge kind cannot be stated as an explicit fact'));
    }

    const statement = normalizedStatement(raw.statement, schema.statementMaxBytes);
    if (!statement) {
      const bytes = typeof raw.statement === 'string'
        ? Buffer.byteLength(raw.statement.normalize('NFC').trim().replace(/\s+/gu, ' '), 'utf8')
        : 0;
      errors.push(error(
        bytes > schema.statementMaxBytes ? 'K2_STATEMENT_TOO_LARGE' : 'K2_STATEMENT_INVALID',
        `${field}.statement`,
        'statement must be a non-empty normalized UTF-8 string within the requested byte bound',
      ));
    } else if (hasForbiddenText(statement)) {
      errors.push(error('K2_FORBIDDEN_CONTENT', `${field}.statement`, 'raw or path content is forbidden'));
    }

    const dependencies = checkIds(raw.dependencies, `${field}.dependencies`, errors, schema.maxDependencies);
    const governingDecisionIds = checkIds(raw.governingDecisionIds, `${field}.governingDecisionIds`, errors, schema.maxDependencies);
    const reviewRequest = checkReviewRequest(raw.reviewRequest, `${field}.reviewRequest`, errors);
    const calibratedProbability = checkCalibratedProbability(
      raw.calibratedProbability,
      `${field}.calibratedProbability`,
      errors,
    );

    if (statement && kindKnown && classKnown && typeof raw.proposalId === 'string' && ID_RE.test(raw.proposalId)) {
      const knowledgeKind = raw.knowledgeKind as KnowledgeKind;
      const deltaClass = raw.deltaClass as DiscoveryDeltaClass;
      const assertionClass = mapAssertion(deltaClass);
      proposals.push({
        proposalId: raw.proposalId,
        knowledgeKind,
        deltaClass,
        assertionClass,
        statement,
        dependencies,
        governingDecisionIds,
        // Frozen by construction: the producer never gets to name a state.
        state: 'candidate',
        // Uncertainty reviews as `unknown` whatever the kind claims, so an
        // uncertain capability cannot be reviewed as settled capability work.
        reviewGroup: assertionClass === 'unknown' ? 'unknown' : REVIEW_GROUP_BY_KIND[knowledgeKind],
        ...(reviewRequest !== undefined ? { reviewRequest } : {}),
        ...(calibratedProbability !== undefined ? { calibratedProbability } : {}),
        provenance: {
          capsuleId: capsule.capsuleId,
          capsuleDigest: capsule.capsuleDigest,
          jobId: capsule.source.jobId,
          projectId: capsule.projectId,
          evidenceId: capsule.source.evidenceId,
          sourceDigest: capsule.source.contentDigest,
          claimId: capsule.binding.claimId,
          criterionId: capsule.binding.criterionId,
          proofRole: capsule.binding.proofRole,
        },
      });
    }
  }

  if (errors.length) return fail(errors);

  // Deterministic review surface: proposals sorted by identity, groups emitted
  // in frozen vocabulary order, empty groups omitted. Input order never shows.
  const ordered = [...proposals].sort((a, b) => (a.proposalId < b.proposalId ? -1 : a.proposalId > b.proposalId ? 1 : 0));
  const reviewGroups: ProposalReviewGrouping[] = PROPOSAL_REVIEW_GROUPS
    .map((group) => ({ group, proposalIds: ordered.filter((item) => item.reviewGroup === group).map((item) => item.proposalId) }))
    .filter((group) => group.proposalIds.length > 0);

  const validated: ValidatedSemanticResult = {
    contractVersion: K2_RESULT_VALIDATION_CONTRACT_VERSION,
    proposalSchemaVersion: PROPOSAL_SCHEMA_VERSION,
    capsuleId: capsule.capsuleId,
    capsuleDigest: capsule.capsuleDigest,
    projectId: capsule.projectId,
    proposals: ordered,
    reviewGroups,
  };
  if (Buffer.byteLength(JSON.stringify(validated), 'utf8') > RESULT_MAX_BYTES) {
    return fail([error('K2_RESULT_TOO_LARGE', undefined, 'validated result exceeds its 64 KiB ceiling')]);
  }
  return { ok: true, value: validated };
}
