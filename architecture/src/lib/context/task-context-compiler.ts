import { createHash } from 'node:crypto';
import {
  TASK_AUTHORITY_CLASSES,
  TASK_DEFAULT_MAX_BYTES,
  TASK_DEFAULT_MAX_CHARS,
  TASK_INCLUSION_REASONS,
  TASK_MANDATORY_PRIORITIES,
  TASK_MAX_BYTES_CEILING,
  TASK_MAX_CHARS_CEILING,
  TASK_MIN_MAX_BYTES,
  TASK_MIN_MAX_CHARS,
  TASK_OPTIONAL_DROP_ORDER,
  TASK_PRIORITIES,
  TASK_REASON_MAX,
  TASK_RECORD_KEYS,
  TASK_RECORD_MAX,
  TASK_STATES,
  canonicalTaskRecordBytes,
  canonicalTaskRecordChars,
  estimateTaskTokenCeiling,
  type TaskAuthorityClass,
  type TaskInclusionReason,
  type TaskPriority,
  type TaskRecordInput,
  type TaskState,
} from './task-context-limits.js';

/** Pure frozen task-context compiler. No resolver, caller, cache, or I/O. */
export const TASK_CONTEXT_COMPILER_CONTRACT = 'context_task/v1' as const;
export const TASK_CONTEXT_PURPOSE = 'task' as const;
export const TASK_CONTEXT_COMPILER_VERSION = '1' as const;
export const TASK_CONTEXT_RENDERER_VERSION = '1' as const;
export const TASK_CONTEXT_FAILURE_CODES = ['context_overflow', 'context_incomplete'] as const;
export type TaskContextFailureCode = (typeof TASK_CONTEXT_FAILURE_CODES)[number];

export const TASK_CONTEXT_INPUT_KEYS = [
  'projectId',
  'taskId',
  'capsuleId',
  'capsuleGeneration',
  'dependencyDigest',
  'sourceStateDigest',
  'records',
  'limits',
] as const;

export const TASK_CONTEXT_LIMIT_KEYS = ['maxBytes', 'maxChars'] as const;

export type TaskContextLimits = { maxBytes: number; maxChars: number };
export type TaskContextCompileInput = {
  projectId: string;
  taskId: string;
  capsuleId: string;
  capsuleGeneration: number;
  dependencyDigest: string;
  sourceStateDigest: string;
  records: readonly TaskRecordInput[];
  limits?: TaskContextLimits;
};

export type CompiledTaskContext = {
  contractVersion: typeof TASK_CONTEXT_COMPILER_CONTRACT;
  purpose: typeof TASK_CONTEXT_PURPOSE;
  projectId: string;
  taskId: string;
  capsuleId: string;
  capsuleGeneration: number;
  dependencyDigest: string;
  sourceStateDigest: string;
  compilerVersion: typeof TASK_CONTEXT_COMPILER_VERSION;
  rendererVersion: typeof TASK_CONTEXT_RENDERER_VERSION;
  limits: TaskContextLimits;
  records: readonly TaskRecordInput[];
  capsuleDigest: string;
  bytes: number;
  chars: number;
  tokenCeiling: number;
  consideredCount: number;
  uniqueCount: number;
  selectedCount: number;
  droppedOptionalCount: number;
  droppedOptionalPriorities: readonly TaskPriority[];
  droppedStaleCount: number;
  droppedUnavailableCount: number;
  droppedConflictedCount: number;
};

export type TaskContextCompileError = { field?: string; message: string };
export type TaskContextCompileResult =
  | { ok: true; value: CompiledTaskContext }
  | { ok: false; code: TaskContextFailureCode; errors: readonly TaskContextCompileError[] };

const ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;
const DIGEST_RE = /^[a-f0-9]{64}$/;
const SOURCE_DIGEST_RE = /^sha256:[a-f0-9]{64}$/;
const VERSION_MAX = 100_000;
const POSTGRES_INTEGER_MAX = 2_147_483_647;

const INPUT_KEYS = new Set<string>(TASK_CONTEXT_INPUT_KEYS);
const LIMIT_KEYS = new Set<string>(TASK_CONTEXT_LIMIT_KEYS);
const RECORD_KEYS = new Set<string>(TASK_RECORD_KEYS);
const PRIORITIES = new Set<string>(TASK_PRIORITIES);
const MANDATORY = new Set<TaskPriority>(TASK_MANDATORY_PRIORITIES);
const AUTHORITIES = new Set<string>(TASK_AUTHORITY_CLASSES);
const REASONS = new Set<string>(TASK_INCLUSION_REASONS);
const STATES = new Set<string>(TASK_STATES);

