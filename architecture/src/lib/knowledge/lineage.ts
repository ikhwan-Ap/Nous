/**
 * K3 — bounded, pure lineage intent planning.
 *
 * This module derives a deterministic, non-authoritative plan only. It owns no
 * persistence, route, dispatch, publication, or ratification path. A plan is a
 * detached proposal for a later lifecycle authority to review; `ratified` is
 * therefore always false.
 */

import { createHash } from 'node:crypto';
import type { KnowledgeError, KnowledgeResult } from './contracts.js';

export const K3_LINEAGE_INTENT_CONTRACT_VERSION = 'k3_lineage_intent/v1' as const;
export const LINEAGE_INTENT_KINDS = [
  'correction',
  'supersession',
  'merge',
  'split',
  'revocation',
] as const;
export type LineageIntentKind = (typeof LINEAGE_INTENT_KINDS)[number];

/** Closed, non-free-text rationale vocabulary. */
export const LINEAGE_REASON_CODES = [
  'authority_revoked',
  'evidence_corrected',
  'premise_invalidated',
  'records_consolidated',
  'scope_decomposed',
  'source_superseded',
] as const;
export type LineageReasonCode = (typeof LINEAGE_REASON_CODES)[number];

export const LINEAGE_MAX_OPERATIONS = 64;
export const LINEAGE_MAX_FANOUT = 16;
export const LINEAGE_MAX_PLAN_BYTES = 64 * 1024;

export type LineageAuthority = Readonly<{ ratified: false }>;

type SourceBound = Readonly<{
  sourcePointer: string;
  sourceDigest: string;
}>;

export type CorrectionLineageIntent = SourceBound & Readonly<{
  kind: 'correction';
  predecessorId: string;
  successorId: string;
}>;

export type SupersessionLineageIntent = SourceBound & Readonly<{
  kind: 'supersession';
  predecessorId: string;
  successorId: string;
}>;

export type MergeLineageIntent = SourceBound & Readonly<{
  kind: 'merge';
  predecessorIds: readonly string[];
  successorId: string;
}>;

export type SplitLineageIntent = SourceBound & Readonly<{
  kind: 'split';
  predecessorId: string;
  successorIds: readonly string[];
}>;

export type RevocationLineageIntent = SourceBound & Readonly<{
  kind: 'revocation';
  recordId: string;
}>;

export type LineageIntent =
  | CorrectionLineageIntent
  | SupersessionLineageIntent
  | MergeLineageIntent
  | SplitLineageIntent
  | RevocationLineageIntent;

export type LineagePlan = Readonly<{
  contractVersion: typeof K3_LINEAGE_INTENT_CONTRACT_VERSION;
  planId: string;
  planDigest: string;
  projectId: string;
  reasonCode: LineageReasonCode;
  /** A convenience marker; authority is also exposed explicitly below. */
  ratified: false;
  authority: LineageAuthority;
  operations: readonly LineageIntent[];
  /** Every referenced record identity, including historical predecessors. */
  history: readonly string[];
}>;

const ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const GIT_REPOSITORY_ID_RE = /^[a-z0-9](?:[a-z0-9._-]{0,158}[a-z0-9])?$/;
const GIT_COMMIT_RE = /^[0-9a-f]{7,64}$/;

const PLAN_KEYS = ['projectId', 'reasonCode', 'operations'] as const;
const OPERATION_KEYS: Record<LineageIntentKind, readonly string[]> = {
  correction: ['kind', 'predecessorId', 'successorId', 'sourcePointer', 'sourceDigest'],
  supersession: ['kind', 'predecessorId', 'successorId', 'sourcePointer', 'sourceDigest'],
  merge: ['kind', 'predecessorIds', 'successorId', 'sourcePointer', 'sourceDigest'],
  split: ['kind', 'predecessorId', 'successorIds', 'sourcePointer', 'sourceDigest'],
  revocation: ['kind', 'recordId', 'sourcePointer', 'sourceDigest'],
};

function failure(code: string, field: string | undefined, message: string): KnowledgeResult<never> {
  const item: KnowledgeError = field ? { code, field, message } : { code, message };
  return { ok: false, errors: [item] };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function hasExactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const actual = Object.keys(value);
  return actual.length === expected.length
    && expected.every((key) => Object.hasOwn(value, key));
}

