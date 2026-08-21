import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { mcpGraphifyStatus } from '../integrations/graphify.js';
import { recallActiveDecisionAuthorities } from '../lifecycle/decision-invalidation-worker.js';
import {
  inspectEvidence,
  isUnderProjectsRoot,
  resolveCanonicalArtifactPointer,
  resolveEvidencePath,
  type DbArtifactLike,
  type EvidenceInspectDeps,
  type EvidenceInspectInput,
} from '../persistence/evidence-inspect.js';
import { repoFileSize, repoHead, repoReadFileBytes } from '../security/repo-tools.js';
import {
  computeResumeDigest,
  RESUME_CAPSULE_INTEGRITY_KIND,
  RESUME_CAPSULE_VERSION,
  type ResumeCapsuleV1,
  type ResumeDependency,
  type ResumeDependencyKind,
  type ResumeObservableKind,
} from './context-lock.js';
import type { ResumeProbes } from './resume-verifier.js';

export const MAX_RESUME_FILES = 100;
export const MAX_RESUME_EVIDENCE_SOURCES = 100;
export const MAX_RESUME_ACTIVE_DECISIONS = 100;
export const MAX_RESUME_FILE_BYTES = 1024 * 1024;
export const MAX_RESUME_TOTAL_FILE_BYTES = 10 * 1024 * 1024;
const SHA256_RE = /^[0-9a-f]{64}$/i;

type QueryClient = {
  query(sql: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }>;
};

export type ResumeEvidenceSource = {
  input: EvidenceInspectInput;
  deps: EvidenceInspectDeps;
};

/** Trusted internal inputs only. This type is deliberately absent from MCP schemas. */
export type ResumeProviderInput = {
  observedAt: string;
  plan?: { planId: string; planVersion: string };
  decisionAuthority?: { projectId: string; databaseUrl?: string; client?: QueryClient };
  repo?: { cwd: string; files?: string[] };
  /** Opaque identity supplied by the host that owns the worktree; never inferred. */
  worktreeIdentity?: string;
  evidence?: ResumeEvidenceSource[];
  graphify?: { nousRoot: string; projectSlug: string };
};

function canonical(value: unknown): string {
  return JSON.stringify(value);
}

