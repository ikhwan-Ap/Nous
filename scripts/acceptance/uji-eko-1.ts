#!/usr/bin/env tsx
/**
 * UJI EKO-1 corpus baseline.
 *
 * This is intentionally an acceptance command, not an ordinary test suite: it
 * inventories a real registered project's ignored runtime/workspace corpus and
 * may only proceed with a fresh guarded acceptance database. The scanner never
 * persists artifact bodies; it produces pointer/digest/class/freshness/summary
 * candidates only. It fails closed until the production artifact-pointer seam
 * exists, rather than creating a second authority table or faking a PASS.
 */
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateAcceptanceDatabaseUrl } from './guard.js';
import { containsBareSecret, redactSecrets } from '../../architecture/src/lib/security/redaction.js';

export const UJI_EKO_VERSION = '1' as const;
export const MAX_UJI_ARTIFACT_BYTES = 256 * 1024;
export const MAX_UJI_SUMMARY_CHARS = 500;
export const UJI_STALE_RISK_MS = 30 * 24 * 60 * 60 * 1000;

export type UjiRootKind = 'runtime' | 'nous-workspace';
export type UjiRoot = { kind: UjiRootKind; path: string };
export type UjiArtifactClass =
  | 'canonical_report'
  | 'verified_manifest'
  | 'current_plan'
  | 'checkpoint'
  | 'migration_test_summary'
  | 'resolving_pointer';
export type UjiArtifactReason =
  | 'eligible'
  | 'excluded_worktree'
  | 'excluded_apply_kit'
  | 'excluded_test_probe'
  | 'excluded_raw_run'
  | 'excluded_tool_output'
  | 'excluded_transcript'
  | 'excluded_prompt'
  | 'excluded_stdout_stderr'
  | 'excluded_binary'
  | 'excluded_sqlite'
  | 'excluded_quarantine'
  | 'excluded_credentials'
  | 'superseded'
  | 'superseded_duplicate'
  | 'redaction_required'
  | 'bounds_exceeded'
  | 'noncanonical';
export type UjiFreshness = 'current' | 'stale_risk';

export type UjiCorpusEntry = {
  pointer: string;
  root: UjiRootKind;
  relativePath: string;
  digest?: string;
  byteSize: number;
  classification?: UjiArtifactClass;
  freshness: UjiFreshness;
  status: 'eligible' | 'rejected';
  reason: UjiArtifactReason;
  boundedSummary?: string;
};

export type UjiCorpusMetrics = {
  corpusScanned: number;
  eligible: number;
  rejected: number;
  deduped: number;
};

export type UjiCorpusScan = {
  schemaVersion: typeof UJI_EKO_VERSION;
  status: 'scanned';
  projectSlug: string;
  roots: UjiRootKind[];
  generatedAt: string;
  entries: UjiCorpusEntry[];
  metrics: UjiCorpusMetrics;
};

export type UjiProductionSeams = {
  status: 'ready' | 'blocked';
  artifactPointerRegistration: boolean;
  memoryRetain: boolean;
  milestoneProjection: boolean;
  retentionProjection: boolean;
  resumeProjection: boolean;
  resumeRenderer: boolean;
  missing: string[];
};

export type UjiFixedAssertion = {
  id: 'exact_pointer_recall' | 'current_plan_continuity' | 'superseded_authority_exclusion' | 'irrelevant_noise_rejection' | 'missing_evidence_honesty';
  status: 'blocked' | 'not_run' | 'pass' | 'fail';
  detail: string;
};

export type UjiRunReport = {
  schemaVersion: typeof UJI_EKO_VERSION;
  status: 'blocked' | 'acceptance_pass' | 'acceptance_fail';
  acceptance: 'non_acceptance' | 'baseline';
  generatedAt: string;
  projectSlug: string;
  corpus: UjiCorpusScan;
  productionSeams: UjiProductionSeams;
  assertions: UjiFixedAssertion[];
  metrics: UjiCorpusMetrics & {
    memoryRowsWritten: number;
    recallPrecision: number | null;
    capsuleTokens: number | null;
    staleLeaks: number | null;
    supersededLeaks: number | null;
    secondRunRowsWritten: number | null;
  };
  blockers: string[];
};

