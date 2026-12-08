/**
 * K5 orientation compiler vocabulary, types, bounds, and proxy-safe record
 * parsing/validation primitives (pure, synchronous, total, zero I/O).
 *
 * Extracted from architecture/src/lib/context/orientation-compiler.ts (US-12a).
 */

export const ORIENTATION_COMPILER_CONTRACT = 'context_orientation/v1' as const;
export const ORIENTATION_COMPILER_VERSION = 'orientation-compiler/1.0.0' as const;
export const ORIENTATION_RENDERER_VERSION = 'orientation-renderer/1.0.0' as const;

export const ORIENTATION_PURPOSES = ['orientation'] as const;
export type OrientationPurpose = (typeof ORIENTATION_PURPOSES)[number];
export const ORIENTATION_PURPOSE: OrientationPurpose = 'orientation';

export const ORIENTATION_PRIORITIES = ['P0', 'P1', 'P2', 'P3', 'P4', 'P5', 'P6'] as const;
export type OrientationPriority = (typeof ORIENTATION_PRIORITIES)[number];

export const ORIENTATION_MANDATORY_PRIORITIES = ['P0', 'P1', 'P2'] as const;
export type OrientationMandatoryPriority = (typeof ORIENTATION_MANDATORY_PRIORITIES)[number];

export const ORIENTATION_OPTIONAL_DROP_ORDER = ['P6', 'P5', 'P4', 'P3'] as const;

export const ORIENTATION_AUTHORITY_CLASSES = [
  'lifecycle_state',
  'decision',
  'normative_knowledge',
  'descriptive_knowledge',
  'evidence_metadata',
  'implementation_observation',
  'checkpoint_continuity',
  'graphify_hint',
] as const;
export type OrientationAuthorityClass = (typeof ORIENTATION_AUTHORITY_CLASSES)[number];

export const ORIENTATION_INCLUSION_REASONS = [
  'active_task',
  'acceptance_criterion',
  'blocker',
  'stop_condition',
  'scope_bound',
  'safety_policy',
  'governing_decision',
  'exact_knowledge',
  'known_conflict',
  'implementation_drift',
  'evidence_freshness',
  'live_verification',
  'checkpoint_continuity',
  'structural_hint',
  'related_context',
] as const;
export type OrientationInclusionReason = (typeof ORIENTATION_INCLUSION_REASONS)[number];

export const ORIENTATION_FAILURE_CODES = ['context_overflow', 'context_incomplete'] as const;
export type OrientationFailureCode = (typeof ORIENTATION_FAILURE_CODES)[number];

export const ORIENTATION_DIGEST_FIELDS = [
  'contract',
  'projectId',
  'purpose',
  'sourceStateDigest',
  'compilerVersion',
  'rendererVersion',
  'limits',
  'records',
] as const;
export type OrientationDigestField = (typeof ORIENTATION_DIGEST_FIELDS)[number];

export const ORIENTATION_INPUT_KEYS = [
  'projectId',
  'purpose',
  'sourceStateDigest',
  'records',
  'limits',
] as const;
export type OrientationInputKey = (typeof ORIENTATION_INPUT_KEYS)[number];

export const ORIENTATION_LIMITS_KEYS = ['maxBytes'] as const;

export const ORIENTATION_RECORD_KEYS = [
  'projectId',
  'recordId',
  'version',
  'digest',
  'priority',
  'authorityClass',
  'inclusionReasons',
] as const;
export type OrientationRecordKey = (typeof ORIENTATION_RECORD_KEYS)[number];

export const COMPILED_ORIENTATION_KEYS = [
  'contractVersion',
  'projectId',
  'purpose',
  'sourceStateDigest',
  'compilerVersion',
  'rendererVersion',
  'limits',
  'records',
  'digest',
  'bytes',
  'consideredCount',
  'uniqueCount',
  'selectedCount',
  'droppedOptionalCount',
  'droppedOptionalPriorities',
] as const;
export type CompiledOrientationKey = (typeof COMPILED_ORIENTATION_KEYS)[number];

export const ORIENTATION_RECORD_MAX = 256;
export const ORIENTATION_REASON_MAX = 16;
export const ORIENTATION_MIN_MAX_BYTES = 1_024;
export const ORIENTATION_DEFAULT_MAX_BYTES = 16 * 1024;
export const ORIENTATION_MAX_BYTES_CEILING = 64 * 1024;

export type OrientationLimits = { maxBytes: number };

