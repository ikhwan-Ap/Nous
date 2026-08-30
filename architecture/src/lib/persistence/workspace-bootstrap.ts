/**
 * workspace-bootstrap.ts — Task #308 startup registration slice.
 *
 * Resolves the process cwd to a canonical project source root, derives a
 * bounded slug, and — after an exact registration lookup — either returns
 * the existing registration with ZERO writes or calls ensureProject once and
 * persists the minimal runtime profile mapping (slug → canonical root).
 *
 * Kept deliberately free of framework/detection signatures: those arrive in
 * Task #309 (polyglot profiling). This module never touches PostgreSQL itself;
 * every DB/git/ensure/profile behavior is injectable for deterministic tests.
 */

import { execFileSync } from 'child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'fs';
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'path';
import { normalizeProjectSlug } from './project-ensure.js';
import { detectProjectProfile, isProfileDigestChanged, DETECTOR_VERSION } from './project-profile-detector.js';
import type { ProjectProfileResult } from './project-profile-detector.js';

export const WORKSPACE_BOOTSTRAP_CONTRACT = 'workspace_bootstrap/v1' as const;

export type WorkspaceRegistration = {
  slug: string;
  /** Canonical (realpath'd) source root, stored with forward slashes. */
  sourceRoot: string;
  /** Detector version at registration time. */
  detectorVersion?: string;
  /** Profile digest at registration time. */
  profileDigest?: string;
};

export type WorkspaceBootstrapDeps = {
  /** Resolve a directory to its canonical git toplevel; null when unavailable. */
  resolveGitRoot: (cwd: string) => Promise<string | null>;
  /**
   * Lookup registration by slug AND canonical profile/source root.
   * Must return the stored canonical root (not the caller-supplied one) so the
   * bootstrap can detect slug→root conflicts. null means "absent".
   */
  lookupRegistration: (args: {
    slug: string;
    canonicalRoot: string;
    nousRoot: string;
  }) => Promise<WorkspaceRegistration | null>;
  /**
   * Delegate to the existing ensureProject once, with the normalized slug and
   * canonical source root. Must NOT be called on replay.
   */
  ensureProject?: (input: {
    slug: string;
    displayName?: string;
    sourceRoot?: string;
  }) => Promise<{ ok: true; created: boolean; slug: string }>;
  /** Persist the minimal runtime profile mapping used for later projectRoot resolution. */
  writeProfile?: (args: {
    nousRoot: string;
    slug: string;
    name: string;
    root: string;
    profile?: ProjectProfileResult;
  }) => string;
};

export type WorkspaceBootstrapInput = {
  /** Starting directory, typically process.cwd(). Must exist. */
  cwd: string;
  nousRoot: string;
  /**
   * Explicitly declared project source root (NOUS_PROJECT_ROOT or similar).
   *
   * WHY THIS EXISTS. A coding host runs with its cwd set to the Nous checkout —
   * that is where the operator opened it — while the project it manages is a
   * sibling. Deriving the root from cwd therefore yields the Nous checkout,
   * which step 3 refuses, leaving the host unable to manage any project at all.
   *
   * WHAT IT DOES NOT DO. The declaration replaces cwd/git-root DERIVATION only.
   * It is not an exemption: the declared root is canonicalized and then passes
   * through the same existence, nous-internal, and containment guards as a
   * derived one, so it can never name the Nous checkout or escape the allowed
   * workspace roots.
   */
  projectRoot?: string;
  /**
   * Narrow opt-in for Nous's own project-local host. This admits only the exact
   * Nous root with the explicit slug `nous`; descendants and every other slug
   * remain internal and refused. It changes repository binding, not K1 evidence
   * eligibility, so governance files are never auto-promoted as knowledge.
   */
  allowNousSelfProject?: boolean;
  /** Explicit slug (NOUS_PROJECT_SLUG or similar). Wins over derived slug. */
  explicitSlug?: string;
  /** Explicit allowed workspace roots. Defaults to the parent of nousRoot. */
  allowedWorkspaceRoots?: string[];
  deps?: Partial<WorkspaceBootstrapDeps>;
};

export type WorkspaceBootstrapResult =
  | {
      ok: true;
      slug: string;
      sourceRoot: string;
      created: boolean;
      replayed: boolean;
      contract: typeof WORKSPACE_BOOTSTRAP_CONTRACT;
    }
  | { ok: false; error: string };

function canonicalPath(p: string): string {
  return realpathSync(p);
}

/**
 * True when `child` is inside `parent` after realpath normalization.
 * `path.relative` never returns a leading `..` for contained paths, and we
 * treat a same-root relative of '' / '.' as contained. Windows case/separator
 * differences are absorbed by resolving + relativizing before comparison.
 */
export function isPathInside(child: string, parent: string): boolean {
  const c = resolve(child);
  const p = resolve(parent);
  const rel = relative(p, c);
  if (rel === '') return true;
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return false;
  return true;
}

/** Nous itself and any descendant (e.g. architecture/src) are never project sources. */
function isNousInternal(target: string, nousRoot: string): boolean {
  const rel = relative(resolve(nousRoot), target);
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel));
}