const BINARY_EXTENSIONS = new Set([
  '.7z', '.bin', '.dll', '.exe', '.gif', '.gz', '.ico', '.jar', '.jpeg', '.jpg',
  '.lock', '.mp3', '.mp4', '.pdf', '.png', '.tar', '.wasm', '.webp', '.zip',
]);

function validProjectSlug(slug: string): boolean {
  return /^[A-Za-z0-9_-]{1,80}$/.test(slug);
}

function toPosix(path: string): string {
  return path.split(sep).join('/');
}

function currentFreshness(mtimeMs: number): UjiFreshness {
  return Date.now() - mtimeMs > UJI_STALE_RISK_MS ? 'stale_risk' : 'current';
}

/** The registered project lives under projects/<slug>; no sibling/root fallback. */
export function resolveRegisteredUjiRoots(nousRoot: string, projectSlug: string): UjiRoot[] {
  if (!validProjectSlug(projectSlug)) throw new Error('invalid_project_slug');
  const projectRoot = resolve(nousRoot, 'projects', projectSlug);
  const roots: UjiRoot[] = [
    { kind: 'runtime', path: join(projectRoot, 'runtime') },
    { kind: 'nous-workspace', path: join(projectRoot, 'nous-workspace') },
  ];
  const missing = roots.filter((root) => !existsSync(root.path));
  if (missing.length) throw new Error(`registered_root_missing:${missing.map((root) => root.kind).join(',')}`);
  return roots;
}

function pointerFor(projectSlug: string, root: UjiRoot, relativePath: string): string {
  return `nous://project/${projectSlug}/${root.kind}/${encodeURIComponent(toPosix(relativePath))}`;
}

function excludedPathReason(relativePath: string): UjiArtifactReason | null {
  const segments = toPosix(relativePath).toLowerCase().split('/');
  const leaf = segments.at(-1) ?? '';
  if (segments.some((segment) => segment === 'worktrees' || segment === 'worktree' || segment.startsWith('.worktree'))) return 'excluded_worktree';
  if (segments.some((segment) => segment === 'apply-kits' || segment === 'apply-kit' || segment === 'payload')) return 'excluded_apply_kit';
  if (segments.some((segment) => segment === 'test' || segment === 'tests' || segment === 'probe' || segment === 'probes')) return 'excluded_test_probe';
  if (segments.some((segment) => segment === 'raw' || segment === 'runs' || segment === 'run' || segment === 'attempts')) return 'excluded_raw_run';
  if (segments.some((segment) => segment === 'tool-output' || segment === 'tool-outputs' || segment === 'output')) return 'excluded_tool_output';
  if (segments.some((segment) => segment === 'transcripts' || segment === 'transcript')) return 'excluded_transcript';
  if (segments.some((segment) => segment === 'prompts' || segment === 'prompt')) return 'excluded_prompt';
  if (leaf === 'stdout' || leaf === 'stderr' || leaf.startsWith('stdout.') || leaf.startsWith('stderr.')) return 'excluded_stdout_stderr';
  if (segments.some((segment) => segment === 'quarantine')) return 'excluded_quarantine';
  if (segments.some((segment) => /(^|[._-])(credential|credentials|secret|secrets|token|tokens)([._-]|$)/.test(segment))) return 'excluded_credentials';
  if (leaf.endsWith('.sqlite') || leaf.endsWith('.sqlite3') || leaf.endsWith('.db')) return 'excluded_sqlite';
  if (BINARY_EXTENSIONS.has(leaf.slice(leaf.lastIndexOf('.')))) return 'excluded_binary';
  if (/superseded|obsolete|archive[._-]/.test(leaf)) return 'superseded';
  return null;
}