const UNINSPECTABLE: unique symbol = Symbol('uninspectable');

function safeGetPrototypeOf(value: object): unknown {
  try { return Object.getPrototypeOf(value); } catch { return UNINSPECTABLE; }
}
function safeOwnKeys(value: object): PropertyKey[] | null {
  try { return Reflect.ownKeys(value); } catch { return null; }
}
function safeHasOwn(value: object, key: PropertyKey): boolean {
  try { return Object.hasOwn(value, key); } catch { return false; }
}
function safeGet(value: object, key: PropertyKey): { ok: true; value: unknown } | { ok: false } {
  try { return { ok: true, value: (value as Record<PropertyKey, unknown>)[key] }; }
  catch { return { ok: false }; }
}
function safeIsArray(value: unknown): value is unknown[] {
  try { return Array.isArray(value); } catch { return false; }
}
function safeLength(value: readonly unknown[]): number | null {
  const result = safeGet(value, 'length');
  if (!result.ok || !Number.isSafeInteger(result.value) || Number(result.value) < 0) return null;
  return Number(result.value);
}
function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || safeIsArray(value)) return false;
  const prototype = safeGetPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}
function isPlainArray(value: unknown): value is unknown[] {
  return safeIsArray(value) && safeGetPrototypeOf(value) === Array.prototype;
}
function hasOnlyIndexKeys(value: readonly unknown[], length: number): boolean {
  const keys = safeOwnKeys(value);
  if (keys === null || keys.length !== length + 1) return false;
  for (let index = 0; index < length; index += 1) {
    if (keys[index] !== String(index)) return false;
  }
  return keys[length] === 'length';
}
function keysExactly(value: object, allowed: ReadonlySet<string>, count: number): boolean {
  const keys = safeOwnKeys(value);
  if (keys === null || keys.length !== count) return false;
  return keys.every((key) => typeof key === 'string' && allowed.has(key));
}
function isText(value: unknown, pattern: RegExp): value is string {
  return typeof value === 'string' && pattern.test(value);
}
function isBoundedInteger(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;
}

function incomplete(message: string, field?: string): TaskContextCompileResult {
  return {
    ok: false,
    code: 'context_incomplete',
    errors: [field === undefined ? { message } : { field, message }],
  };
}
function overflow(): TaskContextCompileResult {
  return {
    ok: false,
    code: 'context_overflow',
    errors: [{ field: 'records', message: 'mandatory task context exceeds the configured bounds' }],
  };
}

function canonicalReasons(reasons: readonly TaskInclusionReason[]): TaskInclusionReason[] {
  const present = new Set(reasons);
  return TASK_INCLUSION_REASONS.filter((reason) => present.has(reason));
}
function priorityRank(priority: TaskPriority): number {
  return TASK_PRIORITIES.indexOf(priority);
}
function authorityRank(authority: TaskAuthorityClass): number {
  return TASK_AUTHORITY_CLASSES.indexOf(authority);
}
function compareRecords(left: TaskRecordInput, right: TaskRecordInput): number {
  const byPriority = priorityRank(left.priority) - priorityRank(right.priority);
  if (byPriority !== 0) return byPriority;
  const byAuthority = authorityRank(left.authorityClass) - authorityRank(right.authorityClass);
  if (byAuthority !== 0) return byAuthority;
  if (left.recordId !== right.recordId) return left.recordId < right.recordId ? -1 : 1;
  if (left.version !== right.version) return left.version - right.version;
  return left.digest < right.digest ? -1 : left.digest > right.digest ? 1 : 0;
}

function parseReasons(value: unknown): TaskInclusionReason[] | null {
  if (!isPlainArray(value)) return null;
  const count = safeLength(value);
  if (count === null || count < 1 || count > TASK_REASON_MAX || !hasOnlyIndexKeys(value, count)) return null;
  const parsed: TaskInclusionReason[] = [];
  for (let index = 0; index < count; index += 1) {
    if (!safeHasOwn(value, index)) return null;
    const read = safeGet(value, index);
    if (!read.ok || typeof read.value !== 'string' || !REASONS.has(read.value)) return null;
    parsed.push(read.value as TaskInclusionReason);
  }
  return canonicalReasons(parsed);
}