/**
 * Canonical roots are identical after resolving both; containment is NOT
 * equality — a slug mapped to a child/parent of a different tree must fail.
 */
function sameCanonicalRoot(a: string, b: string): boolean {
  return resolve(a) === resolve(b);
}

/** Conservative default git-root resolution: `git rev-parse --show-toplevel`. */
export function resolveGitRootDefault(cwd: string): Promise<string | null> {
  return Promise.resolve().then(() => {
    try {
      if (!existsSync(cwd)) return null;
      const out = execFileSync('git', ['rev-parse', '--show-toplevel'], {
        cwd,
        encoding: 'utf8',
        timeout: 8000,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      const trimmed = out.trim();
      if (!trimmed) return null;
      const canonical = canonicalPath(trimmed);
      return existsSync(canonical) ? canonical : null;
    } catch {
      return null;
    }
  });
}

function slugFromCanonicalRoot(root: string): string {
  const base = basename(root);
  const candidate = base
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    || 'project';
  return normalizeProjectSlug(candidate);
}

/**
 * Minimal default profile writer. Writes identity mapping plus optional
 * bounded polyglot profile fields (detectorVersion, profileDigest, languages,
 * frameworks, markers, excludes). The existing domain.ts mergeRuntimeProfiles
 * reads `{ slug, root }` plus optional extras; this writer emits the full
 * bounded profile when available during detection.
 */
export function writeMinimalRuntimeProfile(nousRoot: string, input: { slug: string; name: string; root: string; profile?: ProjectProfileResult }): string {
  const file = resolve(
    nousRoot,
    'projects',
    input.slug,
    'runtime',
    'profile.json',
  );
  mkdirSync(dirname(file), { recursive: true });
  const payload: Record<string, unknown> = {
    slug: input.slug,
    name: input.name,
    root: input.root.replace(/\\/g, '/'),
    rootMode: 'external-readonly',
    updatedAt: new Date().toISOString(),
  };
  if (input.profile) {
    payload.detectorVersion = input.profile.detectorVersion;
    payload.profileDigest = input.profile.profileDigest;
    payload.languages = input.profile.languages;
    payload.frameworks = input.profile.frameworks;
    payload.markers = input.profile.markers;
    payload.excludes = input.profile.excludes;
    payload.truncated = input.profile.truncated;
    payload.truncatedReasons = input.profile.truncatedReasons;
  }
  writeFileSync(
    file,
    JSON.stringify(payload, null, 2) + '\n',
    'utf8',
  );
  return file;
}

/**
 * Production registration lookup: the runtime profile mapping is the same
 * store domain.ts mergeRuntimeProfiles reads for later projectRoot resolution.
 * Reads by slug first, then confirms the stored canonical root matches the
 * canonical startup root — so a slug mapped to a different tree fails closed.
 * File-only, no PostgreSQL (the DB seam remains for Task #309+).
 */
export function lookupRuntimeProfileRegistration(args: {
  slug: string;
  canonicalRoot: string;
  nousRoot: string;
}): Promise<WorkspaceRegistration | null> {
  return Promise.resolve().then(() => {
    try {
      const file = resolve(args.nousRoot, 'projects', args.slug, 'runtime', 'profile.json');
      if (!existsSync(file)) return null;
      const profile = JSON.parse(readFileSync(file, 'utf8')) as {
        slug?: string;
        root?: string;
      };
      if (profile.slug !== args.slug || !profile.root) return null;
      return { slug: args.slug, sourceRoot: profile.root };
    } catch {
      return null;
    }
  });
}

export function createDefaultWorkspaceBootstrapDeps(nousRoot: string): WorkspaceBootstrapDeps {
  return {
    resolveGitRoot: resolveGitRootDefault,
    lookupRegistration: (args) => lookupRuntimeProfileRegistration(args),
    ensureProject: async (input) => {
      const { ensureProject } = await import('./project-ensure.js');
      return ensureProject(
        {
          slug: input.slug,
          displayName: input.displayName,
          sourceRoot: input.sourceRoot,
        },
        { nousRoot },
      );
    },
    writeProfile: (args) => writeMinimalRuntimeProfile(args.nousRoot, args),
  };
}

export async function bootstrapWorkspace(input: WorkspaceBootstrapInput): Promise<WorkspaceBootstrapResult> {
  let nousRoot: string;
  try {
    // Every later source root is canonicalized. Canonicalize Nous itself once as
    // well, or a junction/symlink makes the self-project equality and internal
    // containment guards compare a real path against an alias and fail open.
    nousRoot = canonicalPath(input.nousRoot);
  } catch {
    return { ok: false, error: 'workspace_root_unresolvable' };
  }
  const cwd = resolve(input.cwd);
  const allowedRoots = (input.allowedWorkspaceRoots ?? [resolve(nousRoot, '..')])
    .map((r) => resolve(r));
  const deps: WorkspaceBootstrapDeps = {
    ...createDefaultWorkspaceBootstrapDeps(nousRoot),
    ...(input.deps ?? {}),
  };

  try {
    // 1. cwd must exist before any git/ensure/profile work.
    if (!existsSync(cwd) || !statSync(cwd).isDirectory()) {
      return { ok: false, error: 'workspace_cwd_missing' };
    }

    // 2. Canonical source root. A declared root replaces derivation entirely —
    // consulting git under a cwd that is the Nous checkout would only produce
    // the root step 3 refuses. Every guard below still applies to it.
    // Resolved against nousRoot, never cwd: a launching host's working
    // directory is not a documented guarantee, and `../sibling` must designate
    // the same directory no matter where the server was started from.
    const declaredRoot = input.projectRoot?.trim() ? resolve(nousRoot, input.projectRoot) : null;
    const candidateRoot = declaredRoot ?? ((await deps.resolveGitRoot(cwd)) ?? cwd);
    if (!existsSync(candidateRoot) || !statSync(candidateRoot).isDirectory()) {
      return { ok: false, error: 'workspace_cwd_missing' };
    }
    let canonicalRoot: string;
    try {
      canonicalRoot = canonicalPath(candidateRoot);
    } catch {
      return { ok: false, error: 'workspace_root_unresolvable' };
    }

    // 3. Nous itself/descendants are never project sources by default. The one
    // narrow exception binds Nous's own project-local host to the exact checkout:
    // explicit opt-in + exact root + exact slug. It does not widen K1 eligibility.
    const selfProject = input.allowNousSelfProject === true
      && sameCanonicalRoot(canonicalRoot, nousRoot)
      && input.explicitSlug?.trim() === 'nous';
    if (isNousInternal(canonicalRoot, nousRoot) && !selfProject) {
      return { ok: false, error: 'workspace_nous_internal' };
    }

    // 4. Allowed workspace roots (realpath containment, symlink escapes rejected).
    let contained = false;
    for (const allowed of allowedRoots) {
      if (!existsSync(allowed)) continue;
      const canonicalAllowed = canonicalPath(allowed);
      if (isPathInside(canonicalRoot, canonicalAllowed)) {
        contained = true;
        break;
      }
    }
    if (!contained) {
      return { ok: false, error: 'workspace_root_out_of_scope' };
    }

    // 5. Bounded slug: explicit env slug wins and is validated.
    const slug = input.explicitSlug?.trim()
      ? normalizeProjectSlug(input.explicitSlug)
      : slugFromCanonicalRoot(canonicalRoot);

    // 6. Exact registration lookup BEFORE any mutation.
    const existing = await deps.lookupRegistration({
      slug,
      canonicalRoot,
      nousRoot,
    });
    if (existing) {
      const storedCanonical = resolve(existing.sourceRoot);
      if (existing.slug !== slug || !sameCanonicalRoot(storedCanonical, canonicalRoot)) {
        return { ok: false, error: 'workspace_slug_root_conflict' };
      }
      // Semantic replay: detect current bounded profile, compare digest/version.
      // Unchanged profile → ZERO writes; changed profile → ONE profile-only write.
      const currentProfile = detectProjectProfile(canonicalRoot);
      const hasStoredProfile = existing.detectorVersion !== undefined
        || existing.profileDigest !== undefined;
      const versionChanged = hasStoredProfile
        && existing.detectorVersion !== currentProfile.detectorVersion;
      const digestChanged = hasStoredProfile
        && isProfileDigestChanged(existing.profileDigest, currentProfile.profileDigest);
      if (!versionChanged && !digestChanged) {
        // Exact match (or no prior profile info): ZERO ensure + ZERO profile writes.
        return {
          ok: true,
          slug,
          sourceRoot: canonicalRoot,
          created: false,
          replayed: true,
          contract: WORKSPACE_BOOTSTRAP_CONTRACT,
        };
      }
      // Profile changed: write once, zero ensureProject/DB writes.
      deps.writeProfile?.({
        nousRoot,
        slug,
        name: slug,
        root: canonicalRoot,
        profile: currentProfile,
      });
      return {
        ok: true,
        slug,
        sourceRoot: canonicalRoot,
        created: false,
        replayed: true,
        contract: WORKSPACE_BOOTSTRAP_CONTRACT,
      };
    }

    // 7. Absent: ensure once, then persist the minimal runtime profile mapping.
    const ensure = await deps.ensureProject?.({
      slug,
      sourceRoot: canonicalRoot,
    });
    if (!ensure || ensure.ok !== true) {
      return { ok: false, error: 'workspace_ensure_failed' };
    }

    deps.writeProfile?.({
      nousRoot,
      slug,
      name: slug,
      root: canonicalRoot,
    });

    return {
      ok: true,
      slug,
      sourceRoot: canonicalRoot,
      created: ensure.created === true,
      replayed: false,
      contract: WORKSPACE_BOOTSTRAP_CONTRACT,
    };
  } catch (error) {
    // normalizeProjectSlug / validate errors surface as stable codes.
    const msg = error instanceof Error ? error.message : String(error);
    if (/invalid slug/.test(msg)) return { ok: false, error: 'workspace_invalid_slug' };
    if (/slug is required/.test(msg)) return { ok: false, error: 'workspace_invalid_slug' };
    return { ok: false, error: 'workspace_bootstrap_failed' };
  }
}
