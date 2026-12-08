/**
 * K2 candidate output schemas and bounded structural validation.
 *
 * Extracted from architecture/src/lib/knowledge/contracts.ts (US-12a).
 */
import {
  DEPENDENCY_MAX_COUNT,
  DISCOVERY_DELTA_CLASSES,
  ELIGIBLE_SOURCE_CLASSES,
  KNOWLEDGE_KINDS,
  KNOWLEDGE_SCHEMA_VERSION,
  POINTER_RE,
  PRODUCERS,
  STATEMENT_MAX_BYTES,
  checkIds,
  digest,
  error,
  fail,
  hasForbiddenText,
  hasOnlyOwnFields,
  id,
  isForbiddenKey,
  isPlainArray,
  isRecord,
  mapAssertion,
  normalizedStatement,
  scanStrings,
  type AssertionClass,
  type DiscoveryDeltaClass,
  type EligibleSourceClass,
  type KnowledgeError,
  type KnowledgeKind,
  type KnowledgeResult,
  type Producer,
} from './contracts-vocabulary.js';
import type { KnowledgeJobIdentity } from './contracts-discovery.js';

export type KnowledgeCandidate = {
  candidateId: string;
  knowledgeKind: KnowledgeKind;
  deltaClass: DiscoveryDeltaClass;
  statement: string;
  sourcePointer: string;
  dependencies: string[];
  governingDecisionIds: string[];
  producer: Producer;
  modelId?: string;
  promptVersion?: string;
};

export type KnowledgeCandidateOutput = {
  schemaVersion: typeof KNOWLEDGE_SCHEMA_VERSION;
  jobId: string;
  projectId: string;
  evidenceId: string;
  sourceDigest: string;
  sourceClass: EligibleSourceClass;
  candidates: KnowledgeCandidate[];
};

/**
 * The authoritative K1 facts a candidate payload must agree with. Field names are exactly those
 * `deriveKnowledgeJobIdentity` already returns, so a caller passes its derived identity unchanged.
 */
export type KnowledgeCandidateBinding = Pick<
  KnowledgeJobIdentity,
  'jobId' | 'projectId' | 'evidenceId' | 'contentDigest' | 'sourceClass'
>;

export type ValidatedKnowledgeCandidate = KnowledgeCandidate & { assertionClass: AssertionClass };
export type ValidatedKnowledgeCandidateOutput = Omit<KnowledgeCandidateOutput, 'candidates'> & {
  candidates: ValidatedKnowledgeCandidate[];
};

const CANDIDATE_OUTPUT_KEYS = new Set(['schemaVersion', 'jobId', 'projectId', 'evidenceId', 'sourceDigest', 'sourceClass', 'candidates']);
const CANDIDATE_KEYS = new Set([
  'candidateId', 'knowledgeKind', 'deltaClass', 'statement', 'sourcePointer',
  'dependencies', 'governingDecisionIds', 'producer', 'modelId', 'promptVersion',
]);
const JOB_ID_RE = /^job_[0-9a-f]{32}$/;
/**
 * Kinds whose own definition is uncertainty. KNOWLEDGE_AND_DECISIONS_SPEC S3 keeps `unknown` and
 * `assumption` closed assertion states and forbids flattening uncertain discussion into a current
 * fact, so these kinds cannot ride the one delta class that derives `explicit_fact`. This is a
 * closed structural pair check over declared enums only -- not free-text semantic classification.
 */
const UNCERTAIN_KNOWLEDGE_KINDS = new Set<KnowledgeKind>(['assumption', 'open_question']);
const CANDIDATE_MAX_COUNT = 64;
const CANDIDATE_OUTPUT_MAX_BYTES = 64 * 1024;

function candidateFieldSegment(key: string): string {
  return CANDIDATE_OUTPUT_KEYS.has(key) || CANDIDATE_KEYS.has(key) ? key : '<key>';
}

/**
 * Validates the bounded K2 candidate payload carried inside an existing `OrchestrationResult.output`.
 * This is a pure schema/bounds check: it never dispatches, executes, or publishes anything, and a
 * valid result remains a non-authoritative proposal.
 */