function normalizeFilePath(path: unknown): string | null {
  return typeof path === 'string'
    ? path.replace(/\\/g, '/').replace(/^\.\//, '')
    : null;
}

function safeFiles(files: unknown): string[] | null {
  if (!Array.isArray(files) || files.length === 0 || files.length > MAX_RESUME_FILES) return null;
  const parsed = files.map(normalizeFilePath);
  if (parsed.some((path) => path === null)) return null;
  const normalized = [...new Set(parsed as string[])].sort();
  return normalized.length > 0 && normalized.length <= MAX_RESUME_FILES && normalized.every(Boolean)
    ? normalized
    : null;
}

function observedAt(input: ResumeProviderInput): string | null {
  return Number.isFinite(Date.parse(input.observedAt)) ? input.observedAt : null;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function planDependency(input: ResumeProviderInput): ResumeDependency | null {
  const planId = text(input.plan?.planId);
  const planVersion = text(input.plan?.planVersion);
  const timestamp = observedAt(input);
  if (!planId || !planVersion || !timestamp) return null;
  return {
    kind: 'plan_version',
    ref: planId,
    digest: computeResumeDigest(canonical([planId, planVersion])),
    observedAt: timestamp,
  };
}

export function hasExplicitDecisionAuthoritySource(
  source: ResumeProviderInput['decisionAuthority'],
): boolean {
  return Boolean(source?.client || text(source?.databaseUrl));
}

async function decisionDependency(input: ResumeProviderInput): Promise<ResumeDependency | null> {
  const source = input.decisionAuthority;
  const projectId = text(source?.projectId);
  if (!source || !projectId || !hasExplicitDecisionAuthoritySource(source)) return null;
  const recalled = await recallActiveDecisionAuthorities({ ...source, projectId });
  if (
    !recalled.ok
    || recalled.authorities.length === 0
    || recalled.authorities.length > MAX_RESUME_ACTIVE_DECISIONS
  ) return null;
  const rows = recalled.authorities
    .map((item) => [
      item.decisionId,
      item.eventId,
      item.state,
      item.supersedesDecisionId,
      item.supersededByDecisionId,
      item.rationale,
    ])
    .sort((left, right) => canonical(left) < canonical(right) ? -1 : canonical(left) > canonical(right) ? 1 : 0);
  return {
    kind: 'decision_authority',
    ref: projectId,
    digest: computeResumeDigest(canonical(rows)),
    observedAt: input.observedAt,
  };
}

function canonicalRepoRoot(cwd: unknown): string | null {
  if (typeof cwd !== 'string' || !cwd) return null;
  try {
    const root = execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd,
      encoding: 'utf8',
      timeout: 8000,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return root ? realpathSync(root).replace(/\\/g, '/') : null;
  } catch {
    return null;
  }
}

function headDependency(input: ResumeProviderInput): ResumeDependency | null {
  const cwd = text(input.repo?.cwd);
  const identity = text(input.worktreeIdentity);
  const timestamp = observedAt(input);
  if (!cwd || !identity || !timestamp) return null;
  const root = canonicalRepoRoot(cwd);
  const head = repoHead(cwd);
  return root && head
    ? {
        kind: 'git_head',
        ref: `${root}@${identity}`,
        digest: computeResumeDigest(canonical([root, identity, head.toLowerCase()])),
        observedAt: timestamp,
      }
    : null;
}

function worktreeDependency(input: ResumeProviderInput): ResumeDependency | null {
  const identity = text(input.worktreeIdentity);
  const timestamp = observedAt(input);
  return identity && timestamp
    ? { kind: 'worktree', ref: 'host', digest: computeResumeDigest(identity), observedAt: timestamp }
    : null;
}

function fileDependencies(input: ResumeProviderInput): ResumeDependency[] | null {
  const repo = input.repo;
  const files = safeFiles(repo?.files);
  const cwd = text(repo?.cwd);
  const timestamp = observedAt(input);
  if (!cwd || !files || !timestamp) return null;
  const dependencies: ResumeDependency[] = [];
  let totalBytes = 0;
  for (const path of files) {
    const content = repoReadFileBytes(cwd, path, MAX_RESUME_FILE_BYTES);
    if (content === null) return null;
    totalBytes += content.byteLength;
    if (totalBytes > MAX_RESUME_TOTAL_FILE_BYTES) return null;
    dependencies.push({
      kind: 'files',
      ref: path,
      digest: createHash('sha256').update(content).digest('hex'),
      observedAt: timestamp,
    });
  }
  return dependencies;
}

function fileDependencyForRef(input: ResumeProviderInput, ref: string): ResumeDependency | null {
  const cwd = text(input.repo?.cwd);
  const timestamp = observedAt(input);
  const normalized = normalizeFilePath(ref);
  if (!cwd || !timestamp || !normalized || normalized !== ref) return null;
  const size = repoFileSize(cwd, ref);
  if (size === null) return null;
  const content = repoReadFileBytes(cwd, ref, MAX_RESUME_FILE_BYTES);
  return {
    kind: 'files',
    ref,
    digest: content
      ? createHash('sha256').update(content).digest('hex')
      : createHash('sha256')
          .update('\0nous-resume-bound-exceeded\0')
          .update(canonical([size]))
          .digest('hex'),
    observedAt: timestamp,
  };
}

function canonicalEvidenceProject(
  nousRoot: string,
  displayPath: string,
): string | null {
  const resolved = resolveEvidencePath(nousRoot, displayPath);
  if (!resolved.absolute) return null;
  try {
    const projectsRoot = realpathSync(resolve(nousRoot, 'projects'));
    const source = realpathSync(resolved.absolute);
    const sourceRel = relative(projectsRoot, source).replace(/\\/g, '/');
    return !sourceRel.startsWith('../')
      ? sourceRel.match(/^([^/]+)(?:\/|$)/)?.[1] ?? null
      : null;
  } catch {
    return null;
  }
}

function boundedEvidenceDigest(
  nousRoot: string,
  displayPath: string,
  onBoundExceeded = false,
): string | null {
  const resolved = resolveEvidencePath(nousRoot, displayPath);
  if (!resolved.absolute) return null;
  try {
    const projectsRoot = realpathSync(resolve(nousRoot, 'projects'));
    const source = realpathSync(resolved.absolute);
    const sourceRel = relative(projectsRoot, source);
    if (
      isAbsolute(sourceRel)
      || sourceRel === '..'
      || sourceRel.startsWith(`..${sep}`)
      || !isUnderProjectsRoot(nousRoot, source)
    ) return null;

    const paths: string[] = [];
    let boundExceeded = false;
    const visit = (path: string): boolean => {
      const direct = lstatSync(path);
      if (direct.isSymbolicLink()) return false;
      const canonical = realpathSync(path);
      const rel = relative(projectsRoot, canonical);
      if (isAbsolute(rel) || rel === '..' || rel.startsWith(`..${sep}`)) return false;
      if (direct.isDirectory()) {
        for (const name of readdirSync(canonical).sort()) {
          if (!visit(join(canonical, name))) return false;
        }
        return true;
      }
      if (!direct.isFile()) return false;
      if (direct.size > MAX_RESUME_FILE_BYTES) {
        boundExceeded = true;
        return false;
      }
      paths.push(canonical);
      if (paths.length > MAX_RESUME_FILES) {
        boundExceeded = true;
        return false;
      }
      return true;
    };
    if (!visit(source) || paths.length === 0) {
      return boundExceeded && onBoundExceeded
        ? computeResumeDigest(canonical(['bound_exceeded']))
        : null;
    }

    const hash = createHash('sha256');
    let totalBytes = 0;
    for (const path of paths.sort((left, right) => {
      const a = relative(source, left);
      const b = relative(source, right);
      return a < b ? -1 : a > b ? 1 : 0;
    })) {
      const bytes = readFileSync(path);
      totalBytes += bytes.byteLength;
      if (totalBytes > MAX_RESUME_TOTAL_FILE_BYTES) {
        return onBoundExceeded
          ? computeResumeDigest(canonical(['bound_exceeded']))
          : null;
      }
      hash.update(relative(source, path).replace(/\\/g, '/'));
      hash.update('\0');
      hash.update(bytes);
      hash.update('\0');
    }
    return hash.digest('hex');
  } catch {
    return null;
  }
}

async function evidenceDependency(
  source: ResumeEvidenceSource,
  observedAt: string,
  onBoundExceeded = false,
): Promise<ResumeDependency | null> {
  const expectedProject = text(source.input.projectSlug);
  if (!expectedProject) return null;

  const lookedUp: { row: DbArtifactLike | null } = { row: null };
  const deps: EvidenceInspectDeps = source.deps.lookupArtifact
    ? {
        ...source.deps,
        lookupArtifact: async (artifactId) => {
          lookedUp.row = await source.deps.lookupArtifact!(artifactId);
          return lookedUp.row;
        },
      }
    : source.deps;
  const result = await inspectEvidence(source.input, deps);
  if (!result.exists || result.sourceType !== 'evidence' || result.freshness !== 'fresh') return null;

  // artifactId results report a canonical `nous://project/<slug>/...` pointer; case/path
  // results report a projects-relative display path. Resolving the pointer against the
  // expected slug keeps containment and project scope bound to the same authority.
  const evidencePath = result.path
    ? result.artifactId
      ? resolveCanonicalArtifactPointer(source.deps.nousRoot, result.path, expectedProject)?.absolute ?? null
      : result.path
    : null;
  if (result.path && !evidencePath) return null;

  const caseProject = result.caseId
    ? text(source.deps.artifactRegistry.getCase(result.caseId)?.projectSlug)
    : null;
  const rowProject = text(lookedUp.row?.projectSlug);
  const pathProject = result.path
    ?.replace(/\\/g, '/')
    .match(/^projects\/([^/]+)\//)?.[1] ?? null;
  const canonicalProject = evidencePath
    ? canonicalEvidenceProject(source.deps.nousRoot, evidencePath)
    : null;
  const projectClaims = [caseProject, rowProject, pathProject, canonicalProject]
    .filter((claim): claim is string => Boolean(claim));
  if (!projectClaims.length || projectClaims.some((claim) => claim !== expectedProject)) return null;

  const artifactDigest = lookedUp.row?.lifecycleState === 'promoted'
    && typeof lookedUp.row.digest === 'string'
    && SHA256_RE.test(lookedUp.row.digest)
    ? lookedUp.row.digest.toLowerCase()
    : null;
  const contentDigest = evidencePath
    ? boundedEvidenceDigest(source.deps.nousRoot, evidencePath, onBoundExceeded)
    : null;
  // A registry digest authenticates metadata; resolvable bounded bytes remain mandatory.
  if (!contentDigest) return null;
  const durableDigest = computeResumeDigest(canonical([artifactDigest, contentDigest]));

  const ref = result.caseId
    ? `case:${result.caseId}`
    : result.artifactId
      ? `artifact:${result.artifactId}`
      : `path:${result.path}`;
  return {
    kind: 'evidence',
    ref,
    digest: computeResumeDigest(canonical([
      result.sourceType,
      result.freshness,
      result.path,
      result.promotedAt,
      result.trustLabel,
      durableDigest,
    ])),
    observedAt,
  };
}

async function resolveEvidenceSources(
  input: ResumeProviderInput,
  onBoundExceeded = false,
): Promise<Array<ResumeDependency | null> | null> {
  if (!input.evidence?.length || input.evidence.length > MAX_RESUME_EVIDENCE_SOURCES) return null;
  return Promise.all(
    input.evidence.map((source) => evidenceDependency(source, input.observedAt, onBoundExceeded)),
  );
}

function indexEvidenceByRef(
  resolved: Array<ResumeDependency | null> | null,
): Map<string, ResumeDependency | null> {
  const index = new Map<string, ResumeDependency | null>();
  if (!resolved) return index;
  for (const dependency of resolved) {
    if (!dependency) continue;
    index.set(dependency.ref, index.has(dependency.ref) ? null : dependency);
  }
  return index;
}

async function evidenceDependencies(
  input: ResumeProviderInput,
  onBoundExceeded = false,
): Promise<ResumeDependency[] | null> {
  const resolved = await resolveEvidenceSources(input, onBoundExceeded);
  if (!resolved || resolved.some((item) => item === null)) return null;
  const dependencies = resolved.sort(
    (left, right) => left!.ref < right!.ref ? -1 : left!.ref > right!.ref ? 1 : 0,
  ) as ResumeDependency[];
  return new Set(dependencies.map((item) => item.ref)).size === dependencies.length
    ? dependencies
    : null;
}

function graphifyDependency(input: ResumeProviderInput): ResumeDependency | null {
  const source = input.graphify;
  if (!source) return null;
  const status = mcpGraphifyStatus(source.nousRoot, source.projectSlug);
  if (!status.exists || status.freshness !== 'fresh') return null;
  try {
    const info = statSync(status.paths.graphPath);
    if (!info.isFile() || info.size > MAX_RESUME_FILE_BYTES) return null;
    const graphDigest = computeResumeDigest(readFileSync(status.paths.graphPath, 'utf8'));
    return {
      kind: 'graphify',
      ref: status.projectSlug,
      digest: computeResumeDigest(canonical([
        graphDigest,
        status.lastBuiltAt,
        status.nodes,
        status.edges,
        status.freshness,
        status.lifecycleStale ?? false,
      ])),
      observedAt: input.observedAt,
    };
  } catch {
    return null;
  }
}

async function dependenciesFor(input: ResumeProviderInput, kind: ResumeObservableKind): Promise<ResumeDependency[] | null> {
  switch (kind) {
    case 'plan_version': {
      const dependency = planDependency(input);
      return dependency ? [dependency] : null;
    }
    case 'decision_authority': {
      const dependency = await decisionDependency(input);
      return dependency ? [dependency] : null;
    }
    case 'git_head': {
      const dependency = headDependency(input);
      return dependency ? [dependency] : null;
    }
    case 'worktree': {
      const dependency = worktreeDependency(input);
      return dependency ? [dependency] : null;
    }
    case 'files': return fileDependencies(input);
    case 'evidence': return evidenceDependencies(input);
    case 'graphify': {
      const dependency = graphifyDependency(input);
      return dependency ? [dependency] : null;
    }
  }
}

/** Capture only dependencies that can be resolved now; absent authority is never fabricated. */
export async function captureResumeCapsule(input: ResumeProviderInput): Promise<ResumeCapsuleV1> {
  if (!observedAt(input)) {
    return {
      capsuleVersion: RESUME_CAPSULE_VERSION,
      coverage: [RESUME_CAPSULE_INTEGRITY_KIND],
      dependencies: [],
    };
  }
  const coverage: ResumeDependencyKind[] = [];
  const dependencies: ResumeDependency[] = [];
  for (const kind of ['plan_version', 'decision_authority', 'git_head', 'worktree', 'files', 'evidence', 'graphify'] as const) {
    try {
      const current = await dependenciesFor(input, kind);
      if (!current?.length) continue;
      coverage.push(kind);
      dependencies.push(...current);
    } catch {
      // Malformed or unavailable injected state omits only this claim.
    }
  }
  coverage.push(RESUME_CAPSULE_INTEGRITY_KIND);
  return { capsuleVersion: RESUME_CAPSULE_VERSION, coverage, dependencies };
}

/** Re-observe the same trusted sources used at capture time. */
export function buildResumeProbes(input: ResumeProviderInput): ResumeProbes {
  // One verify pass, one source-resolution. Authority is never reused across
  // buildResumeProbes() calls — the next pass re-reads live rows.
  let evidencePass: Promise<Map<string, ResumeDependency | null>> | null = null;
  const probes: ResumeProbes = {};
  for (const kind of ['plan_version', 'decision_authority', 'git_head', 'worktree', 'files', 'evidence', 'graphify'] as const) {
    probes[kind] = async (dependency) => {
      const direct = kind === 'files'
        ? fileDependencyForRef(input, dependency.ref)
        : kind === 'evidence'
          ? (await (evidencePass ??= resolveEvidenceSources(input, true).then(indexEvidenceByRef)))
            .get(dependency.ref) ?? null
          : null;
      const current = direct
        ? [direct]
        : kind === 'files' || kind === 'evidence'
          ? null
          : await dependenciesFor(input, kind);
      return current?.find((item) => item.ref === dependency.ref)?.digest ?? null;
    };
  }
  return probes;
}
