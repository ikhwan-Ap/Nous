import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { MAX_DURABLE_BODY_BYTES } from './ingestion-admission.js';

export const EVIDENCE_PUBLICATION_CONTRACT = 'evidence_publication/v1' as const;

/** Bodies stay bounded on the same ceiling the admission grader uses. */
export const MAX_EVIDENCE_BODY_BYTES = MAX_DURABLE_BODY_BYTES;

/** Default per-pass recovery cap; recovery reports what it did not reach. */
export const EVIDENCE_RECOVERY_MAX_BATCH = 50;

/** The lane owns exactly this staging subdirectory and nothing above it. */
export const EVIDENCE_STAGING_SEGMENT = 'evidence-publication' as const;

export const DIGEST_RE = /^[0-9a-f]{64}$/;
/** Same slug law as project-ensure; re-stated as a predicate so a bad slug
 *  fails closed here instead of throwing out of a filesystem helper. */
export const SLUG_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/;

/**
 * The server-owned destination. A two-character fanout keeps any single
 * directory bounded as a project accumulates bodies, and the whole path is a
 * pure function of (slug, digest) — which is precisely what lets a crashed run
 * recompute the identical destination instead of remembering it.
 */
export function evidenceBodyRelativePath(projectSlug: string, digest: string): string {
  return `projects/${projectSlug}/runtime/evidence/${digest.slice(0, 2)}/${digest}.bin`;
}

export function evidenceBodyAbsolutePath(nousRoot: string, projectSlug: string, digest: string): string {
  return resolve(
    nousRoot,
    'projects',
    projectSlug,
    'runtime',
    'evidence',
    digest.slice(0, 2),
    `${digest}.bin`,
  );
}

export function stagingDir(nousRoot: string, projectSlug: string): string {
  return resolve(nousRoot, 'projects', projectSlug, 'runtime', 'staging', EVIDENCE_STAGING_SEGMENT);
}

/**
 * Durable source-byte stage, addressed only by the already-validated body
 * digest. It intentionally contains no operation identity: a reservation is
 * per operation, but the bytes are shared immutable content. A failed or
 * indeterminate reservation must therefore never delete this file.
 */
export function evidenceSourceStagePath(nousRoot: string, projectSlug: string, digest: string): string {
  return join(stagingDir(nousRoot, projectSlug), `${digest}.stage`);
}

/**
 * The ONE scratch-name producer. Every private temp this lane writes — stage
 * repair and canonical publish alike — comes from here, and `SCRATCH_RE` below
 * is derived from the same shape.
 *
 * Two independent bugs came from having no single owner of this name. The
 * matcher required an undotted name while both producers wrote a dot-prefixed
 * one, so no real orphan was ever eligible for reclamation; and the publish
 * temp was built from `dirname(canonical)`, which put lane scratch inside the
 * traversed `runtime/evidence/` tree where nothing reclaims it. Deriving both
 * the path and the matcher from one function is what stops that drift, and it
 * is why the tests construct scratch through this helper instead of by hand.
 *
 * It always resolves inside the lane's own bounded staging directory, so the
 * atomic-rename requirement is a property of the design rather than a
 * coincidence: source stage, scratch, and repair target are siblings, and the
 * canonical publish rename is a same-directory rename of a staging sibling only
 * when staging and evidence share a filesystem — which `publishStaged` verifies
 * and falls back from explicitly.
 */
export function evidenceStageScratchPath(
  nousRoot: string,
  projectSlug: string,
  digest: string,
  pid: number,
  counter: number,
): string {
  return join(stagingDir(nousRoot, projectSlug), `.${digest}.${pid}.${counter}.tmp`);
}

/** Derived from `evidenceStageScratchPath`; the two must never drift apart. */
export const SCRATCH_RE = /^\.[0-9a-f]{64}\.\d+\.\d+\.tmp$/;

/** Durable shared source stages, addressed purely by digest. */
export const SOURCE_STAGE_RE = /^([0-9a-f]{64})\.stage$/;

export type EvidenceSourceStageState =
  | 'absent'
  | 'verified'
  | 'digest_mismatch'
  | 'size_mismatch'
  | 'hardlink_or_reparse';

export function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/**
 * Walk every path segment from `nousRoot` down to `target` and refuse if ANY of
 * them is a symlink or reparse point.
 *
 * Checking only the leaf is the classic hole: a junction at `…/runtime/evidence`
 * redirects every child write outside the project while each individual child
 * lstat looks perfectly ordinary. Windows junctions surface as symlinks to
 * `lstat`, so `isSymbolicLink()` covers both cases. Missing segments are fine —
 * they are what we are about to create.
 */
