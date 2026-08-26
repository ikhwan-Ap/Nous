import { createHash } from 'node:crypto';
import { ORIENTATION_RECORD_MAX } from './orientation-compiler.js';
import { OVERVIEW_ITEM_MAX } from '../knowledge/knowledge-overview.js';

/**
 * Same ratified derivation the mandatory record provider publishes: the
 * compiler's record ceiling minus the reserved K4 mapped-record maximum. It is
 * re-derived from the two upstream ceilings rather than imported from the
 * provider slice, which must stay free of production importers; the logic suite
 * asserts the two values agree, so the ceiling cannot drift.
 */
export const MANDATORY_CONTEXT_SOURCE_MAX = ORIENTATION_RECORD_MAX - OVERVIEW_ITEM_MAX;

export const MANDATORY_CONTEXT_DIGEST_SCHEMA_VERSION = 'mandatory-context-digest/v1' as const;
export const MANDATORY_CONTEXT_KINDS = [
  'active_task', 'acceptance_criterion', 'scope_bound', 'stop_condition',
] as const;
export const MANDATORY_CONTEXT_AVAILABILITY = ['current', 'stale', 'unavailable'] as const;
export const MANDATORY_CONTEXT_EVENT_KEYS = [
  'projectId', 'kind', 'recordId', 'version', 'digest', 'digestSchemaVersion',
  'availability', 'sourceProvenance', 'sourceEventId', 'idempotencyKey',
  'occurredAt', 'receivedAt',
] as const;

export type MandatoryContextKind = (typeof MANDATORY_CONTEXT_KINDS)[number];
export type MandatoryContextAvailability = (typeof MANDATORY_CONTEXT_AVAILABILITY)[number];
export type MandatoryContextAttestation = {
  projectId: string;
  kind: MandatoryContextKind;
  recordId: string;
  version: number;
  digest: string;
  digestSchemaVersion: typeof MANDATORY_CONTEXT_DIGEST_SCHEMA_VERSION;
  availability: MandatoryContextAvailability;
  sourceProvenance: string;
  sourceEventId: string;
  idempotencyKey: string;
  occurredAt: string;
  receivedAt: string;
};
/**
 * `eventSequence` is a BIGSERIAL. It is carried as its exact decimal string,
 * never as a JS number: 2 ** 53 + 1 and 2 ** 53 + 2 collapse to one value once
 * narrowed, which would silently merge two distinct source states.
 */
export type MandatoryContextHead = MandatoryContextAttestation & { eventSequence: string };

const ID = /^[A-Za-z0-9_.:-]{1,160}$/;
const DIGEST = /^[a-f0-9]{64}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
const keys = new Set<string>(MANDATORY_CONTEXT_EVENT_KEYS);

/** Distinct from every real prototype, including the legitimate `null`. */
const UNINSPECTABLE: unique symbol = Symbol('uninspectable');

function safeGetPrototypeOf(value: object): unknown {
  try {
    return Object.getPrototypeOf(value);
  } catch {
    return UNINSPECTABLE;
  }
}

function safeOwnKeys(value: object): PropertyKey[] | null {
  try {
    return Reflect.ownKeys(value);
  } catch {
    return null;
  }
}

function safeHasOwn(value: object, key: PropertyKey): boolean {
  try {
    return Object.hasOwn(value, key);
  } catch {
    return false;
  }
}

function safeGet(value: object, key: PropertyKey): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: (value as Record<PropertyKey, unknown>)[key] };
  } catch {
    return { ok: false };
  }
}

/**
 * `Array.isArray`, guarded — it unwraps a proxy to inspect its target, and a
 * REVOKED proxy has no target left, so the check itself raises a `TypeError`.
 */
function safeIsArray(value: unknown): value is unknown[] {
  try {
    return Array.isArray(value);
  } catch {
    return false;
  }
}

/**
 * A plain record whose own shape cannot be observed via reflection fails closed.
 */
function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || safeIsArray(value)) return false;
  const prototype = safeGetPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