/**
 * Snapshot a closed record exactly once per caller field. The returned record is
 * new and is the only value validation and construction may subsequently read.
 * This makes getter mutations inert after validation.
 */
function snapshotRecord(
  value: unknown,
  expected: readonly string[],
  field: string,
): { ok: true; value: Record<string, unknown> } | { ok: false; result: KnowledgeResult<never> } {
  if (!isPlainRecord(value)) {
    return { ok: false, result: failure('K3_RECORD_INVALID', field, 'value must be a plain record') };
  }
  if (!hasExactKeys(value, expected)) {
    return { ok: false, result: failure('K3_FIELD_SET_INVALID', field, 'record keys must match the closed contract exactly') };
  }

  const detached: Record<string, unknown> = Object.create(null);
  for (const key of expected) {
    try {
      // Deliberately one and only one caller property read.
      detached[key] = value[key];
    } catch {
      return { ok: false, result: failure('K3_FIELD_UNREADABLE', `${field}.${key}`, 'caller field could not be snapshotted') };
    }
  }
  return { ok: true, value: detached };
}

/**
 * Arrays are accepted only as true Array.prototype arrays without an own or
 * custom iterator. Their length is read from the own descriptor and bounded
 * before any index is snapshotted, so iteration cannot bypass a cap or hang.
 */
function snapshotArray(
  value: unknown,
  field: string,
  max: number,
): { ok: true; value: unknown[] } | { ok: false; result: KnowledgeResult<never> } {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) {
    return { ok: false, result: failure('K3_ARRAY_UNSAFE', field, 'array must have Array.prototype exactly') };
  }
  if (Object.hasOwn(value, Symbol.iterator)) {
    return { ok: false, result: failure('K3_ARRAY_UNSAFE', field, 'array must not define an own iterator') };
  }

  const lengthDescriptor = Object.getOwnPropertyDescriptor(value, 'length');
  const length = lengthDescriptor?.value;
  if (!Number.isSafeInteger(length) || length < 0) {
    return { ok: false, result: failure('K3_ARRAY_UNSAFE', field, 'array length must be a safe integer') };
  }
  if (length > max) {
    return { ok: false, result: failure(
      field === 'operations' ? 'K3_OPERATION_COUNT_EXCEEDED' : 'K3_FANOUT_EXCEEDED',
      field,
      'array exceeds its frozen bound',
    ) };
  }

  const names = Object.getOwnPropertyNames(value);
  const symbols = Object.getOwnPropertySymbols(value);
  if (symbols.length !== 0 || names.length !== length + 1 || !names.includes('length')) {
    return { ok: false, result: failure('K3_ARRAY_UNSAFE', field, 'array must contain only dense indexed values') };
  }

  const snapshot: unknown[] = [];
  for (let index = 0; index < length; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (!descriptor || !('value' in descriptor)) {
      return { ok: false, result: failure('K3_ARRAY_UNSAFE', `${field}[${index}]`, 'array entries must be own data values') };
    }
    // Descriptor values avoid invoking index getters and are detached from the array.
    snapshot.push(descriptor.value);
  }
  return { ok: true, value: snapshot };
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && ID_RE.test(value);
}

function validDigest(value: unknown): value is string {
  return typeof value === 'string' && SHA256_RE.test(value);
}

/**
 * Closed identity grammar. A pointer identifies a nous checkpoint, an artifact
 * version, or a git repository commit; it can never contain a filesystem path.
 */
export function isCanonicalLineagePointer(value: unknown): value is string {
  if (typeof value !== 'string') return false;

  const nous = /^nous:\/\/([A-Za-z0-9_.:-]{1,160})\/([A-Za-z0-9_.:-]{1,160})$/.exec(value);
  if (nous) return true;
  const artifact = /^artifact:\/\/([A-Za-z0-9_.:-]{1,160})\/([A-Za-z0-9_.:-]{1,160})$/.exec(value);
  if (artifact) return true;
  const git = /^git:\/\/([^/]+)\/commit\/([0-9a-f]{7,64})$/.exec(value);
  return git !== null && GIT_REPOSITORY_ID_RE.test(git[1]!) && GIT_COMMIT_RE.test(git[2]!);
}

