/**
 * Deterministic ordering, canonical serialization, byte measurement, and
 * digest rendering for K5 orientation compilation (pure, synchronous, no I/O).
 *
 * Extracted from architecture/src/lib/context/orientation-compiler.ts (US-12a).
 */
import { createHash } from 'node:crypto';
import {
  ORIENTATION_AUTHORITY_CLASSES,
  ORIENTATION_COMPILER_CONTRACT,
  ORIENTATION_DIGEST_FIELDS,
  ORIENTATION_INCLUSION_REASONS,
  ORIENTATION_PRIORITIES,
  type CompiledOrientation,
  type OrientationAuthorityClass,
  type OrientationDigestField,
  type OrientationInclusionReason,
  type OrientationPriority,
  type OrientationRecord,
} from './orientation-compiler-types.js';

export const priorityRank = (priority: OrientationPriority): number =>
  ORIENTATION_PRIORITIES.indexOf(priority);

export const authorityRank = (authorityClass: OrientationAuthorityClass): number =>
  ORIENTATION_AUTHORITY_CLASSES.indexOf(authorityClass);

/**
 * The ONE canonical form of an inclusion-reason list: deduplicated and ordered
 * by the vocabulary's declaration order.
 */
export function canonicalizeReasons(
  reasons: readonly OrientationInclusionReason[],
): OrientationInclusionReason[] {
  const present = new Set<OrientationInclusionReason>(reasons);
  return ORIENTATION_INCLUSION_REASONS.filter((reason) => present.has(reason));
}

/**
 * The canonical total order: priority, then authority class, then record id,
 * then version, then digest.
 */
export function compareRecords(a: OrientationRecord, b: OrientationRecord): number {
  const byPriority = priorityRank(a.priority) - priorityRank(b.priority);
  if (byPriority !== 0) return byPriority;
  const byAuthority = authorityRank(a.authorityClass) - authorityRank(b.authorityClass);
  if (byAuthority !== 0) return byAuthority;
  if (a.recordId !== b.recordId) return a.recordId < b.recordId ? -1 : 1;
  if (a.version !== b.version) return a.version - b.version;
  return a.digest < b.digest ? -1 : a.digest > b.digest ? 1 : 0;
}

/** Serialized size of the selection — the exact quantity the byte bound governs. */
export function serializedBytes(records: readonly OrientationRecord[]): number {
  return Buffer.byteLength(JSON.stringify(records), 'utf8');
}

/**
 * The compiled identity, built by walking `ORIENTATION_DIGEST_FIELDS`.
 */
export function computeOrientationDigest(
  value: Omit<CompiledOrientation, 'digest' | 'bytes' | 'contractVersion'
    | 'consideredCount' | 'uniqueCount' | 'selectedCount'
    | 'droppedOptionalCount' | 'droppedOptionalPriorities'>,
): string {
  const source: Record<OrientationDigestField, unknown> = {
    contract: ORIENTATION_COMPILER_CONTRACT,
    projectId: value.projectId,
    purpose: value.purpose,
    sourceStateDigest: value.sourceStateDigest,
    compilerVersion: value.compilerVersion,
    rendererVersion: value.rendererVersion,
    limits: [value.limits.maxBytes],
    records: value.records.map((record) => [
      record.recordId,
      record.version,
      record.digest,
      record.priority,
      record.authorityClass,
      [...record.inclusionReasons],
    ]),
  };
  const canonical = `[${ORIENTATION_DIGEST_FIELDS.map((field) => JSON.stringify(source[field])).join(',')}]`;
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}