function classifyCanonical(root: UjiRootKind, relativePath: string): UjiArtifactClass | null {
  const normalized = toPosix(relativePath).toLowerCase();
  const name = basename(relativePath).toLowerCase();
  if (root === 'nous-workspace') {
    if (normalized.startsWith('plans/') && /(current|active|plan)/.test(name)) return 'current_plan';
    if (normalized.startsWith('checkpoints/')) return 'checkpoint';
    return null;
  }
  if (/manifest/.test(name) && /(verified|evidence)/.test(normalized)) return 'verified_manifest';
  if (/(final|canonical).*(report|summary)|(?:report|summary).*(final|canonical)/.test(name)) return 'canonical_report';
  if (/(migration|test).*(summary|report)|(?:summary|report).*(migration|test)/.test(name)) return 'migration_test_summary';
  if (/pointer|resolve/.test(name)) return 'resolving_pointer';
  return null;
}

function readEligibleText(path: string): { ok: true; digest: string } | { ok: false; reason: UjiArtifactReason } {
  const bytes = readFileSync(path);
  if (bytes.includes(0)) return { ok: false, reason: 'excluded_binary' };
  const text = bytes.toString('utf8');
  const redaction = redactSecrets(text);
  if (redaction.hits > 0 || containsBareSecret(text)) return { ok: false, reason: 'redaction_required' };
  return { ok: true, digest: createHash('sha256').update(bytes).digest('hex') };
}

function scanRoot(projectSlug: string, root: UjiRoot): UjiCorpusEntry[] {
  const entries: UjiCorpusEntry[] = [];
  const visit = (directory: string): void => {
    for (const dirent of readdirSync(directory, { withFileTypes: true })) {
      const absolutePath = join(directory, dirent.name);
      const relativePath = relative(root.path, absolutePath);
      if (dirent.isDirectory()) {
        visit(absolutePath);
        continue;
      }
      const stat = dirent.isSymbolicLink() ? null : statSync(absolutePath);
      const base: Omit<UjiCorpusEntry, 'status' | 'reason'> = {
        pointer: pointerFor(projectSlug, root, relativePath),
        root: root.kind,
        relativePath: toPosix(relativePath),
        byteSize: stat?.size ?? 0,
        freshness: currentFreshness(stat?.mtimeMs ?? 0),
      };
      const pathReason = dirent.isSymbolicLink() ? 'excluded_worktree' as const : excludedPathReason(relativePath);
      if (pathReason) {
        entries.push({ ...base, status: 'rejected', reason: pathReason });
        continue;
      }
      if (base.byteSize > MAX_UJI_ARTIFACT_BYTES) {
        entries.push({ ...base, status: 'rejected', reason: 'bounds_exceeded' });
        continue;
      }
      const classification = classifyCanonical(root.kind, relativePath);
      if (!classification) {
        entries.push({ ...base, status: 'rejected', reason: 'noncanonical' });
        continue;
      }
      const source = readEligibleText(absolutePath);
      if (!source.ok) {
        entries.push({ ...base, status: 'rejected', reason: source.reason });
        continue;
      }
      entries.push({
        ...base,
        digest: source.digest,
        classification,
        status: 'eligible',
        reason: 'eligible',
        boundedSummary: `${classification}; freshness=${base.freshness}; bytes=${base.byteSize}`,
      });
    }
  };
  visit(root.path);
  return entries;
}

function eliminateDuplicates(entries: UjiCorpusEntry[]): UjiCorpusEntry[] {
  const byDigest = new Map<string, UjiCorpusEntry[]>();
  for (const entry of entries) {
    if (entry.status !== 'eligible' || !entry.digest) continue;
    const group = byDigest.get(entry.digest) ?? [];
    group.push(entry);
    byDigest.set(entry.digest, group);
  }
  for (const group of byDigest.values()) {
    group.sort((left, right) => (
      Number(right.freshness === 'current') - Number(left.freshness === 'current')
      || left.pointer.localeCompare(right.pointer)
    ));
    for (const duplicate of group.slice(1)) {
      duplicate.status = 'rejected';
      duplicate.reason = 'superseded_duplicate';
      delete duplicate.classification;
      delete duplicate.boundedSummary;
    }
  }
  return entries;
}

