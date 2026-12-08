/**
 * K3-A — canonical knowledge identity and immutable versions.
 *
 * Pure deterministic identity/normalization lives here; PostgreSQL
 * transactional admission persistence is extracted into
 * `canonical-identity-store.ts` and re-exported below with zero public API
 * changes.
 */

import { createHash } from 'node:crypto';
import { containsBareSecret } from '../security/redaction.js';
import {
  KNOWLEDGE_KINDS,
  KNOWLEDGE_SCHEMA_VERSION,
  type KnowledgeError,
  type KnowledgeKind,
  type KnowledgeResult,
} from './contracts.js';

export {
  STATEMENT_MAX_BYTES,
  DISPLAY_LABEL_MAX_BYTES,
  VERSION_MAX,
  ATTEMPT_MAX,
  FENCE_COUNTER_MAX,
  ADMIT_KNOWLEDGE_VERSION_SQL,
  admitKnowledgeVersion,
  type KnowledgeAdmissionError,
  type StoredKnowledgeVersion,
  type KnowledgeAdmissionOutcome,
  type KnowledgeVersionCandidate,
} from './canonical-identity-store.js';

export const KNOWLEDGE_CANONICAL_IDENTITY_CONTRACT = 'knowledge_canonical_identity/v1' as const;

/**
 * The EXACT durable columns of each table, frozen. The acceptance suite asserts
 * the APPLIED tables against these lists, so a new column cannot appear in
 * PostgreSQL without failing here first — which is what keeps "no raw sink" a
 * structural property rather than a review convention.
 */
export const KNOWLEDGE_RECORD_COLUMNS = [
  'knowledge_id', 'project_id', 'context_id', 'knowledge_kind',
  'normalized_local_key', 'schema_version', 'identity_contract_version',
  'created_at', 'updated_at',
] as const;

export const KNOWLEDGE_RECORD_VERSION_COLUMNS = [
  'knowledge_id', 'version_no', 'project_id',
  'normalized_statement', 'display_label', 'assertion_class', 'statement_digest',
  'job_id', 'operation_id', 'capsule_id', 'source_digest',
  'recorded_at',
] as const;

/** The lookup key shares the statement ceiling; both are bounded text. */
export const LOCAL_KEY_MAX_BYTES = 1_000;

/**
 * Kinds whose contract permits case-folded lookup.
 *
 * S2 allows folding only "where the knowledge-kind contract permits it", and
 * the split is about whether the local key may be a STABLE EXTERNAL IDENTITY.
 */
export const CASE_FOLDED_KNOWLEDGE_KINDS = [
  'glossary_term', 'entity', 'workflow', 'workflow_rule', 'capability',
  'architecture_driver', 'risk', 'open_question', 'assumption',
] as const satisfies readonly KnowledgeKind[];

const CASE_FOLDED = new Set<string>(CASE_FOLDED_KNOWLEDGE_KINDS);

const CONTEXT_ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Raw-sink value guards. Mirrors the frozen posture of `contracts.ts` and
 * `semantic-capsule.ts`: forbidden content is REFUSED rather than stripped.
 */
const RAW_VALUE_RE = /(?:raw\s*(?:prompt|transcript|source)|(?:prompt|transcript)\s*(?:text|body|content)|source\s*(?:body|quote|text|content)|model\s*(?:request|response|output)|stdout|stderr|(?:api[_ -]?key|secret|credential|password)\s*[:=]|\b(?:bearer|sk-[a-z0-9_-]{8,})\b)/i;
const MACHINE_PATH_BODY = String.raw`[A-Za-z]:[\\/]|\\\\|\/(?:Users|home|var|tmp|private|workspace)(?:\/|$)`;
const MACHINE_PATH_RE = new RegExp(`^(?:${MACHINE_PATH_BODY})`);
const MACHINE_PATH_ANYWHERE_RE = new RegExp(`(?:${MACHINE_PATH_BODY})`);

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

/**
 * The forbidden-content law for any bounded knowledge lookup text.
 */
export function hasForbiddenLookupText(value: string): boolean {
  return RAW_VALUE_RE.test(value) || MACHINE_PATH_RE.test(value) || containsBareSecret(value);
}

/**
 * The same refusal, widened for free text.
 */
export function hasForbiddenStatementText(value: string): boolean {
  return RAW_VALUE_RE.test(value) || MACHINE_PATH_ANYWHERE_RE.test(value) || containsBareSecret(value);
}

function hasForbiddenText(value: string): boolean {
  return hasForbiddenLookupText(value);
}

/**
 * The complete normalization law, and nothing more.
 */
