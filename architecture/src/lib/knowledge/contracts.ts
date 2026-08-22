import { createHash } from 'node:crypto';
import { containsBareSecret } from '../security/redaction.js';

export const KNOWLEDGE_SCHEMA_VERSION = 1 as const;
export const DISCOVERY_DELTA_CLASSES = ['stated', 'assumed', 'inferred', 'unknown', 'proposed_decision'] as const;
export type DiscoveryDeltaClass = (typeof DISCOVERY_DELTA_CLASSES)[number];

export const ASSERTION_CLASSES = ['explicit_fact', 'inference', 'unknown'] as const;
export type AssertionClass = (typeof ASSERTION_CLASSES)[number];

export const DOMAIN_KINDS = [
  'glossary',
  'entity',
  'relationship',
  'workflow',
  'capability',
  'data_ownership',
  'constraint',
  'architecture_driver',
  'risk',
  'open_decision',
  'acceptance_obligation',
] as const;
export type DomainKind = (typeof DOMAIN_KINDS)[number];

export const UNKNOWN_DISPOSITIONS = [
  'informational_gap',
  'clarification_needed',
  'blocking_requirement',
  'decision_required',
  'live_revalidation_required',
] as const;
export type UnknownDisposition = (typeof UNKNOWN_DISPOSITIONS)[number];

export const DISCOVERY_STATES = ['candidate'] as const;
export type DiscoveryState = (typeof DISCOVERY_STATES)[number];

export const SOURCE_CLASSES = ['greenfield_discovery', 'discovery_checkpoint'] as const;
export type SourceClass = (typeof SOURCE_CLASSES)[number];

/**
 * Canonical closed universal knowledge kinds (KNOWLEDGE_AND_DECISIONS_SPEC S3, DoD K1).
 * `DOMAIN_KINDS` above stays frozen for v1 discovery deltas; this vocabulary is additive and
 * only describes K1/K2 candidate shape. Translation is explicit, never a silent v1 mutation.
 */
export const KNOWLEDGE_KINDS = [
  'glossary_term',
  'entity',
  'relation',
  'workflow',
  'workflow_rule',
  'capability',
  'constraint',
  'requirement',
  'acceptance_obligation',
  'architecture_driver',
  'risk',
  'open_question',
  'assumption',
] as const;
export type KnowledgeKind = (typeof KNOWLEDGE_KINDS)[number];

// No v1 -> canonical kind translation ships here. A total map would have to decide what
// `data_ownership` becomes, and the canonical vocabulary has no peer for it; calling it a
// `constraint` is an unratified authority decision, not a mechanical rename. The two vocabularies
// stay side by side until the owning authority rules on that kind.

/**
 * Closed eligible source classes for K1 dispatch (MASTER_PLAN S9.3). Deliberately disjoint from
 * the v1 discovery `SOURCE_CLASSES`: eligibility is about canonical registered evidence, not
 * discovery provenance.
 */
export const ELIGIBLE_SOURCE_CLASSES = [
  'accepted_discovery_checkpoint',
  'prd_requirement',
  'architecture',
  'schema_api_contract',
  'ratified_decision',
] as const;
export type EligibleSourceClass = (typeof ELIGIBLE_SOURCE_CLASSES)[number];

export const PRODUCERS = ['host', 'model'] as const;
export type Producer = (typeof PRODUCERS)[number];

export const CLASS_DISPOSITIONS = ['accept', 'reject', 'defer'] as const;
export type ClassDisposition = (typeof CLASS_DISPOSITIONS)[number];
export const ITEM_DISPOSITIONS = ['accept', 'reject', 'defer', 'correct'] as const;
export type ItemDispositionKind = (typeof ITEM_DISPOSITIONS)[number];

export type KnowledgeError = {
  code: string;
  field?: string;
  message: string;
};

export type KnowledgeResult<T> =
  | { ok: true; value: T }
  | { ok: false; errors: KnowledgeError[] };

export type CorrectionLineage = {
  predecessorId: string;
  correctionReason: string;
};

export type DiscoveryDelta = {
  deltaId: string;
  recordId: string;
  deltaClass: DiscoveryDeltaClass;
  domainKind: DomainKind;
  statement: string;
  sourcePointer: string;
  sourceDigest: string;
  sourceClass: SourceClass;
  evidenceId: string;
  evidenceDigest: string;
  dependencies: string[];
  governingDecisionIds: string[];
  state: DiscoveryState;
  producer: Producer;
  modelId?: string;
  promptVersion?: string;
  unknownDisposition?: UnknownDisposition;
  predecessorId?: string;
  successorId?: string;
  correctionReason?: string;
  /** Derived by validation; callers must not use it as input authority. */
  assertionClass?: AssertionClass;
};