export function scanUjiCorpus(input: { nousRoot: string; projectSlug: string }): UjiCorpusScan {
  if (!input.nousRoot || !existsSync(input.nousRoot)) throw new Error('missing_nous_root');
  const roots = resolveRegisteredUjiRoots(input.nousRoot, input.projectSlug);
  const entries = eliminateDuplicates(roots.flatMap((root) => scanRoot(input.projectSlug, root)));
  const eligible = entries.filter((entry) => entry.status === 'eligible').length;
  const deduped = entries.filter((entry) => entry.reason === 'superseded_duplicate').length;
  return {
    schemaVersion: UJI_EKO_VERSION,
    status: 'scanned',
    projectSlug: input.projectSlug,
    roots: roots.map((root) => root.kind),
    generatedAt: new Date().toISOString(),
    entries,
    metrics: {
      corpusScanned: entries.length,
      eligible,
      rejected: entries.length - eligible,
      deduped,
    },
  };
}

/**
 * This checks exports from the actual production modules only. In particular,
 * the existing patch/advisor registration APIs cannot represent a generic
 * canonical pointer without inventing an executor/advisor job, so they are not
 * an admissible UJI artifact seam.
 */
export async function resolveProductionUjiSeams(): Promise<UjiProductionSeams> {
  const [artifact, memory, milestone, retention, resumeWorker, resumeRenderer] = await Promise.all([
    import('../../architecture/src/lib/persistence/artifact-lifecycle.js'),
    import('../../architecture/src/lib/persistence/memory-hybrid.js'),
    import('../../architecture/src/lib/lifecycle/milestone-worker.js'),
    import('../../architecture/src/lib/lifecycle/retention-worker.js'),
    import('../../architecture/src/lib/lifecycle/main-resume-worker.js'),
    import('../../architecture/src/lib/context/resume-renderer.js'),
  ]);
  const artifactPointerRegistration = typeof (artifact as Record<string, unknown>).registerArtifactPointer === 'function';
  const memoryRetain = typeof memory.memoryRetain === 'function';
  const milestoneProjection = typeof milestone.projectPendingMilestones === 'function';
  const retentionProjection = typeof retention.projectPendingRetention === 'function';
  const resumeProjection = typeof resumeWorker.projectPendingMainResume === 'function';
  const resumeRendererReady = typeof resumeRenderer.renderMainAgentResume === 'function';
  const missing = [
    ...(artifactPointerRegistration ? [] : ['artifact_pointer_registration']),
    ...(memoryRetain ? [] : ['memory_retain']),
    ...(milestoneProjection ? [] : ['milestone_projection']),
    ...(retentionProjection ? [] : ['retention_projection']),
    ...(resumeProjection ? [] : ['main_resume_projection']),
    ...(resumeRendererReady ? [] : ['main_resume_renderer']),
  ];
  return {
    status: missing.length ? 'blocked' : 'ready',
    artifactPointerRegistration,
    memoryRetain,
    milestoneProjection,
    retentionProjection,
    resumeProjection,
    resumeRenderer: resumeRendererReady,
    missing,
  };
}

export type UjiAssertionEvidence = {
  recalledPointers: string[];
  secondRunRowsWritten: number;
  capsuleTokens: number;
  staleLeaks: number;
  supersededLeaks: number;
  missingPointerFound: boolean;
};

