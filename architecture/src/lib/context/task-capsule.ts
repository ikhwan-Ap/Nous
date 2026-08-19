import { createHash } from 'node:crypto';
import {
  containsBareSecret,
  redactSecrets,
} from '../security/redaction.js';
import type { ProjectProfileSection } from '../persistence/project-profile-capsule.js';

const ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;
const SHA256_RE = /^[0-9a-f]{64}$/i;
const MAX_ITEMS = 100;
const MAX_REFERENCE_CANDIDATES = 500;
const MAX_REFERENCES = 5;
const MAX_SUMMARY_CHARS = 500;
const MAX_PATH_CHARS = 2_048;
const MAX_CANONICAL_DEPTH = 64;
const MAX_CANONICAL_NODES = 10_000;
const CONTROL_RE = /[\x00-\x1f\x7f]/;

export type TaskCapsuleFingerprint = {
  kind: string;
  ref: string;
  digest: string;
};

export type TaskCapsuleReferenceCandidate = {
  kind: 'memory' | 'evidence';
  ref: string;
  projectId: string;
  summary: string;
  trust: string;
  freshness: string;
  forgotten?: boolean;
  superseded?: boolean;
  links?: {
    taskIds?: string[];
    planIds?: string[];
    authorityIds?: string[];
    sourcePaths?: string[];
  };
  keywords?: string[];
};

export type TaskCapsuleReference = Pick<
  TaskCapsuleReferenceCandidate,
  'kind' | 'ref' | 'summary' | 'trust' | 'freshness'
>;

export type TaskCapsuleGraphHint = {
  graphDigest: string;
  nodeId: string;
  path: string;
};

export type TaskCapsuleBuildInput = {
  projectId: string;
  planId: string;
  planVersion: string;
  runId: string;
  generation: number;
  coordinatorLeaseEpoch: number;
  taskId: string;
  role: string;
  objective: string;
  capsuleRevision: number;
  dependsOn: string[];
  readScope: string[];
  writeScope: string[];
  acceptanceIds: string[];
  stopConditions: string[];
  activeAuthorityIds: string[];
  explicitEvidenceRefs?: string[];
  references: TaskCapsuleReferenceCandidate[];
  graphHints: TaskCapsuleGraphHint[];
  fingerprints: TaskCapsuleFingerprint[];
  projectProfile?: ProjectProfileSection;
};

export type TaskCapsuleV1 = {
  schemaVersion: '1';
  projectId: string;
  planId: string;
  planVersion: string;
  runId: string;
  generation: number;
  coordinatorLeaseEpoch: number;
  taskId: string;
  role: string;
  objective: string;
  capsuleRevision: number;
  dependsOn: string[];
  readScope: string[];
  writeScope: string[];
  acceptanceIds: string[];
  stopConditions: string[];
  activeAuthorityIds: string[];
  references: TaskCapsuleReference[];
  graphHints: TaskCapsuleGraphHint[];
  fingerprints: TaskCapsuleFingerprint[];
  projectProfile?: ProjectProfileSection;
  digest: string;
};

export type TaskCapsuleBuildResult =
  | { ok: true; capsule: TaskCapsuleV1 }
  | { ok: false; error: string };

function validId(value: unknown): value is string {
  return typeof value === 'string' && ID_RE.test(value);
}