export type OrientationRecordInput = {
  projectId: string;
  recordId: string;
  version: number;
  digest: string;
  priority: OrientationPriority;
  authorityClass: OrientationAuthorityClass;
  inclusionReasons: readonly OrientationInclusionReason[];
};

export type OrientationRecord = OrientationRecordInput;

export type OrientationCompileInput = {
  projectId: string;
  purpose: OrientationPurpose;
  sourceStateDigest: string;
  records: readonly OrientationRecordInput[];
  limits?: OrientationLimits;
};

export type CompiledOrientation = {
  contractVersion: typeof ORIENTATION_COMPILER_CONTRACT;
  projectId: string;
  purpose: OrientationPurpose;
  sourceStateDigest: string;
  compilerVersion: typeof ORIENTATION_COMPILER_VERSION;
  rendererVersion: typeof ORIENTATION_RENDERER_VERSION;
  limits: OrientationLimits;
  records: readonly OrientationRecord[];
  digest: string;
  bytes: number;
  consideredCount: number;
  uniqueCount: number;
  selectedCount: number;
  droppedOptionalCount: number;
  droppedOptionalPriorities: readonly OrientationPriority[];
};

export type OrientationCompileError = { field?: string; message: string };

export type OrientationCompileResult =
  | { ok: true; value: CompiledOrientation }
  | { ok: false; code: OrientationFailureCode; errors: readonly OrientationCompileError[] };

export type ParsedRecord = {
  recordId: string;
  version: number;
  digest: string;
  priority: OrientationPriority;
  authorityClass: OrientationAuthorityClass;
  reasons: OrientationInclusionReason[];
};

export const PROJECT_ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;
export const SOURCE_STATE_DIGEST_RE = /^sha256:[0-9a-f]{64}$/;
const DIGEST_RE = /^[0-9a-f]{64}$/;
const ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;
const VERSION_MAX = 100_000;

export const PURPOSE_SET = new Set<string>(ORIENTATION_PURPOSES);
const PRIORITY_SET = new Set<string>(ORIENTATION_PRIORITIES);
const AUTHORITY_CLASS_SET = new Set<string>(ORIENTATION_AUTHORITY_CLASSES);
const REASON_SET = new Set<string>(ORIENTATION_INCLUSION_REASONS);
export const INPUT_KEY_SET = new Set<string>(ORIENTATION_INPUT_KEYS);
const RECORD_KEY_SET = new Set<string>(ORIENTATION_RECORD_KEYS);
export const LIMITS_KEY_SET = new Set<string>(ORIENTATION_LIMITS_KEYS);

export const REQUIRED_INPUT_KEYS: readonly OrientationInputKey[] = ORIENTATION_INPUT_KEYS
  .filter((key) => key !== 'limits');

export function incomplete(errors: OrientationCompileError[]): OrientationCompileResult {
  return { ok: false, code: 'context_incomplete', errors };
}

export function overflow(errors: OrientationCompileError[]): OrientationCompileResult {
  return { ok: false, code: 'context_overflow', errors };
}

export function refuse(message: string, field?: string): OrientationCompileResult {
  return incomplete([field === undefined ? { message } : { field, message }]);
}

const UNINSPECTABLE: unique symbol = Symbol('uninspectable');

function safeGetPrototypeOf(value: object): unknown {
  try {
    return Object.getPrototypeOf(value);
  } catch {
    return UNINSPECTABLE;
  }
}

export function safeOwnKeys(value: object): string[] | null {
  try {
    return Object.keys(value);
  } catch {
    return null;
  }
}

export function safeHasOwn(value: object, key: PropertyKey): boolean {
  try {
    return Object.hasOwn(value, key);
  } catch {
    return false;
  }
}

export function safeGet(value: object, key: PropertyKey): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: (value as Record<PropertyKey, unknown>)[key] };
  } catch {
    return { ok: false };
  }
}

export function safeLength(value: readonly unknown[]): number | null {
  const read = safeGet(value, 'length');
  if (!read.ok) return null;
  const length = read.value;
  return Number.isSafeInteger(length) && (length as number) >= 0 ? (length as number) : null;
}

function safeIsArray(value: unknown): value is unknown[] {
  try {
    return Array.isArray(value);
  } catch {
    return false;
  }
}

export function hasOnlyIndexKeys(value: readonly unknown[], length: number): boolean {
  const keys = safeOwnKeys(value);
  if (keys === null || keys.length !== length) return false;
  for (let index = 0; index < length; index += 1) {
    if (keys[index] !== String(index)) return false;
  }
  return true;
}

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || safeIsArray(value)) return false;
  const prototype = safeGetPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

