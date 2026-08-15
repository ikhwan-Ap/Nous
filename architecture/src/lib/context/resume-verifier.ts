/**
 * Task 4 — Verified resume for bounded context capsules.
 *
 * Pure verification: the caller injects probes that observe live dependency
 * state; this module owns only the deterministic verdict. Graphify is a
 * structure freshness signal and can never produce a clean PASS on its own.
 *
 * Ratified authority order:
 *   1. outer snapshot bytes            — before any live probe
 *   2. capsule version + semantic shape — unknown/malformed fails closed, zero probes
 *   3. live dependencies                — plan → decision → repo/worktree → files → evidence → graphify
 *   4. nested capsule authentication    — adjacent SHA-256 over canonical capsule bytes
 *
 * Coverage is all-or-nothing for a clean PASS: every ratified kind must be
 * covered, fingerprinted, and confirmed by a resolving probe.
 */

import {
  computePackDigest,
  computeResumeCapsuleDigest,
  RESUME_CAPSULE_INTEGRITY_KIND,
  RESUME_CAPSULE_VERSION,
  RESUME_DEPENDENCY_KINDS,
  RESUME_OBSERVABLE_KINDS,
  type ContextSnapshotV1,
  type ResumeCapsuleV1,
  type ResumeDependency,
  type ResumeDependencyKind,
  type ResumeObservableKind,
} from './context-lock.js';

export type ResumeStatus = 'valid' | 'stale' | 'degraded' | 'missing';

/**
 * Observes the current digest of one dependency kind.
 * Return `null` when the dependency cannot be resolved — that is honest partial
 * coverage (degraded), not a mismatch.
 */
export type ResumeProbe = (dependency: ResumeDependency) => string | null | Promise<string | null>;
/** `capsule_digest` takes no probe: it is satisfied by the adjacent recomputation. */
export type ResumeProbes = Partial<Record<ResumeObservableKind, ResumeProbe>>;

export type AffectedDependency = {
  kind: ResumeDependencyKind;
  ref: string;
  status: 'mismatch' | 'unverified';
  reason?: string;
};

export type ResumeVerdict = {
  status: ResumeStatus;
  reason: string;
  affected: AffectedDependency[];
  /** Only a fully covered, all-matching, authenticated capsule is a clean PASS. */
  cleanPass: boolean;
  nextSafeAction: string;
};

const SHA256_RE = /^[0-9a-f]{64}$/i;
/** Structure sidecar: drift here is a freshness signal, never a live-state verdict. */
const STRUCTURE_ONLY_KINDS = new Set<ResumeDependencyKind>(['graphify']);

/** Contract authority order: plan -> decision -> repo/worktree -> files -> evidence -> Graphify. */
const AUTHORITY_ORDER: readonly ResumeDependencyKind[] = RESUME_DEPENDENCY_KINDS;
const authorityRank = (kind: ResumeDependencyKind): number => AUTHORITY_ORDER.indexOf(kind);

function verdict(
  status: ResumeStatus,
  reason: string,
  affected: AffectedDependency[],
  nextSafeAction: string,
): ResumeVerdict {
  return { status, reason, affected, cleanPass: status === 'valid', nextSafeAction };
}

const REJECT_ACTION = 'reject this capsule as authority; retain it as evidence only';

function validTime(value: unknown): boolean {
  return typeof value === 'string' && value.length > 0 && Number.isFinite(Date.parse(value));
}

/**
 * Version and semantic shape gate. Everything here fails closed BEFORE any live
 * probe: a capsule we cannot interpret must never drive observation.
 */
function capsuleUninterpretable(capsule: ResumeCapsuleV1): string | null {
  if (capsule.capsuleVersion !== RESUME_CAPSULE_VERSION) {
    return `unsupported resume capsule version ${String(capsule.capsuleVersion)}`;
  }
  if (!Array.isArray(capsule.coverage)) return 'resume capsule coverage must be an array';
  if (!Array.isArray(capsule.dependencies)) return 'resume capsule dependencies must be an array';

  const seenCoverage = new Set<string>();
  for (const kind of capsule.coverage) {
    if (!(RESUME_DEPENDENCY_KINDS as readonly string[]).includes(kind)) {
      return `unknown resume coverage kind ${String(kind)}`;
    }
    if (seenCoverage.has(kind)) return `duplicate coverage kind ${kind}`;
    seenCoverage.add(kind);
  }

  const seenFingerprints = new Set<string>();
  for (const dependency of capsule.dependencies) {
    if (!dependency || typeof dependency !== 'object') return 'resume capsule dependency must be an object';
    // Compare as string: capsules are parsed from untrusted JSON, so a
    // `capsule_digest` entry can appear at runtime even though the declared
    // type excludes it.
    const kind: string = dependency.kind;
    if (!(RESUME_OBSERVABLE_KINDS as readonly string[]).includes(kind)) {
      // capsule_digest is an integrity marker, never an observable fingerprint entry.
      return kind === RESUME_CAPSULE_INTEGRITY_KIND
        ? `resume dependency kind ${RESUME_CAPSULE_INTEGRITY_KIND} is a coverage marker, not a fingerprint`
        : `unknown resume dependency kind ${String(kind)}`;
    }
    if (typeof dependency.ref !== 'string' || !dependency.ref) return 'resume dependency ref is required';
    if (!validTime(dependency.observedAt)) return `resume dependency ${dependency.kind} has an invalid observedAt`;
    const key = `${dependency.kind}\u0000${dependency.ref}`;
    if (seenFingerprints.has(key)) return `duplicate fingerprint for ${dependency.kind}:${dependency.ref}`;
    seenFingerprints.add(key);
  }
  return null;
}