function parseRecord(raw: unknown, projectId: string): TaskRecordInput | null {
  if (!isPlainRecord(raw)) return null;
  const keys = safeOwnKeys(raw);
  if (keys === null || keys.some((key) => typeof key !== 'string' || !RECORD_KEYS.has(key))) return null;
  const requiredKeys = TASK_RECORD_KEYS.filter((key) => key !== 'maySupportPass');
  if (keys.length !== requiredKeys.length && keys.length !== TASK_RECORD_KEYS.length) return null;
  for (const key of requiredKeys) {
    if (!safeHasOwn(raw, key)) return null;
  }
  const project = safeGet(raw, 'projectId');
  const id = safeGet(raw, 'recordId');
  const version = safeGet(raw, 'version');
  const digest = safeGet(raw, 'digest');
  const priority = safeGet(raw, 'priority');
  const authority = safeGet(raw, 'authorityClass');
  const reasons = safeGet(raw, 'inclusionReasons');
  const state = safeGet(raw, 'state');
  const maySupportPass = safeHasOwn(raw, 'maySupportPass')
    ? safeGet(raw, 'maySupportPass')
    : { ok: true as const, value: undefined };
  if (!project.ok || !id.ok || !version.ok || !digest.ok || !priority.ok
    || !authority.ok || !reasons.ok || !state.ok || !maySupportPass.ok) return null;
  if (!isText(project.value, ID_RE) || project.value !== projectId) return null;
  if (!isText(id.value, ID_RE)) return null;
  if (!isBoundedInteger(version.value, 1, VERSION_MAX)) return null;
  if (!isText(digest.value, DIGEST_RE)) return null;
  if (typeof priority.value !== 'string' || !PRIORITIES.has(priority.value)) return null;
  if (typeof authority.value !== 'string' || !AUTHORITIES.has(authority.value)) return null;
  if (typeof state.value !== 'string' || !STATES.has(state.value)) return null;
  const parsedReasons = parseReasons(reasons.value);
  if (!parsedReasons) return null;

  const taskPriority = priority.value as TaskPriority;
  const taskAuthority = authority.value as TaskAuthorityClass;
  const taskState = state.value as TaskState;
  const passValue = maySupportPass.value;
  if (passValue !== undefined && typeof passValue !== 'boolean') return null;
  if (taskAuthority === 'graphify_hint') {
    if (taskPriority !== 'P5' || passValue !== false) return null;
  } else if (passValue !== undefined) {
    return null;
  }

  return {
    projectId,
    recordId: id.value,
    version: version.value,
    digest: digest.value,
    priority: taskPriority,
    authorityClass: taskAuthority,
    inclusionReasons: parsedReasons,
    state: taskState,
    ...(passValue === undefined ? {} : { maySupportPass: passValue }),
  };
}

function mergeRecords(records: readonly TaskRecordInput[]): TaskRecordInput[] | null {
  const merged = new Map<string, TaskRecordInput>();
  for (const record of records) {
    const key = `${record.recordId}\0${record.version}\0${record.digest}`;
    const existing = merged.get(key);
    if (!existing) {
      merged.set(key, record);
      continue;
    }
    if (existing.authorityClass !== record.authorityClass
      || existing.state !== record.state
      || existing.maySupportPass !== record.maySupportPass) return null;
    merged.set(key, {
      ...existing,
      priority: priorityRank(record.priority) < priorityRank(existing.priority)
        ? record.priority
        : existing.priority,
      inclusionReasons: canonicalReasons([...existing.inclusionReasons, ...record.inclusionReasons]),
    });
  }
  return [...merged.values()].sort(compareRecords);
}

