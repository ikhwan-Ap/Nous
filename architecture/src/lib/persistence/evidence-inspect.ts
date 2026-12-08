/**
 * Read-only evidence freshness gate (D-03 / D-04 / D-05).
 * Classifies path/case/artifact and recommends live check tools — does not verify "now".
 *
 * Contract: evidence_inspect/v1
 * - mustRevalidate always true
 * - claimClass default current_state → maySupportClaim always false
 * - historical/planning may set maySupportClaim only for promoted + fresh|stale_risk (supporting only)
 */

import { existsSync, lstatSync, readFileSync, realpathSync, statSync } from 'fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'path';
import type { ArtifactRegistry, CaseManifest } from './artifact-registry.js';
import { ARTIFACT_DIGEST_ALGORITHM, ARTIFACT_DIGEST_ALGORITHM_VERSION, verifyArtifactContent } from './artifact-content-identity.js';
import { BRAND_SCHEME, normalizeBrandPointer } from '../brand/brand-identity.js';

export type EvidenceSourceType =
  | 'composer_artifact'
  | 'persisted_artifact'
  | 'evidence'
  | 'knowledge'
  | 'plan_md'
  | 'unknown';

export type EvidenceFreshness = 'fresh' | 'stale_risk' | 'historical_only' | 'missing';

/** current_state never supported by inspect alone; historical/planning may cite promoted evidence. */
export type EvidenceClaimClass = 'current_state' | 'historical' | 'planning';

export const DUAL_PROMOTE_HINT =
  'historical cases → promote_to_evidence(caseId)';

export const STALE_MS = 7 * 24 * 60 * 60 * 1000;

export const EVIDENCE_INSPECT_CONTRACT = 'evidence_inspect/v1';

export type EvidenceInspectInput = {
  caseId?: string;
  path?: string;
  artifactId?: string;
  projectSlug?: string;
  /** Default current_state → maySupportClaim=false until live repo_*. */
  claimClass?: EvidenceClaimClass;
};

export type DbArtifactLike = {
  id: string;
  path?: string | null;
  digest?: string | null;
  sizeBytes?: number | null;
  digestAlgorithm?: string | null;
  digestAlgorithmVersion?: string | null;
  contentId?: string | null;
  lifecycleState?: string | null;
  promotedAt?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  projectSlug?: string | null;
  metadata?: Record<string, unknown> | null;
};

export type EvidenceInspectDeps = {
  nousRoot: string;
  artifactRegistry: Pick<ArtifactRegistry, 'getCase'>;
  lookupArtifact?: (artifactId: string) => Promise<DbArtifactLike | null>;
  now?: Date;
};

export type EvidenceInspectResult = {
  ok: true;
  contract: typeof EVIDENCE_INSPECT_CONTRACT;
  sourceType: EvidenceSourceType;
  freshness: EvidenceFreshness;
  claimClass: EvidenceClaimClass;
  /** Supporting context only. Always false for claimClass=current_state (default). */
  maySupportClaim: boolean;
  mustRevalidate: true;
  recommendedCheckOrder: string[];
  exists: boolean;
  promotedAt: string | null;
  path: string | null;
  caseId: string | null;
  artifactId: string | null;
  trustLabel: string | null;
  notes: string[];
  dualPromoteHint: string;
};

export function normalizeClaimClass(value: unknown): EvidenceClaimClass {
  if (value === 'historical' || value === 'planning') return value;
  return 'current_state';
}

/**
 * Anti-halu: inspect never proves "now".
 * current_state → always false; historical/planning → true only for promoted + fresh|stale_risk.
 */
export function computeMaySupportClaim(opts: {
  claimClass: EvidenceClaimClass;
  exists: boolean;
  freshness: EvidenceFreshness;
  isPromoted: boolean;
}): boolean {
  if (opts.claimClass === 'current_state') return false;
  if (!opts.exists || !opts.isPromoted) return false;
  return opts.freshness === 'fresh' || opts.freshness === 'stale_risk';
}

function projectsRoot(nousRoot: string): string {
  return resolve(nousRoot, 'projects');
}

