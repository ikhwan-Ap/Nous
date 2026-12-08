/**
 * Frozen knowledge vocabularies, error/result types, and shared pure contract
 * validation primitives.
 *
 * Extracted from architecture/src/lib/knowledge/contracts.ts (US-12a).
 */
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

export const ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;
export const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
export const DIGEST_RE = /^[0-9a-f]{32,128}$/i;
export const POINTER_RE = /^(?:nous|artifact|git):\/\/[^\s]{1,2047}$/;
export const STATEMENT_MAX_BYTES = 1_000;
export const DEPENDENCY_MAX_COUNT = 32;
export const CHECKPOINT_MAX_BYTES = 64 * 1024;
export const DELTA_MAX_COUNT = 64;

export const CHECKPOINT_KEYS = new Set(['schemaVersion', 'checkpointId', 'projectId', 'projectSlug', 'deltas']);
export const DELTA_KEYS = new Set([
  'deltaId', 'recordId', 'deltaClass', 'domainKind', 'statement', 'sourcePointer', 'sourceDigest',
  'sourceClass', 'evidenceId', 'evidenceDigest', 'dependencies', 'governingDecisionIds', 'state',
  'producer', 'modelId', 'promptVersion', 'unknownDisposition', 'predecessorId', 'successorId',
  'correctionReason', 'assertionClass',
]);
const RAW_KEY_RE = /^(?:raw|full|complete)?(?:prompt|transcript|source(?:body|quote|text|content)?|model(?:request|response|output)|stdout|stderr|secret|credential|token|path|pass)$/i;
const RAW_KEY_PART_RE = /(?:prompt|transcript|sourcebody|sourcequote|sourcetext|sourcecontent|modelrequest|modelresponse|modeloutput|stdout|stderr|secret|credential|token|password|path)/i;
const RAW_VALUE_RE = /(?:raw\s*(?:prompt|transcript|source)|(?:prompt|transcript)\s*(?:text|body|content)|source\s*(?:body|quote|text|content)|model\s*(?:request|response|output)|stdout|stderr|(?:api[_ -]?key|secret|credential|password)\s*[:=]|\b(?:bearer|sk-[a-z0-9_-]{8,})\b|\bcurrent\s+pass\b|\bpass\s*[:=])/i;
const MACHINE_PATH_RE = /(?:^[A-Za-z]:[\\/]|^\\\\|^\/(?:Users|home|var|tmp|private|workspace)(?:\/|$))/;

export function fail(errors: KnowledgeError[]): KnowledgeResult<never> {
  return { ok: false, errors };
}

export function error(code: string, field: string | undefined, message: string): KnowledgeError {
  return field ? { code, field, message } : { code, message };
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Own-property enumeration cannot see an inherited field, so a non-plain object could otherwise
 * satisfy the schema from its prototype and carry raw sinks past the forbidden-key scan.
 */
export function hasOnlyOwnFields(value: Record<string, unknown>): boolean {
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/**
 * `Array.isArray` accepts a subclass, and the count bounds read `.length`, but reconstruction
 * iterates. A subclass overriding `Symbol.iterator` can therefore declare a length inside the bound
 * and still yield an unbounded number of entries, so only a genuine `Array.prototype` array counts.
 */
export function isPlainArray(value: unknown): value is unknown[] {
  return Array.isArray(value) && Object.getPrototypeOf(value) === Array.prototype;
}

export function id(value: unknown): value is string {
  return typeof value === 'string' && ID_RE.test(value);
}

export function digest(value: unknown): value is string {
  return typeof value === 'string' && DIGEST_RE.test(value);
}

export function normalizedStatement(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.normalize('NFC').trim().replace(/\s+/gu, ' ');
  return normalized && Buffer.byteLength(normalized, 'utf8') <= STATEMENT_MAX_BYTES ? normalized : null;
}

export function hasForbiddenText(value: string): boolean {
  return RAW_VALUE_RE.test(value) || MACHINE_PATH_RE.test(value) || containsBareSecret(value);
}

export function fieldSegment(key: string, parentIsArray = false): string {
  if (parentIsArray && /^(?:0|[1-9]\d*)$/.test(key)) return key;
  if (CHECKPOINT_KEYS.has(key) || DELTA_KEYS.has(key)) return key;
  return '<key>';
}

export function isForbiddenKey(key: string): boolean {
  if (containsBareSecret(key)) return true;
  if (key === 'sourcePointer' || key === 'sourceDigest' || key === 'sourceClass' || key === 'modelId' || key === 'promptVersion') return false;
  const normalizedKey = key.replace(/[^A-Za-z0-9]/g, '');
  return RAW_KEY_RE.test(normalizedKey) || RAW_KEY_PART_RE.test(normalizedKey);
}

export function scanStrings(value: unknown, field: string, errors: KnowledgeError[], seen: WeakSet<object>): void {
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

export function checkIds(values: unknown, field: string, errors: KnowledgeError[], max: number): string[] {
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

export function mapAssertion(deltaClass: DiscoveryDeltaClass): AssertionClass {
  if (deltaClass === 'stated') return 'explicit_fact';
  if (deltaClass === 'assumed' || deltaClass === 'inferred') return 'inference';
  return 'unknown';
}
