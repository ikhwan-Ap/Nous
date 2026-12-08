/**
 * K5 — the deterministic orientation compiler core.
 *
 * Vocabulary, types, bounds, and proxy-safe parsing live in
 * `orientation-compiler-types.ts`; deterministic ordering, byte sizing, and
 * digest rendering live in `orientation-renderer.ts`. All public symbols remain
 * re-exported here with zero public API changes.
 */
import {
  INPUT_KEY_SET,
  LIMITS_KEY_SET,
  ORIENTATION_COMPILER_CONTRACT,
  ORIENTATION_COMPILER_VERSION,
  ORIENTATION_DEFAULT_MAX_BYTES,
  ORIENTATION_MAX_BYTES_CEILING,
  ORIENTATION_MIN_MAX_BYTES,
  ORIENTATION_OPTIONAL_DROP_ORDER,
  ORIENTATION_PRIORITIES,
  ORIENTATION_RECORD_MAX,
  ORIENTATION_RENDERER_VERSION,
  PROJECT_ID_RE,
  PURPOSE_SET,
  REQUIRED_INPUT_KEYS,
  SOURCE_STATE_DIGEST_RE,
  hasOnlyIndexKeys,
  incomplete,
  isBoundedInteger,
  isParsed,
  isPlainArray,
  isPlainRecord,
  isText,
  overflow,
  parseRecord,
  refuse,
  safeGet,
  safeHasOwn,
  safeLength,
  safeOwnKeys,
  type OrientationCompileInput,
  type OrientationCompileResult,
  type OrientationPurpose,
  type OrientationRecord,
  type ParsedRecord,
} from './orientation-compiler-types.js';
import {
  canonicalizeReasons,
  compareRecords,
  computeOrientationDigest,
  priorityRank,
  serializedBytes,
} from './orientation-renderer.js';

export {
  ORIENTATION_COMPILER_CONTRACT,
  ORIENTATION_COMPILER_VERSION,
  ORIENTATION_RENDERER_VERSION,
  ORIENTATION_PURPOSES,
  ORIENTATION_PURPOSE,
  ORIENTATION_PRIORITIES,
  ORIENTATION_MANDATORY_PRIORITIES,
  ORIENTATION_OPTIONAL_DROP_ORDER,
  ORIENTATION_AUTHORITY_CLASSES,
  ORIENTATION_INCLUSION_REASONS,
  ORIENTATION_FAILURE_CODES,
  ORIENTATION_DIGEST_FIELDS,
  ORIENTATION_INPUT_KEYS,
  ORIENTATION_LIMITS_KEYS,
  ORIENTATION_RECORD_KEYS,
  COMPILED_ORIENTATION_KEYS,
  ORIENTATION_RECORD_MAX,
  ORIENTATION_REASON_MAX,
  ORIENTATION_MIN_MAX_BYTES,
  ORIENTATION_DEFAULT_MAX_BYTES,
  ORIENTATION_MAX_BYTES_CEILING,
  type OrientationPurpose,
  type OrientationPriority,
  type OrientationMandatoryPriority,
  type OrientationAuthorityClass,
  type OrientationInclusionReason,
  type OrientationFailureCode,
  type OrientationDigestField,
  type OrientationInputKey,
  type OrientationRecordKey,
  type CompiledOrientationKey,
  type OrientationLimits,
  type OrientationRecordInput,
  type OrientationRecord,
  type OrientationCompileInput,
  type CompiledOrientation,
  type OrientationCompileError,
  type OrientationCompileResult,
} from './orientation-compiler-types.js';

/**
 * Compile one bounded orientation, or refuse.
 *
 * Pure, synchronous, and total: the same validated request always yields a
 * byte-identical body and the same digest. There is no partial success — a
 * refusal carries a code and errors, never a body.
 */