export type DiscoveryCheckpoint = {
  schemaVersion: typeof KNOWLEDGE_SCHEMA_VERSION;
  checkpointId: string;
  projectId: string;
  projectSlug: string;
  deltas: DiscoveryDelta[];
};

export type ValidatedDiscoveryDelta = Omit<DiscoveryDelta, 'statement' | 'assertionClass' | 'unknownDisposition' | 'correctionReason'> & {
  statement: string;
  assertionClass: AssertionClass;
  unknownDisposition?: UnknownDisposition;
  correctionReason?: string;
};

export type ValidatedDiscoveryCheckpoint = Omit<DiscoveryCheckpoint, 'deltas'> & {
  deltas: ValidatedDiscoveryDelta[];
};

export type ItemDisposition = {
  disposition: ItemDispositionKind;
  correction?: {
    predecessorDeltaId: string;
    reason: string;
  };
};

export type AcceptanceDispositions = {
  classDispositions: Partial<Record<DiscoveryDeltaClass, ClassDisposition>>;
  itemDispositions: Record<string, ItemDisposition>;
};

export type AcceptedCheckpointReceipt = {
  schemaVersion: typeof KNOWLEDGE_SCHEMA_VERSION;
  checkpointId: string;
  projectId: string;
  projectSlug: string;
  checkpointDigest: string;
  /** Identity/provenance metadata only; statement text is intentionally absent. */
  deltaIdentities: Array<{
    deltaId: string;
    recordId: string;
    deltaClass: DiscoveryDeltaClass;
    assertionClass: AssertionClass;
    domainKind: DomainKind;
    sourcePointer: string;
    sourceDigest: string;
    sourceClass: SourceClass;
    evidenceId: string;
    evidenceDigest: string;
    predecessorId?: string;
    successorId?: string;
  }>;
  classDispositions: Partial<Record<DiscoveryDeltaClass, ClassDisposition>>;
  itemDispositions: Array<{
    deltaId: string;
    disposition: ItemDispositionKind;
    correction?: {
      predecessorDeltaId: string;
      reason: string;
    };
  }>;
  acceptedDeltaIds: string[];
  correctionLineage: Array<{
    deltaId: string;
    predecessorDeltaId: string;
    reason: string;
  }>;
};

const ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;
const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const DIGEST_RE = /^[0-9a-f]{32,128}$/i;
const POINTER_RE = /^(?:nous|artifact|git):\/\/[^\s]{1,2047}$/;
const STATEMENT_MAX_BYTES = 1_000;
const DEPENDENCY_MAX_COUNT = 32;
const CHECKPOINT_MAX_BYTES = 64 * 1024;
const DELTA_MAX_COUNT = 64;

const CHECKPOINT_KEYS = new Set(['schemaVersion', 'checkpointId', 'projectId', 'projectSlug', 'deltas']);
const DELTA_KEYS = new Set([
  'deltaId', 'recordId', 'deltaClass', 'domainKind', 'statement', 'sourcePointer', 'sourceDigest',
  'sourceClass', 'evidenceId', 'evidenceDigest', 'dependencies', 'governingDecisionIds', 'state',
  'producer', 'modelId', 'promptVersion', 'unknownDisposition', 'predecessorId', 'successorId',
  'correctionReason', 'assertionClass',
]);
const RAW_KEY_RE = /^(?:raw|full|complete)?(?:prompt|transcript|source(?:body|quote|text|content)?|model(?:request|response|output)|stdout|stderr|secret|credential|token|path|pass)$/i;
const RAW_KEY_PART_RE = /(?:prompt|transcript|sourcebody|sourcequote|sourcetext|sourcecontent|modelrequest|modelresponse|modeloutput|stdout|stderr|secret|credential|token|password|path)/i;
const RAW_VALUE_RE = /(?:raw\s*(?:prompt|transcript|source)|(?:prompt|transcript)\s*(?:text|body|content)|source\s*(?:body|quote|text|content)|model\s*(?:request|response|output)|stdout|stderr|(?:api[_ -]?key|secret|credential|password)\s*[:=]|\b(?:bearer|sk-[a-z0-9_-]{8,})\b|\bcurrent\s+pass\b|\bpass\s*[:=])/i;
const MACHINE_PATH_RE = /(?:^[A-Za-z]:[\\/]|^\\\\|^\/(?:Users|home|var|tmp|private|workspace)(?:\/|$))/;

function fail(errors: KnowledgeError[]): KnowledgeResult<never> {
  return { ok: false, errors };
}