export function evaluateUjiAssertions(
  corpus: UjiCorpusScan,
  evidence: UjiAssertionEvidence,
): UjiFixedAssertion[] {
  const eligible = corpus.entries.filter((entry) => entry.status === 'eligible');
  const expected = new Set(eligible.map((entry) => entry.pointer));
  const recalled = new Set(evidence.recalledPointers);
  const exactRecall = expected.size > 0
    && expected.size === recalled.size
    && [...expected].every((pointer) => recalled.has(pointer));
  const currentPlans = eligible.filter((entry) => (
    entry.classification === 'current_plan' && entry.freshness === 'current'
  ));
  const currentPlanContinuity = currentPlans.length > 0
    && currentPlans.every((entry) => recalled.has(entry.pointer))
    && evidence.capsuleTokens > 0
    && evidence.capsuleTokens <= 1_500
    && evidence.staleLeaks === 0;
  const supersededEntries = corpus.entries.filter((entry) => (
    entry.reason === 'superseded' || entry.reason === 'superseded_duplicate'
  ));
  const supersededExcluded = supersededEntries.length > 0
    && supersededEntries.every((entry) => !recalled.has(entry.pointer))
    && evidence.supersededLeaks === 0;
  const noiseEntries = corpus.entries.filter((entry) => entry.status === 'rejected' && !(
    entry.reason === 'superseded' || entry.reason === 'superseded_duplicate'
  ));
  const noiseExcluded = noiseEntries.length > 0
    && noiseEntries.every((entry) => !recalled.has(entry.pointer));
  const missingEvidenceHonest = !evidence.missingPointerFound;
  const assertion = (
    id: UjiFixedAssertion['id'],
    passed: boolean,
    detail: string,
  ): UjiFixedAssertion => ({ id, status: passed ? 'pass' : 'fail', detail });

  return [
    assertion(
      'exact_pointer_recall',
      exactRecall && evidence.secondRunRowsWritten === 0,
      `expected=${expected.size}; recalled=${recalled.size}; secondRunRowsWritten=${evidence.secondRunRowsWritten}`,
    ),
    assertion(
      'current_plan_continuity',
      currentPlanContinuity,
      `currentPlans=${currentPlans.length}; capsuleTokens=${evidence.capsuleTokens}; staleLeaks=${evidence.staleLeaks}; mayTreatAsPassProof=false`,
    ),
    assertion(
      'superseded_authority_exclusion',
      supersededExcluded,
      `supersededCandidates=${supersededEntries.length}; supersededLeaks=${evidence.supersededLeaks}`,
    ),
    assertion(
      'irrelevant_noise_rejection',
      noiseExcluded,
      `rejectedNoise=${noiseEntries.length}; recalledNoise=${noiseEntries.filter((entry) => recalled.has(entry.pointer)).length}`,
    ),
    assertion(
      'missing_evidence_honesty',
      missingEvidenceHonest,
      `missingPointerFound=${evidence.missingPointerFound}; fabricatedPass=false`,
    ),
  ];
}

export type UjiExecutionDeps = {
  registerPointer(entry: UjiCorpusEntry): Promise<
    | { ok: true; artifactId: string; status: 'registered' | 'deduped' }
    | { ok: false; error: string }
  >;
  recallPointers(): Promise<string[]>;
  missingPointerFound(): Promise<boolean>;
  projectMilestones(): Promise<{ ok: true; memoryRowsWritten: number } | { ok: false; error: string }>;
  projectRetention(): Promise<{ ok: true } | { ok: false; error: string }>;
  renderResume(input: {
    activePlan?: { id: string; summary: string };
    freshnessWarnings?: string[];
    nextSafeAction?: string;
  }): { tokens: number };
};

export type UjiExecutionResult = {
  status: 'acceptance_pass' | 'acceptance_fail';
  assertions: UjiFixedAssertion[];
  metrics: {
    memoryRowsWritten: number;
    recallPrecision: number | null;
    capsuleTokens: number;
    staleLeaks: number;
    supersededLeaks: number;
    secondRunRowsWritten: number;
  };
  blockers: string[];
};