function compareBytes(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function boundedStrings(value: unknown): boolean {
  return value === undefined
    || (Array.isArray(value)
      && value.length <= MAX_ITEMS
      && value.every((item) => typeof item === 'string'));
}

function canonicalJson(value: unknown): string | null {
  const active = new Set<object>();
  let nodes = 0;
  const visit = (nested: unknown, depth: number): string | null => {
    nodes += 1;
    if (depth > MAX_CANONICAL_DEPTH || nodes > MAX_CANONICAL_NODES) return null;
    if (!nested || typeof nested !== 'object') {
      try {
        const serialized = JSON.stringify(nested);
        return serialized === undefined ? null : serialized;
      } catch {
        return null;
      }
    }
    if (active.has(nested)) return null;
    active.add(nested);
    let serialized: string | null;
    if (Array.isArray(nested)) {
      const values = nested.map((item) => visit(item, depth + 1));
      serialized = values.some((item) => item === null)
        ? null
        : `[${values.join(',')}]`;
    } else {
      const entries = Object.entries(nested as Record<string, unknown>)
        .sort(([left], [right]) => compareBytes(left, right));
      const values = entries.map(([key, item]) => {
        const valueJson = visit(item, depth + 1);
        return valueJson === null ? null : `${JSON.stringify(key)}:${valueJson}`;
      });
      serialized = values.some((item) => item === null)
        ? null
        : `{${values.join(',')}}`;
    }
    active.delete(nested);
    return serialized;
  };
  return visit(value, 0);
}

function normalizedUniqueIds(values: unknown): string[] | null {
  if (!Array.isArray(values) || values.length > MAX_ITEMS || values.some((value) => !validId(value))) {
    return null;
  }
  return [...new Set(values)].sort();
}

function normalizePath(value: unknown): string | null {
  if (
    typeof value !== 'string'
    || !value
    || value.length > MAX_PATH_CHARS
    || value !== value.trim()
    || value.includes('\\')
    || CONTROL_RE.test(value)
    || value.startsWith('/')
    || /^[A-Za-z]:/.test(value)
  ) return null;
  const path = value.replace(/^\.\//, '').replace(/\/$/, '');
  if (
    !path
    || (path !== '.' && path.split('/').some((part) => !part || part === '.' || part === '..'))
  ) return null;
  return path;
}

function normalizedUniquePaths(values: unknown): string[] | null {
  if (!Array.isArray(values) || values.length > MAX_ITEMS) return null;
  const paths = values.map(normalizePath);
  if (paths.some((path) => path === null)) return null;
  return [...new Set(paths as string[])].sort();
}

function scopeContains(scope: string, path: string): boolean {
  return scope === '.' || path === scope || path.startsWith(`${scope}/`);
}

function normalizedFingerprints(
  values: unknown,
): TaskCapsuleFingerprint[] | null {
  if (!Array.isArray(values) || values.length === 0 || values.length > MAX_ITEMS) return null;
  const seen = new Set<string>();
  const fingerprints: TaskCapsuleFingerprint[] = [];
  for (const value of values) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const item = value as Partial<TaskCapsuleFingerprint>;
    if (
      !validId(item.kind)
      || typeof item.ref !== 'string'
      || !item.ref
      || item.ref.length > 2_048
      || CONTROL_RE.test(item.ref)
      || !SHA256_RE.test(String(item.digest))
    ) return null;
    const key = `${item.kind}\0${item.ref}`;
    if (seen.has(key)) return null;
    seen.add(key);
    fingerprints.push({ kind: item.kind, ref: item.ref, digest: String(item.digest).toLowerCase() });
  }
  return fingerprints.sort((left, right) =>
    compareBytes(`${left.kind}\0${left.ref}`, `${right.kind}\0${right.ref}`));
}

function normalizedGraphHints(values: unknown): TaskCapsuleGraphHint[] | null {
  if (!Array.isArray(values) || values.length > MAX_ITEMS) return null;
  const hints: TaskCapsuleGraphHint[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const item = value as Partial<TaskCapsuleGraphHint>;
    const path = normalizePath(item.path);
    if (!SHA256_RE.test(String(item.graphDigest)) || typeof item.nodeId !== 'string' || !item.nodeId || item.nodeId.length > 240 || !path) {
      return null;
    }
    const key = `${String(item.graphDigest).toLowerCase()}\0${item.nodeId}\0${path}`;
    if (seen.has(key)) continue;
    seen.add(key);
    hints.push({ graphDigest: String(item.graphDigest).toLowerCase(), nodeId: item.nodeId, path });
  }
  return hints.sort((left, right) =>
    compareBytes(
      `${left.graphDigest}\0${left.nodeId}\0${left.path}`,
      `${right.graphDigest}\0${right.nodeId}\0${right.path}`,
    ));
}

function hasId(values: unknown, wanted: string): boolean {
  return Array.isArray(values) && values.some((value) => value === wanted);
}

function pathLinked(values: unknown, scopes: string[]): boolean {
  if (!Array.isArray(values)) return false;
  return values.some((value) => {
    const path = normalizePath(value);
    return path !== null && scopes.some((scope) =>
      scopeContains(scope, path) || scopeContains(path, scope));
  });
}

function objectiveWords(objective: string): Set<string> {
  return new Set(objective.toLowerCase().match(/[a-z0-9_]{3,}/g) ?? []);
}

function referenceRank(
  candidate: TaskCapsuleReferenceCandidate,
  input: Pick<
    TaskCapsuleBuildInput,
    'taskId' | 'planId' | 'activeAuthorityIds' | 'explicitEvidenceRefs' | 'objective'
  > & { explicitEvidenceRefs: string[] },
  scopes: string[],
): number | null {
  const links = candidate.links ?? {};
  if (hasId(links.taskIds, input.taskId)) return 0;
  if (hasId(links.planIds, input.planId)) return 1;
  if (input.activeAuthorityIds.some((id) => hasId(links.authorityIds, id))) return 2;
  if (input.explicitEvidenceRefs.includes(candidate.ref)) return 3;
  if (pathLinked(links.sourcePaths, scopes)) return 4;
  const words = objectiveWords(input.objective);
  return candidate.keywords?.some((keyword) => words.has(keyword.toLowerCase())) ? 5 : null;
}

function selectReferences(
  input: TaskCapsuleBuildInput & { explicitEvidenceRefs: string[] },
  scopes: string[],
): TaskCapsuleReference[] | null {
  if (!Array.isArray(input.references) || input.references.length > MAX_REFERENCE_CANDIDATES) return null;
  const selected: Array<{ rank: number; value: TaskCapsuleReference }> = [];
  const seen = new Map<string, string>();
  for (const candidate of input.references) {
    if (
      candidate
      && typeof candidate === 'object'
      && (
        candidate.projectId !== input.projectId
        || candidate.forgotten === true
        || candidate.superseded === true
      )
    ) continue;
    if (
      candidate
      && typeof candidate === 'object'
      && [candidate.summary, candidate.trust, candidate.freshness]
        .some((value) => typeof value === 'string' && CONTROL_RE.test(value))
    ) return null;
    if (
      !candidate
      || (candidate.kind !== 'memory' && candidate.kind !== 'evidence')
      || typeof candidate.ref !== 'string'
      || !candidate.ref
      || candidate.ref.length > 2_048
      || CONTROL_RE.test(candidate.ref)
      || containsBareSecret(candidate.ref)
      || typeof candidate.summary !== 'string'
      || candidate.summary.length > 10_000
      || CONTROL_RE.test(candidate.summary)
      || typeof candidate.trust !== 'string'
      || !candidate.trust
      || candidate.trust.length > 160
      || CONTROL_RE.test(candidate.trust)
      || containsBareSecret(candidate.trust)
      || typeof candidate.freshness !== 'string'
      || !candidate.freshness
      || candidate.freshness.length > 160
      || CONTROL_RE.test(candidate.freshness)
      || containsBareSecret(candidate.freshness)
      || !boundedStrings(candidate.links?.taskIds)
      || !boundedStrings(candidate.links?.planIds)
      || !boundedStrings(candidate.links?.authorityIds)
      || !boundedStrings(candidate.links?.sourcePaths)
      || !boundedStrings(candidate.keywords)
    ) continue;
    const key = `${candidate.kind}\0${candidate.ref}`;
    const identity = `${candidate.summary}\0${candidate.trust}\0${candidate.freshness}`;
    const previous = seen.get(key);
    if (previous !== undefined && previous !== identity) return null;
    if (previous !== undefined) continue;
    seen.set(key, identity);
    const rank = referenceRank(candidate, input, scopes);
    if (rank === null) continue;
    selected.push({
      rank,
      value: {
        kind: candidate.kind,
        ref: candidate.ref,
        summary: redactSecrets(candidate.summary).redacted.slice(0, MAX_SUMMARY_CHARS),
        trust: candidate.trust,
        freshness: candidate.freshness,
      },
    });
  }
  return selected
    .sort((left, right) => left.rank - right.rank || compareBytes(
      `${left.value.kind}\0${left.value.ref}`,
      `${right.value.kind}\0${right.value.ref}`,
    ))
    .slice(0, MAX_REFERENCES)
    .map(({ value }) => value);
}

function capsuleDigest(capsule: Omit<TaskCapsuleV1, 'digest'>): string | null {
  const serialized = canonicalJson(capsule);
  return serialized === null
    ? null
    : createHash('sha256').update(serialized).digest('hex');
}

export function buildTaskCapsule(
  input: TaskCapsuleBuildInput,
): TaskCapsuleBuildResult {
  for (const [field, value] of [
    ['project_id', input.projectId],
    ['plan_id', input.planId],
    ['plan_version', input.planVersion],
    ['run_id', input.runId],
    ['task_id', input.taskId],
    ['role', input.role],
  ] as const) {
    if (!validId(value)) return { ok: false, error: `invalid_${field}` };
  }
  if (!Number.isSafeInteger(input.generation) || input.generation < 0) {
    return { ok: false, error: 'invalid_generation' };
  }
  if (!Number.isSafeInteger(input.coordinatorLeaseEpoch) || input.coordinatorLeaseEpoch < 0) {
    return { ok: false, error: 'invalid_coordinator_lease_epoch' };
  }
  if (!Number.isSafeInteger(input.capsuleRevision) || input.capsuleRevision < 1) {
    return { ok: false, error: 'invalid_capsule_revision' };
  }
  const objective = typeof input.objective === 'string' ? input.objective.trim() : '';
  if (!objective || objective.length > 4_000) return { ok: false, error: 'invalid_objective' };

  const dependsOn = normalizedUniqueIds(input.dependsOn);
  const acceptanceIds = normalizedUniqueIds(input.acceptanceIds);
  const stopConditions = normalizedUniqueIds(input.stopConditions);
  const activeAuthorityIds = normalizedUniqueIds(input.activeAuthorityIds);
  const readScope = normalizedUniquePaths(input.readScope);
  const writeScope = normalizedUniquePaths(input.writeScope);
  if (!dependsOn) return { ok: false, error: 'invalid_dependencies' };
  if (!acceptanceIds) return { ok: false, error: 'invalid_acceptance_ids' };
  if (!stopConditions) return { ok: false, error: 'invalid_stop_conditions' };
  if (!activeAuthorityIds) return { ok: false, error: 'invalid_authority_ids' };
  if (!readScope) return { ok: false, error: 'invalid_read_scope' };
  if (!writeScope) return { ok: false, error: 'invalid_write_scope' };
  for (const path of writeScope) {
    if (!readScope.some((scope) => scopeContains(scope, path))) {
      return { ok: false, error: `write_scope_outside_read_scope:${path}` };
    }
  }

  const explicitEvidenceRefs = input.explicitEvidenceRefs === undefined
    ? []
    : normalizedUniqueContextRefs(input.explicitEvidenceRefs);
  if (!explicitEvidenceRefs) {
    return { ok: false, error: 'invalid_explicit_evidence_refs' };
  }
  const fingerprints = normalizedFingerprints(input.fingerprints);
  const graphHints = normalizedGraphHints(input.graphHints);
  const references = selectReferences({ ...input, explicitEvidenceRefs }, readScope);
  if (!fingerprints) return { ok: false, error: 'invalid_fingerprints' };
  if (!graphHints) return { ok: false, error: 'invalid_graph_hints' };
  if (!references) return { ok: false, error: 'invalid_reference_candidates' };

  const projectProfile: ProjectProfileSection | undefined = input.projectProfile
    ? (() => {
        if (typeof input.projectProfile !== 'object' || !input.projectProfile) return undefined;
        const pp = input.projectProfile;
        if (!/^[0-9a-f]{64}$/.test(pp.profileDigest ?? '')) return undefined;
        if (typeof pp.detectorVersion !== 'string' || !pp.detectorVersion) return undefined;
        return pp;
      })()
    : undefined;

  const frozen: Omit<TaskCapsuleV1, 'digest'> = {
    schemaVersion: '1',
    projectId: input.projectId,
    planId: input.planId,
    planVersion: input.planVersion,
    runId: input.runId,
    generation: input.generation,
    coordinatorLeaseEpoch: input.coordinatorLeaseEpoch,
    taskId: input.taskId,
    role: input.role,
    objective,
    capsuleRevision: input.capsuleRevision,
    dependsOn,
    readScope,
    writeScope,
    acceptanceIds,
    stopConditions,
    activeAuthorityIds,
    references,
    graphHints,
    fingerprints,
    ...(projectProfile ? { projectProfile } : {}),
  };
  const digest = capsuleDigest(frozen);
  return digest
    ? { ok: true, capsule: { ...frozen, digest } }
    : { ok: false, error: 'invalid_capsule_shape' };
}

export type TaskCapsuleResultSubmission = {
  capsuleRevision: number;
  capsuleDigest: string;
  changedPaths: string[];
  fingerprints: TaskCapsuleFingerprint[];
  requestedContext?: string[];
  profileDigest?: string;
};

export type ActiveTaskCapsuleAuthority = {
  projectId: string;
  planId: string;
  planVersion: string;
  runId: string;
  generation: number;
  coordinatorLeaseEpoch: number;
  taskId: string;
  capsuleRevision: number;
  capsuleDigest: string;
  fingerprints: TaskCapsuleFingerprint[];
  profileDigest?: string;
};

export type TaskCapsuleResultVerdict =
  | { status: 'accepted' }
  | { status: 'needs_context'; requestedContext: string[] }
  | { status: 'stale_result'; reason: string }
  | { status: 'out_of_scope'; paths: string[] };

function fingerprintSignature(values: TaskCapsuleFingerprint[]): string | null {
  const normalized = normalizedFingerprints(values);
  return normalized ? JSON.stringify(normalized) : null;
}

function normalizeContextRef(value: unknown): string | null {
  if (
    typeof value !== 'string'
    || !value
    || value.length > 2_048
    || /\s/.test(value)
    || CONTROL_RE.test(value)
    || containsBareSecret(value)
  ) return null;
  if (validId(value) || /^(?:artifact|case|nous|git|memory|evidence):\/\/[A-Za-z0-9_.:/-]+$/.test(value)) {
    return value;
  }
  const path = normalizePath(value);
  return path === value ? path : null;
}

function normalizedUniqueContextRefs(values: unknown): string[] | null {
  if (!Array.isArray(values) || values.length > MAX_ITEMS) return null;
  const normalized = values.map(normalizeContextRef);
  if (normalized.some((value) => value === null)) return null;
  return [...new Set(normalized as string[])].sort(compareBytes);
}

export function validateTaskCapsuleResult(
  capsule: TaskCapsuleV1,
  result: TaskCapsuleResultSubmission,
  active: ActiveTaskCapsuleAuthority,
): TaskCapsuleResultVerdict {
  const { digest, ...frozen } = capsule;
  const recomputed = capsuleDigest(frozen);
  if (recomputed === null) {
    return { status: 'stale_result', reason: 'invalid_capsule_shape' };
  }
  if (recomputed !== digest) {
    return { status: 'stale_result', reason: 'capsule_digest_mismatch' };
  }
  const identity: Array<[string, unknown, unknown]> = [
    ['project_id', capsule.projectId, active.projectId],
    ['plan_id', capsule.planId, active.planId],
    ['plan_version', capsule.planVersion, active.planVersion],
    ['run_id', capsule.runId, active.runId],
    ['generation', capsule.generation, active.generation],
    ['coordinator_lease_epoch', capsule.coordinatorLeaseEpoch, active.coordinatorLeaseEpoch],
    ['task_id', capsule.taskId, active.taskId],
    ['capsule_revision', capsule.capsuleRevision, active.capsuleRevision],
    ['capsule_digest', capsule.digest, active.capsuleDigest],
  ];
  for (const [field, expected, observed] of identity) {
    if (expected !== observed) return { status: 'stale_result', reason: `${field}_mismatch` };
  }
  if (result.capsuleRevision !== capsule.capsuleRevision) {
    return { status: 'stale_result', reason: 'capsule_revision_mismatch' };
  }
  if (result.capsuleDigest !== capsule.digest) {
    return { status: 'stale_result', reason: 'capsule_digest_mismatch' };
  }
  const expectedFingerprints = fingerprintSignature(capsule.fingerprints);
  if (
    expectedFingerprints === null
    || fingerprintSignature(active.fingerprints) !== expectedFingerprints
    || fingerprintSignature(result.fingerprints) !== expectedFingerprints
  ) return { status: 'stale_result', reason: 'fingerprint_mismatch' };

  // Stale profile: compare capsule/result/current profile digest
  const capsuleProfileDigest = capsule.projectProfile?.profileDigest;
  const authorityProfileDigest = active.profileDigest;
  if (capsuleProfileDigest && authorityProfileDigest && capsuleProfileDigest !== authorityProfileDigest) {
    return { status: 'stale_result', reason: 'stale_profile_digest' };
  }
  if (result.profileDigest && authorityProfileDigest && result.profileDigest !== authorityProfileDigest) {
    return { status: 'stale_result', reason: 'stale_result_profile_digest' };
  }

  const changedPaths = normalizedUniquePaths(result.changedPaths);
  if (!changedPaths) return { status: 'out_of_scope', paths: [] };
  const outside = changedPaths.filter((path) =>
    !capsule.writeScope.some((scope) => scopeContains(scope, path)));
  if (outside.length) return { status: 'out_of_scope', paths: outside };

  if (result.requestedContext !== undefined) {
    if (!Array.isArray(result.requestedContext)) {
      return { status: 'stale_result', reason: 'invalid_requested_context' };
    }
    if (result.requestedContext.length) {
      const requestedContext = result.requestedContext
        .map(normalizeContextRef)
        .filter((item): item is string => item !== null);
      return {
        status: 'needs_context',
        requestedContext: [...new Set(requestedContext)].slice(0, MAX_ITEMS),
      };
    }
  }
  return { status: 'accepted' };
}