/** True when absPath is under nousRoot/projects (inclusive). */
export function isUnderProjectsRoot(nousRoot: string, absPath: string): boolean {
  const root = projectsRoot(nousRoot);
  const rel = relative(root, resolve(absPath));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/**
 * Resolve a relative or absolute path into nousRoot/projects.
 * Relative paths may be `projects/...` from nousRoot or relative to projects/.
 */
export function resolveEvidencePath(
  nousRoot: string,
  pathInput: string,
): { absolute: string | null; display: string | null; error?: string } {
  const raw = pathInput.trim();
  if (!raw) return { absolute: null, display: null, error: 'empty path' };

  const root = projectsRoot(nousRoot);
  let absolute: string;
  if (isAbsolute(raw)) {
    absolute = resolve(raw);
  } else {
    const normalized = raw.replace(/\\/g, '/');
    if (normalized === 'projects' || normalized.startsWith('projects/')) {
      absolute = resolve(nousRoot, normalized);
    } else {
      absolute = resolve(root, raw);
    }
  }

  if (!isUnderProjectsRoot(nousRoot, absolute)) {
    return {
      absolute: null,
      display: null,
      error: 'path must resolve under nousRoot/projects',
    };
  }

  const display = relative(nousRoot, absolute).replace(/\\/g, '/');
  return { absolute, display };
}

export function parseIsoDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function classifyFreshness(opts: {
  exists: boolean;
  isPromoted: boolean;
  referenceTime: Date | null;
  now: Date;
}): EvidenceFreshness {
  if (!opts.exists) return 'missing';
  if (!opts.isPromoted) return 'historical_only';
  if (!opts.referenceTime) return 'stale_risk';
  const age = opts.now.getTime() - opts.referenceTime.getTime();
  if (age > STALE_MS) return 'stale_risk';
  return 'fresh';
}

export function inferSourceTypeFromPath(displayPath: string | null): EvidenceSourceType {
  if (!displayPath) return 'unknown';
  const p = displayPath.replace(/\\/g, '/').toLowerCase();
  if (p.includes('/nous-workspace/plans/') && p.endsWith('.md')) return 'plan_md';
  if (p.includes('/runtime/evidence/composer/') && p.includes('/.registry/')) {
    // Registry paths are hints only. inspectPath verifies promotion against
    // the authoritative case manifest before returning sourceType=evidence.
    return 'composer_artifact';
  }
  if (p.includes('/runtime/evidence/')) return 'persisted_artifact';
  if (p.includes('/knowledge/')) return 'knowledge';
  return 'unknown';
}

export function recommendedCheckOrderFor(
  sourceType: EvidenceSourceType,
  opts?: { hasJobId?: boolean; claimHint?: 'code' | 'decision' | 'pass' | 'generic' },
): string[] {
  const hint = opts?.claimHint ?? 'generic';
  if (hint === 'decision' || sourceType === 'knowledge') {
    return ['quiet_decision_lookup', 'governance_memory_search'];
  }
  if (hint === 'pass' || (sourceType === 'composer_artifact' && opts?.hasJobId)) {
    return ['job_status', 'repo_status'];
  }
  if (hint === 'code' || sourceType === 'evidence' || sourceType === 'persisted_artifact') {
    return ['repo_status', 'repo_read_file'];
  }
  if (sourceType === 'plan_md') {
    return ['repo_status', 'governance_memory_search'];
  }
  if (sourceType === 'composer_artifact') {
    return ['repo_status', 'repo_read_file'];
  }
  return ['repo_status'];
}

function baseResult(
  partial: Partial<EvidenceInspectResult> &
    Pick<EvidenceInspectResult, 'freshness' | 'exists'> & {
      isPromoted?: boolean;
    },
  claimClass: EvidenceClaimClass,
): EvidenceInspectResult {
  const freshness = partial.freshness;
  const exists = partial.exists;
  const isPromoted =
    partial.isPromoted ??
    (partial.sourceType === 'evidence' ||
      partial.trustLabel === 'promoted' ||
      Boolean(partial.promotedAt));
  const maySupportClaim = computeMaySupportClaim({
    claimClass,
    exists,
    freshness,
    isPromoted,
  });

  const notes = [...(partial.notes ?? [])];
  if (claimClass === 'current_state') {
    notes.push('claimClass=current_state → maySupportClaim=false; live repo_* required before asserting now.');
  } else if (maySupportClaim) {
    notes.push('claimClass=historical/planning → maySupportClaim=true as supporting context only; mustRevalidate still required.');
  }

  return {
    ok: true,
    contract: EVIDENCE_INSPECT_CONTRACT,
    sourceType: partial.sourceType ?? 'unknown',
    freshness,
    claimClass,
    maySupportClaim,
    mustRevalidate: true,
    recommendedCheckOrder: partial.recommendedCheckOrder ?? ['repo_status'],
    exists,
    promotedAt: partial.promotedAt ?? null,
    path: partial.path ?? null,
    caseId: partial.caseId ?? null,
    artifactId: partial.artifactId ?? null,
    trustLabel: partial.trustLabel ?? null,
    notes,
    dualPromoteHint: DUAL_PROMOTE_HINT,
  };
}

function missingResult(
  notes: string[],
  ids: { caseId?: string | null; path?: string | null; artifactId?: string | null },
  claimClass: EvidenceClaimClass,
): EvidenceInspectResult {
  return baseResult(
    {
      sourceType: 'unknown',
      freshness: 'missing',
      isPromoted: false,
      recommendedCheckOrder: ['repo_status'],
      exists: false,
      promotedAt: null,
      path: ids.path ?? null,
      caseId: ids.caseId ?? null,
      artifactId: ids.artifactId ?? null,
      trustLabel: null,
      notes,
    },
    claimClass,
  );
}

function trustFromManifest(manifest: CaseManifest): string | null {
  const last = manifest.artifacts[manifest.artifacts.length - 1];
  return last?.trustLabel ?? (manifest.status === 'promoted' ? 'promoted' : null);
}

function inspectCase(
  deps: EvidenceInspectDeps,
  caseId: string,
  now: Date,
  claimClass: EvidenceClaimClass,
): EvidenceInspectResult {
  const manifest = deps.artifactRegistry.getCase(caseId);
  if (!manifest) {
    return missingResult([`composer case not found: ${caseId}`], { caseId }, claimClass);
  }

  const isPromoted = manifest.status === 'promoted' || Boolean(manifest.promotedAt);
  const sourceType: EvidenceSourceType = isPromoted ? 'evidence' : 'composer_artifact';
  const casePath =
    manifest.evidencePath ||
    join(
      deps.nousRoot,
      'projects',
      manifest.projectSlug || 'nous',
      'runtime',
      'evidence',
      'composer',
      '.registry',
      caseId,
    );
  const exists = existsSync(casePath);
  let mtime: Date | null = null;
  if (exists) {
    try {
      mtime = statSync(casePath).mtime;
    } catch {
      mtime = null;
    }
  }
  const promotedAt = manifest.promotedAt ?? null;
  const referenceTime = parseIsoDate(promotedAt) || mtime;
  const freshness = classifyFreshness({
    exists,
    isPromoted,
    referenceTime: exists ? referenceTime : null,
    now,
  });

  const notes: string[] = [
    `case status=${manifest.status}`,
    'mustRevalidate=true; this tool does not live-verify.',
  ];
  if (isPromoted) {
    notes.push('Promoted evidence is supporting context only — revalidate before asserting now.');
  } else {
    notes.push('Non-promoted composer draft is historical_only; do not treat as claim support.');
  }
  if (freshness === 'stale_risk') {
    notes.push('Reference time older than 7 days (or missing) → stale_risk.');
  }

  const display = exists
    ? relative(deps.nousRoot, resolve(casePath)).replace(/\\/g, '/')
    : (manifest.evidencePath ?? null);

  return baseResult(
    {
      sourceType,
      freshness,
      isPromoted,
      recommendedCheckOrder: recommendedCheckOrderFor(sourceType, {
        hasJobId: false,
        claimHint: 'code',
      }),
      exists,
      promotedAt,
      path: display,
      caseId,
      artifactId: null,
      trustLabel: trustFromManifest(manifest),
      notes,
    },
    claimClass,
  );
}

function inspectPath(
  deps: EvidenceInspectDeps,
  pathInput: string,
  now: Date,
  claimClass: EvidenceClaimClass,
): EvidenceInspectResult {
  const resolved = resolveEvidencePath(deps.nousRoot, pathInput);
  if (!resolved.absolute) {
    return missingResult(
      [resolved.error || 'invalid path', 'path must be under nousRoot/projects'],
      { path: pathInput },
      claimClass,
    );
  }

  const exists = existsSync(resolved.absolute);
  if (!exists) {
    return missingResult([`path not found: ${resolved.display}`], { path: resolved.display }, claimClass);
  }

  let mtime: Date | null = null;
  try {
    mtime = statSync(resolved.absolute).mtime;
  } catch {
    mtime = null;
  }

  const inferredSourceType = inferSourceTypeFromPath(resolved.display);
  const marker = resolved.display
    ?.replace(/\\/g, '/')
    .match(/\/\.registry\/([^/]+)\/evidence\/manifest\.json$/i);
  const caseId = marker?.[1] ?? null;
  const manifest = caseId
    ? deps.artifactRegistry.getCase(caseId)
    : null;
  const promotedAt = manifest?.promotedAt ?? null;
  const promotedTime = parseIsoDate(promotedAt);
  const evidencePath = manifest?.evidencePath
    ? resolve(deps.nousRoot, manifest.evidencePath)
    : null;
  const isPromoted = Boolean(
    caseId
    && manifest
    && manifest.caseId === caseId
    && manifest.status === 'promoted'
    && promotedTime
    && evidencePath === dirname(resolved.absolute),
  );
  const sourceType: EvidenceSourceType = isPromoted
    ? 'evidence'
    : inferredSourceType;
  const freshness = classifyFreshness({
    exists: true,
    isPromoted,
    referenceTime: isPromoted ? promotedTime : mtime,
    now,
  });

  const notes: string[] = [
    `sourceType inferred from path (${inferredSourceType})`,
    'mustRevalidate=true; this tool does not live-verify.',
  ];
  if (!isPromoted) {
    notes.push('Non-promoted path classified historical_only (or unknown); supporting claim requires promote + live checks.');
  }

  return baseResult(
    {
      sourceType,
      freshness,
      isPromoted,
      recommendedCheckOrder: recommendedCheckOrderFor(sourceType),
      exists: true,
      promotedAt: isPromoted ? promotedAt : null,
      path: resolved.display,
      caseId,
      artifactId: null,
      trustLabel: isPromoted && manifest
        ? trustFromManifest(manifest)
        : null,
      notes,
    },
    claimClass,
  );
}

function pathMatchesVerifiedArtifact(
  nousRoot: string,
  pathInput: string,
  pointer: string | null,
  projectSlug: string | undefined,
): boolean {
  const slug = typeof projectSlug === 'string' ? projectSlug.trim() : '';
  const artifact = pointer ? resolveCanonicalArtifactPointer(nousRoot, pointer, slug) : null;
  if (!artifact) return false;
  const resolved = resolveEvidencePath(nousRoot, pathInput);
  if (!resolved.absolute) return false;
  const rel = relative(artifact.absolute, resolve(resolved.absolute));
  return rel === '';
}

/** Resolve `nous://project/<slug>/(runtime|nous-workspace)/<encoded>` (or safe alias scheme) to a contained path. */
export function resolveCanonicalArtifactPointer(
  nousRoot: string,
  pointer: string,
  projectSlug: string,
): { absolute: string } | null {
  if (pointer.length > 2048 || /[\x00-\x1f\x7f]/.test(pointer)) return null;
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(projectSlug)) return null;
  const canonical = normalizeBrandPointer(pointer);
  if (!canonical) return null;
  const prefix = `${BRAND_SCHEME}project/${projectSlug}/`;
  if (!canonical.startsWith(prefix)) return null;
  const match = /^(runtime|nous-workspace)\/([^?#]+)$/.exec(canonical.slice(prefix.length));
  if (!match) return null;
  let relativePath: string;
  try {
    relativePath = decodeURIComponent(match[2]);
  } catch {
    return null;
  }
  if (
    !relativePath
    || relativePath.startsWith('/')
    || relativePath.startsWith('\\')
    || /[\x00-\x1f\x7f]/.test(relativePath)
    || relativePath.split(/[\\/]/).some((segment) => !segment || segment === '.' || segment === '..')
    || encodeURIComponent(relativePath) !== match[2]
  ) return null;
  const projectRoot = resolve(nousRoot, 'projects', projectSlug);
  const containedRoot = resolve(projectRoot, match[1]);
  const absolute = resolve(containedRoot, ...relativePath.split(/[\\/]/));
  const relKind = relative(containedRoot, absolute);
  const relProject = relative(projectRoot, absolute);
  if (
    !relKind || relKind.startsWith('..') || isAbsolute(relKind)
    || !relProject || relProject.startsWith('..') || isAbsolute(relProject)
  ) return null;
  try {
    const realTarget = realpathSync(absolute);
    let realProject: string;
    try {
      realProject = realpathSync(projectRoot);
    } catch {
      return null;
    }
    const realRel = relative(realProject, realTarget);
    if (!realRel || realRel === '..' || realRel.startsWith(`..${sep}`) || isAbsolute(realRel)) return null;
  } catch {
    // Missing bytes: keep the lexically contained candidate so inspect can fail closed.
  }
  return { absolute };
}

async function inspectArtifactId(
  deps: EvidenceInspectDeps,
  artifactId: string,
  now: Date,
  claimClass: EvidenceClaimClass,
  projectSlug?: string,
): Promise<EvidenceInspectResult> {
  const requestedSlug = typeof projectSlug === 'string' ? projectSlug.trim() : '';
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(requestedSlug)) {
    return missingResult(
      ['artifactId requires a bound projectSlug'],
      { artifactId },
      claimClass,
    );
  }
  if (!deps.lookupArtifact) {
    return missingResult(
      ['artifactId provided but no DB lookup available (soft-fail)'],
      { artifactId },
      claimClass,
    );
  }

  let row: DbArtifactLike | null = null;
  try {
    row = await deps.lookupArtifact(artifactId);
  } catch (err) {
    return missingResult(
      [`DB artifact lookup failed (soft-fail): ${err instanceof Error ? err.message : String(err)}`],
      { artifactId },
      claimClass,
    );
  }

  if (!row) {
    return missingResult([`artifact_registry row not found: ${artifactId}`], { artifactId }, claimClass);
  }
  if (row.projectSlug !== requestedSlug) {
    return missingResult(
      ['artifact projectSlug does not match requested projectSlug'],
      { artifactId },
      claimClass,
    );
  }
  if (row.lifecycleState !== 'promoted') {
    return missingResult(
      ['artifact lifecycle is not promoted'],
      { artifactId },
      claimClass,
    );
  }
  const contentId = typeof row.contentId === 'string' ? row.contentId.trim() : '';
  const algorithm = typeof row.digestAlgorithm === 'string' ? row.digestAlgorithm : null;
  const algorithmVersion = typeof row.digestAlgorithmVersion === 'string' ? row.digestAlgorithmVersion : null;
  const legacyNullContentId = !contentId;
  if (contentId) {
    if (!algorithm || !algorithmVersion) {
      return missingResult(
        ['artifact content identity algorithm missing'],
        { artifactId },
        claimClass,
      );
    }
    if (algorithm !== ARTIFACT_DIGEST_ALGORITHM || algorithmVersion !== ARTIFACT_DIGEST_ALGORITHM_VERSION) {
      return missingResult(
        ['artifact digest algorithm is not sha256 v1'],
        { artifactId },
        claimClass,
      );
    }
  } else if (algorithm || algorithmVersion) {
    if (algorithm !== ARTIFACT_DIGEST_ALGORITHM || algorithmVersion !== ARTIFACT_DIGEST_ALGORITHM_VERSION) {
      return missingResult(
        ['artifact digest algorithm is not sha256 v1'],
        { artifactId },
        claimClass,
      );
    }
  }

  const pointer = typeof row.path === 'string' ? row.path : '';
  const resolved = resolveCanonicalArtifactPointer(deps.nousRoot, pointer, requestedSlug);
  if (!resolved) {
    return missingResult(
      ['artifact pointer is not a contained canonical project pointer'],
      { artifactId, path: pointer || null },
      claimClass,
    );
  }

  let bytes: Buffer;
  let mtime: Date | null = null;
  try {
    const st = lstatSync(resolved.absolute);
    if (!st.isFile() || st.isSymbolicLink()) {
      return missingResult(
        ['artifact path is not a regular file'],
        { artifactId, path: pointer },
        claimClass,
      );
    }
    mtime = st.mtime;
    bytes = readFileSync(resolved.absolute);
  } catch {
    return missingResult(
      ['artifact bytes missing'],
      { artifactId, path: pointer },
      claimClass,
    );
  }

  if (
    typeof row.digest !== 'string'
    || !verifyArtifactContent(bytes, { digest: row.digest, sizeBytes: Number(row.sizeBytes) })
  ) {
    return missingResult(
      ['artifact digest or byte count mismatch'],
      { artifactId, path: pointer },
      claimClass,
    );
  }

  const promotedAt = row.promotedAt ?? null;
  const referenceTime =
    parseIsoDate(promotedAt) ||
    mtime ||
    parseIsoDate(row.updatedAt) ||
    parseIsoDate(row.createdAt);
  const freshness = classifyFreshness({
    exists: true,
    isPromoted: true,
    referenceTime,
    now,
  });
  const sourceType: EvidenceSourceType = 'evidence';
  const notes: string[] = [
    `persisted artifact lifecycle_state=${row.lifecycleState ?? 'unknown'}`,
    'mustRevalidate=true; this tool does not live-verify.',
    'DB persisted rows are not promoted via promote_to_evidence.',
  ];
  if (legacyNullContentId) {
    notes.push('legacy null content_id: bytes verified without content identity claimed');
  }

  return baseResult(
    {
      sourceType,
      freshness,
      isPromoted: true,
      recommendedCheckOrder: recommendedCheckOrderFor(sourceType, { claimHint: 'code' }),
      exists: true,
      promotedAt,
      path: pointer,
      caseId: null,
      artifactId,
      trustLabel: typeof row.metadata?.trustLabel === 'string' ? row.metadata.trustLabel : 'promoted',
      notes,
    },
    claimClass,
  );
}

function annotateProjectSlug(result: EvidenceInspectResult, projectSlug: string | undefined): EvidenceInspectResult {
  if (projectSlug) result.notes.push(`projectSlug scope hint: ${projectSlug}`);
  return result;
}

/**
 * Inspect evidence/artifact freshness. Requires at least one of caseId, path, artifactId.
 * A supplied artifactId is never ignored: mixed path/case refs fail closed unless they
 * match the verified canonical artifact pointer.
 */
export async function inspectEvidence(
  input: EvidenceInspectInput,
  deps: EvidenceInspectDeps,
): Promise<EvidenceInspectResult> {
  const now = deps.now ?? new Date();
  const claimClass = normalizeClaimClass(input.claimClass);
  const caseId = typeof input.caseId === 'string' ? input.caseId.trim() : '';
  const path = typeof input.path === 'string' ? input.path.trim() : '';
  const artifactId = typeof input.artifactId === 'string' ? input.artifactId.trim() : '';

  if (!caseId && !path && !artifactId) {
    return missingResult(
      ['at least one of caseId, path, or artifactId is required'],
      { caseId: null, path: null, artifactId: null },
      claimClass,
    );
  }

  if (artifactId) {
    if (caseId) {
      return annotateProjectSlug(
        missingResult(
          ['caseId and artifactId cannot be combined; no shared identity'],
          { path: path || null, caseId, artifactId },
          claimClass,
        ),
        input.projectSlug,
      );
    }
    const artifactResult = await inspectArtifactId(deps, artifactId, now, claimClass, input.projectSlug);
    if (!artifactResult.exists) {
      if (path) artifactResult.notes.unshift(`also checked path: ${path}`);
      return annotateProjectSlug(artifactResult, input.projectSlug);
    }
    if (path && !pathMatchesVerifiedArtifact(deps.nousRoot, path, artifactResult.path, input.projectSlug)) {
      return annotateProjectSlug(
        missingResult(
          ['supplied path does not match verified artifact pointer'],
          { path, caseId: null, artifactId },
          claimClass,
        ),
        input.projectSlug,
      );
    }
    return annotateProjectSlug(artifactResult, input.projectSlug);
  }

  if (caseId) {
    const caseResult = inspectCase(deps, caseId, now, claimClass);
    if (caseResult.exists) {
      if (path) {
        const pathResult = inspectPath(deps, path, now, claimClass);
        if (!pathResult.exists) {
          caseResult.notes.push(`also checked path (missing): ${path}`);
        } else if (pathResult.path) {
          caseResult.notes.push(`also resolved path: ${pathResult.path}`);
        }
      }
      return annotateProjectSlug(caseResult, input.projectSlug);
    }

    if (path) {
      const pathResult = inspectPath(deps, path, now, claimClass);
      pathResult.notes.unshift(
        `composer case not found: ${caseId}; ${
          pathResult.exists ? 'resolved via path fallback' : 'path also missing'
        }`,
      );
      if (pathResult.exists) pathResult.caseId = caseId;
      return annotateProjectSlug(pathResult, input.projectSlug);
    }

    return annotateProjectSlug(caseResult, input.projectSlug);
  }

  return annotateProjectSlug(inspectPath(deps, path, now, claimClass), input.projectSlug);
}