export async function executeUjiCorpus(
  corpus: UjiCorpusScan,
  deps: UjiExecutionDeps,
): Promise<UjiExecutionResult> {
  const eligible = corpus.entries.filter((entry) => entry.status === 'eligible');
  const blockers: string[] = [];
  let firstRunRowsWritten = 0;
  let secondRunRowsWritten = 0;
  for (const [run, increment] of [
    [1, () => { firstRunRowsWritten += 1; }],
    [2, () => { secondRunRowsWritten += 1; }],
  ] as const) {
    for (const entry of eligible) {
      const result = await deps.registerPointer(entry);
      if (!result.ok) {
        blockers.push(result.error);
        break;
      }
      if (result.status === 'registered') increment();
    }
    if (blockers.length) break;
    if (run === 1 && firstRunRowsWritten !== eligible.length) blockers.push('first_run_pointer_count_mismatch');
  }

  let memoryRowsWritten = 0;
  if (!blockers.length) {
    const milestones = await deps.projectMilestones();
    if (!milestones.ok) blockers.push(milestones.error);
    else memoryRowsWritten = milestones.memoryRowsWritten;
    const retention = await deps.projectRetention();
    if (!retention.ok) blockers.push(retention.error);
  }

  const recalledPointers = blockers.length ? [] : await deps.recallPointers();
  const currentPlans = eligible.filter((entry) => entry.classification === 'current_plan');
  const currentPlan = currentPlans.find((entry) => entry.freshness === 'current');
  const staleLeaks = currentPlans.filter((entry) => (
    entry.freshness === 'stale_risk' && recalledPointers.includes(entry.pointer)
  )).length;
  const supersededLeaks = corpus.entries.filter((entry) => (
    (entry.reason === 'superseded' || entry.reason === 'superseded_duplicate')
    && recalledPointers.includes(entry.pointer)
  )).length;
  const capsule = deps.renderResume({
    activePlan: currentPlan ? {
      id: currentPlan.pointer,
      summary: `${currentPlan.classification}; freshness=${currentPlan.freshness}; bytes=${currentPlan.byteSize}`,
    } : undefined,
    freshnessWarnings: currentPlans
      .filter((entry) => entry.freshness === 'stale_risk')
      .map((entry) => `stale current-plan pointer: ${entry.pointer}`),
    nextSafeAction: 'Revalidate live source before any PASS claim.',
  });
  const missingPointerFound = blockers.length ? false : await deps.missingPointerFound();
  const assertions = evaluateUjiAssertions(corpus, {
    recalledPointers,
    secondRunRowsWritten,
    capsuleTokens: capsule.tokens,
    staleLeaks,
    supersededLeaks,
    missingPointerFound,
  });
  const expectedPointers = new Set(eligible.map((entry) => entry.pointer));
  const relevantRecalled = recalledPointers.filter((pointer) => expectedPointers.has(pointer)).length;
  const recallPrecision = recalledPointers.length ? relevantRecalled / recalledPointers.length : null;
  const status = !blockers.length && assertions.every((assertion) => assertion.status === 'pass')
    ? 'acceptance_pass'
    : 'acceptance_fail';
  return {
    status,
    assertions,
    metrics: {
      memoryRowsWritten,
      recallPrecision,
      capsuleTokens: capsule.tokens,
      staleLeaks,
      supersededLeaks,
      secondRunRowsWritten,
    },
    blockers: [...new Set(blockers)],
  };
}

function blockedAssertions(seams: UjiProductionSeams): UjiFixedAssertion[] {
  const detail = `blocked: production seams unavailable (${seams.missing.join(', ') || 'unknown'})`;
  return [
    { id: 'exact_pointer_recall', status: 'blocked', detail },
    { id: 'current_plan_continuity', status: 'blocked', detail },
    { id: 'superseded_authority_exclusion', status: 'blocked', detail },
    { id: 'irrelevant_noise_rejection', status: 'blocked', detail },
    { id: 'missing_evidence_honesty', status: 'blocked', detail },
  ];
}

export function renderUjiHumanReport(report: UjiRunReport): string {
  const lines = [
    '# UJI EKO-1 corpus baseline',
    '',
    `- status: ${report.status}`,
    `- acceptance: ${report.acceptance}`,
    `- project: ${report.projectSlug}`,
    `- scanned: ${report.metrics.corpusScanned}`,
    `- eligible: ${report.metrics.eligible}`,
    `- rejected: ${report.metrics.rejected}`,
    `- deduped: ${report.metrics.deduped}`,
    `- production seams: ${report.productionSeams.status}`,
    '',
    '## Blockers',
    ...(report.blockers.length ? report.blockers.map((blocker) => `- ${blocker}`) : ['- none']),
    '',
    '## Fixed assertions',
    ...report.assertions.map((assertion) => `- ${assertion.id}: ${assertion.status} — ${assertion.detail}`),
    '',
    report.acceptance === 'non_acceptance'
      ? 'This is non-acceptance evidence. It contains only bounded metadata; no artifact body, raw output, prompt, transcript, stdout, stderr, or credential value is persisted.'
      : 'This is a pre-activation baseline, not live PASS proof. It contains only bounded metadata; no artifact body, raw output, prompt, transcript, stdout, stderr, or credential value is persisted.',
    '',
  ];
  return lines.join('\n');
}