export function validateMandatoryContextAttestation(value: unknown):
  | { ok: true; value: MandatoryContextAttestation }
  | { ok: false; error: 'invalid_mandatory_context_attestation' } {
  if (!isPlainRecord(value)) return { ok: false, error: 'invalid_mandatory_context_attestation' };
  const item = value as Record<string, unknown>;
  const ownKeys = safeOwnKeys(item);
  if (ownKeys === null) return { ok: false, error: 'invalid_mandatory_context_attestation' };
  for (const key of ownKeys) {
    if (typeof key !== 'string' || !keys.has(key)) return { ok: false, error: 'invalid_mandatory_context_attestation' };
  }
  for (const key of MANDATORY_CONTEXT_EVENT_KEYS) {
    if (!safeHasOwn(item, key)) return { ok: false, error: 'invalid_mandatory_context_attestation' };
  }

  // Guard all field access with safeGet
  const projectIdRead = safeGet(item, 'projectId');
  const kindRead = safeGet(item, 'kind');
  const recordIdRead = safeGet(item, 'recordId');
  const versionRead = safeGet(item, 'version');
  const digestRead = safeGet(item, 'digest');
  const digestSchemaVersionRead = safeGet(item, 'digestSchemaVersion');
  const availabilityRead = safeGet(item, 'availability');
  const sourceProvenanceRead = safeGet(item, 'sourceProvenance');
  const sourceEventIdRead = safeGet(item, 'sourceEventId');
  const idempotencyKeyRead = safeGet(item, 'idempotencyKey');
  const occurredAtRead = safeGet(item, 'occurredAt');
  const receivedAtRead = safeGet(item, 'receivedAt');

  if (!projectIdRead.ok || !kindRead.ok || !recordIdRead.ok || !versionRead.ok
    || !digestRead.ok || !digestSchemaVersionRead.ok || !availabilityRead.ok
    || !sourceProvenanceRead.ok || !sourceEventIdRead.ok || !idempotencyKeyRead.ok
    || !occurredAtRead.ok || !receivedAtRead.ok) {
    return { ok: false, error: 'invalid_mandatory_context_attestation' };
  }

  const projectId: unknown = projectIdRead.value;
  const kind: unknown = kindRead.value;
  const recordId: unknown = recordIdRead.value;
  const version: unknown = versionRead.value;
  const digest: unknown = digestRead.value;
  const digestSchemaVersion: unknown = digestSchemaVersionRead.value;
  const availability: unknown = availabilityRead.value;
  const sourceProvenance: unknown = sourceProvenanceRead.value;
  const sourceEventId: unknown = sourceEventIdRead.value;
  const idempotencyKey: unknown = idempotencyKeyRead.value;
  const occurredAt: unknown = occurredAtRead.value;
  const receivedAt: unknown = receivedAtRead.value;

  if (typeof projectId !== 'string' || !ID.test(projectId)) return { ok: false, error: 'invalid_mandatory_context_attestation' };
  if (typeof kind !== 'string' || !MANDATORY_CONTEXT_KINDS.includes(kind as MandatoryContextKind)) return { ok: false, error: 'invalid_mandatory_context_attestation' };
  if (typeof recordId !== 'string' || !ID.test(recordId)) return { ok: false, error: 'invalid_mandatory_context_attestation' };
  if (!Number.isSafeInteger(version) || Number(version) < 1 || Number(version) > 100_000) return { ok: false, error: 'invalid_mandatory_context_attestation' };
  if (typeof digest !== 'string' || !DIGEST.test(digest)) return { ok: false, error: 'invalid_mandatory_context_attestation' };
  if (digestSchemaVersion !== MANDATORY_CONTEXT_DIGEST_SCHEMA_VERSION) return { ok: false, error: 'invalid_mandatory_context_attestation' };
  if (typeof availability !== 'string' || !MANDATORY_CONTEXT_AVAILABILITY.includes(availability as MandatoryContextAvailability)) return { ok: false, error: 'invalid_mandatory_context_attestation' };
  if (typeof sourceProvenance !== 'string' || !ID.test(sourceProvenance)) return { ok: false, error: 'invalid_mandatory_context_attestation' };
  if (typeof sourceEventId !== 'string' || !ID.test(sourceEventId)) return { ok: false, error: 'invalid_mandatory_context_attestation' };
  if (typeof idempotencyKey !== 'string' || !ID.test(idempotencyKey)) return { ok: false, error: 'invalid_mandatory_context_attestation' };
  if (typeof occurredAt !== 'string' || !ISO.test(occurredAt) || !Number.isFinite(Date.parse(occurredAt))) return { ok: false, error: 'invalid_mandatory_context_attestation' };
  if (typeof receivedAt !== 'string' || !ISO.test(receivedAt) || !Number.isFinite(Date.parse(receivedAt))) return { ok: false, error: 'invalid_mandatory_context_attestation' };

  return { ok: true, value: item as MandatoryContextAttestation };
}

function encoded(head: MandatoryContextHead): string {
  return [
    head.projectId, head.kind, head.recordId, String(head.version), head.digest,
    head.digestSchemaVersion, head.availability, head.sourceProvenance,
    head.sourceEventId, head.occurredAt, head.receivedAt, head.eventSequence,
  ].map((part) => `${Buffer.byteLength(part, 'utf8')}:${part}`).join('|');
}

/**
 * Raw code-unit comparison, never `localeCompare`. The digest is an identity
 * shared across hosts, so its canonical order must not vary with the host's
 * collation: ICU orders case-insensitively and ignores punctuation at primary
 * strength, which would reorder these heads per machine and change the digest
 * for an unchanged source state.
 */
function compareHeads(left: MandatoryContextHead, right: MandatoryContextHead): number {
  const l = encoded(left);
  const r = encoded(right);
  return l < r ? -1 : l > r ? 1 : 0;
}

/**
 * Deterministic over ordered head metadata plus the event watermark. The
 * watermark is the exact decimal string of the highest project event sequence,
 * so the digest stays exact past 2 ** 53.
 */
export function canonicalMandatorySourceStateDigest(heads: readonly MandatoryContextHead[], watermark: string): string {
  const canonical = [...heads].sort(compareHeads).map(encoded).join('\n');
  return `sha256:${createHash('sha256').update(`${watermark}\n${canonical}`).digest('hex')}`;
}