export function compileOrientation(input: OrientationCompileInput): OrientationCompileResult {
  if (!isPlainRecord(input)) return refuse('orientation request must be a plain object');

  const inputKeys = safeOwnKeys(input);
  if (inputKeys === null) return refuse('orientation request keys could not be read');
  for (const key of inputKeys) {
    if (!INPUT_KEY_SET.has(key)) return refuse('orientation request carries an unknown key', key);
  }
  for (const key of REQUIRED_INPUT_KEYS) {
    if (!safeHasOwn(input, key)) return refuse('orientation request is missing a required key', key);
  }

  const projectIdRead = safeGet(input, 'projectId');
  const purposeRead = safeGet(input, 'purpose');
  const sourceStateRead = safeGet(input, 'sourceStateDigest');
  const recordsRead = safeGet(input, 'records');
  const hasLimits = safeHasOwn(input, 'limits');
  const limitsRead = hasLimits ? safeGet(input, 'limits') : ({ ok: true, value: undefined } as const);
  if (!projectIdRead.ok || !purposeRead.ok || !sourceStateRead.ok || !recordsRead.ok || !limitsRead.ok) {
    return refuse('orientation request fields could not be read');
  }
  const projectId: unknown = projectIdRead.value;
  const purpose: unknown = purposeRead.value;
  const sourceStateDigest: unknown = sourceStateRead.value;
  const rawRecords: unknown = recordsRead.value;
  const rawLimits: unknown = limitsRead.value;

  if (typeof purpose !== 'string' || !PURPOSE_SET.has(purpose)) {
    return refuse('purpose is outside the closed compiled vocabulary', 'purpose');
  }
  if (!isText(projectId, PROJECT_ID_RE)) {
    return refuse('projectId must be a lifecycle TEXT identity', 'projectId');
  }
  if (!isText(sourceStateDigest, SOURCE_STATE_DIGEST_RE)) {
    return refuse('sourceStateDigest must be sha256:<64 lowercase hex>', 'sourceStateDigest');
  }

  let maxBytes = ORIENTATION_DEFAULT_MAX_BYTES;
  if (rawLimits !== undefined) {
    if (!isPlainRecord(rawLimits)) return refuse('limits must be a plain object', 'limits');
    const limitKeys = safeOwnKeys(rawLimits);
    if (limitKeys === null) return refuse('limits keys could not be read', 'limits');
    for (const key of limitKeys) {
      if (!LIMITS_KEY_SET.has(key)) return refuse('limits carries an unknown key', 'limits');
    }
    const limitRead = safeGet(rawLimits, 'maxBytes');
    if (!limitRead.ok) return refuse('limits fields could not be read', 'limits');
    const candidate: unknown = limitRead.value;
    if (!isBoundedInteger(candidate, ORIENTATION_MIN_MAX_BYTES, ORIENTATION_MAX_BYTES_CEILING)) {
      return refuse('maxBytes is outside the ratified range', 'limits');
    }
    maxBytes = candidate;
  }

  if (!isPlainArray(rawRecords)) return refuse('records must be a plain array', 'records');
  const recordCount = safeLength(rawRecords);
  if (recordCount === null) return refuse('records could not be read', 'records');
  if (recordCount > ORIENTATION_RECORD_MAX) {
    return refuse('records exceed the ratified bound', 'records');
  }
  if (!hasOnlyIndexKeys(rawRecords, recordCount)) {
    return refuse('records must be a dense list of index keys only', 'records');
  }

  const parsed: ParsedRecord[] = [];
  for (let index = 0; index < recordCount; index += 1) {
    if (!safeHasOwn(rawRecords, index)) {
      return refuse('records must be dense', 'records');
    }
    const entryRead = safeGet(rawRecords, index);
    if (!entryRead.ok) return refuse('records could not be read', 'records');
    const outcome = parseRecord(entryRead.value, projectId, index);
    if (!isParsed(outcome)) return incomplete([outcome]);
    parsed.push(outcome);
  }

  // Deduplication is by stable identity + version + digest.
  const merged = new Map<string, OrientationRecord>();
  for (const record of parsed) {
    const key = `${record.recordId}\u0000${record.version}\u0000${record.digest}`;
    const existing = merged.get(key);
    if (!existing) {
      merged.set(key, {
        projectId,
        recordId: record.recordId,
        version: record.version,
        digest: record.digest,
        priority: record.priority,
        authorityClass: record.authorityClass,
        inclusionReasons: canonicalizeReasons(record.reasons),
      });
      continue;
    }
    if (existing.authorityClass !== record.authorityClass) {
      return refuse('one record identity declares conflicting authority classes', 'records');
    }
    const priority = priorityRank(record.priority) < priorityRank(existing.priority)
      ? record.priority
      : existing.priority;
    merged.set(key, {
      ...existing,
      priority,
      inclusionReasons: canonicalizeReasons([...existing.inclusionReasons, ...record.reasons]),
    });
  }

  const unique = [...merged.values()].sort(compareRecords);

  if (!unique.some((record) => record.priority === 'P0')) {
    return refuse('orientation requires at least one mandatory P0 record', 'records');
  }

  for (const record of unique) {
    if (record.priority === 'P0' && record.authorityClass === 'graphify_hint') {
      return refuse('mandatory P0 records cannot carry graphify_hint authority', 'records');
    }
  }

  // Optional tiers surrender from the least authoritative end, one whole tier at a time.
  let selected = unique;
  const dropped: OrientationRecord[] = [];
  for (const priority of ORIENTATION_OPTIONAL_DROP_ORDER) {
    if (serializedBytes(selected) <= maxBytes) break;
    const kept: OrientationRecord[] = [];
    for (const record of selected) {
      if (record.priority === priority) dropped.push(record);
      else kept.push(record);
    }
    selected = kept;
  }

  const bytes = serializedBytes(selected);
  if (bytes > maxBytes) {
    return overflow([{
      field: 'records',
      message: 'mandatory context exceeds the byte bound; split the task or request a bounded continuation',
    }]);
  }

  const droppedOptionalPriorities = ORIENTATION_PRIORITIES
    .filter((priority) => dropped.some((record) => record.priority === priority));

  const identity = {
    projectId,
    purpose: purpose as OrientationPurpose,
    sourceStateDigest,
    compilerVersion: ORIENTATION_COMPILER_VERSION,
    rendererVersion: ORIENTATION_RENDERER_VERSION,
    limits: { maxBytes },
    records: selected,
  };

  return {
    ok: true,
    value: {
      contractVersion: ORIENTATION_COMPILER_CONTRACT,
      projectId: identity.projectId,
      purpose: identity.purpose,
      sourceStateDigest: identity.sourceStateDigest,
      compilerVersion: identity.compilerVersion,
      rendererVersion: identity.rendererVersion,
      limits: identity.limits,
      records: selected,
      digest: computeOrientationDigest(identity),
      bytes,
      consideredCount: parsed.length,
      uniqueCount: unique.length,
      selectedCount: selected.length,
      droppedOptionalCount: dropped.length,
      droppedOptionalPriorities,
    },
  };
}