function error(code: string, field: string | undefined, message: string): KnowledgeError {
  return field ? { code, field, message } : { code, message };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function id(value: unknown): value is string {
  return typeof value === 'string' && ID_RE.test(value);
}

function digest(value: unknown): value is string {
  return typeof value === 'string' && DIGEST_RE.test(value);
}

function normalizedStatement(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.normalize('NFC').trim().replace(/\s+/gu, ' ');
  return normalized && Buffer.byteLength(normalized, 'utf8') <= STATEMENT_MAX_BYTES ? normalized : null;
}

function hasForbiddenText(value: string): boolean {
  return RAW_VALUE_RE.test(value) || MACHINE_PATH_RE.test(value) || containsBareSecret(value);
}

function fieldSegment(key: string, parentIsArray = false): string {
  if (parentIsArray && /^(?:0|[1-9]\d*)$/.test(key)) return key;
  if (CHECKPOINT_KEYS.has(key) || DELTA_KEYS.has(key)) return key;
  return '<key>';
}

function isForbiddenKey(key: string): boolean {
  if (containsBareSecret(key)) return true;
  if (key === 'sourcePointer' || key === 'sourceDigest' || key === 'sourceClass' || key === 'modelId' || key === 'promptVersion') return false;
  const normalizedKey = key.replace(/[^A-Za-z0-9]/g, '');
  return RAW_KEY_RE.test(normalizedKey) || RAW_KEY_PART_RE.test(normalizedKey);
}

function scanStrings(value: unknown, field: string, errors: KnowledgeError[], seen: WeakSet<object>): void {
  if (typeof value === 'string') {
    if (hasForbiddenText(value)) {
      errors.push(error('KNO_FORBIDDEN_CONTENT', field, 'raw or current-pass content is forbidden'));
    }
    return;
  }
  if (!value || typeof value !== 'object') return;
  if (seen.has(value)) {
    errors.push(error('KNO_CIRCULAR_INPUT', field, 'checkpoint must not contain circular references'));
    return;
  }
  seen.add(value);
  const parentIsArray = Array.isArray(value);
  for (const [key, nested] of Object.entries(value)) {
    const child = `${field}.${fieldSegment(key, parentIsArray)}`;
    if (isForbiddenKey(key)) {
      errors.push(error('KNO_FORBIDDEN_CONTENT', child, containsBareSecret(key) ? 'raw or current-pass content is forbidden' : 'raw sink field is forbidden'));
    }
    scanStrings(nested, child, errors, seen);
  }
  seen.delete(value);
}

function checkIds(values: unknown, field: string, errors: KnowledgeError[], max: number): string[] {
  if (!Array.isArray(values)) {
    errors.push(error('KNO_ID_LIST_INVALID', field, `${field} must be an array`));
    return [];
  }
  if (!isPlainArray(values)) {
    errors.push(error('KNO_ARRAY_NOT_PLAIN', field, `${field} must be a plain array`));
    return [];
  }
  if (values.length > max) errors.push(error(field.endsWith('.dependencies') ? 'KNO_DEPENDENCY_COUNT_EXCEEDED' : 'KNO_REFERENCE_COUNT_EXCEEDED', field, `${field} exceeds its bound`));
  const result: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    if (!id(value)) errors.push(error('KNO_ID_INVALID', field, `${field} contains an invalid identity`));
    else if (seen.has(value)) errors.push(error('KNO_DUPLICATE_ID', field, `${field} contains a duplicate identity`));
    else {
      seen.add(value);
      result.push(value);
    }
  }
  return result;
}

function mapAssertion(deltaClass: DiscoveryDeltaClass): AssertionClass {
  if (deltaClass === 'stated') return 'explicit_fact';
  if (deltaClass === 'assumed' || deltaClass === 'inferred') return 'inference';
  return 'unknown';
}

function canonicalDigest(checkpoint: ValidatedDiscoveryCheckpoint): string {
  return createHash('sha256').update(JSON.stringify(checkpoint), 'utf8').digest('hex');
}

