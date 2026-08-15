/**
 * Read-only evidence freshness gate (D-03 / D-04 / D-05).
 * Classifies path/case/artifact and recommends live check tools — does not verify "now".
 *
 * Contract: evidence_inspect/v1
 * - mustRevalidate always true
 * - claimClass default current_state → maySupportClaim always false
 * - historical/planning may set maySupportClaim only for promoted + fresh|stale_risk (supporting only)
 */

import { existsSync, statSync } from 'fs';
import { dirname, isAbsolute, join, relative, resolve } from 'path';
import type { ArtifactRegistry, CaseManifest } from './artifact-registry.js';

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
  'composer cases → promote_to_evidence(caseId); DB executor/advisor → HTTP promoteToKnowledge';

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
  lifecycleState?: string | null;
  promotedAt?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  projectSlug?: string | null;
  metadata?: Record<string, unknown> | null;
};

export type EvidenceInspectDeps = {
  hermesRoot: string;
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

function projectsRoot(hermesRoot: string): string {
  return resolve(hermesRoot, 'projects');
}

/** True when absPath is under hermesRoot/projects (inclusive). */
export function isUnderProjectsRoot(hermesRoot: string, absPath: string): boolean {
  const root = projectsRoot(hermesRoot);
  const rel = relative(root, resolve(absPath));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/**
 * Resolve a relative or absolute path into hermesRoot/projects.
 * Relative paths may be `projects/...` from hermesRoot or relative to projects/.
 */
export function resolveEvidencePath(
  hermesRoot: string,
  pathInput: string,
): { absolute: string | null; display: string | null; error?: string } {
  const raw = pathInput.trim();
  if (!raw) return { absolute: null, display: null, error: 'empty path' };

  const root = projectsRoot(hermesRoot);
  let absolute: string;
  if (isAbsolute(raw)) {
    absolute = resolve(raw);
  } else {
    const normalized = raw.replace(/\\/g, '/');
    if (normalized === 'projects' || normalized.startsWith('projects/')) {
      absolute = resolve(hermesRoot, normalized);
    } else {
      absolute = resolve(root, raw);
    }
  }

  if (!isUnderProjectsRoot(hermesRoot, absolute)) {
    return {
      absolute: null,
      display: null,
      error: 'path must resolve under hermesRoot/projects',
    };
  }

  const display = relative(hermesRoot, absolute).replace(/\\/g, '/');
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
  if (p.includes('assistant_knowledge') || p.includes('/knowledge/')) return 'knowledge';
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
      deps.hermesRoot,
      'projects',
      manifest.projectSlug || 'hermes',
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
    ? relative(deps.hermesRoot, resolve(casePath)).replace(/\\/g, '/')
    : (manifest.evidencePath ?? null);

  return baseResult(
    {
      sourceType,
      freshness,
      isPromoted,
      recommendedCheckOrder: recommendedCheckOrderFor(sourceType, {
        hasJobId: Boolean(manifest.jobId),
        claimHint: manifest.jobId ? 'pass' : 'code',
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
  const resolved = resolveEvidencePath(deps.hermesRoot, pathInput);
  if (!resolved.absolute) {
    return missingResult(
      [resolved.error || 'invalid path', 'path must be under hermesRoot/projects'],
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
    ? resolve(deps.hermesRoot, manifest.evidencePath)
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

async function inspectArtifactId(
  deps: EvidenceInspectDeps,
  artifactId: string,
  now: Date,
  claimClass: EvidenceClaimClass,
): Promise<EvidenceInspectResult> {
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

  const isPromoted = row.lifecycleState === 'promoted' || Boolean(row.promotedAt);
  const sourceType: EvidenceSourceType = isPromoted ? 'evidence' : 'persisted_artifact';
  let pathDisplay: string | null = row.path ?? null;
  let exists = false;
  let mtime: Date | null = null;

  if (row.path) {
    const resolved = resolveEvidencePath(deps.hermesRoot, row.path);
    if (resolved.absolute) {
      pathDisplay = resolved.display;
      exists = existsSync(resolved.absolute);
      if (exists) {
        try {
          mtime = statSync(resolved.absolute).mtime;
        } catch {
          mtime = null;
        }
      }
    } else {
      exists = existsSync(row.path);
      pathDisplay = row.path;
      if (exists) {
        try {
          mtime = statSync(row.path).mtime;
        } catch {
          mtime = null;
        }
      }
    }
  }

  const rowExists = true;
  const promotedAt = row.promotedAt ?? null;
  const referenceTime =
    parseIsoDate(promotedAt) ||
    mtime ||
    parseIsoDate(row.updatedAt) ||
    parseIsoDate(row.createdAt);

  const freshness = classifyFreshness({
    exists: rowExists,
    isPromoted,
    referenceTime,
    now,
  });

  const notes: string[] = [
    `persisted artifact lifecycle_state=${row.lifecycleState ?? 'unknown'}`,
    'mustRevalidate=true; this tool does not live-verify.',
    'DB executor/advisor rows promote via HTTP promoteToKnowledge, not promote_to_evidence.',
  ];
  if (!exists && row.path) {
    notes.push('DB row found but filesystem path missing or outside projects/.');
  }

  return baseResult(
    {
      sourceType,
      freshness,
      isPromoted,
      recommendedCheckOrder: recommendedCheckOrderFor(sourceType, { claimHint: 'code' }),
      exists: rowExists,
      promotedAt,
      path: pathDisplay,
      caseId: null,
      artifactId,
      trustLabel: typeof row.metadata?.trustLabel === 'string' ? row.metadata.trustLabel : (isPromoted ? 'promoted' : null),
      notes,
    },
    claimClass,
  );
}

/**
 * Inspect evidence/artifact freshness. Requires at least one of caseId, path, artifactId.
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
      if (artifactId) {
        caseResult.notes.push(
          `artifactId=${artifactId} ignored when caseId resolves (case takes precedence)`,
        );
      }
      if (input.projectSlug) {
        caseResult.notes.push(`projectSlug scope hint: ${input.projectSlug}`);
      }
      return caseResult;
    }

    // Case missing: fall through to path/artifact so promote+path checkpoints still resolve.
    // Keep case miss note on the eventual result.
    if (path) {
      const pathResult = inspectPath(deps, path, now, claimClass);
      pathResult.notes.unshift(
        `composer case not found: ${caseId}; ${
          pathResult.exists ? 'resolved via path fallback' : 'path also missing'
        }`,
      );
      if (pathResult.exists) {
        pathResult.caseId = caseId;
      }
      if (artifactId) {
        pathResult.notes.push(
          pathResult.exists
            ? `artifactId=${artifactId} ignored when path fallback resolves`
            : `also provided artifactId=${artifactId}`,
        );
      }
      if (input.projectSlug) {
        pathResult.notes.push(`projectSlug scope hint: ${input.projectSlug}`);
      }
      if (pathResult.exists) return pathResult;
      // path also missing — try artifactId before giving up
      if (artifactId) {
        const artifactResult = await inspectArtifactId(deps, artifactId, now, claimClass);
        artifactResult.notes.unshift(
          `composer case not found: ${caseId}; path missing; ${
            artifactResult.exists ? 'resolved via artifactId fallback' : 'artifactId also missing'
          }`,
        );
        if (artifactResult.exists) {
          artifactResult.caseId = caseId;
          if (path) artifactResult.notes.push(`also checked path (missing): ${path}`);
        }
        if (input.projectSlug) {
          artifactResult.notes.push(`projectSlug scope hint: ${input.projectSlug}`);
        }
        return artifactResult;
      }
      return pathResult;
    }

    if (artifactId) {
      const artifactResult = await inspectArtifactId(deps, artifactId, now, claimClass);
      artifactResult.notes.unshift(
        `composer case not found: ${caseId}; ${
          artifactResult.exists ? 'resolved via artifactId fallback' : 'artifactId also missing'
        }`,
      );
      if (artifactResult.exists) {
        artifactResult.caseId = caseId;
      }
      if (input.projectSlug) {
        artifactResult.notes.push(`projectSlug scope hint: ${input.projectSlug}`);
      }
      return artifactResult;
    }

    if (input.projectSlug) {
      caseResult.notes.push(`projectSlug scope hint: ${input.projectSlug}`);
    }
    return caseResult;
  }

  if (path) {
    const pathResult = inspectPath(deps, path, now, claimClass);
    if (!pathResult.exists && artifactId) {
      const artifactResult = await inspectArtifactId(deps, artifactId, now, claimClass);
      artifactResult.notes.unshift(
        `path missing: ${pathResult.path || path}; ${
          artifactResult.exists ? 'resolved via artifactId fallback' : 'artifactId also missing'
        }`,
      );
      if (input.projectSlug) {
        artifactResult.notes.push(`projectSlug scope hint: ${input.projectSlug}`);
      }
      return artifactResult;
    }
    if (artifactId) {
      pathResult.notes.push(`artifactId=${artifactId} ignored when path provided first`);
    }
    if (input.projectSlug) {
      pathResult.notes.push(`projectSlug scope hint: ${input.projectSlug}`);
    }
    return pathResult;
  }

  const artifactResult = await inspectArtifactId(deps, artifactId, now, claimClass);
  if (input.projectSlug) {
    artifactResult.notes.push(`projectSlug scope hint: ${input.projectSlug}`);
  }
  return artifactResult;
}