export function pathHasReparsePoint(nousRoot: string, target: string): boolean {
  const root = resolve(nousRoot);
  const full = resolve(target);
  let current = root;
  const rest = full.slice(root.length).split(/[\\/]/).filter(Boolean);
  for (const segment of rest) {
    current = resolve(current, segment);
    try {
      if (lstatSync(current).isSymbolicLink()) return true;
    } catch {
      // Absent segment: nothing to redirect through.
      return false;
    }
  }
  return false;
}

/**
 * Verify stage integrity from the actual regular-file bytes. A matching name is
 * never sufficient: the SHA-256 and byte length are the only reuse proof.
 */
export function inspectEvidenceSourceStage(
  nousRoot: string,
  projectSlug: string,
  digest: string,
  sizeBytes: number,
): { state: EvidenceSourceStageState; path: string } {
  const staged = evidenceSourceStagePath(nousRoot, projectSlug, digest);
  if (pathHasReparsePoint(nousRoot, staged)) return { state: 'hardlink_or_reparse', path: staged };
  let stat: ReturnType<typeof lstatSync>;
  try {
    stat = lstatSync(staged);
  } catch {
    return { state: 'absent', path: staged };
  }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) {
    return { state: 'hardlink_or_reparse', path: staged };
  }
  if (stat.size !== sizeBytes) return { state: 'size_mismatch', path: staged };
  try {
    return sha256(readFileSync(staged)) === digest
      ? { state: 'verified', path: staged }
      : { state: 'digest_mismatch', path: staged };
  } catch {
    return { state: 'hardlink_or_reparse', path: staged };
  }
}

/**
 * Grade what already sits at the canonical destination.
 *
 * `already_published` is the only outcome that lets a re-run proceed, and it is
 * granted only when the existing file's bytes hash to the expected digest —
 * proof we wrote it, not an assumption from its name. Anything else is unknown
 * content and fails closed.
 */
export type DestinationState =
  | { state: 'absent' }
  | { state: 'already_published' }
  | { state: 'symlink_or_reparse' }
  | { state: 'occupied_by_unknown' };

export function inspectDestination(nousRoot: string, absolute: string, digest: string): DestinationState {
  if (pathHasReparsePoint(nousRoot, absolute)) return { state: 'symlink_or_reparse' };
  let stat;
  try {
    stat = lstatSync(absolute);
  } catch {
    return { state: 'absent' };
  }
  if (stat.isSymbolicLink()) return { state: 'symlink_or_reparse' };
  if (!stat.isFile()) return { state: 'occupied_by_unknown' };
  // Size is checked first so a hostile huge file is never fully read.
  if (stat.size > MAX_EVIDENCE_BODY_BYTES) return { state: 'occupied_by_unknown' };
  try {
    return sha256(readFileSync(absolute)) === digest
      ? { state: 'already_published' }
      : { state: 'occupied_by_unknown' };
  } catch {
    return { state: 'occupied_by_unknown' };
  }
}

/**
 * Read-only destination grade for one (slug, digest), for callers that must
 * decide what a reservation NEEDS before acting on it.
 *
 * Additive and deliberately read-only: it exposes the same verdict
 * `publishEvidenceBody`/`recoverEvidencePublications` already compute
 * internally, so a composing worker can classify a reservation without
 * re-deriving the reparse-point walk or the digest check — the two places a
 * second implementation would drift.
 *
 * `invalid_identity` is a SEPARATE outcome rather than a new `DestinationState`
 * variant, so the two state machines above keep the exact three-way union they
 * were proven against. Malformed identity fails closed here: it is never
 * publishable and never verified.
 */
export type EvidenceDestinationGrade = DestinationState['state'] | 'invalid_identity';

export function classifyEvidenceDestination(
  nousRoot: string,
  projectSlug: string,
  digest: string,
): EvidenceDestinationGrade {
  if (typeof nousRoot !== 'string' || !nousRoot) return 'invalid_identity';
  if (typeof projectSlug !== 'string' || !SLUG_RE.test(projectSlug)) return 'invalid_identity';
  if (typeof digest !== 'string' || !DIGEST_RE.test(digest)) return 'invalid_identity';
  return inspectDestination(
    nousRoot,
    evidenceBodyAbsolutePath(nousRoot, projectSlug, digest),
    digest,
  ).state;
}