/** Digest format check, reported after live probes per ratified order. */
function digestFormatError(capsule: ResumeCapsuleV1): string | null {
  for (const dependency of capsule.dependencies) {
    if (typeof dependency.digest !== 'string' || !SHA256_RE.test(dependency.digest)) {
      return `resume dependency ${dependency.kind} digest must be full sha256 hex`;
    }
  }
  return null;
}

export async function verifyResumeCapsule(
  snapshot: ContextSnapshotV1 | null | undefined,
  probes: ResumeProbes = {},
): Promise<ResumeVerdict> {
  if (!snapshot || snapshot.version !== 1) {
    return verdict('missing', 'no verifiable snapshot', [], 'rebuild the bounded capsule from live sources');
  }
  // (1) Snapshot bytes are authority zero: verify before any live probe runs.
  if (computePackDigest(snapshot.context) !== snapshot.digest) {
    return verdict('missing', 'snapshot digest mismatch (tampered or corrupt bytes)', [], 'discard the snapshot and rebuild the bounded capsule');
  }
  const capsule = snapshot.resume;
  if (!capsule) {
    return verdict('missing', 'snapshot carries no resume capsule', [], 'rebuild the bounded capsule from live sources');
  }
  // (2) Unknown version / malformed shape fails closed — never probe what we cannot interpret.
  const uninterpretable = capsuleUninterpretable(capsule);
  if (uninterpretable) return verdict('missing', uninterpretable, [], REJECT_ACTION);

  // (3) Live dependencies, in ratified authority order.
  const byKind = new Map<ResumeObservableKind, ResumeDependency[]>();
  for (const dependency of capsule.dependencies) {
    byKind.set(dependency.kind, [...(byKind.get(dependency.kind) ?? []), dependency]);
  }
  const covered = new Set<ResumeDependencyKind>(capsule.coverage);
  const affected: AffectedDependency[] = [];

  for (const kind of RESUME_OBSERVABLE_KINDS) {
    const fingerprints = byKind.get(kind) ?? [];
    // A ratified kind is only proven when covered, fingerprinted, and probed.
    if (!covered.has(kind) || !fingerprints.length) {
      affected.push({
        kind,
        ref: '',
        status: 'unverified',
        reason: !covered.has(kind) ? 'kind not covered by capsule' : 'no fingerprint for covered kind',
      });
      continue;
    }
    const probe = probes[kind];
    if (!probe) {
      for (const dependency of fingerprints) {
        affected.push({ kind, ref: dependency.ref, status: 'unverified', reason: 'no probe supplied' });
      }
      continue;
    }
    for (const dependency of fingerprints) {
      let observed: string | null;
      try {
        observed = await probe(dependency);
      } catch (err) {
        affected.push({ kind, ref: dependency.ref, status: 'unverified', reason: err instanceof Error ? err.message : String(err) });
        continue;
      }
      if (observed === null || observed === undefined) {
        affected.push({ kind, ref: dependency.ref, status: 'unverified', reason: 'dependency could not be resolved' });
        continue;
      }
      // Valid hex compares case-insensitively; format is enforced in step (4).
      if (String(observed).toLowerCase() !== String(dependency.digest).toLowerCase()) {
        affected.push({ kind, ref: dependency.ref, status: 'mismatch' });
      }
    }
  }
  affected.sort((left, right) => authorityRank(left.kind) - authorityRank(right.kind));

  // (4) Nested capsule authentication, after live probes per ratified order.
  const formatError = digestFormatError(capsule);
  if (formatError) return verdict('missing', formatError, affected, REJECT_ACTION);

  if (typeof snapshot.resumeDigest !== 'string' || !snapshot.resumeDigest) {
    return verdict('missing', 'resume capsule digest is absent; capsule bytes cannot be authenticated', affected, REJECT_ACTION);
  }
  if (computeResumeCapsuleDigest(capsule).toLowerCase() !== snapshot.resumeDigest.toLowerCase()) {
    return verdict('missing', 'resume capsule digest mismatch (capsule bytes were altered)', affected, REJECT_ACTION);
  }
  // capsule_digest coverage is satisfied by the check above, never by a probe.
  if (!covered.has(RESUME_CAPSULE_INTEGRITY_KIND)) {
    affected.push({
      kind: RESUME_CAPSULE_INTEGRITY_KIND,
      ref: '',
      status: 'unverified',
      reason: 'kind not covered by capsule',
    });
    affected.sort((left, right) => authorityRank(left.kind) - authorityRank(right.kind));
  }

  if (!affected.length) {
    return verdict('valid', 'all ratified dependency kinds are covered and match', [], 'resume the bounded capsule with revalidated dependencies');
  }
  // A live-authority mismatch outranks structure drift and partial coverage.
  if (affected.some((item) => item.status === 'mismatch' && !STRUCTURE_ONLY_KINDS.has(item.kind))) {
    return verdict('stale', 'pinned dependency changed since capture', affected, 'rebuild only the affected bounded capsule and revalidate with repo_* before any PASS');
  }
  return verdict(
    'degraded',
    affected.some((item) => item.status === 'mismatch')
      ? 'structure freshness drifted; live state unproven'
      : 'dependency coverage is incomplete',
    affected,
    'revalidate the affected dependencies with repo_*/evidence_inspect before treating this resume as PASS',
  );
}