function digestFor(input: {
  projectId: string;
  taskId: string;
  capsuleId: string;
  capsuleGeneration: number;
  dependencyDigest: string;
  sourceStateDigest: string;
  limits: TaskContextLimits;
  records: readonly TaskRecordInput[];
}): string {
  const canonical = JSON.stringify([
    TASK_CONTEXT_COMPILER_CONTRACT,
    TASK_CONTEXT_PURPOSE,
    input.projectId,
    input.taskId,
    input.capsuleId,
    input.capsuleGeneration,
    input.dependencyDigest,
    input.sourceStateDigest,
    TASK_CONTEXT_COMPILER_VERSION,
    TASK_CONTEXT_RENDERER_VERSION,
    [input.limits.maxBytes, input.limits.maxChars],
    input.records.map((record) => TASK_RECORD_KEYS.map((key) =>
      key === 'inclusionReasons' ? [...record.inclusionReasons] : record[key])),
  ]);
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

/** Validate cached output against the current candidates without trusting cached
 * accounting or repeating candidate selection. Reuses the frozen record laws. */
export function validateTaskContextOutput(payload: string, input: TaskContextCompileInput): boolean {
  try {
    if (Buffer.byteLength(payload, 'utf8') > 262_144) return false;
    const value = JSON.parse(payload) as CompiledTaskContext;
    const keys = ['contractVersion','purpose','projectId','taskId','capsuleId','capsuleGeneration',
      'dependencyDigest','sourceStateDigest','compilerVersion','rendererVersion','limits','records',
      'capsuleDigest','bytes','chars','tokenCeiling','consideredCount','uniqueCount','selectedCount',
      'droppedOptionalCount','droppedOptionalPriorities','droppedStaleCount','droppedUnavailableCount','droppedConflictedCount'];
    if (!isPlainRecord(value) || !keysExactly(value, new Set(keys), keys.length)
      || value.contractVersion !== TASK_CONTEXT_COMPILER_CONTRACT || value.purpose !== TASK_CONTEXT_PURPOSE
      || value.compilerVersion !== TASK_CONTEXT_COMPILER_VERSION || value.rendererVersion !== TASK_CONTEXT_RENDERER_VERSION
      || value.projectId !== input.projectId || value.taskId !== input.taskId || value.capsuleId !== input.capsuleId
      || value.capsuleGeneration !== input.capsuleGeneration || value.dependencyDigest !== input.dependencyDigest
      || value.sourceStateDigest !== input.sourceStateDigest) return false;
    const limits = input.limits ?? { maxBytes: TASK_DEFAULT_MAX_BYTES, maxChars: TASK_DEFAULT_MAX_CHARS };
    if (!isPlainRecord(value.limits) || !keysExactly(value.limits, LIMIT_KEYS, 2)
      || value.limits.maxBytes !== limits.maxBytes || value.limits.maxChars !== limits.maxChars
      || !isBoundedInteger(limits.maxBytes, TASK_MIN_MAX_BYTES, TASK_MAX_BYTES_CEILING)
      || !isBoundedInteger(limits.maxChars, TASK_MIN_MAX_CHARS, TASK_MAX_CHARS_CEILING)
      || !Array.isArray(value.records) || value.records.length > TASK_RECORD_MAX
      || !Array.isArray(input.records) || input.records.length > TASK_RECORD_MAX) return false;
    const candidates = input.records.map((record) => parseRecord(record, input.projectId));
    if (candidates.some((record) => record === null)) return false;
    const unique = mergeRecords(candidates as TaskRecordInput[]);
    if (!unique) return false;
    const selected = value.records.map((record) => parseRecord(record, input.projectId));
    if (selected.some((record) => record === null)) return false;
    const tuples = (records: readonly TaskRecordInput[]) => JSON.stringify(records.map((record) =>
      TASK_RECORD_KEYS.map((key) => record[key])));
    const selectedRecords = selected as TaskRecordInput[];
    if (tuples(value.records) !== tuples(selectedRecords)) return false;
    const priorities = value.droppedOptionalPriorities;
    if (!Array.isArray(priorities) || priorities.length > TASK_OPTIONAL_DROP_ORDER.length
      || JSON.stringify(priorities) !== JSON.stringify(TASK_OPTIONAL_DROP_ORDER.filter((p) => priorities.includes(p)))) return false;
    const expectedSelected = unique.filter((record) => !priorities.includes(record.priority));
    const dropped = unique.filter((record) => priorities.includes(record.priority));
    if (tuples(selectedRecords) !== tuples(expectedSelected)
      || value.consideredCount !== input.records.length || value.uniqueCount !== unique.length
      || value.selectedCount !== selectedRecords.length || value.droppedOptionalCount !== dropped.length
      || value.droppedStaleCount !== dropped.filter((r) => r.state === 'stale').length
      || value.droppedUnavailableCount !== dropped.filter((r) => r.state === 'unavailable').length
      || value.droppedConflictedCount !== dropped.filter((r) => r.state === 'conflicted').length) return false;
    // The cached selection must follow the exact priority-drop prefix. Verify
    // that each preceding tier was necessary, not merely within budget.
    let retained = unique;
    const actualDrops: TaskPriority[] = [];
    for (const priority of TASK_OPTIONAL_DROP_ORDER) {
      if (canonicalTaskRecordBytes(retained) <= limits.maxBytes && canonicalTaskRecordChars(retained) <= limits.maxChars) break;
      if (retained.some((r) => r.priority === priority)) actualDrops.push(priority);
      retained = retained.filter((r) => r.priority !== priority);
    }
    if (JSON.stringify(actualDrops) !== JSON.stringify(priorities)) return false;
    // Revalidate only the selected P0 floor/canonical bytes, not the original
    // candidate selection. This is verification work, never a cache compile.
    const checked = compileTaskContext({ ...input, records: selectedRecords });
    return checked.ok && checked.value.capsuleDigest === value.capsuleDigest
      && checked.value.bytes === value.bytes && checked.value.chars === value.chars
      && checked.value.tokenCeiling === value.tokenCeiling;
  } catch { return false; }
}

export function compileTaskContext(input: unknown): TaskContextCompileResult {
  if (!isPlainRecord(input)) return incomplete('task context request must be a plain object');
  const inputKeys = safeOwnKeys(input);
  if (inputKeys === null) return incomplete('task context request keys could not be read');
  for (const key of inputKeys) {
    if (typeof key !== 'string' || !INPUT_KEYS.has(key)) {
      return incomplete('task context request carries an unknown key', 'request');
    }
  }
  const required = TASK_CONTEXT_INPUT_KEYS.filter((key) => key !== 'limits');
  for (const key of required) {
    if (!safeHasOwn(input, key)) return incomplete('task context request is missing a required key', key);
  }

  const project = safeGet(input, 'projectId');
  const task = safeGet(input, 'taskId');
  const capsule = safeGet(input, 'capsuleId');
  const generation = safeGet(input, 'capsuleGeneration');
  const dependency = safeGet(input, 'dependencyDigest');
  const source = safeGet(input, 'sourceStateDigest');
  const recordsRead = safeGet(input, 'records');
  const hasLimits = safeHasOwn(input, 'limits');
  const limitsRead = hasLimits ? safeGet(input, 'limits') : { ok: true as const, value: undefined };
  if (!project.ok || !task.ok || !capsule.ok || !generation.ok || !dependency.ok
    || !source.ok || !recordsRead.ok || !limitsRead.ok) {
    return incomplete('task context request fields could not be read');
  }
  if (!isText(project.value, ID_RE)) return incomplete('project identity is invalid', 'projectId');
  if (!isText(task.value, ID_RE)) return incomplete('task identity is invalid', 'taskId');
  if (!isText(capsule.value, ID_RE)) return incomplete('capsule identity is invalid', 'capsuleId');
  if (!isBoundedInteger(generation.value, 1, POSTGRES_INTEGER_MAX)) {
    return incomplete('capsule generation is outside the durable range', 'capsuleGeneration');
  }
  if (!isText(dependency.value, DIGEST_RE)) return incomplete('dependency digest is invalid', 'dependencyDigest');
  if (!isText(source.value, SOURCE_DIGEST_RE)) return incomplete('source-state digest is invalid', 'sourceStateDigest');

  let limits: TaskContextLimits = {
    maxBytes: TASK_DEFAULT_MAX_BYTES,
    maxChars: TASK_DEFAULT_MAX_CHARS,
  };
  if (limitsRead.value !== undefined) {
    const candidate = limitsRead.value;
    if (!isPlainRecord(candidate) || !keysExactly(candidate, LIMIT_KEYS, TASK_CONTEXT_LIMIT_KEYS.length)) {
      return incomplete('limits must carry exactly maxBytes and maxChars', 'limits');
    }
    const bytes = safeGet(candidate, 'maxBytes');
    const chars = safeGet(candidate, 'maxChars');
    if (!bytes.ok || !chars.ok
      || !isBoundedInteger(bytes.value, TASK_MIN_MAX_BYTES, TASK_MAX_BYTES_CEILING)
      || !isBoundedInteger(chars.value, TASK_MIN_MAX_CHARS, TASK_MAX_CHARS_CEILING)) {
      return incomplete('limits are outside the frozen profile', 'limits');
    }
    limits = { maxBytes: bytes.value, maxChars: chars.value };
  }

  const rawRecords = recordsRead.value;
  if (!isPlainArray(rawRecords)) return incomplete('records must be a plain array', 'records');
  const consideredCount = safeLength(rawRecords);
  if (consideredCount === null || consideredCount > TASK_RECORD_MAX
    || !hasOnlyIndexKeys(rawRecords, consideredCount)) {
    return incomplete('records exceed or violate the frozen input bound', 'records');
  }
  const parsed: TaskRecordInput[] = [];
  for (let index = 0; index < consideredCount; index += 1) {
    if (!safeHasOwn(rawRecords, index)) return incomplete('records must be dense', 'records');
    const read = safeGet(rawRecords, index);
    if (!read.ok) return incomplete('records could not be read', 'records');
    const record = parseRecord(read.value, project.value);
    if (!record) return incomplete('a record violates the task metadata contract', 'records');
    parsed.push(record);
  }

  const unique = mergeRecords(parsed);
  if (!unique) return incomplete('one record identity carries conflicting metadata', 'records');
  const requiredFloor = [
    'active_task',
    'acceptance_criterion',
    'scope_bound',
    'stop_condition',
  ] as const;
  const floorReasons = new Set<TaskInclusionReason>(requiredFloor);
  const floorWitnesses = new Set<string>();
  for (const reason of requiredFloor) {
    const candidates = unique.filter((record) => record.priority === 'P0'
      && record.authorityClass === 'lifecycle_state'
      && record.inclusionReasons.includes(reason));
    if (candidates.length !== 1) {
      return incomplete('task context is missing a unique lifecycle P0 witness', reason);
    }
    const witness = candidates[0];
    // One source identity cannot impersonate all four independent contract roles.
    if (witness.inclusionReasons.filter((item) => floorReasons.has(item)).length !== 1
      || floorWitnesses.has(witness.recordId)) {
      return incomplete('task context P0 witnesses must be role-distinct', reason);
    }
    if (reason === 'active_task' && witness.recordId !== task.value) {
      return incomplete('active task witness does not match taskId', 'taskId');
    }
    floorWitnesses.add(witness.recordId);
  }
  if (unique.some((record) => MANDATORY.has(record.priority) && record.state !== 'current')) {
    return incomplete('mandatory task context is not current', 'records');
  }

  let selected = unique;
  const dropped: TaskRecordInput[] = [];
  const fits = (value: readonly TaskRecordInput[]): boolean =>
    canonicalTaskRecordBytes(value) <= limits.maxBytes
    && canonicalTaskRecordChars(value) <= limits.maxChars;
  for (const priority of TASK_OPTIONAL_DROP_ORDER) {
    if (fits(selected)) break;
    const kept: TaskRecordInput[] = [];
    for (const record of selected) {
      if (record.priority === priority) dropped.push(record);
      else kept.push(record);
    }
    selected = kept;
  }
  if (!fits(selected)) return overflow();

  const bytes = canonicalTaskRecordBytes(selected);
  const chars = canonicalTaskRecordChars(selected);
  const droppedOptionalPriorities = TASK_OPTIONAL_DROP_ORDER
    .filter((priority) => dropped.some((record) => record.priority === priority));
  const droppedStaleCount = dropped.filter((record) => record.state === 'stale').length;
  const droppedUnavailableCount = dropped.filter((record) => record.state === 'unavailable').length;
  const droppedConflictedCount = dropped.filter((record) => record.state === 'conflicted').length;
  const identity = {
    projectId: project.value,
    taskId: task.value,
    capsuleId: capsule.value,
    capsuleGeneration: generation.value,
    dependencyDigest: dependency.value,
    sourceStateDigest: source.value,
    limits,
    records: selected,
  };

  return {
    ok: true,
    value: {
      contractVersion: TASK_CONTEXT_COMPILER_CONTRACT,
      purpose: TASK_CONTEXT_PURPOSE,
      projectId: identity.projectId,
      taskId: identity.taskId,
      capsuleId: identity.capsuleId,
      capsuleGeneration: identity.capsuleGeneration,
      dependencyDigest: identity.dependencyDigest,
      sourceStateDigest: identity.sourceStateDigest,
      compilerVersion: TASK_CONTEXT_COMPILER_VERSION,
      rendererVersion: TASK_CONTEXT_RENDERER_VERSION,
      limits,
      records: selected,
      capsuleDigest: digestFor(identity),
      bytes,
      chars,
      tokenCeiling: estimateTaskTokenCeiling(bytes),
      consideredCount,
      uniqueCount: unique.length,
      selectedCount: selected.length,
      droppedOptionalCount: dropped.length,
      droppedOptionalPriorities,
      droppedStaleCount,
      droppedUnavailableCount,
      droppedConflictedCount,
    },
  };
}