export function validateKnowledgeCandidateOutput(
  input: unknown,
  binding: KnowledgeCandidateBinding,
): KnowledgeResult<ValidatedKnowledgeCandidateOutput> {
  if (!isRecord(binding) || !id(binding.projectId) || !id(binding.evidenceId)
    || typeof binding.jobId !== 'string' || !JOB_ID_RE.test(binding.jobId)
    || !digest(binding.contentDigest)
    || !(ELIGIBLE_SOURCE_CLASSES as readonly string[]).includes(binding.sourceClass)) {
    return fail([error('KNO_BINDING_REQUIRED', undefined, 'candidate output requires a derived K1 job binding')]);
  }
  if (!isRecord(input)) return fail([error('KNO_CANDIDATE_OUTPUT_INVALID', undefined, 'candidate output must be an object')]);
  if (!hasOnlyOwnFields(input)) return fail([error('KNO_INHERITED_FIELDS_FORBIDDEN', 'output', 'candidate output must be a plain object with own properties only')]);
  const errors: KnowledgeError[] = [];
  scanStrings(input, 'output', errors, new WeakSet<object>());
  for (const key of Object.keys(input)) {
    if (CANDIDATE_OUTPUT_KEYS.has(key) || isForbiddenKey(key)) continue;
    errors.push(error('KNO_FIELD_UNKNOWN', `output.${candidateFieldSegment(key)}`, 'unknown candidate output field'));
  }
  if (input.schemaVersion !== KNOWLEDGE_SCHEMA_VERSION) errors.push(error('KNO_SCHEMA_VERSION_UNSUPPORTED', 'schemaVersion', 'schemaVersion must be 1'));
  if (typeof input.jobId !== 'string' || !JOB_ID_RE.test(input.jobId)) errors.push(error('KNO_JOB_ID_INVALID', 'jobId', 'jobId must be a derived K1 job identity'));
  if (!id(input.projectId)) errors.push(error('KNO_PROJECT_ID_INVALID', 'projectId', 'projectId is invalid'));
  if (!id(input.evidenceId)) errors.push(error('KNO_EVIDENCE_ID_INVALID', 'evidenceId', 'evidenceId is invalid'));
  if (!digest(input.sourceDigest)) errors.push(error('KNO_SOURCE_DIGEST_INVALID', 'sourceDigest', 'sourceDigest must be hexadecimal'));
  if (!(ELIGIBLE_SOURCE_CLASSES as readonly string[]).includes(input.sourceClass as string)) errors.push(error('KNO_SOURCE_CLASS_INELIGIBLE', 'sourceClass', 'sourceClass is not an eligible K1 source class'));

  if (input.projectId !== binding.projectId) errors.push(error('KNO_PROJECT_BINDING_MISMATCH', 'projectId', 'candidate output is bound to a different project'));
  if (input.evidenceId !== binding.evidenceId) errors.push(error('KNO_EVIDENCE_BINDING_MISMATCH', 'evidenceId', 'candidate output is bound to a different evidence identity'));
  if (input.jobId !== binding.jobId) errors.push(error('KNO_JOB_BINDING_MISMATCH', 'jobId', 'candidate output is bound to a different job identity'));
  // K1 already authenticated the dispatched source; the candidate cannot redeclare a different one.
  if (input.sourceDigest !== binding.contentDigest) errors.push(error('KNO_SOURCE_DIGEST_BINDING_MISMATCH', 'sourceDigest', 'candidate output declares a different source content digest'));
  if (input.sourceClass !== binding.sourceClass) errors.push(error('KNO_SOURCE_CLASS_BINDING_MISMATCH', 'sourceClass', 'candidate output declares a different source class'));

  const rawCandidates = input.candidates;
  if (!Array.isArray(rawCandidates)) {
    errors.push(error('KNO_CANDIDATES_INVALID', 'candidates', 'candidates must be an array'));
    return fail(errors);
  }
  if (!isPlainArray(rawCandidates)) {
    errors.push(error('KNO_ARRAY_NOT_PLAIN', 'candidates', 'candidates must be a plain array'));
    return fail(errors);
  }
  if (rawCandidates.length === 0) errors.push(error('KNO_CANDIDATES_EMPTY', 'candidates', 'candidate output must contain at least one candidate'));
  if (rawCandidates.length > CANDIDATE_MAX_COUNT) {
    errors.push(error('KNO_CANDIDATE_COUNT_EXCEEDED', 'candidates', 'candidate output cannot contain more than 64 candidates'));
    return fail(errors);
  }

  const candidateIds = new Set<string>();
  const candidates: ValidatedKnowledgeCandidate[] = [];
  for (let index = 0; index < rawCandidates.length; index += 1) {
    const raw = rawCandidates[index];
    const field = `candidates[${index}]`;
    if (!isRecord(raw)) {
      errors.push(error('KNO_CANDIDATE_INVALID', field, 'candidate must be an object'));
      continue;
    }
    if (!hasOnlyOwnFields(raw)) {
      errors.push(error('KNO_INHERITED_FIELDS_FORBIDDEN', field, 'candidate must be a plain object with own properties only'));
      continue;
    }
    for (const key of Object.keys(raw)) {
      if (CANDIDATE_KEYS.has(key) || isForbiddenKey(key)) continue;
      errors.push(error('KNO_FIELD_UNKNOWN', `${field}.${candidateFieldSegment(key)}`, 'unknown candidate field'));
    }
    if (!id(raw.candidateId)) errors.push(error('KNO_CANDIDATE_ID_INVALID', `${field}.candidateId`, 'candidateId is invalid'));
    else if (candidateIds.has(raw.candidateId)) errors.push(error('KNO_DUPLICATE_CANDIDATE_ID', `${field}.candidateId`, 'candidateId must be unique'));
    else candidateIds.add(raw.candidateId);

    if (!(KNOWLEDGE_KINDS as readonly string[]).includes(raw.knowledgeKind as string)) errors.push(error('KNO_KNOWLEDGE_KIND_UNKNOWN', `${field}.knowledgeKind`, 'unknown knowledge kind'));
    if (!(DISCOVERY_DELTA_CLASSES as readonly string[]).includes(raw.deltaClass as string)) errors.push(error('KNO_DELTA_CLASS_UNKNOWN', `${field}.deltaClass`, 'unknown discovery delta class'));
    if (raw.deltaClass === 'stated' && UNCERTAIN_KNOWLEDGE_KINDS.has(raw.knowledgeKind as KnowledgeKind)) errors.push(error('KNO_ASSERTION_INCOHERENT', `${field}.knowledgeKind`, 'an uncertain knowledge kind cannot be stated as an explicit fact'));
    if (!PRODUCERS.includes(raw.producer as Producer)) errors.push(error('KNO_PRODUCER_UNKNOWN', `${field}.producer`, 'unknown candidate producer'));

    const statement = normalizedStatement(raw.statement);
    if (!statement || hasForbiddenText(statement)) {
      const bytes = typeof raw.statement === 'string' ? Buffer.byteLength(raw.statement.normalize('NFC').trim().replace(/\s+/gu, ' '), 'utf8') : 0;
      errors.push(error(hasForbiddenText(statement ?? '') ? 'KNO_FORBIDDEN_CONTENT' : (bytes > STATEMENT_MAX_BYTES ? 'KNO_STATEMENT_TOO_LARGE' : 'KNO_STATEMENT_INVALID'), `${field}.statement`, hasForbiddenText(statement ?? '') ? 'raw or path content is forbidden' : 'statement must be a non-empty normalized UTF-8 string of at most 1,000 bytes'));
    }
    if (!POINTER_RE.test(typeof raw.sourcePointer === 'string' ? raw.sourcePointer : '')) errors.push(error('KNO_SOURCE_POINTER_INVALID', `${field}.sourcePointer`, 'sourcePointer must be a bounded evidence URI'));
    if (raw.producer === 'model' && !id(raw.modelId)) errors.push(error('KNO_MODEL_ID_REQUIRED', `${field}.modelId`, 'model candidates require modelId'));
    if (raw.producer === 'model' && !id(raw.promptVersion)) errors.push(error('KNO_PROMPT_VERSION_REQUIRED', `${field}.promptVersion`, 'model candidates require promptVersion'));
    if ((raw.modelId !== undefined && !id(raw.modelId)) || (raw.promptVersion !== undefined && !id(raw.promptVersion))) errors.push(error('KNO_MODEL_IDENTITY_INVALID', field, 'model and prompt identities must be bounded IDs'));

    for (const listKey of ['dependencies', 'governingDecisionIds'] as const) {
      if (raw[listKey] !== undefined && !isPlainArray(raw[listKey])) errors.push(error('KNO_ARRAY_NOT_PLAIN', `${field}.${listKey}`, `${listKey} must be a plain array`));
    }
    const dependencies = checkIds(raw.dependencies, `${field}.dependencies`, errors, DEPENDENCY_MAX_COUNT);
    const governingDecisionIds = checkIds(raw.governingDecisionIds, `${field}.governingDecisionIds`, errors, DEPENDENCY_MAX_COUNT);
    if (statement && id(raw.candidateId) && typeof raw.sourcePointer === 'string' && POINTER_RE.test(raw.sourcePointer)) {
      candidates.push({
        candidateId: raw.candidateId,
        knowledgeKind: raw.knowledgeKind as KnowledgeKind,
        deltaClass: raw.deltaClass as DiscoveryDeltaClass,
        statement,
        sourcePointer: raw.sourcePointer,
        dependencies,
        governingDecisionIds,
        producer: raw.producer as Producer,
        ...(raw.modelId !== undefined ? { modelId: raw.modelId as string } : {}),
        ...(raw.promptVersion !== undefined ? { promptVersion: raw.promptVersion as string } : {}),
        assertionClass: mapAssertion(raw.deltaClass as DiscoveryDeltaClass),
      });
    }
  }

  if (errors.length) return fail(errors);
  const validated: ValidatedKnowledgeCandidateOutput = {
    schemaVersion: KNOWLEDGE_SCHEMA_VERSION,
    jobId: input.jobId as string,
    projectId: input.projectId as string,
    evidenceId: input.evidenceId as string,
    sourceDigest: input.sourceDigest as string,
    sourceClass: input.sourceClass as EligibleSourceClass,
    candidates,
  };
  if (Buffer.byteLength(JSON.stringify(validated), 'utf8') > CANDIDATE_OUTPUT_MAX_BYTES) {
    return fail([error('KNO_CANDIDATE_OUTPUT_TOO_LARGE', undefined, 'validated candidate output exceeds 64 KiB')]);
  }
  return { ok: true, value: validated };
}