function snapshotIds(value: unknown, field: string, min: number): { ok: true; value: string[] } | { ok: false; result: KnowledgeResult<never> } {
  const snapshot = snapshotArray(value, field, LINEAGE_MAX_FANOUT);
  if (!snapshot.ok) return snapshot;
  if (snapshot.value.length < min) {
    return { ok: false, result: failure('K3_ARITY_INVALID', field, 'operation does not meet its required arity') };
  }

  const seen = new Set<string>();
  const ids: string[] = [];
  for (let index = 0; index < snapshot.value.length; index += 1) {
    const candidate = snapshot.value[index];
    if (!validId(candidate)) {
      return { ok: false, result: failure('K3_RECORD_ID_INVALID', `${field}[${index}]`, 'record identity is invalid') };
    }
    if (seen.has(candidate)) {
      return { ok: false, result: failure('K3_DUPLICATE_RECORD_ID', `${field}[${index}]`, 'record identity occurs more than once') };
    }
    seen.add(candidate);
    ids.push(candidate);
  }
  // Frozen order makes the plan identity independent of caller list order.
  ids.sort();
  return { ok: true, value: ids };
}

function validateSource(record: Record<string, unknown>, field: string): KnowledgeResult<SourceBound> {
  const sourcePointer = record.sourcePointer;
  const sourceDigest = record.sourceDigest;
  if (!isCanonicalLineagePointer(sourcePointer)) {
    return failure('K3_POINTER_INVALID', `${field}.sourcePointer`, 'source pointer must be a canonical bounded identity pointer');
  }
  if (!validDigest(sourceDigest)) {
    return failure('K3_SOURCE_DIGEST_INVALID', `${field}.sourceDigest`, 'source digest must be lowercase SHA-256');
  }
  return { ok: true, value: { sourcePointer, sourceDigest } };
}