export function validateDiscoveryCheckpoint(input: unknown): KnowledgeResult<ValidatedDiscoveryCheckpoint> {
  const errors: KnowledgeError[] = [];
  if (!isRecord(input)) return fail([error('KNO_CHECKPOINT_INVALID', undefined, 'checkpoint must be an object')]);

  scanStrings(input, 'checkpoint', errors, new WeakSet<object>());
  for (const key of Object.keys(input)) {
    if (CHECKPOINT_KEYS.has(key) || isForbiddenKey(key)) continue;
    errors.push(error('KNO_FIELD_UNKNOWN', `checkpoint.${fieldSegment(key)}`, 'unknown checkpoint field'));
  }
  if (input.schemaVersion !== KNOWLEDGE_SCHEMA_VERSION) errors.push(error('KNO_SCHEMA_VERSION_UNSUPPORTED', 'schemaVersion', 'schemaVersion must be 1'));
  if (!id(input.checkpointId)) errors.push(error('KNO_CHECKPOINT_ID_INVALID', 'checkpointId', 'checkpointId is invalid'));
  if (!id(input.projectId) || (typeof input.projectId === 'string' && input.projectId === input.projectSlug)) errors.push(error('KNO_PROJECT_ID_INVALID', 'projectId', 'projectId must be a distinct lifecycle identity'));
  if (!SLUG_RE.test(typeof input.projectSlug === 'string' ? input.projectSlug : '')) errors.push(error('KNO_PROJECT_SLUG_INVALID', 'projectSlug', 'projectSlug must be a registered lowercase slug'));

  const rawDeltas = input.deltas;
  if (!Array.isArray(rawDeltas)) {
    errors.push(error('KNO_DELTAS_INVALID', 'deltas', 'deltas must be an array'));
    return fail(errors);
  }
  if (!isPlainArray(rawDeltas)) {
    errors.push(error('KNO_ARRAY_NOT_PLAIN', 'deltas', 'deltas must be a plain array'));
    return fail(errors);
  }
  if (rawDeltas.length === 0) errors.push(error('KNO_DELTAS_EMPTY', 'deltas', 'checkpoint must contain at least one delta'));
  if (rawDeltas.length > DELTA_MAX_COUNT) {
    errors.push(error('KNO_DELTA_COUNT_EXCEEDED', 'deltas', 'checkpoint cannot contain more than 64 deltas'));
    return fail(errors);
  }

  const deltaIds = new Set<string>();
  const recordIds = new Set<string>();
  const deltas: ValidatedDiscoveryDelta[] = [];
  for (let index = 0; index < rawDeltas.length; index += 1) {
    const raw = rawDeltas[index];
    const field = `deltas[${index}]`;
    if (!isRecord(raw)) {
      errors.push(error('KNO_DELTA_INVALID', field, 'delta must be an object'));
      continue;
    }
    for (const key of Object.keys(raw)) {
      if (DELTA_KEYS.has(key) || isForbiddenKey(key)) continue;
      errors.push(error('KNO_FIELD_UNKNOWN', `${field}.${fieldSegment(key)}`, 'unknown delta field'));
    }
    if (!id(raw.deltaId)) errors.push(error('KNO_DELTA_ID_INVALID', `${field}.deltaId`, 'deltaId is invalid'));
    else if (deltaIds.has(raw.deltaId)) errors.push(error('KNO_DUPLICATE_DELTA_ID', `${field}.deltaId`, 'deltaId must be unique'));
    else deltaIds.add(raw.deltaId);
    if (!id(raw.recordId)) errors.push(error('KNO_RECORD_ID_INVALID', `${field}.recordId`, 'recordId is invalid'));
    else if (recordIds.has(raw.recordId)) errors.push(error('KNO_DUPLICATE_RECORD_ID', `${field}.recordId`, 'recordId must be unique'));
    else recordIds.add(raw.recordId);

    if (!(DISCOVERY_DELTA_CLASSES as readonly string[]).includes(raw.deltaClass as string)) errors.push(error('KNO_DELTA_CLASS_UNKNOWN', `${field}.deltaClass`, 'unknown discovery delta class'));
    if (!(DOMAIN_KINDS as readonly string[]).includes(raw.domainKind as string)) errors.push(error('KNO_DOMAIN_KIND_UNKNOWN', `${field}.domainKind`, 'unknown domain kind'));
    if (!DISCOVERY_STATES.includes(raw.state as DiscoveryState)) errors.push(error('KNO_STATE_INVALID', `${field}.state`, 'discovery state must be candidate'));
    if (!SOURCE_CLASSES.includes(raw.sourceClass as SourceClass)) errors.push(error('KNO_SOURCE_CLASS_UNKNOWN', `${field}.sourceClass`, 'unknown discovery source class'));
    if (!PRODUCERS.includes(raw.producer as Producer)) errors.push(error('KNO_PRODUCER_UNKNOWN', `${field}.producer`, 'unknown candidate producer'));

    const statement = normalizedStatement(raw.statement);
    if (!statement || hasForbiddenText(statement)) {
      const bytes = typeof raw.statement === 'string' ? Buffer.byteLength(raw.statement.normalize('NFC').trim().replace(/\s+/gu, ' '), 'utf8') : 0;
      errors.push(error(hasForbiddenText(statement ?? '') ? 'KNO_FORBIDDEN_CONTENT' : (bytes > STATEMENT_MAX_BYTES ? 'KNO_STATEMENT_TOO_LARGE' : 'KNO_STATEMENT_INVALID'), `${field}.statement`, hasForbiddenText(statement ?? '') ? 'raw or path content is forbidden' : 'statement must be a non-empty normalized UTF-8 string of at most 1,000 bytes'));
    }
    if (!POINTER_RE.test(typeof raw.sourcePointer === 'string' ? raw.sourcePointer : '')) errors.push(error('KNO_SOURCE_POINTER_INVALID', `${field}.sourcePointer`, 'sourcePointer must be a bounded evidence URI'));
    if (!digest(raw.sourceDigest)) errors.push(error('KNO_SOURCE_DIGEST_INVALID', `${field}.sourceDigest`, 'sourceDigest must be hexadecimal'));
    if (!id(raw.evidenceId)) errors.push(error('KNO_EVIDENCE_ID_INVALID', `${field}.evidenceId`, 'evidenceId is invalid'));
    if (!digest(raw.evidenceDigest)) errors.push(error('KNO_EVIDENCE_DIGEST_INVALID', `${field}.evidenceDigest`, 'evidenceDigest must be hexadecimal'));
    if (!id(raw.modelId) && raw.producer === 'model') errors.push(error('KNO_MODEL_ID_REQUIRED', `${field}.modelId`, 'model candidates require modelId'));
    if (!id(raw.promptVersion) && raw.producer === 'model') errors.push(error('KNO_PROMPT_VERSION_REQUIRED', `${field}.promptVersion`, 'model candidates require promptVersion'));
    if ((raw.modelId !== undefined && !id(raw.modelId)) || (raw.promptVersion !== undefined && !id(raw.promptVersion))) errors.push(error('KNO_MODEL_IDENTITY_INVALID', field, 'model and prompt identities must be bounded IDs'));

    const dependencies = checkIds(raw.dependencies, `${field}.dependencies`, errors, DEPENDENCY_MAX_COUNT);
    const governingDecisionIds = checkIds(raw.governingDecisionIds, `${field}.governingDecisionIds`, errors, DEPENDENCY_MAX_COUNT);
    const deltaClass = raw.deltaClass as DiscoveryDeltaClass;
    const assertionClass = (DISCOVERY_DELTA_CLASSES as readonly string[]).includes(deltaClass) ? mapAssertion(deltaClass) : 'unknown';
    let unknownDisposition = raw.unknownDisposition as UnknownDisposition | undefined;
    if (deltaClass === 'proposed_decision') unknownDisposition = 'decision_required';
    if (unknownDisposition !== undefined && !(UNKNOWN_DISPOSITIONS as readonly string[]).includes(unknownDisposition)) errors.push(error('KNO_UNKNOWN_DISPOSITION_INVALID', `${field}.unknownDisposition`, 'unknown disposition is invalid'));
    if (deltaClass === 'proposed_decision' && raw.unknownDisposition !== undefined && raw.unknownDisposition !== 'decision_required') errors.push(error('KNO_DECISION_DISPOSITION_REQUIRED', `${field}.unknownDisposition`, 'proposed decisions require decision_required'));

    const hasPredecessor = raw.predecessorId !== undefined;
    const hasReason = raw.correctionReason !== undefined;
    if (hasPredecessor !== hasReason || (hasPredecessor && (!id(raw.predecessorId) || raw.predecessorId === raw.deltaId))) errors.push(error('KNO_CORRECTION_LINEAGE_INVALID', field, 'a correction requires a distinct predecessor and reason'));
    const correctionReason = hasReason ? normalizedStatement(raw.correctionReason) : undefined;
    if (hasReason && (!correctionReason || hasForbiddenText(correctionReason))) errors.push(error(hasForbiddenText(correctionReason ?? '') ? 'KNO_FORBIDDEN_CONTENT' : 'KNO_CORRECTION_LINEAGE_INVALID', `${field}.correctionReason`, hasForbiddenText(correctionReason ?? '') ? 'raw or path content is forbidden' : 'correction reason must be bounded text'));
    if (raw.successorId !== undefined && !id(raw.successorId)) errors.push(error('KNO_SUCCESSOR_ID_INVALID', `${field}.successorId`, 'successorId is invalid'));

    if (statement && id(raw.deltaId) && id(raw.recordId) && typeof raw.sourcePointer === 'string' && POINTER_RE.test(raw.sourcePointer) && digest(raw.sourceDigest) && id(raw.evidenceId) && digest(raw.evidenceDigest) && Array.isArray(raw.dependencies) && Array.isArray(raw.governingDecisionIds)) {
      deltas.push({
        deltaId: raw.deltaId,
        recordId: raw.recordId,
        deltaClass,
        domainKind: raw.domainKind as DomainKind,
        statement,
        sourcePointer: raw.sourcePointer,
        sourceDigest: raw.sourceDigest,
        sourceClass: raw.sourceClass as SourceClass,
        evidenceId: raw.evidenceId,
        evidenceDigest: raw.evidenceDigest,
        dependencies,
        governingDecisionIds,
        state: raw.state as DiscoveryState,
        producer: raw.producer as Producer,
        ...(raw.modelId !== undefined ? { modelId: raw.modelId as string } : {}),
        ...(raw.promptVersion !== undefined ? { promptVersion: raw.promptVersion as string } : {}),
        ...(unknownDisposition !== undefined ? { unknownDisposition } : {}),
        ...(raw.predecessorId !== undefined ? { predecessorId: raw.predecessorId as string } : {}),
        ...(raw.successorId !== undefined ? { successorId: raw.successorId as string } : {}),
        ...(correctionReason !== null && correctionReason !== undefined ? { correctionReason } : {}),
        assertionClass,
      });
    }
  }

  if (errors.length) return fail(errors);
  const validated: ValidatedDiscoveryCheckpoint = {
    schemaVersion: KNOWLEDGE_SCHEMA_VERSION,
    checkpointId: input.checkpointId as string,
    projectId: input.projectId as string,
    projectSlug: input.projectSlug as string,
    deltas,
  };
  if (Buffer.byteLength(JSON.stringify(validated), 'utf8') > CHECKPOINT_MAX_BYTES) {
    return fail([error('KNO_CHECKPOINT_TOO_LARGE', undefined, 'validated checkpoint exceeds 64 KiB')]);
  }
  return { ok: true, value: validated };
}