export function normalizeLookupKey(knowledgeKind: string, value: string): string {
  const collapsed = value.normalize('NFC').trim().replace(/\s+/gu, ' ');
  return CASE_FOLDED.has(knowledgeKind) ? collapsed.toLowerCase() : collapsed;
}

function withinBytes(value: string, max: number): boolean {
  return Buffer.byteLength(value, 'utf8') <= max;
}

/**
 * The digest of what a version ASSERTS (length-prefixed assertionClass,
 * statement, and displayLabel).
 */
export function deriveStatementDigest(
  assertionClass: string,
  statement: string,
  displayLabel: string,
): string {
  const key = [
    `${assertionClass.length}:${assertionClass}`,
    `${statement.length}:${statement}`,
    `${displayLabel.length}:${displayLabel}`,
  ].join('|');
  return createHash('sha256').update(key, 'utf8').digest('hex');
}

export type CanonicalKnowledgeIdentityInput = {
  projectId: string;
  contextId: string;
  knowledgeKind: KnowledgeKind;
  localKey: string;
};

export type CanonicalKnowledgeIdentity = {
  knowledgeId: string;
  projectId: string;
  contextId: string;
  knowledgeKind: KnowledgeKind;
  normalizedLocalKey: string;
  schemaVersion: typeof KNOWLEDGE_SCHEMA_VERSION;
  identityContractVersion: typeof KNOWLEDGE_CANONICAL_IDENTITY_CONTRACT;
};

/**
 * Derive the stable project/context/kind/local-key identity of one record.
 *
 * Pure and total: no I/O, no clock, no randomness. Takes no display label by
 * construction.
 */
export function deriveCanonicalKnowledgeIdentity(
  input: CanonicalKnowledgeIdentityInput,
): KnowledgeResult<CanonicalKnowledgeIdentity> {
  if (!isPlainRecord(input)) {
    return fail([error('K3_IDENTITY_INPUT_INVALID', undefined, 'identity input must be a plain object')]);
  }
  const errors: KnowledgeError[] = [];

  if (typeof input.projectId !== 'string' || !UUID_RE.test(input.projectId)) {
    errors.push(error('K3_PROJECT_ID_INVALID', 'projectId', 'projectId must be a lifecycle UUID'));
  }
  if (typeof input.contextId !== 'string' || !CONTEXT_ID_RE.test(input.contextId)) {
    errors.push(error('K3_CONTEXT_ID_INVALID', 'contextId', 'contextId must be a bounded accepted context identity'));
  }
  if (!(KNOWLEDGE_KINDS as readonly string[]).includes(input.knowledgeKind as string)) {
    errors.push(error('K3_KNOWLEDGE_KIND_UNKNOWN', 'knowledgeKind', 'knowledgeKind is not a closed universal knowledge kind'));
  }

  // Forbidden content is checked on the RAW value before normalization.
  if (typeof input.localKey === 'string' && hasForbiddenText(input.localKey)) {
    errors.push(error('K3_FORBIDDEN_CONTENT', 'localKey', 'raw, secret, or path content is forbidden in a lookup key'));
  }
  const normalizedLocalKey = typeof input.knowledgeKind === 'string' && typeof input.localKey === 'string'
    ? normalizeLookupKey(input.knowledgeKind, input.localKey)
    : null;
  if (!normalizedLocalKey || !withinBytes(normalizedLocalKey, LOCAL_KEY_MAX_BYTES)) {
    errors.push(error('K3_LOCAL_KEY_INVALID', 'localKey', 'localKey must normalize to non-empty text of at most 1,000 bytes'));
  }

  if (errors.length || !normalizedLocalKey) return fail(errors);

  const part = (value: string): string => `${value.length}:${value}`;
  const key = [
    part(input.projectId),
    part(input.contextId),
    part(input.knowledgeKind),
    part(normalizedLocalKey),
    part(String(KNOWLEDGE_SCHEMA_VERSION)),
    part(KNOWLEDGE_CANONICAL_IDENTITY_CONTRACT),
  ].join('|');

  return {
    ok: true,
    value: {
      knowledgeId: `know_${createHash('sha256').update(key, 'utf8').digest('hex').slice(0, 32)}`,
      projectId: input.projectId,
      contextId: input.contextId,
      knowledgeKind: input.knowledgeKind,
      normalizedLocalKey,
      schemaVersion: KNOWLEDGE_SCHEMA_VERSION,
      identityContractVersion: KNOWLEDGE_CANONICAL_IDENTITY_CONTRACT,
    },
  };
}