function validateOperation(value: unknown, index: number): KnowledgeResult<LineageIntent> {
  const field = `operations[${index}]`;
  if (!isPlainRecord(value) || !Object.hasOwn(value, 'kind')) {
    return failure('K3_OPERATION_INVALID', field, 'operation must be a plain record with a kind');
  }

  const kindDescriptor = Object.getOwnPropertyDescriptor(value, 'kind');
  if (!kindDescriptor || !('value' in kindDescriptor)) {
    return failure('K3_FIELD_UNREADABLE', `${field}.kind`, 'operation kind must be an own data value');
  }
  // Descriptor access snapshots the vocabulary exactly once without executing a
  // getter that could alter the operation shape between validation and output.
  const rawKind = kindDescriptor.value;
  if (!(LINEAGE_INTENT_KINDS as readonly string[]).includes(rawKind as string)) {
    return failure('K3_OPERATION_KIND_INVALID', `${field}.kind`, 'operation kind is outside the closed vocabulary');
  }
  const kind = rawKind as LineageIntentKind;
  if (!hasExactKeys(value, OPERATION_KEYS[kind])) {
    return failure('K3_FIELD_SET_INVALID', field, 'record keys must match the closed contract exactly');
  }

  // `kind` has already been read once. Snapshot every remaining allowed field
  // exactly once, then validate only this new detached record.
  const detached: Record<string, unknown> = Object.create(null);
  detached.kind = kind;
  for (const key of OPERATION_KEYS[kind]) {
    if (key === 'kind') continue;
    try {
      detached[key] = value[key];
    } catch {
      return failure('K3_FIELD_UNREADABLE', `${field}.${key}`, 'caller field could not be snapshotted');
    }
  }
  const snapshot = { value: detached };

  // `snapshot.value` contains no caller-owned field access after this point.
  snapshot.value.kind = kind;

  const source = validateSource(snapshot.value, field);
  if (!source.ok) return source;

  const onePredecessor = (): KnowledgeResult<string> => {
    const predecessorId = snapshot.value.predecessorId;
    if (!validId(predecessorId)) {
      return failure('K3_RECORD_ID_INVALID', `${field}.predecessorId`, 'predecessor identity is invalid');
    }
    return { ok: true, value: predecessorId };
  };
  const oneSuccessor = (): KnowledgeResult<string> => {
    const successorId = snapshot.value.successorId;
    if (!validId(successorId)) {
      return failure('K3_RECORD_ID_INVALID', `${field}.successorId`, 'successor identity is invalid');
    }
    return { ok: true, value: successorId };
  };

  if (kind === 'correction' || kind === 'supersession') {
    const predecessor = onePredecessor();
    if (!predecessor.ok) return predecessor;
    const successor = oneSuccessor();
    if (!successor.ok) return successor;
    if (predecessor.value === successor.value) {
      return failure('K3_SELF_REFERENCE', field, 'predecessor and successor must differ');
    }
    return {
      ok: true,
      value: {
        kind,
        predecessorId: predecessor.value,
        successorId: successor.value,
        sourcePointer: source.value.sourcePointer,
        sourceDigest: source.value.sourceDigest,
      },
    };
  }

  if (kind === 'merge') {
    const predecessors = snapshotIds(snapshot.value.predecessorIds, `${field}.predecessorIds`, 2);
    if (!predecessors.ok) return predecessors.result;
    const successor = oneSuccessor();
    if (!successor.ok) return successor;
    if (predecessors.value.includes(successor.value)) {
      return failure('K3_SELF_REFERENCE', field, 'a merged predecessor cannot be its successor');
    }
    return {
      ok: true,
      value: {
        kind,
        predecessorIds: predecessors.value,
        successorId: successor.value,
        sourcePointer: source.value.sourcePointer,
        sourceDigest: source.value.sourceDigest,
      },
    };
  }

  if (kind === 'split') {
    const predecessor = onePredecessor();
    if (!predecessor.ok) return predecessor;
    const successors = snapshotIds(snapshot.value.successorIds, `${field}.successorIds`, 2);
    if (!successors.ok) return successors.result;
    if (successors.value.includes(predecessor.value)) {
      return failure('K3_SELF_REFERENCE', field, 'a split predecessor cannot be one of its successors');
    }
    return {
      ok: true,
      value: {
        kind,
        predecessorId: predecessor.value,
        successorIds: successors.value,
        sourcePointer: source.value.sourcePointer,
        sourceDigest: source.value.sourceDigest,
      },
    };
  }

  const recordId = snapshot.value.recordId;
  if (!validId(recordId)) {
    return failure('K3_RECORD_ID_INVALID', `${field}.recordId`, 'revoked record identity is invalid');
  }
  return {
    ok: true,
    value: {
      kind: 'revocation',
      recordId,
      sourcePointer: source.value.sourcePointer,
      sourceDigest: source.value.sourceDigest,
    },
  };
}

function predecessors(operation: LineageIntent): readonly string[] {
  if (operation.kind === 'merge') return operation.predecessorIds;
  if (operation.kind === 'revocation') return [operation.recordId];
  return [operation.predecessorId];
}

function successors(operation: LineageIntent): readonly string[] {
  if (operation.kind === 'revocation') return [];
  if (operation.kind === 'split') return operation.successorIds;
  return [operation.successorId];
}