export type KnowledgeJobIdentityInput = {
  projectId: string;
  evidenceId: string;
  contentDigest: string;
  sizeBytes: number;
  sourceClass: EligibleSourceClass;
  schemaVersion: typeof KNOWLEDGE_SCHEMA_VERSION;
};

export type KnowledgeJobIdentity = KnowledgeJobIdentityInput & { jobId: string };

/**
 * Deterministic K1 job identity. Segments are length-prefixed before joining so no two distinct
 * field splits can produce the same key (`ab|c` vs `a|bc`). Mirrors the `length:value` + `|`
 * scheme already used by artifact content identity.
 */
export function deriveKnowledgeJobIdentity(input: KnowledgeJobIdentityInput): KnowledgeResult<KnowledgeJobIdentity> {
  if (!isRecord(input)) return fail([error('KNO_JOB_INPUT_INVALID', undefined, 'job identity input must be an object')]);
  const errors: KnowledgeError[] = [];
  if (!id(input.projectId)) errors.push(error('KNO_PROJECT_ID_INVALID', 'projectId', 'projectId is invalid'));
  if (!id(input.evidenceId)) errors.push(error('KNO_EVIDENCE_ID_INVALID', 'evidenceId', 'evidenceId is invalid'));
  if (!digest(input.contentDigest)) errors.push(error('KNO_SOURCE_DIGEST_INVALID', 'contentDigest', 'contentDigest must be hexadecimal'));
  if (!Number.isSafeInteger(input.sizeBytes) || input.sizeBytes < 0) errors.push(error('KNO_SIZE_BYTES_INVALID', 'sizeBytes', 'sizeBytes must be a non-negative safe integer'));
  if (!(ELIGIBLE_SOURCE_CLASSES as readonly string[]).includes(input.sourceClass)) errors.push(error('KNO_SOURCE_CLASS_INELIGIBLE', 'sourceClass', 'sourceClass is not an eligible K1 source class'));
  if (input.schemaVersion !== KNOWLEDGE_SCHEMA_VERSION) errors.push(error('KNO_SCHEMA_VERSION_UNSUPPORTED', 'schemaVersion', 'schemaVersion must be 1'));
  if (errors.length) return fail(errors);

  const part = (value: string): string => `${value.length}:${value}`;
  const key = [
    part(input.projectId),
    part(input.evidenceId),
    part(input.contentDigest),
    part(String(input.sizeBytes)),
    part(input.sourceClass),
    part(String(input.schemaVersion)),
  ].join('|');
  return {
    ok: true,
    value: {
      jobId: `job_${createHash('sha256').update(key, 'utf8').digest('hex').slice(0, 32)}`,
      projectId: input.projectId,
      evidenceId: input.evidenceId,
      contentDigest: input.contentDigest,
      sizeBytes: input.sizeBytes,
      sourceClass: input.sourceClass,
      schemaVersion: KNOWLEDGE_SCHEMA_VERSION,
    },
  };
}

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
 * Own-property enumeration cannot see an inherited field, so a non-plain object could otherwise
 * satisfy the schema from its prototype and carry raw sinks past the forbidden-key scan.
 */