export function isPlainArray(value: unknown): value is unknown[] {
  return safeIsArray(value) && safeGetPrototypeOf(value) === Array.prototype;
}

export function isBoundedInteger(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;
}

export function isText(value: unknown, re: RegExp): value is string {
  return typeof value === 'string' && re.test(value);
}

export function parseRecord(raw: unknown, projectId: string, index: number): ParsedRecord | OrientationCompileError {
  const field = `records[${index}]`;
  if (!isPlainRecord(raw)) return { field, message: 'each record must be a plain object' };

  const keys = safeOwnKeys(raw);
  if (keys === null) return { field, message: 'record keys could not be read' };
  for (const key of keys) {
    if (!RECORD_KEY_SET.has(key)) return { field, message: 'record carries an unknown key' };
  }
  for (const key of ORIENTATION_RECORD_KEYS) {
    if (!safeHasOwn(raw, key)) return { field, message: 'record is missing a required key' };
  }

  const read = (key: OrientationRecordKey): { ok: true; value: unknown } | { ok: false } =>
    safeGet(raw, key);
  const projectIdRead = read('projectId');
  const recordIdRead = read('recordId');
  const versionRead = read('version');
  const digestRead = read('digest');
  const priorityRead = read('priority');
  const authorityClassRead = read('authorityClass');
  const reasonsRead = read('inclusionReasons');
  if (!projectIdRead.ok || !recordIdRead.ok || !versionRead.ok || !digestRead.ok
    || !priorityRead.ok || !authorityClassRead.ok || !reasonsRead.ok) {
    return { field, message: 'record fields could not be read' };
  }
  const recordProjectId: unknown = projectIdRead.value;
  const recordId: unknown = recordIdRead.value;
  const version: unknown = versionRead.value;
  const digest: unknown = digestRead.value;
  const priority: unknown = priorityRead.value;
  const authorityClass: unknown = authorityClassRead.value;
  const inclusionReasons: unknown = reasonsRead.value;

  if (!isText(recordProjectId, PROJECT_ID_RE)) {
    return { field, message: 'record projectId must be a lifecycle TEXT identity' };
  }
  if (recordProjectId !== projectId) {
    return { field, message: 'record belongs to another project' };
  }
  if (!isText(recordId, ID_RE)) return { field, message: 'record id is missing or malformed' };
  if (!isBoundedInteger(version, 1, VERSION_MAX)) {
    return { field, message: 'record version must be a bounded positive integer' };
  }
  if (!isText(digest, DIGEST_RE)) {
    return { field, message: 'record digest must be lowercase full sha256 hex' };
  }
  if (typeof priority !== 'string' || !PRIORITY_SET.has(priority)) {
    return { field, message: 'record priority is outside the ratified ladder' };
  }
  if (typeof authorityClass !== 'string' || !AUTHORITY_CLASS_SET.has(authorityClass)) {
    return { field, message: 'record authority class is outside the closed vocabulary' };
  }
  if (!isPlainArray(inclusionReasons)) {
    return { field, message: 'inclusion reasons must be a plain array' };
  }
  const reasonCount = safeLength(inclusionReasons);
  if (reasonCount === null) return { field, message: 'inclusion reasons could not be read' };
  if (reasonCount === 0) {
    return { field, message: 'a record must declare why it was included' };
  }
  if (reasonCount > ORIENTATION_REASON_MAX) {
    return { field, message: 'inclusion reasons exceed the ratified bound' };
  }
  if (!hasOnlyIndexKeys(inclusionReasons, reasonCount)) {
    return { field, message: 'inclusion reasons must be a dense list of index keys only' };
  }
  const reasons: OrientationInclusionReason[] = [];
  for (let index2 = 0; index2 < reasonCount; index2 += 1) {
    if (!safeHasOwn(inclusionReasons, index2)) {
      return { field, message: 'inclusion reasons must be dense' };
    }
    const reasonRead = safeGet(inclusionReasons, index2);
    if (!reasonRead.ok) return { field, message: 'inclusion reasons could not be read' };
    const reason = reasonRead.value;
    if (typeof reason !== 'string' || !REASON_SET.has(reason)) {
      return { field, message: 'inclusion reason is outside the closed vocabulary' };
    }
    reasons.push(reason as OrientationInclusionReason);
  }

  return {
    recordId,
    version,
    digest,
    priority: priority as OrientationPriority,
    authorityClass: authorityClass as OrientationAuthorityClass,
    reasons,
  };
}

export function isParsed(value: ParsedRecord | OrientationCompileError): value is ParsedRecord {
  return Object.hasOwn(value, 'recordId');
}