function canonicalize(value: unknown): string {
  if (value === null || typeof value === 'boolean' || typeof value === 'number' || typeof value === 'string') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(',')}]`;
  if (value && typeof value === 'object') {
    const source = value as Record<string, unknown>;
    const keys = Object.keys(source).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalize(source[key])}`).join(',')}}`;
  }
  return 'null';
}

function operationKey(operation: LineageIntent): string {
  return canonicalize(operation);
}

function hasCycle(operations: readonly LineageIntent[]): boolean {
  const graph = new Map<string, string[]>();
  for (const operation of operations) {
    for (const predecessor of predecessors(operation)) {
      const edges = graph.get(predecessor) ?? [];
      edges.push(...successors(operation));
      graph.set(predecessor, edges);
    }
  }

  const visiting = new Set<string>();
  const visited = new Set<string>();
  const visit = (recordId: string): boolean => {
    if (visiting.has(recordId)) return true;
    if (visited.has(recordId)) return false;
    visiting.add(recordId);
    for (const successor of graph.get(recordId) ?? []) {
      if (visit(successor)) return true;
    }
    visiting.delete(recordId);
    visited.add(recordId);
    return false;
  };
  return [...graph.keys()].some(visit);
}

/**
 * Construct one K3 intent plan. It is deliberately pure and never grants
 * authority. Each accepted caller field is read once into a detached snapshot;
 * every later validation, sorting, hash, and output step uses only new values.
 */
export function buildLineagePlan(input: unknown): KnowledgeResult<LineagePlan> {
  const root = snapshotRecord(input, PLAN_KEYS, 'plan');
  if (!root.ok) return root.result;

  const projectId = root.value.projectId;
  if (!validId(projectId)) {
    return failure('K3_PROJECT_ID_INVALID', 'projectId', 'project identity is invalid');
  }
  const reasonCode = root.value.reasonCode;
  if (!(LINEAGE_REASON_CODES as readonly string[]).includes(reasonCode as string)) {
    return failure('K3_REASON_CODE_INVALID', 'reasonCode', 'reason code is outside the closed vocabulary');
  }

  const rawOperations = snapshotArray(root.value.operations, 'operations', LINEAGE_MAX_OPERATIONS);
  if (!rawOperations.ok) return rawOperations.result;
  if (rawOperations.value.length === 0) {
    return failure('K3_OPERATION_COUNT_INVALID', 'operations', 'a lineage plan must contain at least one operation');
  }

  const operations: LineageIntent[] = [];
  for (let index = 0; index < rawOperations.value.length; index += 1) {
    const validated = validateOperation(rawOperations.value[index], index);
    if (!validated.ok) return validated;
    operations.push(validated.value);
  }
  // Validate causal safety in the caller's declared sequence before canonical
  // ordering. A record made historical cannot be revived by a later intent.
  if (hasCycle(operations)) {
    return failure('K3_LINEAGE_CYCLE', 'operations', 'lineage edges must be acyclic');
  }
  const historical = new Set<string>();
  const revoked = new Set<string>();
  for (const operation of operations) {
    for (const successor of successors(operation)) {
      if (historical.has(successor) || revoked.has(successor)) {
        return failure('K3_REVIVAL_FORBIDDEN', 'operations', 'a historical or revoked record cannot be revived');
      }
    }
    for (const predecessor of predecessors(operation)) historical.add(predecessor);
    if (operation.kind === 'revocation') revoked.add(operation.recordId);
  }

  // Canonical output order makes the identity/digest independent of caller order.
  operations.sort((left, right) => operationKey(left).localeCompare(operationKey(right)));
  const history = [...new Set(operations.flatMap((operation) => [...predecessors(operation), ...successors(operation)]))].sort();
  const body = {
    authority: { ratified: false as const },
    contractVersion: K3_LINEAGE_INTENT_CONTRACT_VERSION,
    history,
    operations,
    projectId,
    ratified: false as const,
    reasonCode: reasonCode as LineageReasonCode,
  };
  const canonical = canonicalize(body);
  if (Buffer.byteLength(canonical, 'utf8') > LINEAGE_MAX_PLAN_BYTES) {
    return failure('K3_PLAN_TOO_LARGE', undefined, 'lineage plan exceeds its byte ceiling');
  }
  const planDigest = createHash('sha256').update(canonical, 'utf8').digest('hex');

  // Build only fresh objects/arrays; no caller-owned value is exposed.
  return {
    ok: true,
    value: {
      contractVersion: K3_LINEAGE_INTENT_CONTRACT_VERSION,
      planId: `k3lp_${planDigest.slice(0, 32)}`,
      planDigest,
      projectId,
      reasonCode: reasonCode as LineageReasonCode,
      ratified: false,
      authority: { ratified: false },
      operations: operations.map((operation) => {
        if (operation.kind === 'merge') return { ...operation, predecessorIds: [...operation.predecessorIds] };
        if (operation.kind === 'split') return { ...operation, successorIds: [...operation.successorIds] };
        return { ...operation };
      }),
      history: [...history],
    },
  };
}

/** Semantic alias for callers that prefer derivation terminology. */
export const deriveLineagePlan = buildLineagePlan;