export function writeUjiReports(nousRoot: string, report: UjiRunReport): { jsonPath: string; reportPath: string } {
  const dir = join(nousRoot, 'projects', report.projectSlug, 'runtime', 'evidence', 'uji-eko-1');
  mkdirSync(dir, { recursive: true });
  const jsonPath = join(dir, 'uji-eko-1.json');
  const reportPath = join(dir, 'uji-eko-1.md');
  writeFileSync(jsonPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  writeFileSync(reportPath, renderUjiHumanReport(report), 'utf8');
  return { jsonPath, reportPath };
}

async function executeProductionUjiCorpus(
  corpus: UjiCorpusScan,
  databaseUrl: string,
): Promise<UjiExecutionResult> {
  const [{ Pool }, artifact, milestone, retention, resume] = await Promise.all([
    import('pg'),
    import('../../architecture/src/lib/persistence/artifact-lifecycle.js'),
    import('../../architecture/src/lib/lifecycle/milestone-worker.js'),
    import('../../architecture/src/lib/lifecycle/retention-worker.js'),
    import('../../architecture/src/lib/context/resume-renderer.js'),
  ]);
  const pool = new Pool({ connectionString: databaseUrl, max: 2, idleTimeoutMillis: 30_000 });
  const client = await pool.connect();
  try {
    await client.query(
      `INSERT INTO projects (slug, name, type, lifecycle_stage)
       VALUES ($1, $1, 'acceptance_fixture', 'uji_eko_baseline')
       ON CONFLICT (slug) DO NOTHING`,
      [corpus.projectSlug],
    );
    const project = await client.query('SELECT id FROM projects WHERE slug = $1', [corpus.projectSlug]);
    const projectId = String(project.rows[0]?.id ?? '');
    if (!projectId) throw new Error('project_registration_failed');
    const missingPointer = `nous://project/${corpus.projectSlug}/runtime/${encodeURIComponent('__uji_missing_evidence__.md')}`;

    return await executeUjiCorpus(corpus, {
      registerPointer: (entry) => artifact.registerArtifactPointer({
        projectSlug: corpus.projectSlug,
        pointer: entry.pointer,
        digest: entry.digest ?? '',
        byteSize: entry.byteSize,
        artifactClass: entry.classification ?? '',
        freshness: entry.freshness,
      }, pool),
      async recallPointers() {
        const result = await client.query(
          `SELECT path FROM artifact_registry
           WHERE project_slug = $1
             AND job_type = 'lifecycle'
             AND artifact_type = 'canonical_pointer'
             AND lifecycle_state = 'promoted'
           ORDER BY path`,
          [corpus.projectSlug],
        );
        return result.rows.map((row) => String(row.path));
      },
      async missingPointerFound() {
        const result = await client.query(
          'SELECT 1 FROM artifact_registry WHERE project_slug = $1 AND path = $2 LIMIT 1',
          [corpus.projectSlug, missingPointer],
        );
        return result.rows.length > 0;
      },
      async projectMilestones() {
        const result = await milestone.projectPendingMilestones({ projectId, client });
        return result.ok
          ? { ok: true, memoryRowsWritten: result.milestonesWritten }
          : { ok: false, error: 'milestone_projection_failed' };
      },
      async projectRetention() {
        const result = await retention.projectPendingRetention({ projectId, client });
        return result.ok ? { ok: true } : { ok: false, error: 'retention_projection_failed' };
      },
      renderResume(input) {
        return resume.renderMainAgentResume(input);
      },
    });
  } finally {
    client.release();
    await pool.end().catch(() => undefined);
  }
}

export async function runUjiEko(input: {
  env: NodeJS.ProcessEnv;
  nousRoot: string;
  projectSlug: string;
}): Promise<{ exitCode: number; report?: UjiRunReport; stderr?: string }> {
  const guard = validateAcceptanceDatabaseUrl({
    acceptanceUrl: input.env.NOUS_ACCEPTANCE_DATABASE_URL,
    developerUrl: input.env.NOUS_DATABASE_URL,
    workerUrl: input.env.NOUS_WORKER_DATABASE_URL,
  });
  if (!guard.ok) return { exitCode: 1, stderr: `uji_eko_failed:${guard.error}\n${guard.message}` };
  let corpus: UjiCorpusScan;
  try {
    corpus = scanUjiCorpus({ nousRoot: input.nousRoot, projectSlug: input.projectSlug });
  } catch (error) {
    const code = error instanceof Error ? error.message : 'scanner_failed';
    return { exitCode: 1, stderr: `uji_eko_failed:${code}` };
  }
  const productionSeams = await resolveProductionUjiSeams();
  if (productionSeams.status === 'blocked') {
    const blockers = [`missing production seam(s): ${productionSeams.missing.join(', ')}`];
    const report: UjiRunReport = {
      schemaVersion: UJI_EKO_VERSION,
      status: 'blocked',
      acceptance: 'non_acceptance',
      generatedAt: new Date().toISOString(),
      projectSlug: input.projectSlug,
      corpus,
      productionSeams,
      assertions: blockedAssertions(productionSeams),
      metrics: {
        ...corpus.metrics,
        memoryRowsWritten: 0,
        recallPrecision: null,
        capsuleTokens: null,
        staleLeaks: null,
        supersededLeaks: null,
        secondRunRowsWritten: null,
      },
      blockers,
    };
    writeUjiReports(input.nousRoot, report);
    return { exitCode: 1, report, stderr: `uji_eko_blocked:${blockers.join('; ')}` };
  }

  let execution: UjiExecutionResult;
  try {
    execution = await executeProductionUjiCorpus(corpus, guard.url);
  } catch {
    return { exitCode: 1, stderr: 'uji_eko_failed:production_execution_failed' };
  }
  const report: UjiRunReport = {
    schemaVersion: UJI_EKO_VERSION,
    status: execution.status,
    acceptance: 'baseline',
    generatedAt: new Date().toISOString(),
    projectSlug: input.projectSlug,
    corpus,
    productionSeams,
    assertions: execution.assertions,
    metrics: { ...corpus.metrics, ...execution.metrics },
    blockers: execution.blockers,
  };
  writeUjiReports(input.nousRoot, report);
  return execution.status === 'acceptance_pass'
    ? { exitCode: 0, report }
    : { exitCode: 1, report, stderr: `uji_eko_failed:${execution.blockers.join('; ') || 'assertion_failed'}` };
}

function parseCliArgs(args: string[]): { projectSlug: string } {
  let projectSlug = process.env.NOUS_PROJECT_SLUG ?? '';
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] !== '--project') throw new Error(`unknown_argument:${args[index]}`);
    projectSlug = args[++index] ?? '';
  }
  if (!validProjectSlug(projectSlug)) throw new Error('invalid_project_slug');
  return { projectSlug };
}

async function main(): Promise<void> {
  let args: { projectSlug: string };
  try {
    args = parseCliArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`uji_eko_failed:${error instanceof Error ? error.message : 'invalid_arguments'}\n`);
    process.exitCode = 2;
    return;
  }
  const nousRoot = process.env.NOUS_ROOT ?? '';
  const result = await runUjiEko({ env: process.env, nousRoot, projectSlug: args.projectSlug });
  if (result.report) process.stdout.write(`${JSON.stringify({ status: result.report.status, acceptance: result.report.acceptance })}\n`);
  if (result.stderr) process.stderr.write(`${result.stderr}\n`);
  process.exitCode = result.exitCode;
}

if (process.argv[1] && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1])) {
  void main();
}