function hasOnlyOwnFields(value: Record<string, unknown>): boolean {
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/**
 * `Array.isArray` accepts a subclass, and the count bounds read `.length`, but reconstruction
 * iterates. A subclass overriding `Symbol.iterator` can therefore declare a length inside the bound
 * and still yield an unbounded number of entries, so only a genuine `Array.prototype` array counts.
 */
function isPlainArray(value: unknown): value is unknown[] {
  return Array.isArray(value) && Object.getPrototypeOf(value) === Array.prototype;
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

export function constructAcceptedCheckpointReceipt(
  checkpoint: ValidatedDiscoveryCheckpoint,
  dispositions: AcceptanceDispositions,
): KnowledgeResult<AcceptedCheckpointReceipt> {
  const validated = validateDiscoveryCheckpoint(checkpoint);
  if (!validated.ok) return validated;
  const errors: KnowledgeError[] = [];
  if (!isRecord(dispositions)) return fail([error('KNO_DISPOSITIONS_INVALID', undefined, 'dispositions must be an object')]);
  if (!isRecord(dispositions.classDispositions) || !isRecord(dispositions.itemDispositions)) return fail([error('KNO_DISPOSITIONS_INVALID', undefined, 'class and item dispositions are required')]);

  const deltaById = new Map(validated.value.deltas.map((delta) => [delta.deltaId, delta]));
  // Only own properties are caller input: deltaIds like `toString` must not inherit Object.prototype members.
  const ownItem = (deltaId: string): ItemDisposition | undefined =>
    Object.hasOwn(dispositions.itemDispositions, deltaId) ? dispositions.itemDispositions[deltaId] : undefined;
  const ownClass = (deltaClass: DiscoveryDeltaClass): ClassDisposition | undefined =>
    Object.hasOwn(dispositions.classDispositions, deltaClass) ? dispositions.classDispositions[deltaClass] : undefined;
  for (const [key, disposition] of Object.entries(dispositions.classDispositions)) {
    const known = (DISCOVERY_DELTA_CLASSES as readonly string[]).includes(key);
    if (!known && isForbiddenKey(key)) {
      errors.push(error('KNO_FORBIDDEN_CONTENT', 'classDispositions.<key>', 'raw or current-pass content is forbidden'));
      continue;
    }
    const field = `classDispositions.${known ? key : '<key>'}`;
    if (!known) {
      errors.push(error('KNO_CLASS_DISPOSITION_UNKNOWN', field, 'class disposition key is not a discovery delta class'));
    } else if (!(CLASS_DISPOSITIONS as readonly string[]).includes(disposition)) {
      errors.push(error('KNO_CLASS_DISPOSITION_INVALID', field, 'class disposition value is invalid'));
    }
  }
  const representedClasses = new Set(validated.value.deltas.map((delta) => delta.deltaClass));

  for (const deltaClass of representedClasses) {
    const disposition = ownClass(deltaClass);
    if (!(CLASS_DISPOSITIONS as readonly string[]).includes(disposition as string)) errors.push(error('KNO_CLASS_DISPOSITION_REQUIRED', `classDispositions.${deltaClass}`, 'every represented delta class requires a disposition'));
  }
  for (const [deltaId, item] of Object.entries(dispositions.itemDispositions)) {
    if (!deltaById.has(deltaId)) {
      // Unknown caller keys are never echoed: secret-shaped ones fail closed, the rest use a stable placeholder.
      if (isForbiddenKey(deltaId)) errors.push(error('KNO_FORBIDDEN_CONTENT', 'itemDispositions.<key>', 'raw or current-pass content is forbidden'));
      else errors.push(error('KNO_ITEM_DISPOSITION_UNKNOWN', 'itemDispositions.<key>', 'item disposition references an unknown delta'));
      continue;
    }
    if (!isRecord(item) || !(ITEM_DISPOSITIONS as readonly string[]).includes(item.disposition as string)) {
      errors.push(error('KNO_ITEM_DISPOSITION_INVALID', `itemDispositions.${deltaId}`, 'item disposition is invalid'));
      continue;
    }
    let normalizedCorrectionReason: string | null = null;
    if (item.correction !== undefined) {
      if (item.disposition !== 'correct' || !isRecord(item.correction) || !id(item.correction.predecessorDeltaId) || typeof item.correction.reason !== 'string') {
        errors.push(error('KNO_CORRECTION_INVALID', `itemDispositions.${deltaId}`, 'correction metadata is invalid'));
      } else {
        normalizedCorrectionReason = normalizedStatement(item.correction.reason);
        if (normalizedCorrectionReason && hasForbiddenText(normalizedCorrectionReason)) {
          errors.push(error('KNO_FORBIDDEN_CONTENT', `itemDispositions.${deltaId}.correction.reason`, 'raw or path content is forbidden'));
          normalizedCorrectionReason = null;
        }
        if (!normalizedCorrectionReason) {
          const bytes = Buffer.byteLength(item.correction.reason.normalize('NFC').trim().replace(/\s+/gu, ' '), 'utf8');
          errors.push(error(bytes > STATEMENT_MAX_BYTES ? 'KNO_CORRECTION_REASON_TOO_LARGE' : 'KNO_CORRECTION_REASON_INVALID', `itemDispositions.${deltaId}.correction.reason`, 'correction reason must be non-empty normalized UTF-8 text of at most 1,000 bytes'));
        }
      }
    }
    if (item.disposition === 'correct') {
      const delta = deltaById.get(deltaId)!;
      if (!delta.predecessorId || !isRecord(item.correction) || item.correction.predecessorDeltaId !== delta.predecessorId) errors.push(error('KNO_CORRECTION_REQUIRED', `itemDispositions.${deltaId}`, 'correct disposition requires matching correction lineage'));
    }
  }
  if (errors.length) return fail(errors);

  const itemDispositions = validated.value.deltas
    .filter((delta) => ownItem(delta.deltaId) !== undefined)
    .map((delta) => {
      const item = ownItem(delta.deltaId)!;
      const normalizedReason = item.correction ? normalizedStatement(item.correction.reason) : null;
      return {
        deltaId: delta.deltaId,
        disposition: item.disposition,
        ...(item.correction && normalizedReason ? { correction: { predecessorDeltaId: item.correction.predecessorDeltaId, reason: normalizedReason } } : {}),
      };
    });
  const normalizedItemReason = (deltaId: string): string | null => {
    const correction = ownItem(deltaId)?.correction;
    return correction ? normalizedStatement(correction.reason) : null;
  };
  const effective = (delta: ValidatedDiscoveryDelta): ItemDisposition => ownItem(delta.deltaId) ?? { disposition: ownClass(delta.deltaClass)! };
  const deltaIdentities = validated.value.deltas.map((delta) => ({
    deltaId: delta.deltaId,
    recordId: delta.recordId,
    deltaClass: delta.deltaClass,
    assertionClass: delta.assertionClass,
    domainKind: delta.domainKind,
    sourcePointer: delta.sourcePointer,
    sourceDigest: delta.sourceDigest,
    sourceClass: delta.sourceClass,
    evidenceId: delta.evidenceId,
    evidenceDigest: delta.evidenceDigest,
    ...(delta.predecessorId ? { predecessorId: delta.predecessorId } : {}),
    ...(delta.successorId ? { successorId: delta.successorId } : {}),
  }));
  const correctionLineage = validated.value.deltas.flatMap((delta) => {
    const item = ownItem(delta.deltaId);
    const normalizedReason = normalizedItemReason(delta.deltaId);
    if (item?.disposition === 'correct' && item.correction && normalizedReason) return [{ deltaId: delta.deltaId, predecessorDeltaId: item.correction.predecessorDeltaId, reason: normalizedReason }];
    if (delta.predecessorId && delta.correctionReason) return [{ deltaId: delta.deltaId, predecessorDeltaId: delta.predecessorId, reason: delta.correctionReason }];
    return [];
  });
  return {
    ok: true,
    value: {
      schemaVersion: KNOWLEDGE_SCHEMA_VERSION,
      checkpointId: validated.value.checkpointId,
      projectId: validated.value.projectId,
      projectSlug: validated.value.projectSlug,
      checkpointDigest: canonicalDigest(validated.value),
      deltaIdentities,
      classDispositions: { ...dispositions.classDispositions },
      itemDispositions,
      acceptedDeltaIds: validated.value.deltas.filter((delta) => ['accept', 'correct'].includes(effective(delta).disposition)).map((delta) => delta.deltaId),
      correctionLineage,
    },
  };
}
